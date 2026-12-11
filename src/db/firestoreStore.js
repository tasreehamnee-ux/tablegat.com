const crypto = require('crypto');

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

const DEFAULT_SETTINGS = {
  site_name: 'بوابة التبليغات والكتب الرسمية',
  site_subtitle: '',
  allow_self_registration: true,
  site_url: process.env.SITE_URL || `http://localhost:${process.env.PORT || 3000}`,
  smtp_enabled: String(process.env.SMTP_ENABLED || 'false').toLowerCase() === 'true',
  email_provider: process.env.EMAIL_PROVIDER || 'brevo',
  brevo_api_key: process.env.BREVO_API_KEY || '',
  resend_api_key: process.env.RESEND_API_KEY || '',
  smtp_host: process.env.SMTP_HOST || 'smtp.gmail.com',
  smtp_port: Number(process.env.SMTP_PORT || 587),
  smtp_secure: String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true',
  smtp_user: process.env.SMTP_USER || '',
  smtp_pass: process.env.SMTP_PASS || '',
  smtp_from_name: process.env.SMTP_FROM_NAME || 'بوابة التبليغات والكتب الرسمية',
  smtp_from_email: process.env.SMTP_FROM_EMAIL || ''
};

class FirestoreStore {
  constructor(firestore, projectId) {
    this.db = firestore;
    this.mode = 'firebase';
    this.projectId = projectId;
  }

  col(name) {
    return this.db.collection(name);
  }

  // ===== Settings =====
  async getSettings() {
    const snap = await this.col('settings').doc('portal_config').get();
    if (!snap.exists) {
      await this.col('settings').doc('portal_config').set(DEFAULT_SETTINGS);
      return { ...DEFAULT_SETTINGS };
    }
    const merged = { ...DEFAULT_SETTINGS, ...snap.data() };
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
    await this.col('settings').doc('portal_config').set(updated, { merge: true });
    return updated;
  }

  // ===== Users =====
  async getUserById(id) {
    if (!id) return null;
    const snap = await this.col('users').doc(String(id)).get();
    return snap.exists ? snap.data() : null;
  }

  async getUserByEmail(email) {
    const normalized = String(email || '').trim().toLowerCase();
    if (!normalized) return null;
    const qs = await this.col('users').where('email', '==', normalized).limit(1).get();
    if (qs.empty) return null;
    return qs.docs[0].data();
  }

  async getUserByIdNumber(idNumber) {
    const normalized = normalizeIdNumber(idNumber);
    if (!normalized) return null;
    const users = await this.listUsers();
    return users.find((u) => normalizeIdNumber(u.id_number) === normalized) || null;
  }

  async findUsersByName(fullName) {
    const normalized = normalizeArabicName(fullName);
    if (!normalized) return [];
    const users = await this.listUsers();
    return users.filter((u) => normalizeArabicName(u.full_name) === normalized);
  }

  async listUsers() {
    const qs = await this.col('users').get();
    return qs.docs
      .map((d) => d.data())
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
    await this.col('users').doc(id).set(user);
    return user;
  }

  async updateUser(id, patch) {
    const ref = this.col('users').doc(String(id));
    const snap = await ref.get();
    if (!snap.exists) return null;
    const updated = { ...snap.data(), ...patch };
    if (updated.email) updated.email = updated.email.trim().toLowerCase();
    if (Array.isArray(updated.group_ids)) {
      updated.group_ids = [...new Set(updated.group_ids)];
    }
    await ref.set(updated);
    return updated;
  }

  async deleteUser(id) {
    const uid = String(id);
    await this.col('users').doc(uid).delete();
    // Clean up sessions, notifications, reads for this user
    const [sessionsQs, notifsQs, readsQs] = await Promise.all([
      this.col('sessions').where('user_id', '==', uid).get(),
      this.col('notifications').where('user_id', '==', uid).get(),
      this.col('announcement_reads').where('user_id', '==', uid).get()
    ]);
    const batch = this.db.batch();
    sessionsQs.docs.forEach((d) => batch.delete(d.ref));
    notifsQs.docs.forEach((d) => batch.delete(d.ref));
    readsQs.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }

  // ===== Sessions =====
  async createSession(userId, ttlHours = 24 * 7) {
    const token = crypto.randomBytes(32).toString('hex');
    const created = nowIso();
    const expires = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();
    const session = { token, user_id: String(userId), created_at: created, expires_at: expires };
    await this.col('sessions').doc(token).set(session);
    return session;
  }

  async getSession(token) {
    if (!token) return null;
    const snap = await this.col('sessions').doc(String(token)).get();
    if (!snap.exists) return null;
    const s = snap.data();
    if (new Date(s.expires_at).getTime() <= Date.now()) {
      await this.col('sessions').doc(String(token)).delete();
      return null;
    }
    return s;
  }

  async deleteSession(token) {
    if (!token) return;
    await this.col('sessions').doc(String(token)).delete();
  }

  async deleteUserSessions(userId) {
    const qs = await this.col('sessions').where('user_id', '==', String(userId)).get();
    if (qs.empty) return;
    const batch = this.db.batch();
    qs.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }

  // ===== Secret Groups =====
  async listGroups() {
    const qs = await this.col('groups').get();
    return qs.docs
      .map((d) => d.data())
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  }

  async getGroupById(id) {
    if (!id) return null;
    const snap = await this.col('groups').doc(String(id)).get();
    return snap.exists ? snap.data() : null;
  }

