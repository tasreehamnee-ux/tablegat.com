const express = require('express');
const multer = require('multer');
const { getStore } = require('../db');
const {
  requireApproved,
  canUserAccessAnnouncement,
  sanitizeAnnouncementForSubscriber
} = require('../auth');
const { getAttachmentReadStream, saveAttachmentFile } = require('../storage');
const { addClient, removeClient, pushEventToUser } = require('../sse');
const { getVapidPublicKey, sendPushToUser } = require('../push');

const router = express.Router();

const msgUpload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|png|jpg|jpeg|webp|txt)$/i.test(file.originalname || '') ||
      String(file.mimetype || '').startsWith('image/') ||
      String(file.mimetype || '') === 'application/pdf';
    if (!ok) {
      return cb(new Error('نوع الملف غير مدعوم في المراسلة.'));
    }
    cb(null, true);
  }
});

// Real-time isolated SSE stream for approved users
router.get('/events', requireApproved, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  addClient(req.user.id, res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    removeClient(req.user.id, res);
  });
});

// List ONLY announcements authorized for this specific subscriber
router.get('/announcements', requireApproved, async (req, res, next) => {
  try {
    const store = getStore();
    const [allAnnouncements, userReads] = await Promise.all([
      store.listAnnouncements(),
      store.listReadsForUser(req.user.id)
    ]);

    const readMap = new Map(userReads.map((r) => [r.announcement_id, r]));

    const visible = allAnnouncements
      .filter((ann) => canUserAccessAnnouncement(req.user, ann))
      .map((ann) => sanitizeAnnouncementForSubscriber(ann, readMap.get(ann.id)));

    res.json({ announcements: visible });
  } catch (err) {
    next(err);
  }
});

// View single announcement (strictly checks authorization & logs read receipt for admin)
router.get('/announcements/:id', requireApproved, async (req, res, next) => {
  try {
    const store = getStore();
    const ann = await store.getAnnouncementById(req.params.id);
    if (!ann || !canUserAccessAnnouncement(req.user, ann)) {
      return res.status(404).json({ error: 'التبليغ غير موجود أو غير مصرح لك بالوصول إليه.' });
    }

    let readRecord = null;
    if (req.user.role === 'subscriber') {
      readRecord = await store.markAnnouncementRead(ann.id, req.user.id);
      // Mark corresponding in-app notification as read
      const userNotifs = await store.listNotificationsForUser(req.user.id, 100);
      const matching = userNotifs.filter((n) => n.announcement_id === ann.id && !n.is_read);
      await Promise.all(matching.map((n) => store.updateNotification(n.id, { is_read: true })));
    }

    res.json({
      announcement: sanitizeAnnouncementForSubscriber(ann, readRecord)
    });
  } catch (err) {
    next(err);
  }
});

