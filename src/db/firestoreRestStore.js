const crypto = require('crypto');
const { DEFAULT_SETTINGS } = require('./firestoreStore');

function genId() {
  return crypto.randomUUID();
}

function normalizeIdNumber(val) {
  return String(val || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\s+/g, '')
    .trim();
}

function normalizeArabicName(val) {
  return String(val || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase();
}

function nowIso() {
  return new Date().toISOString();
}

// ===== Firestore REST Value Converters =====
function toFsValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFsValue) } };
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFsValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFsValue(fsVal) {
  if (!fsVal || typeof fsVal !== 'object') return null;
  if ('nullValue' in fsVal) return null;
  if ('booleanValue' in fsVal) return Boolean(fsVal.booleanValue);
  if ('integerValue' in fsVal) return Number(fsVal.integerValue);
  if ('doubleValue' in fsVal) return Number(fsVal.doubleValue);
  if ('stringValue' in fsVal) return fsVal.stringValue;
  if ('timestampValue' in fsVal) return fsVal.timestampValue;
  if ('arrayValue' in fsVal) {
    const vals = fsVal.arrayValue?.values || [];
    return vals.map(fromFsValue);
  }
  if ('mapValue' in fsVal) {
    const out = {};
    const fields = fsVal.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFsValue(v);
    }
    return out;
  }
  return null;
}

function toFsFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined) fields[k] = toFsValue(v);
  }
  return fields;
}

function fromFsDoc(doc) {
  if (!doc || !doc.fields) return null;
  const out = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    out[k] = fromFsValue(v);
  }
  return out;
}

/**
 * Key-free Cloud Firestore REST Store authenticated via a dedicated
 * Firebase Auth server account (Email + Password).
 * Works cleanly even when Google Cloud Organization Policies disable
 * service account JSON key creation!
 */
class FirestoreRestStore {
  constructor({ projectId, apiKey, serverEmail, serverPassword }) {
    this.projectId = projectId;
    this.apiKey = apiKey;
    this.serverEmail = serverEmail;
    this.serverPassword = serverPassword;
    this.mode = 'firebase';
    this.baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
    this._idToken = null;
    this._tokenExpiresAt = 0;
  }

