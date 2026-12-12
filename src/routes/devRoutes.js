const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { getStore, getFirebaseStatus } = require('../db');
const { sanitizeUserForAdmin } = require('../auth');
const { getAttachmentReadStream } = require('../storage');
const { resolveRuntimeMailConfig, sendTestEmail } = require('../mailer');

const router = express.Router();

const DEV_COOKIE_NAME = 'dev_portal_session';
const DEV_SESSION_UID = '__developer__';

function isCloudServerless() {
  return Boolean(process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

function setDevCookie(res, token) {
  res.cookie(DEV_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(isCloudServerless() || process.env.NODE_ENV === 'production'),
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/'
  });
}

function clearDevCookie(res) {
  res.clearCookie(DEV_COOKIE_NAME, { path: '/' });
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function resolveDevCredentials(settings) {
  const email = String(settings.dev_email || process.env.DEV_EMAIL || 'dev@tablegat.local')
    .trim()
    .toLowerCase();
  const passwordHash = settings.dev_password_hash || null;
  const fallbackPassword = String(process.env.DEV_PASSWORD || 'Dev@Tablegat2026');
  const usingDefaultPassword = !passwordHash && !process.env.DEV_PASSWORD;
  return { email, passwordHash, fallbackPassword, usingDefaultPassword };
}

async function verifyDevPassword(settings, inputPassword) {
  const creds = resolveDevCredentials(settings);
  if (creds.passwordHash) {
    return bcrypt.compare(String(inputPassword || ''), creds.passwordHash);
  }
  return safeEqual(String(inputPassword || ''), creds.fallbackPassword);
}

async function getDevSession(req, res) {
  const token = req.cookies ? req.cookies[DEV_COOKIE_NAME] : null;
  if (!token) return null;
  const store = getStore();
  const session = await store.getSession(token);
  if (!session || session.user_id !== DEV_SESSION_UID) {
    clearDevCookie(res);
    return null;
  }
  return { token, session };
}

async function requireDeveloper(req, res, next) {
  try {
    const devSession = await getDevSession(req, res);
    if (!devSession) {
      return res.status(401).json({
        code: 'DEV_UNAUTHORIZED',
        error: 'غير مصرح — يرجى تسجيل الدخول إلى لوحة المبرمج أولاً.'
      });
    }
    req.devSessionToken = devSession.token;
    return next();
  } catch (err) {
    return next(err);
  }
}

const devLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'محاولات دخول كثيرة جداً للوحة المبرمج. يرجى المحاولة بعد قليل.' }
});

function detectPushProvider(endpoint) {
  const e = String(endpoint || '').toLowerCase();
  if (e.includes('fcm.googleapis.com') || e.includes('android.googleapis.com')) return 'Google FCM (Android / Chrome)';
  if (e.includes('web.push.apple.com')) return 'Apple APNs (iPhone / Safari)';
  if (e.includes('push.services.mozilla.com')) return 'Mozilla Push (Firefox)';
  if (e.includes('notify.windows.com')) return 'Windows WNS (Edge)';
  return 'Web Push';
}

function generateLoginCode() {
  const num = crypto.randomInt(100000, 999999);
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const c1 = letters[crypto.randomInt(0, letters.length)];
  const c2 = letters[crypto.randomInt(0, letters.length)];
  return `HKM-${c1}${c2}${num}`;
}

// ===== Developer Auth Endpoints =====
router.get('/me', async (req, res, next) => {
  try {
    const devSession = await getDevSession(req, res);
    if (!devSession) {
      return res.json({ authenticated: false, developer: null });
    }
    const store = getStore();
    const settings = await store.getSettings();
    const creds = resolveDevCredentials(settings);
    res.json({
      authenticated: true,
      developer: {
        email: creds.email,
        using_default_password: creds.usingDefaultPassword
      }
    });
  } catch (err) {
    next(err);
  }
});