// Secure authenticated download/preview of official documents (zero public URLs)
async function handleAttachmentStream(req, res, next, dispositionType) {
  try {
    const store = getStore();
    const found = await store.findAttachmentById(req.params.id);
    if (!found || !canUserAccessAnnouncement(req.user, found.announcement)) {
      return res.status(404).json({ error: 'الملف غير موجود أو غير مصرح لك بتنزيله.' });
    }

    const { announcement, attachment } = found;
    const stream = await getAttachmentReadStream(attachment);
    if (!stream) {
      return res.status(404).json({ error: 'ملف الكتاب الرسمي غير متوفر حالياً على وحدة التخزين.' });
    }

    if (req.user.role === 'subscriber') {
      await store.markAnnouncementDownloaded(announcement.id, req.user.id);
    }

    const encodedFilename = encodeURIComponent(attachment.original_name || 'official-document');
    const fallbackAscii = 'official-document' + (attachment.original_name?.match(/\.[a-zA-Z0-9]{1,8}$/)?.[0] || '');

    res.setHeader('Content-Type', attachment.mime_type || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${dispositionType}; filename="${fallbackAscii}"; filename*=UTF-8''${encodedFilename}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');

    stream.on('error', (err) => {
      if (!res.headersSent) next(err);
    });
    stream.pipe(res);
  } catch (err) {
    next(err);
  }
}

router.get('/attachments/:id/download', requireApproved, (req, res, next) =>
  handleAttachmentStream(req, res, next, 'attachment')
);

router.get('/attachments/:id/preview', requireApproved, (req, res, next) =>
  handleAttachmentStream(req, res, next, 'inline')
);

// Private per-user notifications (strictly scoped to req.user.id)
router.get('/notifications', requireApproved, async (req, res, next) => {
  try {
    const store = getStore();
    const list = await store.listNotificationsForUser(req.user.id, 40);
    const safeList = list.map((n) => ({
      id: n.id,
      announcement_id: n.announcement_id,
      title: n.title,
      message: n.message,
      is_read: Boolean(n.is_read),
      created_at: n.created_at
    }));
    const unread_count = safeList.filter((n) => !n.is_read).length;
    res.json({ notifications: safeList, unread_count });
  } catch (err) {
    next(err);
  }
});

router.post('/notifications/:id/read', requireApproved, async (req, res, next) => {
  try {
    const store = getStore();
    const notif = await store.getNotificationById(req.params.id);
    if (!notif || notif.user_id !== req.user.id) {
      return res.status(404).json({ error: 'الإشعار غير موجود.' });
    }
    await store.updateNotification(notif.id, { is_read: true });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/notifications/read-all', requireApproved, async (req, res, next) => {
  try {
    const store = getStore();
    await store.markAllNotificationsRead(req.user.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ===== Independent 1-to-1 Private Messaging (Subscriber <-> Admin ONLY) =====
function sanitizeMessageForSubscriber(m) {
  return {
    id: m.id,
    sender_role: m.sender_role,
    body: m.body,
    attachment: m.attachment ? {
      id: m.attachment.id,
      original_name: m.attachment.original_name,
      mime_type: m.attachment.mime_type,
      size_bytes: m.attachment.size_bytes
    } : null,
    is_read_by_recipient: Boolean(m.is_read_by_recipient),
    created_at: m.created_at
  };
}

router.get('/messages', requireApproved, async (req, res, next) => {
  try {
    const store = getStore();
    if (req.query.mark_read === '1') {
      await store.markMessagesRead(req.user.id, 'admin');
    }
    const list = await store.listMessagesForSubscriber(req.user.id);
    const unread_count = list.filter((m) => m.sender_role === 'admin' && !m.is_read_by_recipient).length;
    res.json({
      messages: list.map(sanitizeMessageForSubscriber),
      unread_count
    });
  } catch (err) {
    next(err);
  }
});

router.post('/messages', requireApproved, msgUpload.single('attachment'), async (req, res, next) => {
  try {
    if (req.user.role !== 'subscriber') {
      return res.status(403).json({ error: 'استخدم لوحة تحكم الأدمن للرد على المشتركين.' });
    }
    const body = String(req.body.body || '').trim();
    if (!body && !req.file) {
      return res.status(400).json({ error: 'يرجى كتابة نص الرسالة أو إرفاق ملف.' });
    }

    let attachment = null;
    if (req.file) {
      attachment = await saveAttachmentFile(req.file);
    }

    const store = getStore();
    const created = await store.createMessage({
      subscriber_id: req.user.id,
      sender_role: 'subscriber',
      sender_id: req.user.id,
      body,
      attachment
    });

    // Notify online Admin(s) via SSE + Mobile Web Push
    const users = await store.listUsers();
    for (const u of users.filter((x) => x.role === 'admin')) {
      pushEventToUser(u.id, 'new_subscriber_message', {
        subscriber_id: req.user.id,
        subscriber_name: req.user.full_name,
        body: body.slice(0, 100),
        created_at: created.created_at
      });
      await sendPushToUser(u.id, {
        title: `رسالة جديدة من ${req.user.full_name}`,
        body: body ? body.slice(0, 120) : 'ملف مرفق جديد في المراسلة الخاصة',
        url: '/',
        tag: `msg-${req.user.id}`,
        role: 'admin'
      }).catch(() => {});
    }

    res.status(201).json({
      message: sanitizeMessageForSubscriber(created)
    });
  } catch (err) {
    next(err);
  }
});

async function handleMessageAttachmentStream(req, res, next, dispositionType) {
  try {
    const store = getStore();
    const found = await store.findMessageAttachmentById(req.params.id);
    if (!found) {
      return res.status(404).json({ error: 'الملف غير موجود.' });
    }
    if (req.user.role !== 'admin' && found.message.subscriber_id !== req.user.id) {
      return res.status(404).json({ error: 'الملف غير موجود أو غير مصرح لك بالوصول إليه.' });
    }

    const stream = await getAttachmentReadStream(found.attachment);
    if (!stream) {
      return res.status(404).json({ error: 'الملف غير متوفر حالياً.' });
    }

    const encodedFilename = encodeURIComponent(found.attachment.original_name || 'attachment');
    const fallbackAscii = 'attachment' + (found.attachment.original_name?.match(/\.[a-zA-Z0-9]{1,8}$/)?.[0] || '');
    res.setHeader('Content-Type', found.attachment.mime_type || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${dispositionType}; filename="${fallbackAscii}"; filename*=UTF-8''${encodedFilename}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    stream.on('error', (err) => {
      if (!res.headersSent) next(err);
    });
    stream.pipe(res);
  } catch (err) {
    next(err);
  }
}

router.get('/messages/attachments/:id/download', requireApproved, (req, res, next) =>
  handleMessageAttachmentStream(req, res, next, 'attachment')
);

router.get('/messages/attachments/:id/preview', requireApproved, (req, res, next) =>
  handleMessageAttachmentStream(req, res, next, 'inline')
);

// ===== Mobile & Desktop Background Web Push Subscription Endpoints =====
router.get('/push/vapid-public-key', requireApproved, async (req, res, next) => {
  try {
    const publicKey = await getVapidPublicKey();
    res.json({ publicKey });
  } catch (err) {
    next(err);
  }
});

router.post('/push/subscribe', requireApproved, async (req, res, next) => {
  try {
    const sub = req.body.subscription;
    if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
      return res.status(400).json({ error: 'بيانات اشتراك الإشعارات غير مكتملة.' });
    }
    const store = getStore();
    await store.savePushSubscription(req.user.id, sub);

    let push_result = null;
    if (req.body.send_test) {
      push_result = await sendPushToUser(req.user.id, {
        title: 'تم تفعيل إشعارات التطبيق بنجاح',
        body: 'ستصلك إشعارات التبليغات والرسائل الخاصة مباشرة على أيقونة التطبيق حتى عند إغلاقه.',
        url: '/',
        tag: `push-welcome-${Date.now()}`,
        role: req.user.role,
        badgeCount: 1
      });
    }

    res.json({
      ok: true,
      push_result,
      message: push_result && push_result.sent === 0 && push_result.errors?.length
        ? `تم الحفظ لكن تعذر إرسال الإشعار التجريبي: ${push_result.errors[0]}`
        : 'تم تفعيل إشعارات الهاتف وأيقونة التطبيق بنجاح.'
    });
  } catch (err) {
    next(err);
  }
});

router.post('/push/test', requireApproved, async (req, res, next) => {
  try {
    const result = await sendPushToUser(req.user.id, {
      title: 'اختبار إشعار أيقونة التطبيق',
      body: 'إشعارات الهاتف والعدّاد على أيقونة التطبيق تعمل بشكل ممتاز الآن.',
      url: '/',
      tag: `push-test-${Date.now()}`,
      role: req.user.role,
      badgeCount: 1
    });
    if (result.total_devices === 0) {
      return res.status(400).json({ error: 'هذا الجهاز غير مسجّل للإشعارات بعد. اضغط على «تفعيل إشعارات الهاتف» أولاً.' });
    }
    if (result.sent === 0) {
      return res.status(400).json({ error: `تعذر إيصال الإشعار: ${(result.errors || []).join(' | ') || 'خطأ غير معروف'}` });
    }
    res.json({ ok: true, message: 'تم إرسال إشعار تجريبي إلى هاتفك وأيقونة التطبيق الآن.', result });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
