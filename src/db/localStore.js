const fs = require('fs');
const path = require('path');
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

/**
 * Local Firestore-compatible JSON store used ONLY when serviceAccountKey.json
 * has not been placed yet, allowing immediate local testing & preview before
 * connecting to live Firebase Cloud Firestore.
 */
class LocalStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.mode = 'local_preview';
    this.projectId = null;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.data = this._load();
  }

  _load() {
    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        return {
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
          users: parsed.users || {},
          sessions: parsed.sessions || {},
          groups: parsed.groups || {},
          announcements: parsed.announcements || {},
          announcement_reads: parsed.announcement_reads || {},
          notifications: parsed.notifications || {},
          messages: parsed.messages || {},
          push_subscriptions: parsed.push_subscriptions || {}
        };
      } catch {
        // fall through to fresh store
      }
    }
    return {
      settings: { ...DEFAULT_SETTINGS },
      users: {},
      sessions: {},
      groups: {},
      announcements: {},
      announcement_reads: {},
      notifications: {},
      messages: {},
      push_subscriptions: {}
    };
  }

  _save() {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  async getSettings() {
    const merged = { ...DEFAULT_SETTINGS, ...this.data.settings };
    if (merged.site_name === 'بوابة التبليغات') {
      merged.site_name = 'بوابة التبليغات والكتب الرسمية';
    }
    if (merged.smtp_from_name === 'بوابة التبليغات') {
      merged.smtp_from_name = 'بوابة التبليغات والكتب الرسمية';
    }
    return merged;
  }

  async updateSettings(patch) {
    this.data.settings = { ...this.data.settings, ...patch };
    this._save();
    return { ...this.data.settings };
  }

  async getUserById(id) {
    return this.data.users[String(id)] ? { ...this.data.users[String(id)] } : null;
  }

  async getUserByEmail(email) {
    const normalized = String(email || '').trim().toLowerCase();
    if (!normalized) return null;
    const found = Object.values(this.data.users).find((u) => u.email === normalized);
    return found ? { ...found } : null;
  }

  async getUserByIdNumber(idNumber) {
    const normalized = normalizeIdNumber(idNumber);
    if (!normalized) return null;
    const found = Object.values(this.data.users).find((u) => normalizeIdNumber(u.id_number) === normalized);
    return found ? { ...found } : null;
  }

  async findUsersByName(fullName) {
    const normalized = normalizeArabicName(fullName);
    if (!normalized) return [];
    return Object.values(this.data.users)
      .filter((u) => normalizeArabicName(u.full_name) === normalized)
      .map((u) => ({ ...u }));
  }

  async listUsers() {
    return Object.values(this.data.users)
      .map((u) => ({ ...u }))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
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
    this.data.users[id] = user;
    this._save();
    return { ...user };
  }

  async updateUser(id, patch) {
    const uid = String(id);
    if (!this.data.users[uid]) return null;
    const updated = { ...this.data.users[uid], ...patch };
    if (updated.email) updated.email = updated.email.trim().toLowerCase();
    if (Array.isArray(updated.group_ids)) {
      updated.group_ids = [...new Set(updated.group_ids)];
    }
    this.data.users[uid] = updated;
    this._save();
    return { ...updated };
  }

  async deleteUser(id) {
    const uid = String(id);
    delete this.data.users[uid];
    for (const [k, s] of Object.entries(this.data.sessions)) {
      if (s.user_id === uid) delete this.data.sessions[k];
    }
    for (const [k, n] of Object.entries(this.data.notifications)) {
      if (n.user_id === uid) delete this.data.notifications[k];
    }
    for (const [k, r] of Object.entries(this.data.announcement_reads)) {
      if (r.user_id === uid) delete this.data.announcement_reads[k];
    }
    for (const [k, m] of Object.entries(this.data.messages || {})) {
      if (m.subscriber_id === uid) delete this.data.messages[k];
    }
    for (const [k, p] of Object.entries(this.data.push_subscriptions || {})) {
      if (p.user_id === uid) delete this.data.push_subscriptions[k];
    }
    this._save();
  }

  async createSession(userId, ttlHours = 24 * 7) {
    const token = crypto.randomBytes(32).toString('hex');
    const session = {
      token,
      user_id: String(userId),
      created_at: nowIso(),
      expires_at: new Date(Date.now() + ttlHours * 3600 * 1000).toISOString()
    };
    this.data.sessions[token] = session;
    this._save();
    return { ...session };
  }

  async getSession(token) {
    const s = this.data.sessions[String(token)];
    if (!s) return null;
    if (new Date(s.expires_at).getTime() <= Date.now()) {
      delete this.data.sessions[String(token)];
      this._save();
      return null;
    }
    return { ...s };
  }

  async deleteSession(token) {
    delete this.data.sessions[String(token)];
    this._save();
  }

  async deleteUserSessions(userId) {
    const uid = String(userId);
    for (const [k, s] of Object.entries(this.data.sessions)) {
      if (s.user_id === uid) delete this.data.sessions[k];
    }
    this._save();
  }

  async listGroups() {
    return Object.values(this.data.groups)
      .map((g) => ({ ...g }))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  }

  async getGroupById(id) {
    return this.data.groups[String(id)] ? { ...this.data.groups[String(id)] } : null;
  }

  async createGroup({ name, description }) {
    const id = genId();
    const group = {
      id,
      name: String(name || '').trim(),
      description: String(description || '').trim(),
      created_at: nowIso()
    };
    this.data.groups[id] = group;
    this._save();
    return { ...group };
  }

  async updateGroup(id, patch) {
    const gid = String(id);
    if (!this.data.groups[gid]) return null;
    this.data.groups[gid] = { ...this.data.groups[gid], ...patch };
    this._save();
    return { ...this.data.groups[gid] };
  }

  async deleteGroup(id) {
    const gid = String(id);
    delete this.data.groups[gid];
    for (const u of Object.values(this.data.users)) {
      if (Array.isArray(u.group_ids)) {
        u.group_ids = u.group_ids.filter((x) => x !== gid);
      }
    }
    this._save();
  }

  async listAnnouncements() {
    return Object.values(this.data.announcements)
      .map((a) => ({ ...a }))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  }

  async getAnnouncementById(id) {
    return this.data.announcements[String(id)] ? { ...this.data.announcements[String(id)] } : null;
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
    this.data.announcements[id] = ann;
    this._save();
    return { ...ann };
  }

  async deleteAnnouncement(id) {
    const aid = String(id);
    delete this.data.announcements[aid];
    for (const [k, r] of Object.entries(this.data.announcement_reads)) {
      if (r.announcement_id === aid) delete this.data.announcement_reads[k];
    }
    for (const [k, n] of Object.entries(this.data.notifications)) {
      if (n.announcement_id === aid) delete this.data.notifications[k];
    }
    this._save();
  }

  async findAttachmentById(attachmentId) {
    for (const ann of Object.values(this.data.announcements)) {
      const att = (ann.attachments || []).find((a) => a.id === attachmentId);
      if (att) return { announcement: { ...ann }, attachment: { ...att } };
    }
    return null;
  }

  async markAnnouncementRead(announcementId, userId) {
    const key = `${announcementId}_${userId}`;
    const existing = this.data.announcement_reads[key] || {};
    const record = {
      announcement_id: String(announcementId),
      user_id: String(userId),
      read_at: existing.read_at || nowIso(),
      downloaded_at: existing.downloaded_at || null
    };
    this.data.announcement_reads[key] = record;
    this._save();
    return { ...record };
  }

  async markAnnouncementDownloaded(announcementId, userId) {
    const key = `${announcementId}_${userId}`;
    const existing = this.data.announcement_reads[key] || {};
    const ts = nowIso();
    const record = {
      announcement_id: String(announcementId),
      user_id: String(userId),
      read_at: existing.read_at || ts,
      downloaded_at: existing.downloaded_at || ts
    };
    this.data.announcement_reads[key] = record;
    this._save();
    return { ...record };
  }

  async listReadsForAnnouncement(announcementId) {
    return Object.values(this.data.announcement_reads)
      .filter((r) => r.announcement_id === String(announcementId))
      .map((r) => ({ ...r }));
  }

  async listReadsForUser(userId) {
    return Object.values(this.data.announcement_reads)
      .filter((r) => r.user_id === String(userId))
      .map((r) => ({ ...r }));
  }

  async listAllReads() {
    return Object.values(this.data.announcement_reads).map((r) => ({ ...r }));
  }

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
    this.data.notifications[id] = notif;
    this._save();
    return { ...notif };
  }

  async updateNotification(id, patch) {
    const nid = String(id);
    if (!this.data.notifications[nid]) return null;
    this.data.notifications[nid] = { ...this.data.notifications[nid], ...patch };
    this._save();
    return { ...this.data.notifications[nid] };
  }

  async getNotificationById(id) {
    return this.data.notifications[String(id)] ? { ...this.data.notifications[String(id)] } : null;
  }

  async listNotificationsForUser(userId, limit = 50) {
    return Object.values(this.data.notifications)
      .filter((n) => n.user_id === String(userId))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, limit)
      .map((n) => ({ ...n }));
  }

  async listNotificationsForAnnouncement(announcementId) {
    return Object.values(this.data.notifications)
      .filter((n) => n.announcement_id === String(announcementId))
      .map((n) => ({ ...n }));
  }

  async listRecentEmailLogs(limit = 100) {
    return Object.values(this.data.notifications)
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, limit)
      .map((n) => ({ ...n }));
  }

  async markAllNotificationsRead(userId) {
    const uid = String(userId);
    for (const n of Object.values(this.data.notifications)) {
      if (n.user_id === uid) n.is_read = true;
    }
    this._save();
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
    if (!this.data.messages) this.data.messages = {};
    this.data.messages[id] = msg;
    this._save();
    return { ...msg };
  }

  async listAllMessages() {
    return Object.values(this.data.messages || {})
      .map((m) => ({ ...m }))
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  }

  async listMessagesForSubscriber(subscriberId) {
    const sid = String(subscriberId);
    return Object.values(this.data.messages || {})
      .filter((m) => m.subscriber_id === sid)
      .map((m) => ({ ...m }))
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  }

  async markMessagesRead(subscriberId, senderRoleToMark) {
    const sid = String(subscriberId);
    for (const m of Object.values(this.data.messages || {})) {
      if (m.subscriber_id === sid && m.sender_role === senderRoleToMark) {
        m.is_read_by_recipient = true;
      }
    }
    this._save();
  }

  async findMessageAttachmentById(attachmentId) {
    for (const msg of Object.values(this.data.messages || {})) {
      if (msg.attachment && msg.attachment.id === attachmentId) {
        return { message: { ...msg }, attachment: { ...msg.attachment } };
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
    if (!this.data.push_subscriptions) this.data.push_subscriptions = {};
    this.data.push_subscriptions[id] = record;
    this._save();
    return { ...record };
  }

  async listPushSubscriptionsForUser(userId) {
    const uid = String(userId);
    return Object.values(this.data.push_subscriptions || {})
      .filter((p) => p.user_id === uid)
      .map((p) => ({ ...p }));
  }

  async listAllPushSubscriptions() {
    return Object.values(this.data.push_subscriptions || {}).map((p) => ({ ...p }));
  }

  async deletePushSubscription(id) {
    if (this.data.push_subscriptions) {
      delete this.data.push_subscriptions[String(id)];
      this._save();
    }
  }
}

module.exports = { LocalStore };