  async createGroup({ name, description }) {
    const id = genId();
    const group = {
      id,
      name: String(name || '').trim(),
      description: String(description || '').trim(),
      created_at: nowIso()
    };
    await this.col('groups').doc(id).set(group);
    return group;
  }

  async updateGroup(id, patch) {
    const ref = this.col('groups').doc(String(id));
    const snap = await ref.get();
    if (!snap.exists) return null;
    const updated = { ...snap.data(), ...patch };
    await ref.set(updated);
    return updated;
  }

  async deleteGroup(id) {
    const gid = String(id);
    await this.col('groups').doc(gid).delete();
    // Remove group from any users who belong to it
    const usersQs = await this.col('users').where('group_ids', 'array-contains', gid).get();
    if (!usersQs.empty) {
      const batch = this.db.batch();
      usersQs.docs.forEach((d) => {
        const u = d.data();
        batch.update(d.ref, {
          group_ids: (u.group_ids || []).filter((x) => x !== gid)
        });
      });
      await batch.commit();
    }
  }

  // ===== Announcements =====
  async listAnnouncements() {
    const qs = await this.col('announcements').get();
    return qs.docs
      .map((d) => d.data())
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  }

  async getAnnouncementById(id) {
    if (!id) return null;
    const snap = await this.col('announcements').doc(String(id)).get();
    return snap.exists ? snap.data() : null;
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
    await this.col('announcements').doc(id).set(ann);
    return ann;
  }

  async deleteAnnouncement(id) {
    const aid = String(id);
    await this.col('announcements').doc(aid).delete();
    const [readsQs, notifsQs] = await Promise.all([
      this.col('announcement_reads').where('announcement_id', '==', aid).get(),
      this.col('notifications').where('announcement_id', '==', aid).get()
    ]);
    const batch = this.db.batch();
    readsQs.docs.forEach((d) => batch.delete(d.ref));
    notifsQs.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }

  async findAttachmentById(attachmentId) {
    const announcements = await this.listAnnouncements();
    for (const ann of announcements) {
      const att = (ann.attachments || []).find((a) => a.id === attachmentId);
      if (att) return { announcement: ann, attachment: att };
    }
    return null;
  }

  // ===== Read & Download Receipts (Admin-only visibility) =====
  async markAnnouncementRead(announcementId, userId) {
    const docId = `${announcementId}_${userId}`;
    const ref = this.col('announcement_reads').doc(docId);
    const snap = await ref.get();
    const existing = snap.exists ? snap.data() : {};
    const record = {
      announcement_id: String(announcementId),
      user_id: String(userId),
      read_at: existing.read_at || nowIso(),
      downloaded_at: existing.downloaded_at || null
    };
    await ref.set(record, { merge: true });
    return record;
  }

  async markAnnouncementDownloaded(announcementId, userId) {
    const docId = `${announcementId}_${userId}`;
    const ref = this.col('announcement_reads').doc(docId);
    const snap = await ref.get();
    const existing = snap.exists ? snap.data() : {};
    const ts = nowIso();
    const record = {
      announcement_id: String(announcementId),
      user_id: String(userId),
      read_at: existing.read_at || ts,
      downloaded_at: existing.downloaded_at || ts
    };
    await ref.set(record, { merge: true });
    return record;
  }

  async listReadsForAnnouncement(announcementId) {
    const qs = await this.col('announcement_reads')
      .where('announcement_id', '==', String(announcementId))
      .get();
    return qs.docs.map((d) => d.data());
  }

  async listReadsForUser(userId) {
    const qs = await this.col('announcement_reads')
      .where('user_id', '==', String(userId))
      .get();
    return qs.docs.map((d) => d.data());
  }

  async listAllReads() {
    const qs = await this.col('announcement_reads').get();
    return qs.docs.map((d) => d.data());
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
    await this.col('notifications').doc(id).set(notif);
    return notif;
  }

  async updateNotification(id, patch) {
    const ref = this.col('notifications').doc(String(id));
    const snap = await ref.get();
    if (!snap.exists) return null;
    const updated = { ...snap.data(), ...patch };
    await ref.set(updated);
    return updated;
  }

  async getNotificationById(id) {
    const snap = await this.col('notifications').doc(String(id)).get();
    return snap.exists ? snap.data() : null;
  }

  async listNotificationsForUser(userId, limit = 50) {
    const qs = await this.col('notifications').where('user_id', '==', String(userId)).get();
    return qs.docs
      .map((d) => d.data())
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, limit);
  }

  async listNotificationsForAnnouncement(announcementId) {
    const qs = await this.col('notifications')
      .where('announcement_id', '==', String(announcementId))
      .get();
    return qs.docs.map((d) => d.data());
  }

  async listRecentEmailLogs(limit = 100) {
    const qs = await this.col('notifications').get();
    return qs.docs
      .map((d) => d.data())
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, limit);
  }

  async markAllNotificationsRead(userId) {
    const qs = await this.col('notifications')
      .where('user_id', '==', String(userId))
      .where('is_read', '==', false)
      .get();
    if (qs.empty) return;
    const batch = this.db.batch();
    qs.docs.forEach((d) => batch.update(d.ref, { is_read: true }));
    await batch.commit();
  }
}

module.exports = { FirestoreStore, DEFAULT_SETTINGS };