  async _getToken() {
    if (this._idToken && Date.now() < this._tokenExpiresAt - 60000) {
      return this._idToken;
    }
    const signInRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: this.serverEmail,
          password: this.serverPassword,
          returnSecureToken: true
        })
      }
    );
    let data = await signInRes.json();

    // Auto-provision the dedicated backend service user on first boot if it doesn't exist yet
    if ((!signInRes.ok || !data.idToken) && data?.error?.message === 'INVALID_LOGIN_CREDENTIALS') {
      const signUpRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(this.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: this.serverEmail,
            password: this.serverPassword,
            returnSecureToken: true
          })
        }
      );
      const signUpData = await signUpRes.json();
      if (signUpRes.ok && signUpData.idToken) {
        data = signUpData;
      } else {
        const signUpErr = signUpData?.error?.message || 'AUTH_FAILED';
        if (signUpErr === 'EMAIL_EXISTS') {
          throw new Error(
            `الحساب (${this.serverEmail}) موجود في Firebase Authentication بكلمة مرور مختلفة عن الموجودة في Render. احذف هذا المستخدم فقط من Firebase Authentication ثم حدّث الصفحة، وسيُنشئه الموقع تلقائياً بكلمة المرور الصحيحة.`
          );
        }
        if (signUpErr === 'OPERATION_NOT_ALLOWED') {
          throw new Error(
            'يرجى تفعيل خيار Email/Password في Firebase Console ← Authentication ← Sign-in method ثم تحديث الصفحة.'
          );
        }
        throw new Error(
          `فشل مصادقة الخادم مع Firebase Auth (${signUpErr}) للبريد (${this.serverEmail}).`
        );
      }
    } else if (!signInRes.ok || !data.idToken) {
      const msg = data?.error?.message || 'AUTH_FAILED';
      throw new Error(`فشل مصادقة خادم البوابة مع Firebase Auth (${msg}) للبريد (${this.serverEmail}).`);
    }

    this._idToken = data.idToken;
    const expiresInSec = Number(data.expiresIn || 3600);
    this._tokenExpiresAt = Date.now() + expiresInSec * 1000;
    return this._idToken;
  }

  async _request(method, relPath, body) {
    const token = await this._getToken();
    const res = await fetch(`${this.baseUrl}${relPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    if (res.status === 404) return null;
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const errMsg = data?.error?.message || `HTTP ${res.status}`;
      throw new Error(`خطأ في Cloud Firestore: ${errMsg}`);
    }
    return data;
  }

  async getDoc(colName, docId) {
    const doc = await this._request(
      'GET',
      `/${encodeURIComponent(colName)}/${encodeURIComponent(String(docId))}`
    );
    return fromFsDoc(doc);
  }

  async setDoc(colName, docId, data) {
    await this._request(
      'PATCH',
      `/${encodeURIComponent(colName)}/${encodeURIComponent(String(docId))}`,
      { fields: toFsFields(data) }
    );
    return data;
  }

  async deleteDoc(colName, docId) {
    await this._request(
      'DELETE',
      `/${encodeURIComponent(colName)}/${encodeURIComponent(String(docId))}`
    );
  }

  async listCollection(colName) {
    const items = [];
    let pageToken = '';
    do {
      const qs = pageToken ? `?pageSize=300&pageToken=${encodeURIComponent(pageToken)}` : '?pageSize=300';
      const data = await this._request('GET', `/${encodeURIComponent(colName)}${qs}`);
      if (data && Array.isArray(data.documents)) {
        for (const doc of data.documents) {
          const parsed = fromFsDoc(doc);
          if (parsed) items.push(parsed);
        }
      }
      pageToken = data?.nextPageToken || '';
    } while (pageToken);
    return items;
  }

  // ===== Blob Storage Helpers (for official documents on free Spark plan) =====
  async saveBlobChunk(docId, payload) {
    return this.setDoc('attachment_blobs', docId, payload);
  }

  async getBlobChunk(docId) {
    return this.getDoc('attachment_blobs', docId);
  }

  async deleteBlobChunk(docId) {
    return this.deleteDoc('attachment_blobs', docId);
  }

  // ===== Settings =====
  async getSettings() {
    const doc = await this.getDoc('settings', 'portal_config');
    if (!doc) {
      await this.setDoc('settings', 'portal_config', DEFAULT_SETTINGS);
      return { ...DEFAULT_SETTINGS };
    }
    const merged = { ...DEFAULT_SETTINGS, ...doc };
    if (merged.site_name === 'بوابة التبليغات') {
      merged.site_name = 'بوابة التبليغات والكتب الرسمية';
    }
    if (merged.smtp_from_name === 'بوابة التبليغات') {
      merged.smtp_from_name = 'بوابة التبليغات والكتب الرسمية';
    }
    return merged;
  }

  async updateSettings(patch) {
    const current = await this.getSettings();
    const updated = { ...current, ...patch };
    await this.setDoc('settings', 'portal_config', updated);
    return updated;
  }

  // ===== Users =====
  async getUserById(id) {
    if (!id) return null;
    return this.getDoc('users', String(id));
  }

  async getUserByEmail(email) {
    const normalized = String(email || '').trim().toLowerCase();
    if (!normalized) return null;
    const users = await this.listCollection('users');
    return users.find((u) => u.email === normalized) || null;
  }

  async getUserByIdNumber(idNumber) {
    const normalized = normalizeIdNumber(idNumber);
    if (!normalized) return null;
    const users = await this.listCollection('users');
    return users.find((u) => normalizeIdNumber(u.id_number) === normalized) || null;
  }

  async findUsersByName(fullName) {
    const normalized = normalizeArabicName(fullName);
    if (!normalized) return [];
    const users = await this.listCollection('users');
    return users.filter((u) => normalizeArabicName(u.full_name) === normalized);
  }

  async listUsers() {
    const users = await this.listCollection('users');
    return users.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  }

  async createUser(data) {
    const id = genId();
    const dept = String(data.department ?? data.department_note ?? '').trim();
    const user = {
      id,
      full_name: String(data.full_name || '').trim(),
      email: String(data.email || '').trim().toLowerCase(),
      phone: String(data.phone || '').trim(),
      department: dept,
      department_note: dept,
      id_type: String(data.id_type || '').trim(),
      id_number: String(data.id_number || '').trim(),
      id_document: data.id_document || null,
      password_hash: data.password_hash,
      role: data.role || 'subscriber',
      status: data.status || 'pending',
      group_ids: Array.isArray(data.group_ids) ? [...new Set(data.group_ids)] : [],
      created_at: nowIso(),
      approved_at: data.status === 'approved' ? nowIso() : null,
      last_login_at: null
    };
    await this.setDoc('users', id, user);
    return user;
  }

  async updateUser(id, patch) {
    const existing = await this.getUserById(id);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    if (updated.email) updated.email = updated.email.trim().toLowerCase();
    if (Array.isArray(updated.group_ids)) {
      updated.group_ids = [...new Set(updated.group_ids)];
    }
    await this.setDoc('users', id, updated);
    return updated;
  }

  async deleteUser(id) {
    const uid = String(id);
    await this.deleteDoc('users', uid);
    const [sessions, notifs, reads, messages, pushSubs] = await Promise.all([
      this.listCollection('sessions'),
      this.listCollection('notifications'),
      this.listCollection('announcement_reads'),
      this.listCollection('messages'),
      this.listCollection('push_subscriptions')
    ]);
    await Promise.all([
      ...sessions.filter((s) => s.user_id === uid).map((s) => this.deleteDoc('sessions', s.token)),
      ...notifs.filter((n) => n.user_id === uid).map((n) => this.deleteDoc('notifications', n.id)),
      ...reads.filter((r) => r.user_id === uid).map((r) => this.deleteDoc('announcement_reads', `${r.announcement_id}_${r.user_id}`)),
      ...messages.filter((m) => m.subscriber_id === uid).map((m) => this.deleteDoc('messages', m.id)),
      ...pushSubs.filter((p) => p.user_id === uid).map((p) => this.deleteDoc('push_subscriptions', p.id))
    ]);
  }

  // ===== Sessions =====
  async createSession(userId, ttlHours = 24 * 7) {
    const token = crypto.randomBytes(32).toString('hex');
    const session = {
      token,
      user_id: String(userId),
      created_at: nowIso(),
      expires_at: new Date(Date.now() + ttlHours * 3600 * 1000).toISOString()
    };
    await this.setDoc('sessions', token, session);
    return session;
  }

  async getSession(token) {
    if (!token) return null;
    const s = await this.getDoc('sessions', String(token));
    if (!s) return null;
    if (new Date(s.expires_at).getTime() <= Date.now()) {
      await this.deleteDoc('sessions', String(token));
      return null;
    }
    return s;
  }

  async deleteSession(token) {
    if (!token) return;
    await this.deleteDoc('sessions', String(token));
  }

  async deleteUserSessions(userId) {
    const uid = String(userId);
    const sessions = await this.listCollection('sessions');
    await Promise.all(
      sessions.filter((s) => s.user_id === uid).map((s) => this.deleteDoc('sessions', s.token))
    );
  }

  // ===== Secret Groups =====
  async listGroups() {
    const groups = await this.listCollection('groups');
    return groups.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  }

  async getGroupById(id) {
    if (!id) return null;
    return this.getDoc('groups', String(id));
  }

  async createGroup({ name, description }) {
    const id = genId();
    const group = {
      id,
      name: String(name || '').trim(),
      description: String(description || '').trim(),
      created_at: nowIso()
    };
    await this.setDoc('groups', id, group);
    return group;
  }

  async updateGroup(id, patch) {
    const existing = await this.getGroupById(id);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    await this.setDoc('groups', id, updated);
    return updated;
  }

  async deleteGroup(id) {
    const gid = String(id);
    await this.deleteDoc('groups', gid);
    const users = await this.listUsers();
    await Promise.all(
      users
        .filter((u) => Array.isArray(u.group_ids) && u.group_ids.includes(gid))
        .map((u) => this.updateUser(u.id, { group_ids: u.group_ids.filter((x) => x !== gid) }))
    );
  }

  // ===== Announcements =====
  async listAnnouncements() {
    const list = await this.listCollection('announcements');
    return list.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  }

  async getAnnouncementById(id) {
    if (!id) return null;
    return this.getDoc('announcements', String(id));
  }

  async createAnnouncement(data) {
    const id = genId();
    const ts = nowIso();
    const ann = {
      id,
      title: String(data.title || '').trim(),
      body: String(data.body || '').trim(),
      category: String(data.category || 'تبليغ عام').trim(),
      doc_number: String(data.doc_number || '').trim(),
      doc_date: String(data.doc_date || '').trim(),
      issuer: String(data.issuer || '').trim(),
      priority: data.priority || 'normal',
      target_type: data.target_type || 'all',
      target_group_ids: Array.isArray(data.target_group_ids) ? [...new Set(data.target_group_ids)] : [],
      target_user_ids: Array.isArray(data.target_user_ids) ? [...new Set(data.target_user_ids)] : [],
      attachments: Array.isArray(data.attachments) ? data.attachments : [],
      created_by: data.created_by || null,
      created_at: ts,
      updated_at: ts
    };
    await this.setDoc('announcements', id, ann);
    return ann;
  }

  async deleteAnnouncement(id) {
    const aid = String(id);
    await this.deleteDoc('announcements', aid);
    const [reads, notifs] = await Promise.all([
      this.listCollection('announcement_reads'),
      this.listCollection('notifications')
    ]);
    await Promise.all([
      ...reads.filter((r) => r.announcement_id === aid).map((r) => this.deleteDoc('announcement_reads', `${r.announcement_id}_${r.user_id}`)),
      ...notifs.filter((n) => n.announcement_id === aid).map((n) => this.deleteDoc('notifications', n.id))
    ]);
  }

  async findAttachmentById(attachmentId) {
    const announcements = await this.listAnnouncements();
    for (const ann of announcements) {
      const att = (ann.attachments || []).find((a) => a.id === attachmentId);
      if (att) return { announcement: ann, attachment: att };
    }
    return null;
  }

  // ===== Read & Download Receipts =====
  async markAnnouncementRead(announcementId, userId) {
    const docId = `${announcementId}_${userId}`;
    const existing = (await this.getDoc('announcement_reads', docId)) || {};
    const record = {
      announcement_id: String(announcementId),
      user_id: String(userId),
      read_at: existing.read_at || nowIso(),
      downloaded_at: existing.downloaded_at || null
    };
    await this.setDoc('announcement_reads', docId, record);
    return record;
  }

  async markAnnouncementDownloaded(announcementId, userId) {
    const docId = `${announcementId}_${userId}`;
    const existing = (await this.getDoc('announcement_reads', docId)) || {};
    const ts = nowIso();
    const record = {
      announcement_id: String(announcementId),
      user_id: String(userId),
      read_at: existing.read_at || ts,
      downloaded_at: existing.downloaded_at || ts
    };
    await this.setDoc('announcement_reads', docId, record);
    return record;
  }

  async listReadsForAnnouncement(announcementId) {
    const all = await this.listCollection('announcement_reads');
    return all.filter((r) => r.announcement_id === String(announcementId));
  }

  async listReadsForUser(userId) {
    const all = await this.listCollection('announcement_reads');
    return all.filter((r) => r.user_id === String(userId));
  }

  async listAllReads() {
    return this.listCollection('announcement_reads');
  }

  // ===== Notifications & Email Dispatch Log =====
  async createNotification(data) {
    const id = genId();
    const notif = {
      id,
      user_id: String(data.user_id),
      announcement_id: data.announcement_id ? String(data.announcement_id) : null,
      title: String(data.title || ''),
      message: String(data.message || ''),
      is_read: false,
      email_status: data.email_status || 'pending',
      email_error: data.email_error || null,
      recipient_email: data.recipient_email || '',
      recipient_name: data.recipient_name || '',
      created_at: nowIso()
    };
    await this.setDoc('notifications', id, notif);
    return notif;
  }

  async updateNotification(id, patch) {
    const existing = await this.getDoc('notifications', String(id));
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    await this.setDoc('notifications', String(id), updated);
    return updated;
  }

  async getNotificationById(id) {
    return this.getDoc('notifications', String(id));
  }

  async listNotificationsForUser(userId, limit = 50) {
    const all = await this.listCollection('notifications');
    return all
      .filter((n) => n.user_id === String(userId))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, limit);
  }

  async listNotificationsForAnnouncement(announcementId) {
    const all = await this.listCollection('notifications');
    return all.filter((n) => n.announcement_id === String(announcementId));
  }

  async listRecentEmailLogs(limit = 100) {
    const all = await this.listCollection('notifications');
    return all
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, limit);
  }

  async markAllNotificationsRead(userId) {
    const uid = String(userId);
    const list = await this.listNotificationsForUser(uid, 200);
    await Promise.all(
      list.filter((n) => !n.is_read).map((n) => this.updateNotification(n.id, { is_read: true }))
    );
  }

  // ===== Independent 1-to-1 Private Messages =====
  async createMessage(data) {
    const id = genId();
    const msg = {
      id,
      subscriber_id: String(data.subscriber_id),
      sender_role: data.sender_role === 'admin' ? 'admin' : 'subscriber',
      sender_id: String(data.sender_id || ''),
      body: String(data.body || '').trim(),
      attachment: data.attachment || null,
      broadcast_id: data.broadcast_id ? String(data.broadcast_id) : null,
      broadcast_group_id: data.broadcast_group_id ? String(data.broadcast_group_id) : null,
      is_read_by_recipient: false,
      created_at: nowIso()
    };
    await this.setDoc('messages', id, msg);
    return msg;
  }

  async listAllMessages() {
    const all = await this.listCollection('messages');
    return all.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  }

  async listMessagesForSubscriber(subscriberId) {
    const sid = String(subscriberId);
    const all = await this.listCollection('messages');
    return all
      .filter((m) => m.subscriber_id === sid)
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  }

  async markMessagesRead(subscriberId, senderRoleToMark) {
    const msgs = await this.listMessagesForSubscriber(subscriberId);
    const toUpdate = msgs.filter((m) => m.sender_role === senderRoleToMark && !m.is_read_by_recipient);
    await Promise.all(
      toUpdate.map((m) => this.setDoc('messages', m.id, { ...m, is_read_by_recipient: true }))
    );
  }

  async findMessageAttachmentById(attachmentId) {
    const all = await this.listCollection('messages');
    for (const msg of all) {
      if (msg.attachment && msg.attachment.id === attachmentId) {
        return { message: msg, attachment: msg.attachment };
      }
    }
    return null;
  }

  // ===== Mobile / Browser Web Push Subscriptions =====
  async savePushSubscription(userId, subscription) {
    const endpoint = String(subscription?.endpoint || '').trim();
    if (!endpoint) throw new Error('Invalid push subscription endpoint');
    const id = crypto.createHash('sha256').update(`${userId}:${endpoint}`).digest('hex').slice(0, 40);
    const record = {
      id,
      user_id: String(userId),
      endpoint,
      keys: {
        p256dh: String(subscription.keys?.p256dh || ''),
        auth: String(subscription.keys?.auth || '')
      },
      created_at: nowIso()
    };
    await this.setDoc('push_subscriptions', id, record);
    return record;
  }

  async listPushSubscriptionsForUser(userId) {
    const uid = String(userId);
    const all = await this.listCollection('push_subscriptions');
    return all.filter((p) => p.user_id === uid);
  }

  async listAllPushSubscriptions() {
    return this.listCollection('push_subscriptions');
  }

  async deletePushSubscription(id) {
    await this.deleteDoc('push_subscriptions', String(id));
  }
}

module.exports = { FirestoreRestStore, toFsValue, fromFsValue };
