const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const { getStore, getFirebaseStatus } = require('../db');
const { requireAdmin, canUserAccessAnnouncement, sanitizeUserForAdmin } = require('../auth');
const { saveAttachmentFile, deleteAttachmentFile, getAttachmentReadStream } = require('../storage');
const {
  sendIndividualAnnouncementEmail,
  sendAccountApprovedEmail,
  sendPrivateMessageEmail,
  sendTestEmail,
  dispatchEmailQueue
} = require('../mailer');
const { pushEventToUser } = require('../sse');
const { sendPushToUser } = require('../push');

const router = express.Router();
router.use(requireAdmin);

const ALLOWED_MIME_PREFIXES = [
  'application/pdf',
  'image/',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'text/plain'
];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 10,
    fileSize: 25 * 1024 * 1024 // 25MB per official document
  },
  fileFilter: (req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    const allowed = ALLOWED_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix)) ||
      /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|png|jpg|jpeg|webp|txt)$/i.test(file.originalname || '');
    if (!allowed) {
      return cb(new Error('نوع الملف غير مدعوم. يُسمح بملفات PDF و Word و Excel والصور والملفات النصية.'));
    }
    cb(null, true);
  }
});

function resolveTargetedSubscribers(announcement, allUsers) {
  const approvedSubscribers = allUsers.filter(
    (u) => u.role === 'subscriber' && u.status === 'approved'
  );
  return approvedSubscribers.filter((u) => canUserAccessAnnouncement(u, announcement));
}

// ===== Overview & Dashboard Stats =====
router.get('/overview', async (req, res, next) => {
  try {
    const store = getStore();
    const [users, groups, announcements, reads, settings] = await Promise.all([
      store.listUsers(),
      store.listGroups(),
      store.listAnnouncements(),
      store.listAllReads(),
      store.getSettings()
    ]);

    const subscribers = users.filter((u) => u.role === 'subscriber');
    const approvedCount = subscribers.filter((u) => u.status === 'approved').length;
    const pendingUsers = subscribers
      .filter((u) => u.status === 'pending')
      .map(sanitizeUserForAdmin);
    const suspendedCount = subscribers.filter((u) => u.status === 'suspended').length;
    const totalAttachments = announcements.reduce((sum, a) => sum + (a.attachments || []).length, 0);

    const readByAnn = new Map();
    for (const r of reads) {
      if (!readByAnn.has(r.announcement_id)) readByAnn.set(r.announcement_id, []);
      readByAnn.get(r.announcement_id).push(r);
    }

    const recentAnnouncements = announcements.slice(0, 5).map((ann) => {
      const targets = resolveTargetedSubscribers(ann, users);
      const annReads = readByAnn.get(ann.id) || [];
      return {
        id: ann.id,
        title: ann.title,
        category: ann.category,
        doc_number: ann.doc_number,
        priority: ann.priority,
        target_type: ann.target_type,
        attachments_count: (ann.attachments || []).length,
        target_count: targets.length,
        read_count: annReads.filter((r) => r.read_at).length,
        download_count: annReads.filter((r) => r.downloaded_at).length,
        created_at: ann.created_at
      };
    });

    res.json({
      firebase: getFirebaseStatus(),
      smtp_enabled: Boolean(settings.smtp_enabled),
      stats: {
        approved_subscribers: approvedCount,
        pending_subscribers: pendingUsers.length,
        suspended_subscribers: suspendedCount,
        groups_count: groups.length,
        announcements_count: announcements.length,
        attachments_count: totalAttachments
      },
      pending_users: pendingUsers.slice(0, 10),
      recent_announcements: recentAnnouncements
    });
  } catch (err) {
    next(err);
  }
});

// ===== Subscribers Management =====
router.get('/users', async (req, res, next) => {
  try {
    const store = getStore();
    const users = await store.listUsers();
    const subscribers = users
      .filter((u) => u.role === 'subscriber')
      .map(sanitizeUserForAdmin);
    res.json({ users: subscribers });
  } catch (err) {
    next(err);
  }
});

