const express = require('express');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { getStore } = require('../db');
const { saveAttachmentFile } = require('../storage');
const { sendRegistrationReceivedEmail } = require('../mailer');
const { sendPushToUser } = require('../push');
const {
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
  sanitizeUserForSelf
} = require('../auth');

const router = express.Router();

const idUpload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    const ok = mime.startsWith('image/') || mime === 'application/pdf' || /\.(png|jpg|jpeg|webp|pdf)$/i.test(file.originalname || '');
    if (!ok) {
      return cb(new Error('يرجى رفع صورة (JPG/PNG) أو ملف PDF للهوية الوزارية أو البطاقة الموحدة فقط.'));
    }
    cb(null, true);
  }
});

const VALID_ID_TYPES = ['الهوية الوزارية', 'البطاقة الموحدة'];

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'محاولات كثيرة جداً، يرجى الانتظار قليلاً ثم المحاولة مجدداً.' }
});

router.get('/public/config', async (req, res, next) => {
  try {
    const store = getStore();
    const settings = await store.getSettings();
    const isServerless = Boolean(process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
    res.json({
      site_name: settings.site_name,
      site_subtitle: settings.site_subtitle,
      allow_self_registration: Boolean(settings.allow_self_registration),
      realtime_mode: isServerless ? 'poll' : 'sse',
      max_upload_mb: process.env.VERCEL ? 4 : isServerless ? 5 : 25
    });
  } catch (err) {
    next(err);
  }
});

router.post('/auth/register', authLimiter, idUpload.single('id_document'), async (req, res, next) => {
  try {
    const store = getStore();
    const settings = await store.getSettings();
    if (!settings.allow_self_registration) {
      return res.status(403).json({
        error: 'التسجيل الذاتي مغلق حالياً. يتم إضافة المشتركين عن طريق الأدمن فقط.'
      });
    }

    const full_name = String(req.body.full_name || '').trim().replace(/\s+/g, ' ');
    const department = String(req.body.department ?? req.body.department_note ?? '').trim();
    const id_type = String(req.body.id_type || '').trim();
    const id_number = String(req.body.id_number || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const password = String(req.body.password || '');

    const nameParts = full_name.split(' ').filter(Boolean);
    if (nameParts.length < 4) {
      return res.status(400).json({ error: 'يرجى إدخال الاسم الرباعي واللقب كاملاً (أربع مقاطع على الأقل).' });
    }
    if (department.length < 2) {
      return res.status(400).json({ error: 'يرجى إدخال اسم القسم.' });
    }
    if (!VALID_ID_TYPES.includes(id_type)) {
      return res.status(400).json({ error: 'يرجى اختيار نوع الهوية (الهوية الوزارية أو البطاقة الموحدة).' });
    }
    if (id_number.length < 3) {
      return res.status(400).json({ error: 'يرجى إدخال رقم الهوية الوزارية أو البطاقة الموحدة بشكل صحيح.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.' });
    }

    const existing = await store.getUserByEmail(email);
    if (existing) {
      return res.status(409).json({ error: 'هذا البريد الإلكتروني مسجّل مسبقاً.' });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'يرجى إرفاق صورة الهوية الوزارية أو البطاقة الموحدة لإتمام طلب الانضمام.' });
    }

    const id_document = await saveAttachmentFile(req.file);

    const password_hash = await bcrypt.hash(password, 10);
    const user = await store.createUser({
      full_name,
      email,
      phone,
      department,
      department_note: department,
      id_type,
      id_number,
      id_document,
      password_hash,
      role: 'subscriber',
      status: 'pending',
      group_ids: []
    });

    const session = await store.createSession(user.id);
    setSessionCookie(res, session.token);

    // Log & send confirmation email to newly registered subscriber
    const regNotif = await store.createNotification({
      user_id: user.id,
      announcement_id: null,
      title: 'تم استلام طلب انضمامك',
      message: 'طلبك قيد المراجعة لدى الإدارة وسيصلك إشعار فور التفعيل.',
      email_status: 'pending',
      recipient_email: user.email,
      recipient_name: user.full_name
    });
    await sendRegistrationReceivedEmail(user, regNotif.id).catch(() => {});

    // Notify Admin(s) via Mobile Web Push about new join request
    const allUsers = await store.listUsers();
    for (const adm of allUsers.filter((x) => x.role === 'admin')) {
      await sendPushToUser(adm.id, {
        title: 'طلب انضمام عضو جديد',
        body: `${user.full_name} — ${user.department || user.email}`,
        url: '/',
        tag: `join-${user.id}`,
        role: 'admin'
      }).catch(() => {});
    }

    res.status(201).json({
      message: 'تم إرسال طلب الانضمام بنجاح. حسابك الآن بانتظار مراجعة وموافقة الأدمن.',
      user: sanitizeUserForSelf(user)
    });
  } catch (err) {
    next(err);
  }
});

router.post('/auth/login', authLimiter, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!email || !password) {
      return res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور.' });
    }

    const store = getStore();
    const user = await store.getUserByEmail(email);
    if (!user) {
      return res.status(401).json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.' });
    }

    if (user.status === 'suspended') {
      return res.status(403).json({
        error: 'تم تعليق هذا الحساب من قبل الإدارة. يرجى التواصل مع الأدمن.'
      });
    }

    await store.updateUser(user.id, { last_login_at: new Date().toISOString() });
    const session = await store.createSession(user.id);
    setSessionCookie(res, session.token);

    res.json({
      user: sanitizeUserForSelf(user)
    });
  } catch (err) {
    next(err);
  }
});

router.post('/auth/logout', async (req, res, next) => {
  try {
    if (req.sessionToken) {
      const store = getStore();
      await store.deleteSession(req.sessionToken);
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.get('/auth/me', async (req, res) => {
  if (!req.user) {
    return res.json({ user: null });
  }
  return res.json({ user: sanitizeUserForSelf(req.user) });
});

router.post('/auth/change-password', requireAuth, async (req, res, next) => {
  try {
    const current_password = String(req.body.current_password || '');
    const new_password = String(req.body.new_password || '');
    const new_email = req.body.new_email !== undefined ? String(req.body.new_email).trim().toLowerCase() : null;

    const valid = await bcrypt.compare(current_password, req.user.password_hash);
    if (!valid) {
      return res.status(400).json({ error: 'كلمة المرور الحالية غير صحيحة.' });
    }

    const store = getStore();
    const patch = {};

    if (new_email && new_email !== req.user.email) {
      if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'تغيير البريد الإلكتروني متاح لمدير النظام فقط.' });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(new_email)) {
        return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح.' });
      }
      const existing = await store.getUserByEmail(new_email);
      if (existing && existing.id !== req.user.id) {
        return res.status(409).json({ error: 'هذا البريد الإلكتروني مستخدم لحساب آخر.' });
      }
      patch.email = new_email;
    }

    if (new_password) {
      if (new_password.length < 6) {
        return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.' });
      }
      patch.password_hash = await bcrypt.hash(new_password, 10);
    }

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني جديد أو كلمة مرور جديدة.' });
    }

    const updated = await store.updateUser(req.user.id, patch);

    res.json({
      message: 'تم تحديث بيانات الحساب بنجاح.',
      user: sanitizeUserForSelf(updated)
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
