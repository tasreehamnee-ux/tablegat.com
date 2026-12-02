const express = require('express');
const { getStore } = require('../db');
const {
  requireApproved,
  canUserAccessAnnouncement,
  sanitizeAnnouncementForSubscriber
} = require('../auth');
const { getAttachmentReadStream } = require('../storage');
const { addClient, removeClient } = require('../sse');

const router = express.Router();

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

module.exports = router;