router.post('/users', async (req, res, next) => {
  try {
    const full_name = String(req.body.full_name || '').trim().replace(/\s+/g, ' ');
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const department = String(req.body.department ?? req.body.workplace ?? req.body.department_note ?? '').trim();
    const id_type = String(req.body.id_type || 'الهوية الوزارية').trim();
    const id_number = String(req.body.id_number || '')
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/\s+/g, '')
      .trim();
    const password = String(req.body.password || '');
    const group_ids = Array.isArray(req.body.group_ids) ? req.body.group_ids.map(String) : [];

    if (full_name.length < 3) {
      return res.status(400).json({ error: 'يرجى إدخال اسم الموظف بشكل صحيح.' });
    }
    if (department.length < 2) {
      return res.status(400).json({ error: 'يرجى إدخال مكان العمل.' });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح.' });
    }
    if (password && password.length < 6) {
      return res.status(400).json({ error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.' });
    }

    const store = getStore();
    if (id_number) {
      const existingById = await store.getUserByIdNumber(id_number);
      if (existingById) {
        return res.status(409).json({ error: 'يوجد موظف مسجّل برقم الهوية الوزارية هذا مسبقاً.' });
      }
    }
    if (email) {
      const existing = await store.getUserByEmail(email);
      if (existing) {
        return res.status(409).json({ error: 'يوجد حساب مسجّل بهذا البريد الإلكتروني مسبقاً.' });
      }
    }

    const password_hash = password ? await bcrypt.hash(password, 10) : '';
    const created = await store.createUser({
      full_name,
      email,
      phone,
      department,
      department_note: department,
      id_type: id_number ? id_type : '',
      id_number,
      password_hash,
      role: 'subscriber',
      status: 'approved',
      group_ids
    });

    // Create welcome in-app notification + send & log approval email (if email exists)
    const welcomeNotif = await store.createNotification({
      user_id: created.id,
      announcement_id: null,
      title: 'تم تفعيل حسابك في البوابة',
      message: 'مرحباً بك، يمكنك الآن الاطلاع على التبليغات وتنزيل الكتب الرسمية الخاصة بك.',
      email_status: created.email ? 'pending' : 'skipped',
      recipient_email: created.email || '',
      recipient_name: created.full_name
    });
    const emailRes = created.email
      ? await sendAccountApprovedEmail(created, welcomeNotif.id).catch((e) => ({ status: 'failed', error: e.message }))
      : { status: 'skipped' };

    res.status(201).json({
      message: emailRes.status === 'sent'
        ? 'تمت إضافة الموظف وتفعيل حسابه وإرسال إشعار بريدي له بنجاح.'
        : emailRes.status === 'failed'
          ? `تمت إضافة الموظف، لكن تعذر إرسال الإشعار البريدي: ${emailRes.error}`
          : 'تمت إضافة الموظف وتفعيل حسابه بنجاح. يمكنه الآن الدخول إلى البوابة.',
      user: sanitizeUserForAdmin(created),
      email_result: emailRes
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/users/:id', async (req, res, next) => {
  try {
    const store = getStore();
    const target = await store.getUserById(req.params.id);
    if (!target || target.role === 'admin') {
      return res.status(404).json({ error: 'المشترك غير موجود.' });
    }

    const patch = {};
    if (req.body.full_name !== undefined) {
      const name = String(req.body.full_name).trim().replace(/\s+/g, ' ');
      if (name.length < 2) return res.status(400).json({ error: 'الاسم الرباعي واللقب قصير جداً.' });
      patch.full_name = name;
    }
    if (req.body.phone !== undefined) patch.phone = String(req.body.phone).trim();
    if (req.body.department !== undefined || req.body.department_note !== undefined) {
      const dept = String(req.body.department ?? req.body.department_note ?? '').trim();
      patch.department = dept;
      patch.department_note = dept;
    }
    if (req.body.id_type !== undefined) patch.id_type = String(req.body.id_type).trim();
    if (req.body.id_number !== undefined) {
      const normId = String(req.body.id_number || '')
        .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
        .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
        .replace(/\s+/g, '')
        .trim();
      if (normId) {
        const dup = await store.getUserByIdNumber(normId);
        if (dup && dup.id !== target.id) {
          return res.status(409).json({ error: 'رقم الهوية الوزارية مستخدم لموظف آخر.' });
        }
      }
      patch.id_number = normId;
    }
    if (Array.isArray(req.body.group_ids)) {
      patch.group_ids = req.body.group_ids.map(String);
    }

    let newlyApproved = false;
    if (req.body.status !== undefined) {
      if (!['pending', 'approved', 'suspended'].includes(req.body.status)) {
        return res.status(400).json({ error: 'حالة الحساب غير صالحة.' });
      }
      patch.status = req.body.status;
      if (req.body.status === 'approved' && target.status !== 'approved') {
        patch.approved_at = new Date().toISOString();
        newlyApproved = true;
      }
    }

    if (req.body.new_password) {
      const pw = String(req.body.new_password);
      if (pw.length < 6) {
        return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.' });
      }
      patch.password_hash = await bcrypt.hash(pw, 10);
    }

    const updated = await store.updateUser(target.id, patch);

    if (patch.status === 'suspended') {
      await store.deleteUserSessions(target.id);
    }

    let emailRes = null;
    if (newlyApproved) {
      const approveNotif = await store.createNotification({
        user_id: updated.id,
        announcement_id: null,
        title: 'تمت الموافقة على طلب انضمامك',
        message: 'تم تفعيل حسابك من قبل الإدارة. يمكنك الآن متابعة التبليغات والكتب الرسمية.',
        email_status: 'pending',
        recipient_email: updated.email,
        recipient_name: updated.full_name
      });
      emailRes = await sendAccountApprovedEmail(updated, approveNotif.id).catch((e) => ({ status: 'failed', error: e.message }));
      await sendPushToUser(updated.id, {
        title: 'تمت الموافقة على اشتراكك',
        body: 'يمكنك الآن الدخول للاطلاع على التبليغات والكتب الرسمية والمراسلة الخاصة.',
        url: '/',
        tag: 'account-approved',
        role: 'subscriber'
      }).catch(() => {});
    }

    res.json({
      message: newlyApproved && emailRes?.status === 'sent'
        ? 'تمت الموافقة على المشترك وإرسال إشعار التفعيل إلى بريده بنجاح.'
        : newlyApproved && emailRes?.status === 'failed'
          ? `تمت الموافقة على المشترك، لكن تعذر إرسال البريد: ${emailRes.error}`
          : 'تم تحديث بيانات المشترك بنجاح.',
      user: sanitizeUserForAdmin(updated),
      ...(emailRes ? { email_result: emailRes } : {})
    });
  } catch (err) {
    next(err);
  }
});

// Admin-only secure viewer for subscriber's Ministerial ID / Unified National Card
router.get('/users/:id/id-document', async (req, res, next) => {
  try {
    const store = getStore();
    const target = await store.getUserById(req.params.id);
    if (!target || !target.id_document) {
      return res.status(404).json({ error: 'لا توجد صورة هوية مرفقة لهذا المشترك.' });
    }
    const stream = await getAttachmentReadStream(target.id_document);
    if (!stream) {
      return res.status(404).json({ error: 'ملف الهوية غير متوفر حالياً.' });
    }
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    const encoded = encodeURIComponent(target.id_document.original_name || 'id-document');
    res.setHeader('Content-Type', target.id_document.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `${disposition}; filename="id-document"; filename*=UTF-8''${encoded}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    stream.on('error', (err) => {
      if (!res.headersSent) next(err);
    });
    stream.pipe(res);
  } catch (err) {
    next(err);
  }
});

router.delete('/users/:id', async (req, res, next) => {
  try {
    const store = getStore();
    const target = await store.getUserById(req.params.id);
    if (!target || target.role === 'admin') {
      return res.status(404).json({ error: 'المشترك غير موجود.' });
    }
    if (target.id_document) {
      await deleteAttachmentFile(target.id_document);
    }
    const userMsgs = await store.listMessagesForSubscriber(target.id);
    for (const m of userMsgs) {
      if (m.attachment) await deleteAttachmentFile(m.attachment);
    }
    await store.deleteUser(target.id);
    res.json({ message: 'تم حذف المشترك بنجاح.' });
  } catch (err) {
    next(err);
  }
});

// ===== Secret Groups (Admin-only visibility) =====
router.get('/groups', async (req, res, next) => {
  try {
    const store = getStore();
    const [groups, users] = await Promise.all([store.listGroups(), store.listUsers()]);
    const subscribers = users.filter((u) => u.role === 'subscriber');

    const enriched = groups.map((g) => {
      const members = subscribers.filter((u) => (u.group_ids || []).includes(g.id));
      return {
        ...g,
        member_count: members.length,
        member_ids: members.map((m) => m.id)
      };
    });
    res.json({ groups: enriched });
  } catch (err) {
    next(err);
  }
});

router.post('/groups', async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim();
    const description = String(req.body.description || '').trim();
    if (name.length < 2) {
      return res.status(400).json({ error: 'يرجى إدخال اسم القسم أو الكروب الخاص.' });
    }
    const store = getStore();
    const group = await store.createGroup({ name, description });
    res.status(201).json({ group: { ...group, member_count: 0, member_ids: [] } });
  } catch (err) {
    next(err);
  }
});

router.patch('/groups/:id', async (req, res, next) => {
  try {
    const store = getStore();
    const group = await store.getGroupById(req.params.id);
    if (!group) return res.status(404).json({ error: 'المجموعة غير موجودة.' });

    const patch = {};
    if (req.body.name !== undefined) {
      const name = String(req.body.name).trim();
      if (name.length < 2) return res.status(400).json({ error: 'اسم المجموعة قصير جداً.' });
      patch.name = name;
    }
    if (req.body.description !== undefined) patch.description = String(req.body.description).trim();

    const updated = await store.updateGroup(group.id, patch);

    // Optional member list sync
    if (Array.isArray(req.body.member_ids)) {
      const desired = new Set(req.body.member_ids.map(String));
      const users = await store.listUsers();
      const subscribers = users.filter((u) => u.role === 'subscriber');
      await Promise.all(
        subscribers.map(async (u) => {
          const has = (u.group_ids || []).includes(group.id);
          const shouldHave = desired.has(u.id);
          if (has !== shouldHave) {
            const nextGroups = shouldHave
              ? [...(u.group_ids || []), group.id]
              : (u.group_ids || []).filter((gid) => gid !== group.id);
            await store.updateUser(u.id, { group_ids: nextGroups });
          }
        })
      );
    }

    res.json({ group: updated, message: 'تم تحديث الكروب الخاص بنجاح.' });
  } catch (err) {
    next(err);
  }
});

router.delete('/groups/:id', async (req, res, next) => {
  try {
    const store = getStore();
    await store.deleteGroup(req.params.id);
    res.json({ message: 'تم حذف المجموعة بنجاح.' });
  } catch (err) {
    next(err);
  }
});

// ===== Announcements & Official Documents =====
router.get('/announcements', async (req, res, next) => {
  try {
    const store = getStore();
    const [announcements, users, groups, reads, notifs] = await Promise.all([
      store.listAnnouncements(),
      store.listUsers(),
      store.listGroups(),
      store.listAllReads(),
      store.listRecentEmailLogs(2000)
    ]);

    const groupNameMap = new Map(groups.map((g) => [g.id, g.name]));
    const userNameMap = new Map(users.map((u) => [u.id, u.full_name]));

    const readsByAnn = new Map();
    for (const r of reads) {
      if (!readsByAnn.has(r.announcement_id)) readsByAnn.set(r.announcement_id, []);
      readsByAnn.get(r.announcement_id).push(r);
    }

    const notifsByAnn = new Map();
    for (const n of notifs) {
      if (!n.announcement_id) continue;
      if (!notifsByAnn.has(n.announcement_id)) notifsByAnn.set(n.announcement_id, []);
      notifsByAnn.get(n.announcement_id).push(n);
    }

    const enriched = announcements.map((ann) => {
      const targets = resolveTargetedSubscribers(ann, users);
      const annReads = readsByAnn.get(ann.id) || [];
      const annNotifs = notifsByAnn.get(ann.id) || [];

      let target_summary = 'جميع المشتركين المعتمدين';
      if (ann.target_type === 'groups') {
        const names = (ann.target_group_ids || []).map((id) => groupNameMap.get(id) || 'مجموعة محذوفة');
        target_summary = `كروبات خاصة: ${names.join('، ')}`;
      } else if (ann.target_type === 'users') {
        const names = (ann.target_user_ids || []).map((id) => userNameMap.get(id) || 'مشترك');
        target_summary = `مشتركون محددون (${names.length}): ${names.slice(0, 3).join('، ')}${names.length > 3 ? '...' : ''}`;
      }

      return {
        ...ann,
        target_summary,
        stats: {
          targeted: targets.length,
          read: annReads.filter((r) => r.read_at).length,
          downloaded: annReads.filter((r) => r.downloaded_at).length,
          emails_sent: annNotifs.filter((n) => n.email_status === 'sent').length,
          emails_simulated: annNotifs.filter((n) => n.email_status === 'simulated').length,
          emails_failed: annNotifs.filter((n) => n.email_status === 'failed').length
        }
      };
    });

    res.json({ announcements: enriched });
  } catch (err) {
    next(err);
  }
});

function parseIdList(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map(String).filter(Boolean);
  try {
    const parsed = JSON.parse(String(val));
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
  } catch {
    // comma-separated fallback
  }
  return String(val)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

router.post('/announcements', upload.array('attachments', 10), async (req, res, next) => {
  try {
    const title = String(req.body.title || '').trim();
    const body = String(req.body.body || '').trim();
    const category = String(req.body.category || 'تبليغ عام').trim();
    const doc_number = String(req.body.doc_number || '').trim();
    const doc_date = String(req.body.doc_date || '').trim();
    const issuer = String(req.body.issuer || '').trim();
    const priority = ['normal', 'important', 'urgent'].includes(req.body.priority)
      ? req.body.priority
      : 'normal';
    const target_type = ['all', 'groups', 'users'].includes(req.body.target_type)
      ? req.body.target_type
      : 'all';
    const target_group_ids = target_type === 'groups' ? parseIdList(req.body.target_group_ids) : [];
    const target_user_ids = target_type === 'users' ? parseIdList(req.body.target_user_ids) : [];
    const sendEmail = String(req.body.send_email ?? 'true') !== 'false';

    if (title.length < 3) {
      return res.status(400).json({ error: 'يرجى إدخال عنوان التبليغ أو الكتاب الرسمي.' });
    }
    if (!body && (!req.files || req.files.length === 0)) {
      return res.status(400).json({ error: 'يرجى كتابة نص التبليغ أو إرفاق الكتاب الرسمي.' });
    }
    if (target_type === 'groups' && target_group_ids.length === 0) {
      return res.status(400).json({ error: 'يرجى اختيار كروب خاص واحد على الأقل.' });
    }
    if (target_type === 'users' && target_user_ids.length === 0) {
      return res.status(400).json({ error: 'يرجى اختيار مشترك واحد على الأقل.' });
    }

    // Upload attachments to Firebase Storage (or private local disk)
    const attachments = [];
    for (const file of req.files || []) {
      const saved = await saveAttachmentFile(file);
      attachments.push(saved);
    }

    const store = getStore();
    const announcement = await store.createAnnouncement({
      title,
      body,
      category,
      doc_number,
      doc_date,
      issuer,
      priority,
      target_type,
      target_group_ids,
      target_user_ids,
      attachments,
      created_by: req.user.id
    });

    // Resolve exact deduplicated list of authorized approved subscribers
    const allUsers = await store.listUsers();
    const recipients = resolveTargetedSubscribers(announcement, allUsers);

    // Create isolated per-user notifications, push real-time SSE, and send 1-to-1 emails
    const createdNotifs = [];
    for (const recipient of recipients) {
      const notif = await store.createNotification({
        user_id: recipient.id,
        announcement_id: announcement.id,
        title: `${category}: ${title}`,
        message: doc_number ? `كتاب رقم ${doc_number}` : body.slice(0, 120),
        email_status: sendEmail ? 'pending' : 'skipped',
        recipient_email: recipient.email,
        recipient_name: recipient.full_name
      });
      createdNotifs.push({ notif, recipient });

      // Live in-app notification for online subscriber ONLY
      pushEventToUser(recipient.id, 'new_announcement', {
        id: announcement.id,
        title: announcement.title,
        category: announcement.category,
        priority: announcement.priority,
        doc_number: announcement.doc_number,
        created_at: announcement.created_at
      });

      // Background mobile Web Push + App Icon Badge
      await sendPushToUser(recipient.id, {
        title: `${category}: ${title}`,
        body: doc_number ? `كتاب رسمي رقم ${doc_number}` : (body.slice(0, 120) || 'تم نشر تبليغ جديد في البوابة'),
        url: '/',
        tag: `ann-${announcement.id}`,
        role: 'subscriber'
      }).catch(() => {});
    }

    // Dispatch strictly individual 1-to-1 emails sequentially with retry
    // (prevents Google Apps Script concurrency drops when notifying multiple members!)
    const emailSummary = sendEmail && createdNotifs.length > 0
      ? await dispatchEmailQueue(createdNotifs, ({ notif, recipient }) =>
          sendIndividualAnnouncementEmail({
            recipient,
            announcement,
            notificationId: notif.id
          })
        )
      : { sent: 0, simulated: 0, failed: 0, errors: [] };

    const emailNote = sendEmail && recipients.length > 0 && emailSummary.failed > 0
      ? ` (تم إرسال البريد إلى ${emailSummary.sent}، وتعذر إلى ${emailSummary.failed})`
      : '';

    res.status(201).json({
      message: `تم نشر التبليغ بنجاح وإرسال الإشعارات الفردية إلى (${recipients.length}) مشترك.${emailNote}`,
      announcement,
      recipient_count: recipients.length,
      email_summary: emailSummary
    });
  } catch (err) {
    next(err);
  }
});

// Admin-only Read & Download Receipts + Email Status per announcement
router.get('/announcements/:id/receipts', async (req, res, next) => {
  try {
    const store = getStore();
    const ann = await store.getAnnouncementById(req.params.id);
    if (!ann) return res.status(404).json({ error: 'التبليغ غير موجود.' });

    const [users, reads, notifs] = await Promise.all([
      store.listUsers(),
      store.listReadsForAnnouncement(ann.id),
      store.listNotificationsForAnnouncement(ann.id)
    ]);

    const recipients = resolveTargetedSubscribers(ann, users);
    const readMap = new Map(reads.map((r) => [r.user_id, r]));
    const notifMap = new Map(notifs.map((n) => [n.user_id, n]));

    const rows = recipients.map((u) => {
      const r = readMap.get(u.id);
      const n = notifMap.get(u.id);
      return {
        user_id: u.id,
        full_name: u.full_name,
        email: u.email,
        phone: u.phone || '',
        read_at: r ? r.read_at : null,
        downloaded_at: r ? r.downloaded_at : null,
        notification_id: n ? n.id : null,
        email_status: n ? n.email_status : 'none',
        email_error: n ? n.email_error : null
      };
    });

    res.json({
      announcement: {
        id: ann.id,
        title: ann.title,
        doc_number: ann.doc_number,
        created_at: ann.created_at,
        attachments_count: (ann.attachments || []).length
      },
      receipts: rows
    });
  } catch (err) {
    next(err);
  }
});

router.post('/notifications/:id/resend', async (req, res, next) => {
  try {
    const store = getStore();
    const notif = await store.getNotificationById(req.params.id);
    if (!notif) return res.status(404).json({ error: 'الإشعار غير موجود.' });

    const [recipient, announcement] = await Promise.all([
      store.getUserById(notif.user_id),
      store.getAnnouncementById(notif.announcement_id)
    ]);
    if (!recipient || !announcement) {
      return res.status(404).json({ error: 'تعذر العثور على المشترك أو التبليغ.' });
    }

    const result = await sendIndividualAnnouncementEmail({
      recipient,
      announcement,
      notificationId: notif.id
    });

    res.json({
      message: result.status === 'sent'
        ? 'تمت إعادة إرسال الإشعار البريدي بنجاح.'
        : result.status === 'simulated'
          ? 'تم تسجيل الإشعار (بريد SMTP غير مفعّل بعد).'
          : `فشل الإرسال: ${result.error}`,
      result
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/announcements/:id', async (req, res, next) => {
  try {
    const store = getStore();
    const ann = await store.getAnnouncementById(req.params.id);
    if (!ann) return res.status(404).json({ error: 'التبليغ غير موجود.' });

    for (const att of ann.attachments || []) {
      await deleteAttachmentFile(att);
    }
    await store.deleteAnnouncement(ann.id);
    res.json({ message: 'تم حذف التبليغ وجميع مرفقاته بنجاح.' });
  } catch (err) {
    next(err);
  }
});

// ===== Independent 1-to-1 Private Messaging Center (Admin <-> Each Member + Group Broadcast Chats) =====
router.get('/messages/threads', async (req, res, next) => {
  try {
    const store = getStore();
    const [users, groups, allMessages] = await Promise.all([
      store.listUsers(),
      store.listGroups(),
      store.listAllMessages()
    ]);

    const subscribers = users.filter((u) => u.role === 'subscriber' && u.status === 'approved');
    const bySub = new Map();
    for (const m of allMessages) {
      if (!bySub.has(m.subscriber_id)) bySub.set(m.subscriber_id, []);
      bySub.get(m.subscriber_id).push(m);
    }

    let total_unread = 0;
    const threads = subscribers.map((u) => {
      const msgs = bySub.get(u.id) || [];
      const last = msgs.length ? msgs[msgs.length - 1] : null;
      const unread = msgs.filter((m) => m.sender_role === 'subscriber' && !m.is_read_by_recipient).length;
      total_unread += unread;
      return {
        user_id: u.id,
        full_name: u.full_name,
        email: u.email,
        department: u.department || u.department_note || '',
        unread_count: unread,
        total_messages: msgs.length,
        last_message: last ? (last.body || (last.attachment ? `ملف مرفق: ${last.attachment.original_name}` : '')) : '',
        last_sender_role: last ? last.sender_role : null,
        last_message_at: last ? last.created_at : null
      };
    });

    threads.sort((a, b) => {
      if (b.unread_count !== a.unread_count) return b.unread_count - a.unread_count;
      if (a.last_message_at && b.last_message_at) {
        return String(b.last_message_at).localeCompare(String(a.last_message_at));
      }
      if (a.last_message_at) return -1;
      if (b.last_message_at) return 1;
      return String(a.full_name).localeCompare(String(b.full_name), 'ar');
    });

    // Build Group Broadcast Chat summaries (All Members + every Secret Group)
    function summarizeGroupChat(groupKey, name, memberList) {
      const memberIds = new Set(memberList.map((u) => u.id));
      const matchingBroadcasts = allMessages.filter(
        (m) => m.sender_role === 'admin' && m.broadcast_group_id &&
          m.broadcast_group_id.split(',').includes(groupKey)
      );
      const lastBroadcast = matchingBroadcasts.length ? matchingBroadcasts[matchingBroadcasts.length - 1] : null;
      const unreadReplies = allMessages.filter(
        (m) => m.sender_role === 'subscriber' && !m.is_read_by_recipient && memberIds.has(m.subscriber_id)
      ).length;
      return {
        group_key: groupKey,
        name,
        member_count: memberList.length,
        unread_replies: unreadReplies,
        last_message: lastBroadcast ? (lastBroadcast.body || (lastBroadcast.attachment ? `ملف مرفق: ${lastBroadcast.attachment.original_name}` : '')) : '',
        last_message_at: lastBroadcast ? lastBroadcast.created_at : null
      };
    }

    const group_threads = [
      summarizeGroupChat('all', 'جميع الأعضاء المعتمدين (الكروب العام)', subscribers),
      ...groups.map((g) => {
        const members = subscribers.filter((u) => Array.isArray(u.group_ids) && u.group_ids.includes(g.id));
        return summarizeGroupChat(g.id, g.name, members);
      })
    ];

    res.json({ threads, group_threads, total_unread });
  } catch (err) {
    next(err);
  }
});

router.get('/messages/groups/:groupKey', async (req, res, next) => {
  try {
    const groupKey = String(req.params.groupKey || 'all');
    const store = getStore();
    const [users, groups, allMessages] = await Promise.all([
      store.listUsers(),
      store.listGroups(),
      store.listAllMessages()
    ]);

    const subscribers = users.filter((u) => u.role === 'subscriber' && u.status === 'approved');
    let groupName = 'جميع الأعضاء المعتمدين (الكروب العام)';
    let members = subscribers;

    if (groupKey !== 'all') {
      const grp = groups.find((g) => g.id === groupKey);
      if (!grp) return res.status(404).json({ error: 'المجموعة غير موجودة.' });
      groupName = grp.name;
      members = subscribers.filter((u) => Array.isArray(u.group_ids) && u.group_ids.includes(grp.id));
    }

    const memberMap = new Map(members.map((u) => [u.id, u]));

    // Deduplicate admin broadcast messages sent to this group
    const broadcastMap = new Map();
    for (const m of allMessages) {
      if (
        m.sender_role === 'admin' &&
        m.broadcast_group_id &&
        m.broadcast_group_id.split(',').includes(groupKey)
      ) {
        const bid = m.broadcast_id || m.id;
        if (!broadcastMap.has(bid)) {
          broadcastMap.set(bid, {
            id: m.id,
            broadcast_id: bid,
            sender_role: 'admin',
            body: m.body,
            attachment: m.attachment || null,
            created_at: m.created_at,
            recipient_count: 1,
            read_count: m.is_read_by_recipient ? 1 : 0
          });
        } else {
          const entry = broadcastMap.get(bid);
          entry.recipient_count += 1;
          if (m.is_read_by_recipient) entry.read_count += 1;
        }
      }
    }

    // Include independent replies from members of this group (Admin-only view!)
    const memberReplies = allMessages
      .filter((m) => m.sender_role === 'subscriber' && memberMap.has(m.subscriber_id))
      .map((m) => {
        const u = memberMap.get(m.subscriber_id);
        return {
          id: m.id,
          sender_role: 'subscriber',
          subscriber_id: u.id,
          subscriber_name: u.full_name,
          subscriber_department: u.department || u.department_note || '',
          body: m.body,
          attachment: m.attachment || null,
          is_read_by_recipient: Boolean(m.is_read_by_recipient),
          created_at: m.created_at
        };
      });

    const timeline = [...broadcastMap.values(), ...memberReplies].sort((a, b) =>
      String(a.created_at || '').localeCompare(String(b.created_at || ''))
    );

    res.json({
      group: {
        group_key: groupKey,
        name: groupName,
        member_count: members.length
      },
      messages: timeline
    });
  } catch (err) {
    next(err);
  }
});

router.get('/messages/threads/:userId', async (req, res, next) => {
  try {
    const store = getStore();
    const target = await store.getUserById(req.params.userId);
    if (!target || target.role !== 'subscriber') {
      return res.status(404).json({ error: 'المشترك غير موجود.' });
    }
    await store.markMessagesRead(target.id, 'subscriber');
    const messages = await store.listMessagesForSubscriber(target.id);
    res.json({
      subscriber: sanitizeUserForAdmin(target),
      messages
    });
  } catch (err) {
    next(err);
  }
});

router.post('/messages/send', upload.single('attachment'), async (req, res, next) => {
  try {
    const body = String(req.body.body || '').trim();
    const target_type = ['all', 'groups', 'users'].includes(req.body.target_type)
      ? req.body.target_type
      : 'users';
    const target_group_ids = target_type === 'groups' ? parseIdList(req.body.target_group_ids) : [];
    const target_user_ids = target_type === 'users' ? parseIdList(req.body.target_user_ids) : [];
    const sendEmail = String(req.body.send_email ?? 'true') !== 'false';

    if (!body && !req.file) {
      return res.status(400).json({ error: 'يرجى كتابة نص الرسالة أو إرفاق ملف.' });
    }
    if (target_type === 'groups' && target_group_ids.length === 0) {
      return res.status(400).json({ error: 'يرجى اختيار كروب خاص واحد على الأقل.' });
    }
    if (target_type === 'users' && target_user_ids.length === 0) {
      return res.status(400).json({ error: 'يرجى اختيار مشترك واحد على الأقل.' });
    }

    const store = getStore();
    const allUsers = await store.listUsers();
    const recipients = resolveTargetedSubscribers(
      { target_type, target_group_ids, target_user_ids },
      allUsers
    );

    if (recipients.length === 0) {
      return res.status(400).json({ error: 'لا يوجد مشتركون معتمدون ضمن النطاق المحدد.' });
    }

    const isGroupBroadcast = target_type === 'all' || target_type === 'groups';
    const broadcast_id = isGroupBroadcast ? crypto.randomUUID() : null;
    const broadcast_group_id = target_type === 'all'
      ? 'all'
      : target_type === 'groups'
        ? target_group_ids.join(',')
        : null;

    // Save attachment blob ONCE for all recipients (avoids storage duplication across members)
    // while giving each recipient a strictly isolated attachment.id for zero-leak access control.
    const sharedSavedBlob = req.file ? await saveAttachmentFile(req.file) : null;

    const dispatchQueue = [];
    for (const recipient of recipients) {
      const attachment = sharedSavedBlob
        ? { ...sharedSavedBlob, id: crypto.randomUUID() }
        : null;

      const msg = await store.createMessage({
        subscriber_id: recipient.id,
        sender_role: 'admin',
        sender_id: req.user.id,
        body,
        attachment,
        broadcast_id,
        broadcast_group_id
      });

      const notif = await store.createNotification({
        user_id: recipient.id,
        announcement_id: null,
        title: 'رسالة خاصة جديدة من الإدارة',
        message: body ? body.slice(0, 120) : `ملف مرفق: ${attachment.original_name}`,
        email_status: sendEmail ? 'pending' : 'skipped',
        recipient_email: recipient.email,
        recipient_name: recipient.full_name
      });

      pushEventToUser(recipient.id, 'new_message', {
        id: msg.id,
        body: msg.body,
        has_attachment: Boolean(attachment),
        created_at: msg.created_at
      });

      await sendPushToUser(recipient.id, {
        title: 'رسالة خاصة جديدة من الإدارة',
        body: body ? body.slice(0, 120) : `ملف مرفق: ${attachment.original_name}`,
        url: '/',
        tag: `pm-${msg.id}`,
        role: 'subscriber'
      }).catch(() => {});

      dispatchQueue.push({ recipient, notif, msg });
    }

    const emailSummary = sendEmail && dispatchQueue.length > 0
      ? await dispatchEmailQueue(dispatchQueue, ({ recipient, notif }) =>
          sendPrivateMessageEmail({
            recipient,
            messageBody: body,
            hasAttachment: Boolean(req.file),
            notificationId: notif.id
          })
        )
      : { sent: 0, simulated: 0, failed: 0, errors: [] };

    const emailNote = sendEmail && recipients.length > 0 && emailSummary.sent > 0
      ? ` (وصل الإشعار البريدي إلى ${emailSummary.sent} من ${recipients.length})`
      : sendEmail && emailSummary.failed > 0
        ? ` (تعذر إرسال البريد إلى ${emailSummary.failed} مشترك — راجع سجل البريد)`
        : '';

    res.status(201).json({
      message: (recipients.length === 1
        ? 'تم إرسال الرسالة المستقلة إلى المشترك بنجاح.'
        : `تم إرسال الرسالة بشكل مستقل إلى (${recipients.length}) مشترك، وسيصل رد كل مشترك في محادثته الخاصة.`) + emailNote,
      recipient_count: recipients.length,
      email_summary: emailSummary
    });
  } catch (err) {
    next(err);
  }
});

// ===== Email Logs & Settings =====
router.get('/email-logs', async (req, res, next) => {
  try {
    const store = getStore();
    const logs = await store.listRecentEmailLogs(120);
    res.json({ logs });
  } catch (err) {
    next(err);
  }
});

router.get('/settings', async (req, res, next) => {
  try {
    const store = getStore();
    const settings = await store.getSettings();
    res.json({
      settings: {
        site_name: settings.site_name,
        site_subtitle: settings.site_subtitle,
        site_url: settings.site_url,
        allow_self_registration: Boolean(settings.allow_self_registration),
        smtp_enabled: Boolean(settings.smtp_enabled),
        smtp_from_name: settings.smtp_from_name || settings.site_name
      }
    });
  } catch (err) {
    next(err);
  }
});

router.put('/settings', async (req, res, next) => {
  try {
    const store = getStore();
    const current = await store.getSettings();

    const patch = {
      site_name: String(req.body.site_name || current.site_name).trim(),
      site_subtitle: String(req.body.site_subtitle || current.site_subtitle).trim(),
      allow_self_registration: Boolean(req.body.allow_self_registration),
      site_url: String(req.body.site_url || current.site_url).trim(),
      smtp_enabled: Boolean(req.body.smtp_enabled),
      smtp_from_name: String(req.body.smtp_from_name ?? current.smtp_from_name ?? '').trim()
    };

    const updated = await store.updateSettings(patch);
    res.json({
      message: 'تم حفظ الإعدادات بنجاح.',
      settings: {
        site_name: updated.site_name,
        site_subtitle: updated.site_subtitle,
        site_url: updated.site_url,
        allow_self_registration: Boolean(updated.allow_self_registration),
        smtp_enabled: Boolean(updated.smtp_enabled),
        smtp_from_name: updated.smtp_from_name || updated.site_name
      }
    });
  } catch (err) {
    next(err);
  }
});

router.post('/settings/test-email', async (req, res, next) => {
  try {
    const email = String(req.body.email || req.user.email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح للاختبار.' });
    }
    await sendTestEmail(email);
    res.json({ message: `تم إرسال رسالة الاختبار بنجاح إلى ${email}` });
  } catch (err) {
    res.status(400).json({ error: `تعذر إرسال رسالة الاختبار: ${err.message}` });
  }
});

module.exports = router;