router.post('/login', devLoginLimiter, async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!email || !password) {
      return res.status(400).json({ error: 'يرجى إدخال بريد المبرمج ورمز الدخول.' });
    }

    const store = getStore();
    const settings = await store.getSettings();
    const creds = resolveDevCredentials(settings);

    if (email !== creds.email) {
      return res.status(401).json({ error: 'بيانات دخول المبرمج غير صحيحة.' });
    }

    const valid = await verifyDevPassword(settings, password);
    if (!valid) {
      return res.status(401).json({ error: 'بيانات دخول المبرمج غير صحيحة.' });
    }

    const session = await store.createSession(DEV_SESSION_UID, 24 * 7);
    setDevCookie(res, session.token);

    res.json({
      authenticated: true,
      developer: {
        email: creds.email,
        using_default_password: creds.usingDefaultPassword
      }
    });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', async (req, res, next) => {
  try {
    const token = req.cookies ? req.cookies[DEV_COOKIE_NAME] : null;
    if (token) {
      const store = getStore();
      await store.deleteSession(token).catch(() => {});
    }
    clearDevCookie(res);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ===== Change Developer Credentials =====
router.post('/account', requireDeveloper, async (req, res, next) => {
  try {
    const currentPassword = String(req.body.current_password || '').trim();
    const newEmail = req.body.new_email !== undefined
      ? String(req.body.new_email).trim().toLowerCase()
      : '';
    const newPassword = String(req.body.new_password || '').trim();

    const store = getStore();
    const settings = await store.getSettings();
    const currentCreds = resolveDevCredentials(settings);

    // If current_password is supplied, verify it (return 400, NOT 401, so the session is not dropped)
    if (currentPassword) {
      const valid =
        (await verifyDevPassword(settings, currentPassword)) ||
        (await verifyDevPassword(settings, String(req.body.current_password || '')));
      if (!valid) {
        return res.status(400).json({ error: 'رمز الدخول الحالي غير صحيح. يمكنك تركه فارغاً ما دمت مسجلاً للدخول.' });
      }
    }

    const patch = {};
    if (newEmail && newEmail !== currentCreds.email) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
        return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح (مثال: name@domain.com).' });
      }
      patch.dev_email = newEmail;
    } else if (newEmail && !settings.dev_email) {
      // Persist current email explicitly if requested alongside password or initial save
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
        return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح (مثال: name@domain.com).' });
      }
      patch.dev_email = newEmail;
    }

    if (newPassword) {
      if (newPassword.length < 6) {
        return res.status(400).json({ error: 'رمز الدخول الجديد يجب أن لا يقل عن 6 أحرف.' });
      }
      patch.dev_password_hash = await bcrypt.hash(newPassword, 10);
    }

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني جديد أو رمز دخول جديد للحفظ.' });
    }

    await store.updateSettings(patch);
    const verifiedSettings = await store.getSettings();
    const creds = resolveDevCredentials(verifiedSettings);

    res.json({
      ok: true,
      message: 'تم حفظ البريد الإلكتروني ورمز الدخول الجديد للمبرمج بنجاح.',
      developer: {
        email: creds.email,
        using_default_password: creds.usingDefaultPassword
      }
    });
  } catch (err) {
    next(err);
  }
});

