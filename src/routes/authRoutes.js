const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { getStore } = require('../db');
const { sendPushToUser } = require('../push');
const {
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
  sanitizeUserForSelf
} = require('../auth');

const router = express.Router();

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

function normalizeIdNumber(val) {
  return String(val || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\s+/g, '')
    .trim();
}

function normalizeArabicText(val) {
  return String(val || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase();
}

router.post('/auth/register', authLimiter, async (req, res, next) => {
  try {
    const store = getStore();
    const settings = await store.getSettings();
    if (!settings.allow_self_registration) {
      return res.status(403).json({
        error: 'التسجيل الذاتي مغلق حالياً. يتم إضافة المشتركين عن طريق الأدمن فقط.'
      });
    }

    const full_name = String(req.body.full_name || '').trim().replace(/\s+/g, ' ');
    const department = String(req.body.department ?? req.body.workplace ?? req.body.department_note ?? '').trim();
    const id_number = normalizeIdNumber(req.body.id_number);

    if (full_name.length < 3) {
      return res.status(400).json({ error: 'يرجى إدخال اسم الموظف بشكل صحيح.' });
    }
    if (department.length < 2) {
      return res.status(400).json({ error: 'يرجى إدخال مكان العمل.' });
    }

    if (id_number) {
      const existingById = await store.getUserByIdNumber(id_number);
      if (existingById) {
        return res.status(409).json({ error: 'رقم الهوية الوزارية مسجّل مسبقاً في البوابة.' });
      }
    } else {
      const sameNameUsers = await store.findUsersByName(full_name);
      const dupSameDept = sameNameUsers.find(
        (u) => u.role === 'subscriber' && normalizeArabicText(u.department || u.department_note) === normalizeArabicText(department)
      );
      if (dupSameDept) {
        return res.status(409).json({ error: 'يوجد طلب أو حساب مسجّل مسبقاً بنفس اسم الموظف ومكان العمل.' });
      }
    }

    const user = await store.createUser({
      full_name,
      email: '',
      phone: '',
      department,
      department_note: department,
      id_type: id_number ? 'الهوية الوزارية' : '',
      id_number,
      id_document: null,
      password_hash: '',
      role: 'subscriber',
      status: 'pending',
      group_ids: []
    });

    // Notify Admin(s) via Mobile Web Push about new join request
    const allUsers = await store.listUsers();
    for (const adm of allUsers.filter((x) => x.role === 'admin')) {
      await sendPushToUser(adm.id, {
        title: 'طلب انضمام موظف جديد',
        body: user.id_number
          ? `${user.full_name} — ${user.department} (هوية: ${user.id_number})`
          : `${user.full_name} — ${user.department}`,
        url: '/',
        tag: `join-${user.id}`,
        role: 'admin'
      }).catch(() => {});
    }

    res.status(201).json({
      pending: true,
      message: 'تم إرسال طلب الانضمام بنجاح. يمكنك الدخول فور موافقة الأدمن.',
      user: sanitizeUserForSelf(user)
    });
  } catch (err) {
    next(err);
  }
});

router.post('/auth/login', authLimiter, async (req, res, next) => {
  try {
    const store = getStore();
    const rawIdentifier = String(req.body.identifier ?? req.body.email ?? req.body.id_number ?? '').trim();
    const password = String(req.body.password || '');

    if (!rawIdentifier) {
      return res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني أو اسم الموظف أو رقم الهوية.' });
    }

    // Mode 1: Email + password login (Admin or email-based account)
    if (rawIdentifier.includes('@')) {
      const email = rawIdentifier.toLowerCase();
      if (!password) {
        return res.status(400).json({ error: 'يرجى إدخال كلمة المرور.' });
      }

      const user = await store.getUserByEmail(email);
      if (!user || !user.password_hash) {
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

      if (user.role === 'subscriber' && user.status === 'pending') {
        return res.status(403).json({
          code: 'ACCOUNT_PENDING',
          error: 'طلب انضمامك ما زال قيد المراجعة بانتظار موافقة الأدمن.'
        });
      }

      await store.updateUser(user.id, { last_login_at: new Date().toISOString() });
      const session = await store.createSession(user.id);
      setSessionCookie(res, session.token);

      return res.json({
        user: sanitizeUserForSelf(user)
      });
    }

    // Mode 2: Employee login using Ministerial ID or Full Name (after Admin approval)
    const normId = normalizeIdNumber(rawIdentifier);
    let user = normId ? await store.getUserByIdNumber(normId) : null;
    if (user && user.role !== 'subscriber') user = null;

    if (!user) {
      const matches = (await store.findUsersByName(rawIdentifier)).filter((u) => u.role === 'subscriber');
      if (matches.length === 1) {
        user = matches[0];
      } else if (matches.length > 1) {
        return res.status(409).json({
          error: 'يوجد أكثر من موظف بنفس الاسم. يرجى الدخول برقم الهوية الوزارية أو التواصل مع الأدمن.'
        });
      }
    }

    if (!user) {
      return res.status(401).json({ error: 'بيانات الدخول غير صحيحة أو غير مسجّلة في البوابة.' });
    }

    if (user.password_hash) {
      if (!password) {
        return res.status(400).json({ error: 'يرجى إدخال كلمة المرور.' });
      }
      const valid = await bcrypt.compare(password, user.password_hash);
      if (!valid) {
        return res.status(401).json({ error: 'كلمة المرور غير صحيحة.' });
      }
    }

    if (user.status === 'pending') {
      return res.status(403).json({
        code: 'ACCOUNT_PENDING',
        error: 'طلب انضمامك ما زال قيد المراجعة بانتظار موافقة الأدمن. سيتم السماح بالدخول فور الموافقة.'
      });
    }
    if (user.status === 'suspended') {
      return res.status(403).json({
        error: 'تم تعليق هذا الحساب من قبل الإدارة. يرجى التواصل مع الأدمن.'
      });
    }

    await store.updateUser(user.id, { last_login_at: new Date().toISOString() });
    const session = await store.createSession(user.id);
    setSessionCookie(res, session.token);

    return res.json({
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

    if (!req.user.password_hash) {
      return res.status(400).json({ error: 'هذا الحساب يدخل برقم الهوية الوزارية ولا يستخدم كلمة مرور.' });
    }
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
