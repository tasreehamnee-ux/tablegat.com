const webpush = require('web-push');
const { getStore } = require('./db');

let cachedVapid = null;

async function ensureVapidKeys() {
  if (cachedVapid) return cachedVapid;

  const envPub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const store = getStore();
  const settings = await store.getSettings();

  let publicKey = envPub || settings.vapid_public_key || '';
  let privateKey = envPriv || settings.vapid_private_key || '';

  if (!publicKey || !privateKey) {
    const generated = webpush.generateVAPIDKeys();
    publicKey = generated.publicKey;
    privateKey = generated.privateKey;
    await store.updateSettings({
      vapid_public_key: publicKey,
      vapid_private_key: privateKey
    });
  }

  const rawSubject = (process.env.VAPID_SUBJECT || '').trim();
  const adminMail = (process.env.DEFAULT_ADMIN_EMAIL || 'admin@tablegat.com').trim();
  const subject = (rawSubject.startsWith('mailto:') || rawSubject.startsWith('https://'))
    ? rawSubject
    : (adminMail.includes('@') ? `mailto:${adminMail}` : 'https://tablega-com.onrender.com');
  webpush.setVapidDetails(subject, publicKey, privateKey);

  cachedVapid = { publicKey, privateKey };
  return cachedVapid;
}

async function getVapidPublicKey() {
  const { publicKey } = await ensureVapidKeys();
  return publicKey;
}

/**
 * Computes the user's current total unread count (unread notifications / messages)
 * so the phone App Icon Badge displays the exact unread number.
 */
async function computeUserBadgeCount(userId, role) {
  try {
    const store = getStore();
    if (role === 'admin') {
      const [users, messages] = await Promise.all([store.listUsers(), store.listAllMessages()]);
      const pending = users.filter((u) => u.role === 'subscriber' && u.status === 'pending').length;
      const unreadReplies = messages.filter((m) => m.sender_role === 'subscriber' && !m.is_read_by_recipient).length;
      return Math.max(1, pending + unreadReplies);
    }
    const [notifs, msgs] = await Promise.all([
      store.listNotificationsForUser(userId, 50),
      store.listMessagesForSubscriber(userId)
    ]);
    const unreadNotifs = notifs.filter((n) => !n.is_read).length;
    const unreadMsgs = msgs.filter((m) => m.sender_role === 'admin' && !m.is_read_by_recipient).length;
    return Math.max(1, unreadNotifs, unreadMsgs);
  } catch {
    return 1;
  }
}

/**
 * Sends a real background Web Push notification (with App Icon Badge count)
 * strictly to the registered device(s) of a single user.
 */
async function sendPushToUser(userId, { title, body, url = '/', tag = 'tablegat', role = 'subscriber', badgeCount = null }) {
  try {
    await ensureVapidKeys();
    const store = getStore();
    const subs = await store.listPushSubscriptionsForUser(userId);
    if (!subs || subs.length === 0) return { sent: 0 };

    const unread_count = badgeCount !== null ? badgeCount : await computeUserBadgeCount(userId, role);
    const payload = JSON.stringify({
      title: String(title || 'بوابة التبليغات والكتب الرسمية'),
      body: String(body || 'لديك إشعار جديد'),
      url,
      tag,
      unread_count
    });

    let sent = 0;
    let failed = 0;
    const errors = [];
    await Promise.allSettled(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: sub.keys },
            payload,
            { TTL: 86400, urgency: 'high' }
          );
          sent += 1;
        } catch (err) {
          failed += 1;
          const msg = err?.body || err?.message || `HTTP ${err?.statusCode || 'ERR'}`;
          errors.push(String(msg).slice(0, 140));
          console.warn('[WebPush] Send failed:', err?.statusCode, msg);
          // Remove expired or revoked push subscriptions cleanly
          if (err && (err.statusCode === 404 || err.statusCode === 410)) {
            await store.deletePushSubscription(sub.id).catch(() => {});
          }
        }
      })
    );
    return { sent, failed, errors, total_devices: subs.length };
  } catch (err) {
    console.warn('[WebPush] Fatal:', err.message);
    return { sent: 0, failed: 1, errors: [err.message], total_devices: 0 };
  }
}

module.exports = {
  getVapidPublicKey,
  sendPushToUser
};