// ===== Full Developer Dashboard Snapshot =====
router.get('/dashboard', requireDeveloper, async (req, res, next) => {
  try {
    const store = getStore();
    const [settings, users, groups, announcements, reads, messages, emailLogs, pushSubs] = await Promise.all([
      store.getSettings(),
      store.listUsers(),
      store.listGroups(),
      store.listAnnouncements(),
      store.listAllReads(),
      store.listAllMessages(),
      store.listRecentEmailLogs(100),
      typeof store.listAllPushSubscriptions === 'function' ? store.listAllPushSubscriptions() : Promise.resolve([])
    ]);

    const fb = getFirebaseStatus();
    const mailCfg = resolveRuntimeMailConfig(settings);
    const groupNameMap = new Map(groups.map((g) => [g.id, g.name]));
    const userMap = new Map(users.map((u) => [u.id, u]));

    const pushCountByUser = new Map();
    for (const p of pushSubs) {
      pushCountByUser.set(p.user_id, (pushCountByUser.get(p.user_id) || 0) + 1);
    }

    const admins = users.filter((u) => u.role === 'admin');
    const subscribers = users.filter((u) => u.role === 'subscriber');

    const enrichedUsers = [
      ...admins,
      ...subscribers
    ].map((u) => ({
      ...sanitizeUserForAdmin(u),
      group_names: (u.group_ids || []).map((gid) => groupNameMap.get(gid)).filter(Boolean),
      push_device_count: pushCountByUser.get(u.id) || 0,
      last_code_reset_at: u.last_code_reset_at || null
    }));

    const enrichedGroups = groups.map((g) => {
      const members = subscribers.filter((u) => (u.group_ids || []).includes(g.id));
      return {
        id: g.id,
        name: g.name,
        description: g.description || '',
        member_count: members.length,
        members: members.map((m) => ({ id: m.id, full_name: m.full_name, email: m.email, status: m.status })),
        created_at: g.created_at
      };
    });

    const enrichedAnnouncements = announcements.map((ann) => {
      const annReads = reads.filter((r) => r.announcement_id === ann.id);
      return {
        id: ann.id,
        title: ann.title,
        category: ann.category,
        doc_number: ann.doc_number || '',
        priority: ann.priority,
        target_type: ann.target_type,
        attachment_count: (ann.attachments || []).length,
        read_count: annReads.filter((r) => r.read_at).length,
        download_count: annReads.filter((r) => r.downloaded_at).length,
        created_at: ann.created_at
      };
    });

    const pushDevices = pushSubs
      .map((p) => {
        const owner = userMap.get(p.user_id);
        return {
          id: p.id,
          user_id: p.user_id,
          user_name: owner ? owner.full_name : 'حساب محذوف',
          user_email: owner ? owner.email : '—',
          user_role: owner ? owner.role : 'unknown',
          provider: detectPushProvider(p.endpoint),
          created_at: p.created_at
        };
      })
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

    // Compute accurate deduplicated Firestore storage usage (Spark Free Plan = 1024 MB)
    const seenBlobs = new Set();
    let annFilesBytes = 0;
    let annFilesCount = 0;
    for (const ann of announcements) {
      for (const att of ann.attachments || []) {
        const key = att.stored_name || att.id;
        if (!key || seenBlobs.has(key)) continue;
        seenBlobs.add(key);
        annFilesBytes += Number(att.size_bytes || 0);
        annFilesCount += 1;
      }
    }

    let msgFilesBytes = 0;
    let msgFilesCount = 0;
    for (const m of messages) {
      if (!m.attachment) continue;
      const key = m.attachment.stored_name || m.attachment.id;
      if (!key || seenBlobs.has(key)) continue;
      seenBlobs.add(key);
      msgFilesBytes += Number(m.attachment.size_bytes || 0);
      msgFilesCount += 1;
    }

    let idDocsBytes = 0;
    let idDocsCount = 0;
    for (const u of users) {
      if (!u.id_document) continue;
      const key = u.id_document.stored_name || u.id_document.id;
      if (!key || seenBlobs.has(key)) continue;
      seenBlobs.add(key);
      idDocsBytes += Number(u.id_document.size_bytes || 0);
      idDocsCount += 1;
    }

    const rawBlobsBytes = annFilesBytes + msgFilesBytes + idDocsBytes;
    const estimatedMetadataBytes = Buffer.byteLength(
      JSON.stringify({ users, groups, announcements, reads, messages, emailLogs, pushSubs }),
      'utf8'
    );
    // Base64 storage in Firestore adds ~34% overhead on top of raw binary size
    const estimatedFirestoreBytes = Math.round(rawBlobsBytes * 1.34) + estimatedMetadataBytes;
    const quotaBytes = 1024 * 1024 * 1024; // 1 GB Spark Free Plan
    const usedPercent = Math.min(100, Number(((estimatedFirestoreBytes / quotaBytes) * 100).toFixed(2)));

    const creds = resolveDevCredentials(settings);

    res.json({
      developer: {
        email: creds.email,
        using_default_password: creds.usingDefaultPassword
      },
      storage: {
        quota_bytes: quotaBytes,
        estimated_used_bytes: estimatedFirestoreBytes,
        used_percent: usedPercent,
        raw_blobs_bytes: rawBlobsBytes,
        metadata_bytes: estimatedMetadataBytes,
        announcement_files: { count: annFilesCount, bytes: annFilesBytes },
        message_files: { count: msgFilesCount, bytes: msgFilesBytes },
        id_documents: { count: idDocsCount, bytes: idDocsBytes }
      },
      system: {
        site_name: settings.site_name,
        site_url: settings.site_url,
        allow_self_registration: Boolean(settings.allow_self_registration),
        node_version: process.version,
        uptime_seconds: Math.floor(process.uptime()),
        db_mode: fb.mode,
        firebase_project_id: fb.projectId || null,
        storage_mode: fb.storageMode,
        db_message: fb.message,
        email_provider: mailCfg.provider,
        email_enabled: mailCfg.enabled,
        email_has_creds: mailCfg.hasProviderCreds,
        email_from: mailCfg.fromEmail || null,
        vapid_configured: Boolean(process.env.VAPID_PUBLIC_KEY || settings.vapid_public_key),
        total_push_devices: pushSubs.length
      },
      stats: {
        total_admins: admins.length,
        total_subscribers: subscribers.length,
        approved_subscribers: subscribers.filter((u) => u.status === 'approved').length,
        pending_subscribers: subscribers.filter((u) => u.status === 'pending').length,
        disabled_subscribers: subscribers.filter((u) => u.status === 'disabled').length,
        total_groups: groups.length,
        total_announcements: announcements.length,
        total_messages: messages.length,
        total_push_devices: pushSubs.length
      },
      users: enrichedUsers,
      groups: enrichedGroups,
      announcements: enrichedAnnouncements,
      email_logs: emailLogs,
      push_devices: pushDevices
    });
  } catch (err) {
    next(err);
  }
});

