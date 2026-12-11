const { getStore } = require('./db');

const COOKIE_NAME = 'portal_session';

function isCloudServerless() {
  return Boolean(process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

function setSessionCookie(res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(isCloudServerless() || process.env.NODE_ENV === 'production'),
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/'
  });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

async function attachUser(req, res, next) {
  try {
    const token = req.cookies ? req.cookies[COOKIE_NAME] : null;
    if (!token) {
      req.user = null;
      req.sessionToken = null;
      return next();
    }
    const store = getStore();
    const session = await store.getSession(token);
    if (!session) {
      clearSessionCookie(res);
      req.user = null;
      req.sessionToken = null;
      return next();
    }
    const user = await store.getUserById(session.user_id);
    if (!user) {
      await store.deleteSession(token);
      clearSessionCookie(res);
      req.user = null;
      req.sessionToken = null;
      return next();
    }
    req.user = user;
    req.sessionToken = token;
    return next();
  } catch (err) {
    return next(err);
  }
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
  }
  return next();
}

function requireApproved(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
  }
  if (req.user.role === 'admin') return next();
  if (req.user.status === 'pending') {
    return res.status(403).json({
      code: 'ACCOUNT_PENDING',
      error: 'حسابك قيد المراجعة بانتظار موافقة الأدمن.'
    });
  }
  if (req.user.status !== 'approved') {
    return res.status(403).json({
      code: 'ACCOUNT_SUSPENDED',
      error: 'تم تعليق حسابك. يرجى التواصل مع الإدارة.'
    });
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'صلاحية الوصول مقتصرة على مدير النظام فقط.' });
  }
  return next();
}

/**
 * Core strict privacy rule: determines whether a user is authorized to see an announcement.
 */
function canUserAccessAnnouncement(user, announcement) {
  if (!user || !announcement) return false;
  if (user.role === 'admin') return true;
  if (user.status !== 'approved') return false;

  if (announcement.target_type === 'all') return true;

  if (announcement.target_type === 'users') {
    return Array.isArray(announcement.target_user_ids) &&
      announcement.target_user_ids.includes(user.id);
  }

  if (announcement.target_type === 'groups') {
    const userGroups = Array.isArray(user.group_ids) ? user.group_ids : [];
    const targetGroups = Array.isArray(announcement.target_group_ids) ? announcement.target_group_ids : [];
    return targetGroups.some((gid) => userGroups.includes(gid));
  }

  return false;
}

/**
 * Returns ONLY safe fields to a subscriber.
 * NEVER exposes target_user_ids, target_group_ids, recipient counts, or other subscribers' info.
 */
function sanitizeAnnouncementForSubscriber(announcement, readRecord) {
  const safeAttachments = (announcement.attachments || []).map((att) => ({
    id: att.id,
    original_name: att.original_name,
    mime_type: att.mime_type,
    size_bytes: att.size_bytes
  }));

  return {
    id: announcement.id,
    title: announcement.title,
    body: announcement.body,
    category: announcement.category,
    doc_number: announcement.doc_number,
    doc_date: announcement.doc_date,
    issuer: announcement.issuer,
    priority: announcement.priority,
    scope_label: announcement.target_type === 'all' ? 'تبليغ عام' : 'تبليغ موجّه لك',
    attachments: safeAttachments,
    created_at: announcement.created_at,
    is_read: Boolean(readRecord && readRecord.read_at),
    read_at: readRecord ? readRecord.read_at : null,
    downloaded_at: readRecord ? readRecord.downloaded_at : null
  };
}

/**
 * Returns ONLY the user's own safe profile.
 * Secret groups are NOT revealed to subscribers.
 */
function sanitizeUserForSelf(user) {
  return {
    id: user.id,
    full_name: user.full_name,
    email: user.email || '',
    phone: user.phone || '',
    department: user.department || user.department_note || '',
    id_type: user.id_type || '',
    id_number: user.id_number || '',
    has_password: Boolean(user.password_hash),
    role: user.role,
    status: user.status,
    created_at: user.created_at
  };
}

/**
 * Returns full user details for Admin panel ONLY (still omits password_hash).
 */
function sanitizeUserForAdmin(user) {
  return {
    id: user.id,
    full_name: user.full_name,
    email: user.email,
    phone: user.phone || '',
    department: user.department || user.department_note || '',
    department_note: user.department || user.department_note || '',
    id_type: user.id_type || '',
    id_number: user.id_number || '',
    has_id_document: Boolean(user.id_document && user.id_document.id),
    id_document_name: user.id_document ? user.id_document.original_name : null,
    role: user.role,
    status: user.status,
    group_ids: Array.isArray(user.group_ids) ? user.group_ids : [],
    created_at: user.created_at,
    approved_at: user.approved_at || null,
    last_login_at: user.last_login_at || null
  };
}

module.exports = {
  COOKIE_NAME,
  setSessionCookie,
  clearSessionCookie,
  attachUser,
  requireAuth,
  requireApproved,
  requireAdmin,
  canUserAccessAnnouncement,
  sanitizeAnnouncementForSubscriber,
  sanitizeUserForSelf,
  sanitizeUserForAdmin
};