// ===== Reset / Generate Login Code for ANY User (Admin or Subscriber) =====
router.post('/users/:id/reset-code', requireDeveloper, async (req, res, next) => {
  try {
    const store = getStore();
    const user = await store.getUserById(req.params.id);
    if (!user) {
      return res.status(404).json({ error: 'الحساب غير موجود.' });
    }

    const autoGenerate = Boolean(req.body.auto_generate);
    const loginCode = autoGenerate
      ? generateLoginCode()
      : String(req.body.new_password || '').trim();

    if (loginCode.length < 6) {
      return res.status(400).json({ error: 'رمز الدخول يجب أن لا يقل عن 6 أحرف أو أرقام.' });
    }

    const password_hash = await bcrypt.hash(loginCode, 10);
    const nowIso = new Date().toISOString();
    await store.updateUser(user.id, {
      password_hash,
      last_code_reset_at: nowIso
    });

    if (req.body.logout_user !== false) {
      await store.deleteUserSessions(user.id).catch(() => {});
    }

    res.json({
      ok: true,
      user_id: user.id,
      full_name: user.full_name,
      email: user.email,
      role: user.role,
      login_code: loginCode,
      reset_at: nowIso,
      message: `تم تعيين رمز دخول جديد للحساب (${user.full_name}) بنجاح.`
    });
  } catch (err) {
    next(err);
  }
});

// ===== Update ANY Account (including Admin email recovery or Subscriber status) =====
router.patch('/users/:id', requireDeveloper, async (req, res, next) => {
  try {
    const store = getStore();
    const user = await store.getUserById(req.params.id);
    if (!user) {
      return res.status(404).json({ error: 'الحساب غير موجود.' });
    }

    const patch = {};
    if (req.body.full_name !== undefined) {
      const name = String(req.body.full_name).trim();
      if (name.length < 2) return res.status(400).json({ error: 'الاسم قصير جداً.' });
      patch.full_name = name;
    }
    if (req.body.email !== undefined) {
      const nextEmail = String(req.body.email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
        return res.status(400).json({ error: 'صيغة البريد الإلكتروني غير صحيحة.' });
      }
      if (nextEmail !== user.email) {
        const dup = await store.getUserByEmail(nextEmail);
        if (dup && dup.id !== user.id) {
          return res.status(409).json({ error: 'هذا البريد الإلكتروني مستخدم لحساب آخر.' });
        }
        patch.email = nextEmail;
      }
    }
    if (req.body.department !== undefined) {
      const dept = String(req.body.department).trim();
      patch.department = dept;
      patch.department_note = dept;
    }
    if (req.body.phone !== undefined) {
      patch.phone = String(req.body.phone).trim();
    }
    if (req.body.status !== undefined && user.role !== 'admin') {
      if (!['approved', 'pending', 'disabled'].includes(req.body.status)) {
        return res.status(400).json({ error: 'حالة الحساب غير صالحة.' });
      }
      patch.status = req.body.status;
      if (req.body.status === 'approved' && !user.approved_at) {
        patch.approved_at = new Date().toISOString();
      }
      if (req.body.status === 'disabled') {
        await store.deleteUserSessions(user.id).catch(() => {});
      }
    }

    const updated = await store.updateUser(user.id, patch);
    res.json({
      ok: true,
      user: sanitizeUserForAdmin(updated),
      message: 'تم تحديث بيانات الحساب بنجاح.'
    });
  } catch (err) {
    next(err);
  }
});

// ===== Delete Subscriber Account =====
router.delete('/users/:id', requireDeveloper, async (req, res, next) => {
  try {
    const store = getStore();
    const user = await store.getUserById(req.params.id);
    if (!user) return res.status(404).json({ error: 'الحساب غير موجود.' });
    if (user.role === 'admin') {
      return res.status(400).json({ error: 'لا يمكن حذف حساب مدير النظام الرئيسي من هنا.' });
    }
    await store.deleteUser(user.id);
    res.json({ ok: true, message: 'تم حذف حساب المشترك بنجاح.' });
  } catch (err) {
    next(err);
  }
});

// ===== View Subscriber ID Document =====
router.get('/users/:id/id-document', requireDeveloper, async (req, res, next) => {
  try {
    const store = getStore();
    const user = await store.getUserById(req.params.id);
    if (!user || !user.id_document) {
      return res.status(404).json({ error: 'لا توجد وثيقة هوية مرفقة لهذا الحساب.' });
    }
    const stream = await getAttachmentReadStream(user.id_document);
    if (!stream) {
      return res.status(404).json({ error: 'ملف الهوية غير متوفر حالياً.' });
    }
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    const encoded = encodeURIComponent(user.id_document.original_name || 'id-document');
    res.setHeader('Content-Type', user.id_document.mime_type || 'application/octet-stream');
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

// ===== Test Email Relay from Developer Panel =====
router.post('/test-email', requireDeveloper, async (req, res, next) => {
  try {
    const to = String(req.body.email || '').trim().toLowerCase();
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح للاختبار.' });
    }
    await sendTestEmail(to);
    res.json({ ok: true, message: `تم إرسال رسالة الاختبار إلى ${to} بنجاح.` });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
