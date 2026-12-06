(() => {
  'use strict';

  const state = {
    config: {
      site_name: 'بوابة التبليغات والكتب الرسمية',
      site_subtitle: 'منصة رسمية آمنة لتبليغ القرارات والكتب الرسمية بخصوصية تامة',
      allow_self_registration: true
    },
    user: null,
    authTab: 'login',
    mobileChatOpen: false,
    // Subscriber Messenger state
    subChannel: 'announcements', // 'announcements' | 'messages'
    announcements: [],
    notifications: [],
    unreadNotifCount: 0,
    subMessages: [],
    subUnreadMsgCount: 0,
    subSearch: '',
    subCategory: 'الكل',
    subUnreadOnly: false,
    sseSource: null,
    // Admin Messenger Command Center state
    adminSection: 'chats', // 'chats' | 'announcements' | 'publish' | 'subscribers' | 'groups' | 'settings'
    adminOverview: null,
    adminUsers: [],
    adminGroups: [],
    adminAnnouncements: [],
    adminMessageThreads: [],
    adminGroupThreads: [],
    adminTotalUnreadMsgs: 0,
    adminSelectedChatMode: 'group', // 'group' | 'user'
    adminSelectedGroupKey: 'all',
    adminSelectedThreadUserId: null,
    adminActiveMessages: [],
    adminActiveGroupInfo: null,
    adminThreadSearch: '',
    adminComposeTargetType: 'all',
    adminEmailLogs: [],
    adminSettings: null,
    userStatusFilter: 'all',
    userSearch: '',
    publishFiles: [],
    publishTargetType: 'all'
  };

  const appEl = document.getElementById('app');
  const modalRoot = document.getElementById('modal-root');
  const toastContainer = document.getElementById('toast-container');

  // ===== PWA Install, Web Push & App Icon Badge =====
  let deferredInstallPrompt = null;
  let pushSubscribedOnDevice = false;

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i++) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function updateAppIconBadge() {
    try {
      if (!('setAppBadge' in navigator)) return;
      if (!state.user) {
        navigator.clearAppBadge?.().catch(() => {});
        return;
      }
      let total = 0;
      if (state.user.role === 'admin') {
        const pending = state.adminUsers.filter((u) => u.status === 'pending').length;
        total = pending + (state.adminTotalUnreadMsgs || 0);
      } else if (state.user.status === 'approved') {
        const unreadAnns = state.announcements.filter((a) => !a.is_read).length;
        total = unreadAnns + (state.subUnreadMsgCount || 0);
      }
      if (total > 0) {
        navigator.setAppBadge(total).catch(() => {});
      } else {
        navigator.clearAppBadge?.().catch(() => {});
      }
    } catch {
      // ignore if platform doesn't support App Badging API
    }
  }

  function arraysEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  async function subscribeDeviceToWebPush(sendTest = false) {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      return { ok: false, reason: 'unsupported' };
    }
    const reg = await navigator.serviceWorker.ready;
    await reg.update().catch(() => {});
    const { publicKey } = await api('/api/push/vapid-public-key');
    const appServerKey = urlBase64ToUint8Array(publicKey);

    let sub = await reg.pushManager.getSubscription();
    if (sub) {
      const existingKey = sub.options?.applicationServerKey
        ? new Uint8Array(sub.options.applicationServerKey)
        : null;
      if (existingKey && !arraysEqual(existingKey, appServerKey)) {
        await sub.unsubscribe().catch(() => {});
        sub = null;
      }
    }

    let resData = null;
    if (sub) {
      try {
        resData = await api('/api/push/subscribe', {
          method: 'POST',
          body: { subscription: sub.toJSON(), send_test: sendTest }
        });
        // If test push failed on stale endpoint, force a clean re-subscription once
        if (sendTest && resData?.push_result && resData.push_result.sent === 0 && resData.push_result.failed > 0) {
          await sub.unsubscribe().catch(() => {});
          sub = null;
        }
      } catch {
        await sub.unsubscribe().catch(() => {});
        sub = null;
      }
    }

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey
      });
      resData = await api('/api/push/subscribe', {
        method: 'POST',
        body: { subscription: sub.toJSON(), send_test: sendTest }
      });
    }

    pushSubscribedOnDevice = true;
    return { ok: true, data: resData };
  }

  async function handleEnablePhonePush() {
    try {
      if (!('Notification' in window)) {
        if (isIOSDevice() && !isStandaloneApp()) {
          showToast('في الآيفون: ثبّت التطبيق أولاً على الشاشة الرئيسية من Safari ثم افتحه من الأيقونة وفعّل الإشعارات.', 'info');
          triggerInstallApp();
          return;
        }
        showToast('هذا المتصفح لا يدعم إشعارات الهاتف.', 'info');
        return;
      }
      if (Notification.permission === 'denied') {
        showToast('الإشعارات محظورة من إعدادات المتصفح/الهاتف — فعّل الإذن للموقع من إعدادات Chrome/الهاتف ثم أعد المحاولة.', 'error');
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        showToast('يرجى الضغط على "السماح" لتفعيل إشعارات الهاتف وأيقونة التطبيق.', 'error');
        return;
      }
      const res = await subscribeDeviceToWebPush(true);
      if (res.ok) {
        if (res.data?.push_result && res.data.push_result.sent === 0 && res.data.push_result.errors?.length) {
          showToast(res.data.message, 'error');
        } else {
          showToast('تم تفعيل إشعارات الهاتف وأُرسل إشعار تجريبي إلى جهازك الآن.', 'success');
        }
      } else {
        showToast('تم تفعيل تنبيهات المتصفح.', 'success');
      }
      render();
    } catch (err) {
      showToast(err.message || 'تعذر تفعيل إشعارات الهاتف.', 'error');
    }
  }

  async function handleTestPhonePush() {
    try {
      await subscribeDeviceToWebPush(false);
      const res = await api('/api/push/test', { method: 'POST' });
      showToast(res.message || 'تم إرسال إشعار تجريبي إلى هاتفك الآن.', 'success');
    } catch (err) {
      showToast(err.message || 'تعذر إرسال الإشعار التجريبي.', 'error');
    }
  }

  async function syncPushIfAlreadyGranted() {
    try {
      if ('Notification' in window && Notification.permission === 'granted' && 'PushManager' in window) {
        await subscribeDeviceToWebPush(false);
        render();
      }
    } catch {
      // ignore silently
    }
  }

  function isStandaloneApp() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function isIOSDevice() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent || '');
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (state.user !== undefined) render();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    showToast('تم تثبيت التطبيق على جهازك بنجاح.', 'success');
    render();
  });

  async function triggerInstallApp() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      try {
        await deferredInstallPrompt.userChoice;
      } catch {}
      deferredInstallPrompt = null;
      render();
      return;
    }

    openModal(`
      <div class="modal-header">
        <h3>تثبيت التطبيق على الهاتف</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
      </div>
      <div class="modal-body" style="font-size:14px;line-height:1.9;">
        ${isIOSDevice() ? `
          <p style="margin-top:0;"><strong>لتثبيت التطبيق على جهاز آيفون (Safari):</strong></p>
          <ol style="padding-right:20px;margin:0;">
            <li>اضغط على زر <strong>المشاركة (Share)</strong> أسفل شاشة متصفح Safari.</li>
            <li>انزل للأسفل واختر <strong>«إضافة إلى الشاشة الرئيسية» (Add to Home Screen)</strong>.</li>
            <li>اضغط <strong>إضافة (Add)</strong> — وسيظهر التطبيق بأيقونته على شاشة هاتفك ويعمل بملء الشاشة مثل أي تطبيق!</li>
          </ol>
        ` : `
          <p style="margin-top:0;"><strong>لتثبيت التطبيق على هاتف أندرويد أو الكمبيوتر:</strong></p>
          <ol style="padding-right:20px;margin:0;">
            <li>اضغط على قائمة المتصفح (النقاط الثلاث أعلى الشاشة في Chrome أو Edge).</li>
            <li>اختر <strong>«تثبيت التطبيق» (Install app)</strong> أو <strong>«الإضافة إلى الشاشة الرئيسية» (Add to Home screen)</strong>.</li>
            <li>اضغط <strong>تثبيت (Install)</strong> — وسيعمل كتطبيق مستقل على جهازك بملء الشاشة!</li>
          </ol>
        `}
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-primary" data-close-modal>فهمت</button>
      </div>
    `, 'modal-sm');
  }

  // ===== Utilities =====
  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'ع';
    if (parts.length === 1) return parts[0].slice(0, 2);
    return `${parts[0][0]}${parts[1][0]}`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      return d.toLocaleString('ar-IQ', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return iso;
    }
  }

  function formatShortTime(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      const now = new Date();
      const sameDay = d.toDateString() === now.toDateString();
      return sameDay
        ? d.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' })
        : d.toLocaleDateString('ar-IQ', { month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  }

  function formatSize(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} بايت`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} ك.ب`;
    return `${(n / (1024 * 1024)).toFixed(2)} م.ب`;
  }

  function priorityInfo(p) {
    if (p === 'urgent') return { label: 'عاجل جداً', cls: 'badge-red' };
    if (p === 'important') return { label: 'مهم', cls: 'badge-amber' };
    return { label: 'رسمي', cls: 'badge-blue' };
  }

  function statusInfo(s) {
    if (s === 'approved') return { label: 'معتمد', cls: 'badge-emerald' };
    if (s === 'pending') return { label: 'بانتظار الموافقة', cls: 'badge-amber' };
    return { label: 'معلّق', cls: 'badge-red' };
  }

  function emailStatusInfo(s) {
    if (s === 'sent') return { label: 'تم الإرسال بالبريد', cls: 'badge-emerald' };
    if (s === 'simulated') return { label: 'بانتظار تفعيل البريد', cls: 'badge-amber' };
    if (s === 'failed') return { label: 'فشل الإرسال', cls: 'badge-red' };
    if (s === 'skipped') return { label: 'إشعار داخلي فقط', cls: 'badge-slate' };
    return { label: 'قيد الإرسال', cls: 'badge-blue' };
  }

  function showToast(message, type = 'info') {
    const div = document.createElement('div');
    div.className = `toast ${type}`;
    div.textContent = message;
    toastContainer.appendChild(div);
    setTimeout(() => div.remove(), 4500);
  }

  async function api(url, options = {}) {
    const opts = {
      credentials: 'same-origin',
      ...options
    };
    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body === 'object') {
      opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, opts);
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (!res.ok) {
      const err = new Error(data.error || 'حدث خطأ أثناء الاتصال بالخادم.');
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  // ===== Modal Helpers =====
  function openModal(html, sizeClass = '') {
    modalRoot.innerHTML = `<div class="modal-panel ${sizeClass}">${html}</div>`;
    modalRoot.classList.remove('hidden');
  }

  function closeModal() {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  }

  modalRoot.addEventListener('click', (e) => {
    if (e.target === modalRoot || e.target.closest('[data-close-modal]')) {
      closeModal();
    }
  });

  // ===== Live SSE + Backup Polling + Device Alert =====
  let pollTimer = null;
  let lastKnownNotifId = null;

  function playAlertTone() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.18);
      gain.gain.setValueAtTime(0.11, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.26);
    } catch {
      // ignore if autoplay blocked
    }
  }

  function showBrowserNotification(title, body) {
    try {
      if (pushSubscribedOnDevice) return; // Handled natively by Service Worker Web Push
      if ('Notification' in window && Notification.permission === 'granted') {
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.ready
            .then((reg) =>
              reg.showNotification(title, {
                body: body || 'لديك رسالة أو تبليغ رسمي جديد.',
                icon: '/icons/icon-192.png',
                badge: '/icons/icon-192.png',
                dir: 'rtl',
                lang: 'ar'
              })
            )
            .catch(() => {});
        } else {
          new Notification(title, { body: body || 'لديك رسالة أو تبليغ رسمي جديد.' });
        }
      }
    } catch {
      // ignore
    }
  }

  function stopSSE() {
    if (state.sseSource) {
      state.sseSource.close();
      state.sseSource = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function scrollStreamToBottom(id) {
    const el = document.getElementById(id);
    if (el) el.scrollTop = el.scrollHeight;
  }

  async function syncLiveUpdates() {
    try {
      if (state.user?.role === 'admin') {
        const prevUnread = state.adminTotalUnreadMsgs;
        await loadAdminMessageThreads();
        if (state.adminSection === 'chats') {
          if (state.adminSelectedChatMode === 'group') {
            await loadAdminGroupConversation(state.adminSelectedGroupKey || 'all');
          } else if (state.adminSelectedThreadUserId) {
            await loadAdminThreadConversation(state.adminSelectedThreadUserId);
          }
        }
        if (state.adminTotalUnreadMsgs > prevUnread) {
          showToast('وصل رد جديد من أحد الأعضاء في المحادثات.', 'info');
          playAlertTone();
          render();
        }
        return;
      }

      const prevTopId = lastKnownNotifId;
      const prevMsgUnread = state.subUnreadMsgCount;
      await Promise.all([
        loadSubscriberNotifications(),
        loadSubscriberMessages(state.subChannel === 'messages')
      ]);
      const top = state.notifications[0];
      const newTopId = top ? top.id : null;
      lastKnownNotifId = newTopId;

      if (prevTopId !== null && newTopId && newTopId !== prevTopId) {
        await loadSubscriberAnnouncements();
        showToast(top.title, 'info');
        showBrowserNotification(state.config.site_name, top.title);
        playAlertTone();
        render();
      } else if (state.subUnreadMsgCount !== prevMsgUnread) {
        render();
      }
    } catch {
      // ignore transient network errors
    }
  }

  function startSSE() {
    stopSSE();
    if (!state.user) return;
    if (state.user.role !== 'admin' && state.user.status !== 'approved') return;

    lastKnownNotifId = state.notifications[0]?.id || '';
    pollTimer = setInterval(syncLiveUpdates, 15000);

    if (state.config.realtime_mode === 'poll') return;

    try {
      const es = new EventSource('/api/events');
      es.addEventListener('new_announcement', async (evt) => {
        try {
          const payload = JSON.parse(evt.data);
          await Promise.all([loadSubscriberAnnouncements(), loadSubscriberNotifications()]);
          lastKnownNotifId = state.notifications[0]?.id || lastKnownNotifId;
          showToast(`تبليغ رسمي جديد: ${payload.title}`, 'info');
          showBrowserNotification(state.config.site_name, payload.title);
          playAlertTone();
          render();
        } catch {}
      });
      es.addEventListener('new_message', async (evt) => {
        try {
          const payload = JSON.parse(evt.data);
          await Promise.all([
            loadSubscriberMessages(state.subChannel === 'messages'),
            loadSubscriberNotifications()
          ]);
          lastKnownNotifId = state.notifications[0]?.id || lastKnownNotifId;
          showToast('رسالة جديدة من الإدارة', 'info');
          showBrowserNotification(state.config.site_name, payload.body || 'رسالة جديدة من الإدارة');
          playAlertTone();
          render();
        } catch {}
      });
      es.addEventListener('new_subscriber_message', async (evt) => {
        try {
          const payload = JSON.parse(evt.data);
          await loadAdminMessageThreads();
          if (state.adminSection === 'chats') {
            if (state.adminSelectedChatMode === 'group') {
              await loadAdminGroupConversation(state.adminSelectedGroupKey || 'all');
            } else if (state.adminSelectedThreadUserId === payload.subscriber_id) {
              await loadAdminThreadConversation(payload.subscriber_id);
            }
          }
          showToast(`رسالة جديدة من ${payload.subscriber_name}`, 'info');
          playAlertTone();
          render();
        } catch {}
      });
      state.sseSource = es;
    } catch {
      // polling stays active
    }
  }

  // ===== Data Loaders =====
  async function loadPublicConfig() {
    const cfg = await api('/api/public/config');
    state.config = cfg;
    document.title = cfg.site_name || 'بوابة التبليغات والكتب الرسمية';
  }

  async function loadCurrentUser() {
    const res = await api('/api/auth/me');
    state.user = res.user;
  }

  async function loadSubscriberAnnouncements() {
    const res = await api('/api/announcements');
    state.announcements = res.announcements || [];
  }

  async function loadSubscriberNotifications() {
    const res = await api('/api/notifications');
    state.notifications = res.notifications || [];
    state.unreadNotifCount = res.unread_count || 0;
  }

  async function loadSubscriberMessages(markRead = false) {
    const res = await api(`/api/messages${markRead ? '?mark_read=1' : ''}`);
    state.subMessages = res.messages || [];
    state.subUnreadMsgCount = res.unread_count || 0;
  }

  async function loadAdminMessageThreads() {
    const res = await api('/api/admin/messages/threads');
    state.adminMessageThreads = res.threads || [];
    state.adminGroupThreads = res.group_threads || [];
    state.adminTotalUnreadMsgs = res.total_unread || 0;
  }

  async function loadAdminGroupConversation(groupKey) {
    const res = await api(`/api/admin/messages/groups/${encodeURIComponent(groupKey || 'all')}`);
    state.adminSelectedChatMode = 'group';
    state.adminSelectedGroupKey = res.group.group_key;
    state.adminActiveGroupInfo = res.group;
    state.adminActiveMessages = res.messages || [];
  }

  async function loadAdminThreadConversation(userId) {
    if (!userId) {
      state.adminActiveMessages = [];
      return;
    }
    const res = await api(`/api/admin/messages/threads/${userId}`);
    state.adminSelectedChatMode = 'user';
    state.adminSelectedThreadUserId = userId;
    state.adminActiveMessages = res.messages || [];
    await loadAdminMessageThreads();
  }

  async function loadAdminCoreData() {
    const [ov, usersRes, groupsRes, annRes, msgRes] = await Promise.all([
      api('/api/admin/overview'),
      api('/api/admin/users'),
      api('/api/admin/groups'),
      api('/api/admin/announcements'),
      api('/api/admin/messages/threads')
    ]);
    state.adminOverview = ov;
    state.adminUsers = usersRes.users || [];
    state.adminGroups = groupsRes.groups || [];
    state.adminAnnouncements = annRes.announcements || [];
    state.adminMessageThreads = msgRes.threads || [];
    state.adminGroupThreads = msgRes.group_threads || [];
    state.adminTotalUnreadMsgs = msgRes.total_unread || 0;
  }

  async function loadAdminSettingsAndLogs() {
    const [setRes, logsRes] = await Promise.all([
      api('/api/admin/settings'),
      api('/api/admin/email-logs')
    ]);
    state.adminSettings = setRes.settings;
    state.adminEmailLogs = logsRes.logs || [];
  }

  // ===== Bootstrap =====
  async function init() {
    try {
      await loadPublicConfig();
      await loadCurrentUser();
      await hydrateForRole();
      render();
    } catch (err) {
      appEl.innerHTML = `<div class="loading-screen"><p>${esc(err.message)}</p></div>`;
    }
  }

  async function hydrateForRole() {
    stopSSE();
    if (!state.user) return;
    if (state.user.role === 'admin') {
      await loadAdminCoreData();
      if (state.adminSection === 'chats') {
        if (state.adminSelectedChatMode === 'group') {
          await loadAdminGroupConversation(state.adminSelectedGroupKey || 'all');
        } else if (state.adminSelectedThreadUserId) {
          await loadAdminThreadConversation(state.adminSelectedThreadUserId);
        }
      } else if (state.adminSection === 'settings') {
        await loadAdminSettingsAndLogs();
      }
      startSSE();
      syncPushIfAlreadyGranted();
    } else if (state.user.status === 'approved') {
      await Promise.all([
        loadSubscriberAnnouncements(),
        loadSubscriberNotifications(),
        loadSubscriberMessages(state.subChannel === 'messages')
      ]);
      startSSE();
      syncPushIfAlreadyGranted();
    }
  }

  // ===== Render Dispatcher =====
  function render() {
    updateAppIconBadge();
    if (!state.user) {
      appEl.innerHTML = renderAuthView();
      bindAuthEvents();
      return;
    }

    if (state.user.role !== 'admin' && state.user.status === 'pending') {
      appEl.innerHTML = renderPendingView();
      bindPendingEvents();
      return;
    }

    if (state.user.role === 'admin') {
      appEl.innerHTML = renderAdminMessengerView();
      bindAdminEvents();
      scrollStreamToBottom('admin-chat-scroll');
      return;
    }

    appEl.innerHTML = renderSubscriberMessengerView();
    bindSubscriberEvents();
    scrollStreamToBottom('sub-chat-scroll');
  }

  // =========================================================================
  // 1. AUTH VIEW
  // =========================================================================
  function renderAuthView() {
    const canReg = state.config.allow_self_registration;
    const tab = canReg ? state.authTab : 'login';

    return `
      <div class="auth-wrapper">
        <div class="auth-card">
          <div class="auth-hero">
            <div class="auth-logo-mark"><img src="/icons/logo.png" alt="الشعار الرسمي" /></div>
            <h1>${esc(state.config.site_name)}</h1>
            <p>${esc(state.config.site_subtitle)}</p>
            <div class="privacy-pill-auth">خصوصية تامة — لا أحد يعلم بالمشتركين الآخرين</div>
          </div>

          ${canReg ? `
          <div class="auth-tabs">
            <button type="button" class="auth-tab ${tab === 'login' ? 'active' : ''}" data-auth-tab="login">تسجيل الدخول</button>
            <button type="button" class="auth-tab ${tab === 'register' ? 'active' : ''}" data-auth-tab="register">طلب انضمام مشترك جديد</button>
          </div>` : ''}

          <div class="auth-body">
            ${tab === 'login' ? `
              <form id="login-form" autocomplete="off">
                <div class="form-group">
                  <label class="form-label">البريد الإلكتروني</label>
                  <input type="email" name="email" class="form-control" required placeholder="أدخل البريد الإلكتروني" autocomplete="off" />
                </div>
                <div class="form-group">
                  <label class="form-label">كلمة المرور</label>
                  <input type="password" name="password" class="form-control" required placeholder="أدخل كلمة المرور" autocomplete="new-password" />
                </div>
                <button type="submit" class="btn btn-primary btn-block">دخول إلى البوابة</button>
              </form>
            ` : `
              <form id="register-form" autocomplete="off">
                <div class="form-group">
                  <label class="form-label">الاسم الرباعي واللقب *</label>
                  <input type="text" name="full_name" class="form-control" required placeholder="مثال: أحمد محمد علي حسين التميمي" />
                </div>
                <div class="form-group">
                  <label class="form-label">القسم *</label>
                  <input type="text" name="department" class="form-control" required placeholder="مثال: القسم الإداري / القسم القانوني" />
                </div>
                <div class="form-grid-2">
                  <div class="form-group">
                    <label class="form-label">نوع الهوية *</label>
                    <select name="id_type" class="form-control" required>
                      <option value="الهوية الوزارية">الهوية الوزارية</option>
                      <option value="البطاقة الموحدة">البطاقة الموحدة</option>
                    </select>
                  </div>
                  <div class="form-group">
                    <label class="form-label">رقم الهوية / البطاقة *</label>
                    <input type="text" name="id_number" class="form-control" required placeholder="أدخل الرقم" />
                  </div>
                </div>
                <div class="form-group">
                  <label class="form-label">إرفاق صورة الهوية الوزارية أو البطاقة الموحدة * (إلزامي — صورة أو PDF)</label>
                  <input type="file" name="id_document" class="form-control" accept="image/*,.pdf" required />
                  <div class="form-hint">تُعرض للأدمن فقط لغرض التحقق والموافقة على الطلب.</div>
                </div>
                <div class="form-grid-2">
                  <div class="form-group">
                    <label class="form-label">البريد الإلكتروني *</label>
                    <input type="email" name="email" class="form-control" required placeholder="name@example.com" autocomplete="off" />
                  </div>
                  <div class="form-group">
                    <label class="form-label">رقم الهاتف (اختياري)</label>
                    <input type="text" name="phone" class="form-control" placeholder="07xxxxxxxxx" />
                  </div>
                </div>
                <div class="form-group">
                  <label class="form-label">كلمة المرور * (6 أحرف على الأقل)</label>
                  <input type="password" name="password" class="form-control" required minlength="6" placeholder="أدخل كلمة المرور" autocomplete="new-password" />
                </div>
                <p class="form-hint" style="margin-bottom:14px;">
                  بعد التسجيل سيظهر طلبك لدى الأدمن فقط للموافقة عليه، ولن يتمكن أي مشترك آخر من رؤية بياناتك نهائياً.
                </p>
                <button type="submit" class="btn btn-emerald btn-block">إرسال طلب الانضمام</button>
              </form>
            `}
            ${!isStandaloneApp() ? `
              <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--slate-200);text-align:center;">
                <button type="button" class="btn btn-soft btn-block" data-install-app>تثبيت التطبيق على الهاتف / الجهاز</button>
              </div>
            ` : ''}
          </div>
        </div>
      </div>
    `;
  }

  function bindAuthEvents() {
    appEl.querySelectorAll('[data-auth-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.authTab = btn.getAttribute('data-auth-tab');
        render();
      });
    });

    const loginForm = document.getElementById('login-form');
    if (loginForm) {
      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = loginForm.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
          const fd = new FormData(loginForm);
          const res = await api('/api/auth/login', {
            method: 'POST',
            body: { email: fd.get('email'), password: fd.get('password') }
          });
          state.user = res.user;
          await hydrateForRole();
          showToast(`أهلاً بك، ${state.user.full_name}`, 'success');
          render();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }

    const regForm = document.getElementById('register-form');
    if (regForm) {
      regForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = regForm.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
          const fd = new FormData(regForm);
          const res = await api('/api/auth/register', { method: 'POST', body: fd });
          state.user = res.user;
          showToast(res.message, 'success');
          render();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }
  }

  // =========================================================================
  // 2. PENDING APPROVAL VIEW
  // =========================================================================
  function renderPendingView() {
    return `
      <div class="auth-wrapper">
        <div class="auth-card pending-card">
          <div class="auth-hero">
            <div class="auth-logo-mark"><img src="/icons/logo.png" alt="الشعار الرسمي" /></div>
            <h1>طلبك قيد المراجعة</h1>
            <p>${esc(state.config.site_name)}</p>
          </div>
          <div class="auth-body">
            <h2 style="margin:0 0 10px;font-size:18px;">مرحباً ${esc(state.user.full_name)}</h2>
            <p style="color:var(--slate-500);margin:0 0 18px;font-size:14px;">
              تم استلام طلب انضمامك بالبريد الإلكتروني <strong>${esc(state.user.email)}</strong> وهو الآن بانتظار موافقة الإدارة.
              فور الموافقة سيصلك إشعار بريدي وتتمكن من فتح التبليغات والكتب الرسمية والمراسلة الخاصة.
            </p>
            <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary" id="btn-refresh-status">تحديث حالة الطلب</button>
              <button type="button" class="btn btn-outline" id="btn-logout">تسجيل الخروج</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function bindPendingEvents() {
    document.getElementById('btn-refresh-status')?.addEventListener('click', async () => {
      await loadCurrentUser();
      await hydrateForRole();
      if (state.user?.status === 'approved') {
        showToast('تمت الموافقة على حسابك! مرحباً بك.', 'success');
      } else {
        showToast('الطلب ما زال بانتظار موافقة الإدارة.', 'info');
      }
      render();
    });
    document.getElementById('btn-logout')?.addEventListener('click', handleLogout);
  }

  // =========================================================================
  // 3. SUBSCRIBER MESSENGER VIEW (FULL-SCREEN 100vh MESSENGER EXPERIENCE)
  // =========================================================================
  function renderSubscriberMessengerView() {
    const unreadAnns = state.announcements.filter((a) => !a.is_read).length;
    const latestAnn = state.announcements[0] || null;
    const latestMsg = state.subMessages.length ? state.subMessages[state.subMessages.length - 1] : null;
    const canAskNotif = !pushSubscribedOnDevice;

    return `
      <div class="messenger-app ${state.mobileChatOpen ? 'mobile-chat-open' : ''}">
        <aside class="msg-sidebar">
          <div class="msg-sidebar-header">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;">
              <div class="sidebar-brand-logo"><img src="/icons/logo.png" alt="الشعار الرسمي" /></div>
              <div style="min-width:0;">
                <h1 class="msg-sidebar-title">المحادثات</h1>
                <div class="msg-sidebar-sub">${esc(state.config.site_name)}</div>
              </div>
            </div>
            <div class="avatar sm">${esc(getInitials(state.user.full_name))}</div>
          </div>

          <div class="msg-privacy-strip">
            خصوصية تامة: محادثاتك وتبليغاتك سرية ولا يعلم بوجودك أي مشترك آخر.
          </div>

          ${!pushSubscribedOnDevice ? `
            <div style="padding:10px 12px;background:#fef3c7;border-bottom:1px solid #f5d08a;display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span style="font-size:12px;font-weight:700;color:#7c4a03;">فعّل إشعارات الهاتف لتصلك على أيقونة التطبيق</span>
              <button type="button" class="btn btn-primary btn-sm" id="btn-enable-browser-notifs-banner">تفعيل الآن</button>
            </div>
          ` : `
            <div style="padding:7px 12px;background:#e8f0fe;border-bottom:1px solid #bfd5f8;display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span style="font-size:11.5px;font-weight:700;color:#1e3a8a;">إشعارات الهاتف مفعّلة على هذا الجهاز</span>
              <button type="button" class="btn btn-soft btn-sm" id="btn-test-phone-push">اختبار إشعار</button>
            </div>
          `}

          <div class="msg-chat-list">
            <div class="msg-section-label">قنواتك الخاصة مع الإدارة</div>

            <button type="button" class="msg-chat-item ${state.subChannel === 'announcements' ? 'active' : ''}" data-sub-channel="announcements">
              <div class="avatar avatar-logo"><img src="/icons/logo.png" alt="الشعار الرسمي" /></div>
              <div class="msg-chat-item-body">
                <div class="msg-chat-item-top">
                  <span class="msg-chat-item-name">التبليغات والكتب الرسمية</span>
                  <span class="msg-chat-item-time">${latestAnn ? formatShortTime(latestAnn.created_at) : ''}</span>
                </div>
                <div class="msg-chat-item-top" style="margin-top:2px;">
                  <span class="msg-chat-item-preview ${unreadAnns > 0 ? 'unread' : ''}">
                    ${latestAnn ? esc(latestAnn.title) : 'لا توجد تبليغات رسمية بعد'}
                  </span>
                  ${unreadAnns > 0 ? `<span class="unread-pill">${unreadAnns}</span>` : ''}
                </div>
              </div>
            </button>

            <button type="button" class="msg-chat-item ${state.subChannel === 'messages' ? 'active' : ''}" data-sub-channel="messages">
              <div class="avatar">إ</div>
              <div class="msg-chat-item-body">
                <div class="msg-chat-item-top">
                  <span class="msg-chat-item-name">الإدارة — المراسلة الخاصة</span>
                  <span class="msg-chat-item-time">${latestMsg ? formatShortTime(latestMsg.created_at) : ''}</span>
                </div>
                <div class="msg-chat-item-top" style="margin-top:2px;">
                  <span class="msg-chat-item-preview ${state.subUnreadMsgCount > 0 ? 'unread' : ''}">
                    ${latestMsg
                      ? `${latestMsg.sender_role === 'admin' ? 'الإدارة: ' : 'أنت: '}${esc(latestMsg.body || (latestMsg.attachment ? latestMsg.attachment.original_name : ''))}`
                      : 'اضغط لبدء المراسلة الخاصة مع الإدارة'}
                  </span>
                  ${state.subUnreadMsgCount > 0 ? `<span class="unread-pill">${state.subUnreadMsgCount}</span>` : ''}
                </div>
              </div>
            </button>
          </div>

          <div class="msg-sidebar-footer">
            <div style="min-width:0;flex:1;">
              <div style="font-size:13px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(state.user.full_name)}</div>
              <div style="font-size:11px;color:var(--slate-500);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(state.user.email)}</div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${!isStandaloneApp() ? `<button type="button" class="btn btn-primary btn-sm" data-install-app>تثبيت التطبيق</button>` : ''}
              ${canAskNotif ? `<button type="button" class="btn btn-soft btn-sm" id="btn-enable-browser-notifs">تفعيل التنبيهات</button>` : ''}
              <button type="button" class="btn btn-soft btn-sm" id="btn-change-pw">كلمة المرور</button>
              <button type="button" class="btn btn-outline btn-sm" id="btn-logout">خروج</button>
            </div>
          </div>
        </aside>

        <main class="msg-stage">
          ${state.subChannel === 'messages' ? renderSubscriberPrivateChatStage() : renderSubscriberAnnouncementsChannel()}
        </main>
      </div>
    `;
  }

  function renderSubscriberAnnouncementsChannel() {
    const categories = ['الكل', 'كتاب رسمي', 'تبليغ عام', 'تعميم', 'أمر إداري', 'عاجل'];
    const q = state.subSearch.trim().toLowerCase();

    const filtered = state.announcements.filter((a) => {
      if (state.subCategory !== 'الكل') {
        if (state.subCategory === 'عاجل') {
          if (a.priority !== 'urgent' && a.category !== 'عاجل') return false;
        } else if (a.category !== state.subCategory) {
          return false;
        }
      }
      if (state.subUnreadOnly && a.is_read) return false;
      if (q) {
        const hay = `${a.title} ${a.body} ${a.doc_number} ${a.issuer} ${a.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return `
      <div class="msg-stage-header">
        <div class="msg-stage-peer">
          <button type="button" class="btn btn-soft btn-sm msg-mobile-back" id="btn-mobile-back">رجوع</button>
          <div class="avatar avatar-logo sm"><img src="/icons/logo.png" alt="الشعار الرسمي" /></div>
          <div>
            <h2 class="msg-stage-name">التبليغات والكتب الرسمية</h2>
            <div class="msg-stage-sub">قناة رسمية خاصة بحسابك — الاطلاع وتنزيل الكتب الرسمية</div>
          </div>
        </div>
        <div class="msg-stage-actions">
          <input type="search" id="sub-search" class="msg-search-input" style="width:220px;" value="${esc(state.subSearch)}" placeholder="بحث بالعنوان أو رقم الكتاب..." />
          <button type="button" class="btn btn-soft btn-sm" id="btn-refresh-sub">تحديث</button>
        </div>
      </div>

      <div class="channel-filter-strip">
        ${categories.map((cat) => `
          <button type="button" class="pill-btn ${state.subCategory === cat ? 'active' : ''}" data-sub-cat="${esc(cat)}">${esc(cat)}</button>
        `).join('')}
        <label class="checkbox-line" style="margin-right:auto;font-size:12.5px;">
          <input type="checkbox" id="sub-unread-only" ${state.subUnreadOnly ? 'checked' : ''} />
          غير المقروءة فقط
        </label>
      </div>

      <div class="msg-stream channel-bg">
        ${filtered.length === 0 ? `
          <div class="empty-state" style="margin:auto;">
            <h3 style="margin:0 0 6px;">لا توجد تبليغات مطابقة حالياً</h3>
            <p style="margin:0;font-size:13.5px;">عند نشر أي تبليغ أو كتاب رسمي جديد سيظهر هنا فوراً ويصلك إشعار على بريدك الإلكتروني.</p>
          </div>
        ` : filtered.map(renderOfficialBulletinBubble).join('')}
      </div>

      <div class="msg-readonly-bar">
        <span>هذه قناة التبليغات والكتب الرسمية (للقراءة والتنزيل). للرد أو الاستفسار تواصل مباشرة مع الإدارة.</span>
        <button type="button" class="btn btn-primary btn-sm" data-sub-channel="messages">فتح المراسلة الخاصة مع الإدارة</button>
      </div>
    `;
  }

  function renderOfficialBulletinBubble(ann) {
    const p = priorityInfo(ann.priority);
    const attachments = ann.attachments || [];
    return `
      <article class="official-bubble priority-${esc(ann.priority)} ${ann.is_read ? '' : 'unread'}">
        <div class="official-bubble-top">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${!ann.is_read ? '<span class="badge badge-emerald">جديد</span>' : ''}
            <span class="badge ${p.cls}">${p.label}</span>
            <span class="badge badge-slate">${esc(ann.category)}</span>
            <span class="badge badge-navy">${esc(ann.scope_label)}</span>
          </div>
          <span style="font-size:12px;color:var(--slate-500);">${formatDate(ann.created_at)}</span>
        </div>

        <h3 class="official-bubble-title">${esc(ann.title)}</h3>

        ${(ann.doc_number || ann.doc_date || ann.issuer) ? `
          <div class="official-bubble-meta">
            ${ann.doc_number ? `<span><strong>رقم الكتاب:</strong> ${esc(ann.doc_number)}</span>` : ''}
            ${ann.doc_date ? `<span><strong>التاريخ:</strong> ${esc(ann.doc_date)}</span>` : ''}
            ${ann.issuer ? `<span><strong>الجهة:</strong> ${esc(ann.issuer)}</span>` : ''}
          </div>
        ` : ''}

        ${ann.body ? `<div class="official-bubble-body">${esc(ann.body)}</div>` : ''}

        ${attachments.length > 0 ? `
          <div class="official-bubble-att-row">
            ${attachments.map((att) => {
              const canPreview = String(att.mime_type || '').includes('pdf') || String(att.mime_type || '').startsWith('image/');
              return `
                <div class="official-att-pill">
                  <span><strong>${esc(att.original_name)}</strong> (${formatSize(att.size_bytes)})</span>
                  <div style="display:flex;gap:6px;">
                    ${canPreview ? `<a class="btn btn-outline btn-sm" href="/api/attachments/${esc(att.id)}/preview" target="_blank" rel="noopener">معاينة</a>` : ''}
                    <a class="btn btn-emerald btn-sm" href="/api/attachments/${esc(att.id)}/download">تنزيل الكتاب الرسمي</a>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : ''}

        <div class="official-bubble-footer">
          <span style="font-size:12px;color:var(--slate-500);">${ann.is_read ? 'تمت القراءة' : 'غير مقروء بعد'}</span>
          <button type="button" class="btn btn-soft btn-sm" data-view-ann="${esc(ann.id)}">عرض كامل / طباعة</button>
        </div>
      </article>
    `;
  }

  function renderMessengerBubble(msg, viewerRole, isGroupAdminView = false) {
    const isMine = msg.sender_role === viewerRole;
    const senderName = msg.sender_role === 'admin'
      ? (isGroupAdminView ? 'الإدارة (إرسال مستقل للكروب)' : 'الإدارة')
      : (viewerRole === 'subscriber' ? 'أنت' : (msg.subscriber_name || 'العضو'));
    const avatarText = msg.sender_role === 'admin' ? 'إ' : getInitials(msg.subscriber_name || state.user.full_name);
    const att = msg.attachment;
    const canPreview = att && (String(att.mime_type || '').includes('pdf') || String(att.mime_type || '').startsWith('image/'));

    return `
      <div class="msg-row ${isMine ? 'mine' : 'theirs'}">
        ${!isMine ? `<div class="avatar sm ${msg.sender_role === 'admin' ? 'navy' : 'slate'}">${esc(avatarText)}</div>` : ''}
        <div class="msg-bubble">
          ${(isGroupAdminView || !isMine) ? `
            <div class="msg-bubble-header">
              <span>${esc(senderName)}${isGroupAdminView && !isMine && msg.subscriber_department ? ` — ${esc(msg.subscriber_department)}` : ''}</span>
              ${isGroupAdminView && !isMine && msg.subscriber_id ? `
                <button type="button" class="btn btn-outline btn-sm" style="padding:2px 9px;font-size:11px;" data-jump-user-chat="${esc(msg.subscriber_id)}">رد خاص</button>
              ` : ''}
            </div>
          ` : ''}
          ${msg.body ? `<div class="msg-bubble-text">${esc(msg.body)}</div>` : ''}
          ${att ? `
            <div class="msg-bubble-att">
              <span>${esc(att.original_name)} (${formatSize(att.size_bytes)})</span>
              <div style="display:flex;gap:8px;">
                ${canPreview ? `<a href="/api/messages/attachments/${esc(att.id)}/preview" target="_blank" rel="noopener">معاينة</a>` : ''}
                <a href="/api/messages/attachments/${esc(att.id)}/download">تنزيل</a>
              </div>
            </div>
          ` : ''}
          <div class="msg-bubble-meta">
            ${formatDate(msg.created_at)}
            ${isGroupAdminView && isMine && msg.recipient_count ? ` — وصلت بشكل مستقل إلى ${msg.recipient_count} عضو (قرأها ${msg.read_count || 0})` : ''}
          </div>
        </div>
      </div>
    `;
  }

  function renderSubscriberPrivateChatStage() {
    return `
      <div class="msg-stage-header">
        <div class="msg-stage-peer">
          <button type="button" class="btn btn-soft btn-sm msg-mobile-back" id="btn-mobile-back">رجوع</button>
          <div class="avatar sm">إ</div>
          <div>
            <h2 class="msg-stage-name">الإدارة — المراسلة الخاصة</h2>
            <div class="msg-stage-sub">محادثة فردية مستقلة وسرية بينك وبين الإدارة فقط</div>
          </div>
        </div>
        <div class="msg-stage-actions">
          <button type="button" class="btn btn-soft btn-sm" id="btn-refresh-sub-msgs">تحديث</button>
        </div>
      </div>

      <div class="msg-stream" id="sub-chat-scroll">
        ${state.subMessages.length === 0 ? `
          <div class="empty-state" style="margin:auto;">
            <h3 style="margin:0 0 6px;font-size:16px;">ابدأ المراسلة الخاصة مع الإدارة</h3>
            <p style="margin:0;font-size:13.5px;">رسائلك وردودك هنا مستقلة تماماً ولا يطلع عليها أي عضو آخر.</p>
          </div>
        ` : state.subMessages.map((m) => renderMessengerBubble(m, 'subscriber', false)).join('')}
      </div>

      <form id="sub-msg-form" class="msg-composer">
        <div class="msg-composer-main">
          <textarea name="body" id="sub-msg-input" class="msg-composer-input" rows="1" placeholder="اكتب رسالتك للإدارة... (Enter للإرسال)"></textarea>
          <button type="submit" class="btn btn-primary">إرسال</button>
        </div>
        <div class="msg-composer-sub">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <label style="font-weight:700;">إرفاق ملف:</label>
            <input type="file" name="attachment" accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.webp,.txt" style="font-size:12px;" />
          </div>
          <span>Shift + Enter لسطر جديد</span>
        </div>
      </form>
    `;
  }

  function bindSubscriberEvents() {
    document.getElementById('btn-logout')?.addEventListener('click', handleLogout);
    document.getElementById('btn-change-pw')?.addEventListener('click', openChangePasswordModal);
    document.getElementById('btn-mobile-back')?.addEventListener('click', () => {
      state.mobileChatOpen = false;
      render();
    });

    document.getElementById('btn-enable-browser-notifs')?.addEventListener('click', handleEnablePhonePush);
    document.getElementById('btn-enable-browser-notifs-banner')?.addEventListener('click', handleEnablePhonePush);
    document.getElementById('btn-test-phone-push')?.addEventListener('click', handleTestPhonePush);

    appEl.querySelectorAll('[data-sub-channel]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.subChannel = btn.getAttribute('data-sub-channel');
        state.mobileChatOpen = true;
        if (state.subChannel === 'messages') {
          await loadSubscriberMessages(true);
        } else {
          await loadSubscriberAnnouncements();
        }
        render();
      });
    });

    const searchInput = document.getElementById('sub-search');
    searchInput?.addEventListener('input', (e) => {
      state.subSearch = e.target.value;
      render();
      const el = document.getElementById('sub-search');
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });

    document.getElementById('sub-unread-only')?.addEventListener('change', (e) => {
      state.subUnreadOnly = e.target.checked;
      render();
    });

    document.getElementById('btn-refresh-sub')?.addEventListener('click', async () => {
      await Promise.all([loadSubscriberAnnouncements(), loadSubscriberNotifications()]);
      showToast('تم تحديث التبليغات.', 'info');
      render();
    });

    appEl.querySelectorAll('[data-sub-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.subCategory = btn.getAttribute('data-sub-cat');
        render();
      });
    });

    appEl.querySelectorAll('[data-view-ann]').forEach((btn) => {
      btn.addEventListener('click', () => openAnnouncementReader(btn.getAttribute('data-view-ann')));
    });

    document.getElementById('btn-refresh-sub-msgs')?.addEventListener('click', async () => {
      await loadSubscriberMessages(true);
      render();
    });

    const subMsgForm = document.getElementById('sub-msg-form');
    const subMsgInput = document.getElementById('sub-msg-input');
    if (subMsgInput && subMsgForm) {
      subMsgInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          subMsgForm.requestSubmit();
        }
      });
    }
    if (subMsgForm) {
      subMsgForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = subMsgForm.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
          const fd = new FormData(subMsgForm);
          await api('/api/messages', { method: 'POST', body: fd });
          await loadSubscriberMessages(true);
          render();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }
  }

  async function openAnnouncementReader(id) {
    try {
      const res = await api(`/api/announcements/${id}`);
      const ann = res.announcement;
      const idx = state.announcements.findIndex((a) => a.id === ann.id);
      if (idx !== -1) state.announcements[idx] = ann;
      await loadSubscriberNotifications().catch(() => {});
      render();

      const p = priorityInfo(ann.priority);
      const attachments = ann.attachments || [];

      openModal(`
        <div class="modal-header">
          <h3>تفاصيل التبليغ والكتاب الرسمي</h3>
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
        </div>
        <div class="modal-body">
          <div class="official-sheet">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <span class="badge ${p.cls}">${p.label}</span>
                <span class="badge badge-slate">${esc(ann.category)}</span>
                <span class="badge badge-navy">${esc(ann.scope_label)}</span>
              </div>
              <span style="font-size:12px;color:var(--slate-500);">${formatDate(ann.created_at)}</span>
            </div>

            <h2 style="margin:0 0 12px;font-size:19px;">${esc(ann.title)}</h2>

            ${(ann.doc_number || ann.doc_date || ann.issuer) ? `
            <div class="official-meta-grid">
              <div><strong>رقم الكتاب الرسمي:</strong><br/>${esc(ann.doc_number || '—')}</div>
              <div><strong>تاريخ الكتاب:</strong><br/>${esc(ann.doc_date || '—')}</div>
              <div><strong>الجهة المصدرة:</strong><br/>${esc(ann.issuer || '—')}</div>
            </div>` : ''}

            ${ann.body ? `<div class="official-body-text">${esc(ann.body)}</div>` : ''}
          </div>

          ${attachments.length > 0 ? `
            <div>
              <h4 style="margin:0 0 10px;font-size:14.5px;">الكتب الرسمية والمرفقات (${attachments.length})</h4>
              ${attachments.map((att) => {
                const canPreview = String(att.mime_type || '').includes('pdf') || String(att.mime_type || '').startsWith('image/');
                return `
                  <div class="attachment-card">
                    <div>
                      <div style="font-weight:700;font-size:14px;">${esc(att.original_name)}</div>
                      <div style="font-size:12px;color:var(--slate-500);">${formatSize(att.size_bytes)}</div>
                    </div>
                    <div style="display:flex;gap:8px;">
                      ${canPreview ? `<a class="btn btn-outline btn-sm" href="/api/attachments/${esc(att.id)}/preview" target="_blank" rel="noopener">معاينة</a>` : ''}
                      <a class="btn btn-emerald btn-sm" href="/api/attachments/${esc(att.id)}/download">تنزيل الكتاب</a>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          ` : ''}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" id="btn-print-official">طباعة التبليغ</button>
          <button type="button" class="btn btn-primary" data-close-modal>إغلاق</button>
        </div>
      `);

      document.getElementById('btn-print-official')?.addEventListener('click', () => window.print());
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // =========================================================================
  // 4. ADMIN MESSENGER COMMAND CENTER (FULL-SCREEN 100vh MESSENGER SHELL)
  // =========================================================================
  function renderAdminMessengerView() {
    const pendingCount = state.adminUsers.filter((u) => u.status === 'pending').length;
    const isChats = state.adminSection === 'chats';

    return `
      <div class="messenger-app ${isChats && state.mobileChatOpen ? 'mobile-chat-open' : ''}">
        <nav class="msg-rail" aria-label="القائمة الرئيسية">
          <div class="rail-brand"><img src="/icons/logo.png" alt="الشعار الرسمي" /></div>

          <button type="button" class="rail-btn ${state.adminSection === 'chats' ? 'active' : ''}" data-admin-section="chats">
            <span>المحادثات</span>
            ${state.adminTotalUnreadMsgs > 0 ? `<span class="rail-badge">${state.adminTotalUnreadMsgs}</span>` : ''}
          </button>

          <button type="button" class="rail-btn ${state.adminSection === 'announcements' || state.adminSection === 'publish' ? 'active' : ''}" data-admin-section="announcements">
            <span>التبليغات والكتب</span>
          </button>

          <button type="button" class="rail-btn ${state.adminSection === 'subscribers' ? 'active' : ''}" data-admin-section="subscribers">
            <span>الأعضاء والطلبات</span>
            ${pendingCount > 0 ? `<span class="rail-badge">${pendingCount}</span>` : ''}
          </button>

          <button type="button" class="rail-btn ${state.adminSection === 'groups' ? 'active' : ''}" data-admin-section="groups">
            <span>الكروبات السرية</span>
          </button>

          <button type="button" class="rail-btn ${state.adminSection === 'settings' ? 'active' : ''}" data-admin-section="settings">
            <span>الإعدادات</span>
          </button>

          <div class="rail-spacer"></div>

          ${!pushSubscribedOnDevice ? `
            <button type="button" class="rail-btn" id="btn-enable-admin-push">
              <span>التنبيهات</span>
            </button>
          ` : ''}

          ${!isStandaloneApp() ? `
            <button type="button" class="rail-btn" data-install-app>
              <span>تثبيت</span>
            </button>
          ` : ''}

          <button type="button" class="rail-btn" id="btn-change-pw">
            <span>حسابي</span>
          </button>

          <button type="button" class="rail-btn" id="btn-logout">
            <span>خروج</span>
          </button>
        </nav>

        ${isChats ? renderAdminChatsShell() : `
          <main class="admin-workspace">
            <div class="admin-workspace-inner">
              ${renderAdminWorkspaceSection()}
            </div>
          </main>
        `}
      </div>
    `;
  }

  function renderAdminChatsShell() {
    const q = state.adminThreadSearch.trim().toLowerCase();
    const groupThreads = (state.adminGroupThreads || []).filter((g) => !q || g.name.toLowerCase().includes(q));
    const userThreads = state.adminMessageThreads.filter((t) =>
      !q || `${t.full_name} ${t.email} ${t.department}`.toLowerCase().includes(q)
    );

    const isGroupMode = state.adminSelectedChatMode === 'group';
    const selectedGroup = isGroupMode
      ? (state.adminActiveGroupInfo || state.adminGroupThreads.find((g) => g.group_key === state.adminSelectedGroupKey) || null)
      : null;
    const selectedUser = !isGroupMode
      ? (state.adminMessageThreads.find((t) => t.user_id === state.adminSelectedThreadUserId) || null)
      : null;
    const selectedUserFull = selectedUser
      ? state.adminUsers.find((u) => u.id === selectedUser.user_id)
      : null;

    return `
      <aside class="msg-sidebar">
        <div class="msg-sidebar-header">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;">
            <div class="sidebar-brand-logo"><img src="/icons/logo.png" alt="الشعار الرسمي" /></div>
            <div style="min-width:0;">
              <h1 class="msg-sidebar-title">المحادثات</h1>
              <div class="msg-sidebar-sub">لوحة الأدمن — ${esc(state.config.site_name)}</div>
            </div>
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-primary btn-sm" id="btn-open-compose-msg">+ رسالة</button>
            <button type="button" class="btn btn-soft btn-sm" data-admin-section="publish">+ تبليغ</button>
          </div>
        </div>

        ${!pushSubscribedOnDevice ? `
          <div style="padding:10px 12px;background:#fef3c7;border-bottom:1px solid #f5d08a;display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span style="font-size:12px;font-weight:700;color:#7c4a03;">فعّل إشعارات الهاتف لتصلك على أيقونة التطبيق</span>
            <button type="button" class="btn btn-primary btn-sm" id="btn-enable-admin-push-banner">تفعيل الآن</button>
          </div>
        ` : `
          <div style="padding:7px 12px;background:#e8f0fe;border-bottom:1px solid #bfd5f8;display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span style="font-size:11.5px;font-weight:700;color:#1e3a8a;">إشعارات الهاتف مفعّلة على هذا الجهاز</span>
            <button type="button" class="btn btn-soft btn-sm" id="btn-test-phone-push">اختبار إشعار</button>
          </div>
        `}

        <div class="msg-search-bar">
          <input type="search" id="admin-thread-search" class="msg-search-input" value="${esc(state.adminThreadSearch)}" placeholder="بحث في الكروبات والأعضاء..." />
        </div>

        <div class="msg-chat-list">
          <div class="msg-section-label">الكروبات السرية (إرسال مستقل لكل عضو)</div>
          ${groupThreads.map((g) => `
            <button type="button" class="msg-chat-item ${isGroupMode && state.adminSelectedGroupKey === g.group_key ? 'active' : ''}" data-select-group="${esc(g.group_key)}">
              <div class="avatar navy">${g.group_key === 'all' ? 'ك' : esc(getInitials(g.name))}</div>
              <div class="msg-chat-item-body">
                <div class="msg-chat-item-top">
                  <span class="msg-chat-item-name">${esc(g.name)}</span>
                  <span class="badge badge-slate">${g.member_count}</span>
                </div>
                <div class="msg-chat-item-top" style="margin-top:2px;">
                  <span class="msg-chat-item-preview ${g.unread_replies > 0 ? 'unread' : ''}">
                    ${g.last_message ? esc(g.last_message) : 'محادثة كروب — إرسال مستقل لكل عضو'}
                  </span>
                  ${g.unread_replies > 0 ? `<span class="unread-pill">${g.unread_replies}</span>` : ''}
                </div>
              </div>
            </button>
          `).join('')}

          <div class="msg-section-label" style="margin-top:8px;">الأعضاء (${userThreads.length})</div>
          ${userThreads.length === 0 ? `
            <div style="padding:20px 12px;text-align:center;color:var(--slate-500);font-size:13px;">لا يوجد أعضاء معتمدون بعد.</div>
          ` : userThreads.map((t) => `
            <button type="button" class="msg-chat-item ${!isGroupMode && state.adminSelectedThreadUserId === t.user_id ? 'active' : ''}" data-select-thread="${esc(t.user_id)}">
              <div class="avatar ${t.unread_count > 0 ? '' : 'slate'}">${esc(getInitials(t.full_name))}</div>
              <div class="msg-chat-item-body">
                <div class="msg-chat-item-top">
                  <span class="msg-chat-item-name">${esc(t.full_name)}</span>
                  <span class="msg-chat-item-time">${formatShortTime(t.last_message_at)}</span>
                </div>
                <div class="msg-chat-item-top" style="margin-top:2px;">
                  <span class="msg-chat-item-preview ${t.unread_count > 0 ? 'unread' : ''}">
                    ${t.last_message ? `${t.last_sender_role === 'admin' ? 'أنت: ' : ''}${esc(t.last_message)}` : esc(t.department || t.email)}
                  </span>
                  ${t.unread_count > 0 ? `<span class="unread-pill">${t.unread_count}</span>` : ''}
                </div>
              </div>
            </button>
          `).join('')}
        </div>
      </aside>

      <main class="msg-stage">
        ${isGroupMode && selectedGroup ? `
          <div class="msg-stage-header">
            <div class="msg-stage-peer">
              <button type="button" class="btn btn-soft btn-sm msg-mobile-back" id="btn-mobile-back">رجوع</button>
              <div class="avatar navy sm">${selectedGroup.group_key === 'all' ? 'ك' : esc(getInitials(selectedGroup.name))}</div>
              <div>
                <h2 class="msg-stage-name">${esc(selectedGroup.name)}</h2>
                <div class="msg-stage-sub">${selectedGroup.member_count} عضو معتمد — تصل الرسالة لكل عضو بشكل مستقل تماماً دون علم الآخرين</div>
              </div>
            </div>
            <div class="msg-stage-actions">
              <button type="button" class="btn btn-soft btn-sm" data-admin-section="publish">نشر كتاب رسمي</button>
              <button type="button" class="btn btn-soft btn-sm" id="btn-refresh-admin-thread">تحديث</button>
            </div>
          </div>

          <div class="msg-stream" id="admin-chat-scroll">
            ${state.adminActiveMessages.length === 0 ? `
              <div class="empty-state" style="margin:auto;">
                <h3 style="margin:0 0 6px;">محادثة الكروب جاهزة</h3>
                <p style="margin:0;font-size:13.5px;">اكتب رسالة بالأسفل لتصل لكل عضو في (${esc(selectedGroup.name)}) داخل محادثته الفردية بشكل مستقل، وتظهر ردودهم هنا للأدمن فقط.</p>
              </div>
            ` : state.adminActiveMessages.map((m) => renderMessengerBubble(m, 'admin', true)).join('')}
          </div>

          <form id="admin-group-reply-form" class="msg-composer">
            <div class="msg-composer-main">
              <textarea name="body" id="admin-group-input" class="msg-composer-input" rows="1" placeholder="اكتب رسالة لأعضاء (${esc(selectedGroup.name)}) بشكل مستقل... (Enter للإرسال)"></textarea>
              <button type="submit" class="btn btn-primary">إرسال للكروب</button>
            </div>
            <div class="msg-composer-sub">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <label style="font-weight:700;">إرفاق ملف / كتاب:</label>
                <input type="file" name="attachment" accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.webp,.txt" style="font-size:12px;" />
              </div>
              <label class="checkbox-line" style="font-size:12px;">
                <input type="checkbox" name="send_email" checked />
                إرسال إشعار بريدي لكل عضو
              </label>
            </div>
          </form>
        ` : selectedUser ? `
          <div class="msg-stage-header">
            <div class="msg-stage-peer">
              <button type="button" class="btn btn-soft btn-sm msg-mobile-back" id="btn-mobile-back">رجوع</button>
              <div class="avatar sm">${esc(getInitials(selectedUser.full_name))}</div>
              <div>
                <h2 class="msg-stage-name">${esc(selectedUser.full_name)}</h2>
                <div class="msg-stage-sub">${esc(selectedUser.department ? `${selectedUser.department} — ` : '')}${esc(selectedUser.email)}</div>
              </div>
            </div>
            <div class="msg-stage-actions">
              ${selectedUserFull?.has_id_document ? `<a class="btn btn-outline btn-sm" href="/api/admin/users/${esc(selectedUser.user_id)}/id-document" target="_blank" rel="noopener">عرض الهوية</a>` : ''}
              <button type="button" class="btn btn-soft btn-sm" data-edit-user="${esc(selectedUser.user_id)}">بيانات العضو</button>
              <button type="button" class="btn btn-soft btn-sm" id="btn-refresh-admin-thread">تحديث</button>
            </div>
          </div>

          <div class="msg-stream" id="admin-chat-scroll">
            ${state.adminActiveMessages.length === 0 ? `
              <div class="empty-state" style="margin:auto;">
                <p style="margin:0;">لا توجد رسائل مع هذا العضو بعد. اكتب رسالتك المستقلة أدناه.</p>
              </div>
            ` : state.adminActiveMessages.map((m) => renderMessengerBubble(m, 'admin', false)).join('')}
          </div>

          <form id="admin-reply-form" class="msg-composer">
            <div class="msg-composer-main">
              <textarea name="body" id="admin-reply-input" class="msg-composer-input" rows="1" placeholder="اكتب رسالة خاصة إلى ${esc(selectedUser.full_name)}... (Enter للإرسال)"></textarea>
              <button type="submit" class="btn btn-primary">إرسال</button>
            </div>
            <div class="msg-composer-sub">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <label style="font-weight:700;">إرفاق ملف / كتاب:</label>
                <input type="file" name="attachment" accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.webp,.txt" style="font-size:12px;" />
              </div>
              <label class="checkbox-line" style="font-size:12px;">
                <input type="checkbox" name="send_email" checked />
                إرسال إشعار بريدي للعضو
              </label>
            </div>
          </form>
        ` : `
          <div class="empty-state" style="margin:auto;">
            <h3 style="margin:0 0 8px;">اختر كروباً أو عضواً لبدء المحادثة</h3>
            <p style="margin:0 0 14px;font-size:13.5px;">جميع الرسائل تصل لكل عضو بشكل مستقل تماماً.</p>
            <button type="button" class="btn btn-primary" id="btn-open-compose-msg-empty">+ رسالة جديدة</button>
          </div>
        `}
      </main>
    `;
  }

  function renderAdminWorkspaceSection() {
    switch (state.adminSection) {
      case 'publish': return renderAdminPublishSection();
      case 'subscribers': return renderAdminSubscribersSection();
      case 'groups': return renderAdminGroupsSection();
      case 'settings': return renderAdminSettingsSection();
      default: return renderAdminAnnouncementsSection();
    }
  }

  function renderAdminAnnouncementsSection() {
    const st = state.adminOverview?.stats || {};
    return `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">المشتركون المعتمدون</div>
          <div class="kpi-value" style="color:var(--emerald-600);">${st.approved_subscribers || 0}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">طلبات بانتظار الموافقة</div>
          <div class="kpi-value" style="color:var(--amber-600);">${st.pending_subscribers || 0}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">التبليغات المنشورة</div>
          <div class="kpi-value">${st.announcements_count || 0}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">الكتب الرسمية المرفقة</div>
          <div class="kpi-value">${st.attachments_count || 0}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">التبليغات والكتب الرسمية (${state.adminAnnouncements.length})</h3>
          <button type="button" class="btn btn-primary btn-sm" data-admin-section="publish">+ نشر تبليغ / كتاب رسمي جديد</button>
        </div>
        <div class="card-body">
          ${state.adminAnnouncements.length === 0 ? `
            <div class="empty-state"><p>لم يتم نشر أي تبليغات أو كتب رسمية بعد.</p></div>
          ` : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>التبليغ / الكتاب</th>
                    <th>الاستهداف</th>
                    <th>المرفقات</th>
                    <th>القراءة والتحميل</th>
                    <th>الإشعار البريدي</th>
                    <th>التاريخ</th>
                    <th>إجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  ${state.adminAnnouncements.map((a) => {
                    const p = priorityInfo(a.priority);
                    const s = a.stats || {};
                    return `
                      <tr>
                        <td>
                          <div style="font-weight:800;">${esc(a.title)}</div>
                          <div style="display:flex;gap:5px;margin-top:4px;flex-wrap:wrap;">
                            <span class="badge ${p.cls}">${p.label}</span>
                            <span class="badge badge-slate">${esc(a.category)}</span>
                            ${a.doc_number ? `<span class="badge badge-navy">كتاب: ${esc(a.doc_number)}</span>` : ''}
                          </div>
                        </td>
                        <td style="font-size:12.5px;">${esc(a.target_summary)}</td>
                        <td>
                          ${(a.attachments || []).length === 0 ? '—' : (a.attachments || []).map((att) => `
                            <div style="margin-bottom:4px;">
                              <a href="/api/attachments/${esc(att.id)}/download" style="color:var(--msg-blue);font-weight:700;text-decoration:none;">${esc(att.original_name)}</a>
                            </div>
                          `).join('')}
                        </td>
                        <td>
                          <div><span class="badge badge-emerald">قرأ: ${s.read || 0} / ${s.targeted || 0}</span></div>
                          <div style="margin-top:4px;"><span class="badge badge-navy">نزّل: ${s.downloaded || 0}</span></div>
                        </td>
                        <td style="font-size:12px;">
                          ${s.emails_sent ? `<div style="color:var(--emerald-600);font-weight:700;">أُرسل: ${s.emails_sent}</div>` : ''}
                          ${s.emails_simulated ? `<div style="color:var(--amber-600);font-weight:700;">بانتظار التفعيل: ${s.emails_simulated}</div>` : ''}
                          ${s.emails_failed ? `<div style="color:var(--red-600);font-weight:700;">فشل: ${s.emails_failed}</div>` : ''}
                          ${!s.emails_sent && !s.emails_simulated && !s.emails_failed ? '—' : ''}
                        </td>
                        <td style="white-space:nowrap;font-size:12px;">${formatDate(a.created_at)}</td>
                        <td>
                          <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            <button type="button" class="btn btn-outline btn-sm" data-open-receipts="${esc(a.id)}">تقرير الاستلام</button>
                            <button type="button" class="btn btn-danger btn-sm" data-delete-ann="${esc(a.id)}">حذف</button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      </div>
    `;
  }

  function renderAdminPublishSection() {
    const approvedUsers = state.adminUsers.filter((u) => u.status === 'approved');
    const today = new Date().toISOString().slice(0, 10);

    return `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">نشر تبليغ أو كتاب رسمي جديد</h3>
          <button type="button" class="btn btn-outline btn-sm" data-admin-section="announcements">العودة للتبليغات</button>
        </div>
        <div class="card-body">
          <form id="publish-form">
            <div class="form-group">
              <label class="form-label">عنوان التبليغ / موضوع الكتاب الرسمي *</label>
              <input type="text" name="title" class="form-control" required placeholder="مثال: تعميم بشأن الدوام الرسمي" />
            </div>

            <div class="form-grid-3">
              <div class="form-group">
                <label class="form-label">التصنيف</label>
                <select name="category" class="form-control">
                  <option value="كتاب رسمي">كتاب رسمي</option>
                  <option value="تبليغ عام">تبليغ عام</option>
                  <option value="تعميم">تعميم</option>
                  <option value="أمر إداري">أمر إداري</option>
                  <option value="عاجل">عاجل</option>
                </select>
              </div>
              <div class="form-group">
                <label class="form-label">درجة الأهمية</label>
                <select name="priority" class="form-control">
                  <option value="normal">عادي (رسمي)</option>
                  <option value="important">مهم</option>
                  <option value="urgent">عاجل جداً</option>
                </select>
              </div>
              <div class="form-group">
                <label class="form-label">الجهة المصدرة (اختياري)</label>
                <input type="text" name="issuer" class="form-control" placeholder="مثال: مكتب المدير العام" />
              </div>
            </div>

            <div class="form-grid-2">
              <div class="form-group">
                <label class="form-label">رقم الكتاب الرسمي (اختياري)</label>
                <input type="text" name="doc_number" class="form-control" placeholder="مثال: 142/أ/2026" />
              </div>
              <div class="form-group">
                <label class="form-label">تاريخ الكتاب الرسمي (اختياري)</label>
                <input type="date" name="doc_date" class="form-control" value="${today}" />
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">نص التبليغ</label>
              <textarea name="body" class="form-control" rows="5" placeholder="اكتب تفاصيل التبليغ أو ملخص الكتاب الرسمي..."></textarea>
            </div>

            <div class="form-group">
              <label class="form-label">نطاق الاستهداف السري</label>
              <select name="target_type" id="publish-target-type" class="form-control">
                <option value="all" ${state.publishTargetType === 'all' ? 'selected' : ''}>جميع الأعضاء المعتمدين (${approvedUsers.length})</option>
                <option value="groups" ${state.publishTargetType === 'groups' ? 'selected' : ''}>كروبات / مجموعات سرية محددة</option>
                <option value="users" ${state.publishTargetType === 'users' ? 'selected' : ''}>أعضاء محددون بالاسم</option>
              </select>
            </div>

            ${state.publishTargetType === 'groups' ? `
              <div class="form-group">
                <label class="form-label">اختر الكروبات السرية:</label>
                ${state.adminGroups.length === 0 ? '<p class="form-hint">لا توجد كروبات سرية بعد.</p>' : `
                  <div class="picker-box">
                    ${state.adminGroups.map((g) => `
                      <label class="picker-item">
                        <input type="checkbox" name="target_group_ids" value="${esc(g.id)}" />
                        <span><strong>${esc(g.name)}</strong> (${g.member_count} عضو)</span>
                      </label>
                    `).join('')}
                  </div>
                `}
              </div>
            ` : ''}

            ${state.publishTargetType === 'users' ? `
              <div class="form-group">
                <label class="form-label">اختر الأعضاء:</label>
                ${approvedUsers.length === 0 ? '<p class="form-hint">لا يوجد أعضاء معتمدون بعد.</p>' : `
                  <div class="picker-box">
                    ${approvedUsers.map((u) => `
                      <label class="picker-item">
                        <input type="checkbox" name="target_user_ids" value="${esc(u.id)}" />
                        <span><strong>${esc(u.full_name)}</strong><br/><small style="color:var(--slate-500);">${esc(u.email)}</small></span>
                      </label>
                    `).join('')}
                  </div>
                `}
              </div>
            ` : ''}

            <div class="form-group">
              <label class="form-label">إرفاق الكتب الرسمية (PDF، Word، Excel، صور — حتى 10 ملفات)</label>
              <div class="dropzone" id="publish-dropzone">
                <div style="font-weight:700;">اضغط لاختيار ملفات الكتب الرسمية أو اسحبها هنا</div>
                <div class="form-hint">الحد الأقصى ${esc(state.config.max_upload_mb || 25)} ميجابايت — محمية ولا يصل إليها إلا المصرح لهم</div>
                <input type="file" id="publish-file-input" multiple class="hidden" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.webp,.txt" />
              </div>
              ${state.publishFiles.length > 0 ? `
                <div class="file-chip-list">
                  ${state.publishFiles.map((f, i) => `
                    <div class="file-chip">
                      <span><strong>${esc(f.name)}</strong> (${formatSize(f.size)})</span>
                      <button type="button" class="btn btn-ghost btn-sm" data-remove-file="${i}">✕ إزالة</button>
                    </div>
                  `).join('')}
                </div>
              ` : ''}
            </div>

            <div class="form-group">
              <label class="checkbox-line">
                <input type="checkbox" name="send_email" checked />
                إرسال إشعار بريد إلكتروني فردي لكل عضو مستهدف فور النشر
              </label>
            </div>

            <button type="submit" class="btn btn-primary" style="min-width:220px;">نشر التبليغ وإرسال الإشعارات</button>
          </form>
        </div>
      </div>
    `;
  }

  function renderAdminSubscribersSection() {
    const q = state.userSearch.trim().toLowerCase();
    const groupMap = new Map(state.adminGroups.map((g) => [g.id, g.name]));
    const filtered = state.adminUsers.filter((u) => {
      if (state.userStatusFilter !== 'all' && u.status !== state.userStatusFilter) return false;
      if (q) {
        const hay = `${u.full_name} ${u.email} ${u.phone} ${u.department || ''} ${u.department_note || ''} ${u.id_type || ''} ${u.id_number || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">الأعضاء وطلبات الانضمام (${state.adminUsers.length})</h3>
          <button type="button" class="btn btn-primary btn-sm" id="btn-open-add-user">+ إضافة عضو يدوياً</button>
        </div>
        <div class="card-body">
          <div class="filter-bar">
            <div class="search-input-wrap">
              <input type="search" id="admin-user-search" class="form-control" value="${esc(state.userSearch)}" placeholder="ابحث بالاسم الرباعي، القسم، رقم الهوية، أو البريد..." />
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${[
                ['all', 'الكل'],
                ['pending', 'بانتظار الموافقة'],
                ['approved', 'المعتمدون'],
                ['suspended', 'المعلقون']
              ].map(([k, lbl]) => `
                <button type="button" class="pill-btn ${state.userStatusFilter === k ? 'active' : ''}" data-user-filter="${k}">${lbl}</button>
              `).join('')}
            </div>
          </div>

          ${filtered.length === 0 ? `
            <div class="empty-state"><p>لا يوجد أعضاء في هذا القسم حالياً.</p></div>
          ` : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>العضو</th>
                    <th>القسم والهوية</th>
                    <th>الكروبات السرية</th>
                    <th>الحالة</th>
                    <th>التاريخ</th>
                    <th>إجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered.map((u) => {
                    const st = statusInfo(u.status);
                    const gNames = (u.group_ids || []).map((gid) => groupMap.get(gid)).filter(Boolean);
                    return `
                      <tr>
                        <td>
                          <strong>${esc(u.full_name)}</strong>
                          <div style="font-size:12px;color:var(--slate-500);">${esc(u.email)}</div>
                          ${u.phone ? `<div style="font-size:12px;color:var(--slate-500);">${esc(u.phone)}</div>` : ''}
                        </td>
                        <td style="font-size:12.5px;">
                          ${(u.department || u.department_note) ? `<div><strong>القسم:</strong> ${esc(u.department || u.department_note)}</div>` : ''}
                          ${(u.id_type || u.id_number) ? `<div style="margin-top:3px;"><span class="badge badge-slate">${esc(u.id_type || 'الهوية')}</span> <strong>${esc(u.id_number || '')}</strong></div>` : ''}
                          ${u.has_id_document ? `<div style="margin-top:5px;"><a class="btn btn-outline btn-sm" href="/api/admin/users/${esc(u.id)}/id-document" target="_blank" rel="noopener">عرض صورة الهوية</a></div>` : ''}
                        </td>
                        <td>
                          ${gNames.length === 0 ? '<span style="color:var(--slate-500);font-size:12px;">الكروب العام فقط</span>' : gNames.map((n) => `<span class="badge badge-navy" style="margin:2px;">${esc(n)}</span>`).join('')}
                        </td>
                        <td><span class="badge ${st.cls}">${st.label}</span></td>
                        <td style="font-size:12px;white-space:nowrap;">${formatDate(u.created_at)}</td>
                        <td>
                          <div style="display:flex;gap:5px;flex-wrap:wrap;">
                            ${u.status === 'pending' ? `<button type="button" class="btn btn-emerald btn-sm" data-approve-user="${esc(u.id)}">موافقة</button>` : ''}
                            ${u.status === 'approved' ? `<button type="button" class="btn btn-primary btn-sm" data-jump-user-chat="${esc(u.id)}">مراسلة</button>` : ''}
                            ${u.status === 'approved' ? `<button type="button" class="btn btn-outline btn-sm" data-suspend-user="${esc(u.id)}">تعليق</button>` : ''}
                            ${u.status === 'suspended' ? `<button type="button" class="btn btn-emerald btn-sm" data-approve-user="${esc(u.id)}">تفعيل</button>` : ''}
                            <button type="button" class="btn btn-outline btn-sm" data-edit-user="${esc(u.id)}">تعديل</button>
                            <button type="button" class="btn btn-danger btn-sm" data-delete-user="${esc(u.id)}">حذف</button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      </div>
    `;
  }

  function renderAdminGroupsSection() {
    return `
      <div class="card" style="margin-bottom:16px;">
        <div class="card-header">
          <h3 class="card-title">إنشاء كروب / مجموعة سرية جديدة</h3>
        </div>
        <div class="card-body">
          <form id="create-group-form" class="form-grid-3" style="align-items:end;">
            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label">اسم الكروب / القسم السري *</label>
              <input type="text" name="name" class="form-control" required placeholder="مثال: رؤساء الأقسام" />
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label">وصف مختصر (اختياري)</label>
              <input type="text" name="description" class="form-control" placeholder="ملاحظة للأدمن فقط" />
            </div>
            <div>
              <button type="submit" class="btn btn-primary btn-block">إنشاء الكروب</button>
            </div>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">الكروبات السرية الحالية (${state.adminGroups.length})</h3>
          <span class="badge badge-emerald">لا يعلم أي عضو بوجود باقي الأعضاء</span>
        </div>
        <div class="card-body">
          ${state.adminGroups.length === 0 ? `
            <div class="empty-state"><p>لم تقم بإنشاء كروبات سرية بعد.</p></div>
          ` : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>اسم الكروب</th>
                    <th>الوصف</th>
                    <th>عدد الأعضاء</th>
                    <th>إجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  ${state.adminGroups.map((g) => `
                    <tr>
                      <td><strong>${esc(g.name)}</strong></td>
                      <td>${esc(g.description || '—')}</td>
                      <td><span class="badge badge-navy">${g.member_count} عضو</span></td>
                      <td>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                          <button type="button" class="btn btn-primary btn-sm" data-open-group-chat="${esc(g.id)}">فتح المحادثة</button>
                          <button type="button" class="btn btn-outline btn-sm" data-manage-group="${esc(g.id)}">إدارة الأعضاء</button>
                          <button type="button" class="btn btn-danger btn-sm" data-delete-group="${esc(g.id)}">حذف</button>
                        </div>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      </div>
    `;
  }

  function renderAdminSettingsSection() {
    const s = state.adminSettings || {};
    return `
      <div class="card" style="margin-bottom:16px;">
        <div class="card-header">
          <h3 class="card-title">إعدادات البوابة وإشعارات البريد الإلكتروني</h3>
        </div>
        <div class="card-body">
          <form id="settings-form">
            <div class="form-grid-2">
              <div class="form-group">
                <label class="form-label">اسم البوابة</label>
                <input type="text" name="site_name" class="form-control" value="${esc(s.site_name || '')}" required />
              </div>
              <div class="form-group">
                <label class="form-label">رابط الموقع</label>
                <input type="url" name="site_url" class="form-control" value="${esc(s.site_url || '')}" />
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">الوصف الفرعي للبوابة</label>
              <input type="text" name="site_subtitle" class="form-control" value="${esc(s.site_subtitle || '')}" />
            </div>
            <div class="form-group">
              <label class="checkbox-line">
                <input type="checkbox" name="allow_self_registration" ${s.allow_self_registration ? 'checked' : ''} />
                السماح للأعضاء الجدد بإرسال طلبات انضمام ذاتية (بانتظار موافقة الأدمن)
              </label>
            </div>

            <hr style="border:none;border-top:1px solid var(--slate-200);margin:18px 0;" />

            <div class="form-group">
              <label class="checkbox-line">
                <input type="checkbox" name="smtp_enabled" ${s.smtp_enabled ? 'checked' : ''} />
                تفعيل إرسال إشعارات البريد الإلكتروني للأعضاء
              </label>
            </div>
            <div class="form-group">
              <label class="form-label">اسم المرسل الظاهر في البريد</label>
              <input type="text" name="smtp_from_name" class="form-control" value="${esc(s.smtp_from_name || '')}" />
            </div>

            <div style="display:flex;gap:10px;flex-wrap:wrap;">
              <button type="submit" class="btn btn-primary">حفظ الإعدادات</button>
              <button type="button" class="btn btn-emerald" id="btn-test-email">إرسال رسالة اختبار لبريدي</button>
            </div>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">سجل إشعارات البريد الأخيرة (${state.adminEmailLogs.length})</h3>
        </div>
        <div class="card-body">
          ${state.adminEmailLogs.length === 0 ? '<p style="margin:0;color:var(--slate-500);">لا توجد إشعارات مرسلة بعد.</p>' : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>المستلم</th>
                    <th>الموضوع</th>
                    <th>حالة البريد</th>
                    <th>الوقت</th>
                    <th>إجراء</th>
                  </tr>
                </thead>
                <tbody>
                  ${state.adminEmailLogs.slice(0, 40).map((log) => {
                    const es = emailStatusInfo(log.email_status);
                    return `
                      <tr>
                        <td>
                          <strong>${esc(log.recipient_name || '—')}</strong>
                          <div style="font-size:12px;color:var(--slate-500);">${esc(log.recipient_email || '')}</div>
                        </td>
                        <td>${esc(log.title)}</td>
                        <td>
                          <span class="badge ${es.cls}">${es.label}</span>
                          ${log.email_error ? `<div style="font-size:11.5px;color:var(--red-600);margin-top:3px;">${esc(log.email_error)}</div>` : ''}
                        </td>
                        <td style="font-size:12px;white-space:nowrap;">${formatDate(log.created_at)}</td>
                        <td>
                          ${log.announcement_id ? `<button type="button" class="btn btn-outline btn-sm" data-resend-notif="${esc(log.id)}">إعادة إرسال</button>` : '—'}
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      </div>
    `;
  }

  function bindAdminEvents() {
    document.getElementById('btn-logout')?.addEventListener('click', handleLogout);
    document.getElementById('btn-change-pw')?.addEventListener('click', openChangePasswordModal);
    document.getElementById('btn-enable-admin-push')?.addEventListener('click', handleEnablePhonePush);
    document.getElementById('btn-enable-admin-push-banner')?.addEventListener('click', handleEnablePhonePush);
    document.getElementById('btn-test-phone-push')?.addEventListener('click', handleTestPhonePush);
    document.getElementById('btn-mobile-back')?.addEventListener('click', () => {
      state.mobileChatOpen = false;
      render();
    });

    appEl.querySelectorAll('[data-admin-section]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.adminSection = btn.getAttribute('data-admin-section');
        if (state.adminSection === 'settings') {
          await loadAdminSettingsAndLogs();
        } else {
          await loadAdminCoreData();
          if (state.adminSection === 'chats') {
            if (state.adminSelectedChatMode === 'group') {
              await loadAdminGroupConversation(state.adminSelectedGroupKey || 'all');
            } else if (state.adminSelectedThreadUserId) {
              await loadAdminThreadConversation(state.adminSelectedThreadUserId);
            } else {
              await loadAdminGroupConversation('all');
            }
          }
        }
        render();
      });
    });

    document.getElementById('btn-open-compose-msg')?.addEventListener('click', openComposeMessageModal);
    document.getElementById('btn-open-compose-msg-empty')?.addEventListener('click', openComposeMessageModal);
    document.getElementById('btn-open-add-user')?.addEventListener('click', openAddUserModal);

    const tSearch = document.getElementById('admin-thread-search');
    tSearch?.addEventListener('input', (e) => {
      state.adminThreadSearch = e.target.value;
      render();
      const el = document.getElementById('admin-thread-search');
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });

    appEl.querySelectorAll('[data-select-group], [data-open-group-chat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const gKey = btn.getAttribute('data-select-group') || btn.getAttribute('data-open-group-chat');
        state.adminSection = 'chats';
        state.mobileChatOpen = true;
        await loadAdminGroupConversation(gKey);
        render();
      });
    });

    appEl.querySelectorAll('[data-select-thread], [data-jump-user-chat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-select-thread') || btn.getAttribute('data-jump-user-chat');
        state.adminSection = 'chats';
        state.mobileChatOpen = true;
        await loadAdminThreadConversation(uid);
        render();
      });
    });

    document.getElementById('btn-refresh-admin-thread')?.addEventListener('click', async () => {
      if (state.adminSelectedChatMode === 'group') {
        await Promise.all([loadAdminMessageThreads(), loadAdminGroupConversation(state.adminSelectedGroupKey || 'all')]);
      } else if (state.adminSelectedThreadUserId) {
        await loadAdminThreadConversation(state.adminSelectedThreadUserId);
      }
      render();
    });

    const grpForm = document.getElementById('admin-group-reply-form');
    const grpInput = document.getElementById('admin-group-input');
    if (grpInput && grpForm) {
      grpInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          grpForm.requestSubmit();
        }
      });
    }
    if (grpForm && state.adminSelectedChatMode === 'group') {
      grpForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = grpForm.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
          const rawFd = new FormData(grpForm);
          const fd = new FormData();
          fd.append('body', rawFd.get('body') || '');
          const gKey = state.adminSelectedGroupKey || 'all';
          if (gKey === 'all') {
            fd.append('target_type', 'all');
          } else {
            fd.append('target_type', 'groups');
            fd.append('target_group_ids', JSON.stringify([gKey]));
          }
          fd.append('send_email', grpForm.querySelector('input[name="send_email"]').checked ? 'true' : 'false');
          const attFile = rawFd.get('attachment');
          if (attFile && attFile.size > 0) fd.append('attachment', attFile);

          const res = await api('/api/admin/messages/send', { method: 'POST', body: fd });
          await Promise.all([loadAdminMessageThreads(), loadAdminGroupConversation(gKey)]);
          showToast(res.message, 'success');
          render();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }

    const replyForm = document.getElementById('admin-reply-form');
    const replyInput = document.getElementById('admin-reply-input');
    if (replyInput && replyForm) {
      replyInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          replyForm.requestSubmit();
        }
      });
    }
    if (replyForm && state.adminSelectedThreadUserId) {
      replyForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = replyForm.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
          const rawFd = new FormData(replyForm);
          const fd = new FormData();
          fd.append('body', rawFd.get('body') || '');
          fd.append('target_type', 'users');
          fd.append('target_user_ids', JSON.stringify([state.adminSelectedThreadUserId]));
          fd.append('send_email', replyForm.querySelector('input[name="send_email"]').checked ? 'true' : 'false');
          const attFile = rawFd.get('attachment');
          if (attFile && attFile.size > 0) fd.append('attachment', attFile);

          const res = await api('/api/admin/messages/send', { method: 'POST', body: fd });
          await loadAdminThreadConversation(state.adminSelectedThreadUserId);
          showToast(res.message, 'success');
          render();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }

    // Subscribers actions
    appEl.querySelectorAll('[data-approve-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await api(`/api/admin/users/${btn.getAttribute('data-approve-user')}`, {
            method: 'PATCH',
            body: { status: 'approved' }
          });
          showToast(res.message || 'تمت الموافقة وتفعيل حساب العضو.', res.email_result?.status === 'failed' ? 'error' : 'success');
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    appEl.querySelectorAll('[data-suspend-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/admin/users/${btn.getAttribute('data-suspend-user')}`, {
            method: 'PATCH',
            body: { status: 'suspended' }
          });
          showToast('تم تعليق حساب العضو.', 'info');
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    appEl.querySelectorAll('[data-edit-user]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const u = state.adminUsers.find((x) => x.id === btn.getAttribute('data-edit-user'));
        if (u) openEditUserModal(u);
      });
    });

    appEl.querySelectorAll('[data-delete-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('هل أنت متأكد من حذف هذا العضو نهائياً؟')) return;
        try {
          await api(`/api/admin/users/${btn.getAttribute('data-delete-user')}`, { method: 'DELETE' });
          showToast('تم حذف العضو بنجاح.', 'success');
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    const uSearch = document.getElementById('admin-user-search');
    uSearch?.addEventListener('input', (e) => {
      state.userSearch = e.target.value;
      render();
      const el = document.getElementById('admin-user-search');
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });

    appEl.querySelectorAll('[data-user-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.userStatusFilter = btn.getAttribute('data-user-filter');
        render();
      });
    });

    // Publish Official Document form
    document.getElementById('publish-target-type')?.addEventListener('change', (e) => {
      state.publishTargetType = e.target.value;
      render();
    });

    const dropzone = document.getElementById('publish-dropzone');
    const fileInput = document.getElementById('publish-file-input');
    if (dropzone && fileInput) {
      dropzone.addEventListener('click', () => fileInput.click());
      dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        if (e.dataTransfer?.files?.length) {
          state.publishFiles = [...state.publishFiles, ...Array.from(e.dataTransfer.files)].slice(0, 10);
          render();
        }
      });
      fileInput.addEventListener('change', (e) => {
        if (e.target.files?.length) {
          state.publishFiles = [...state.publishFiles, ...Array.from(e.target.files)].slice(0, 10);
          render();
        }
      });
    }

    appEl.querySelectorAll('[data-remove-file]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.publishFiles.splice(Number(btn.getAttribute('data-remove-file')), 1);
        render();
      });
    });

    const pubForm = document.getElementById('publish-form');
    if (pubForm) {
      pubForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = pubForm.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
          const rawFd = new FormData(pubForm);
          const fd = new FormData();
          fd.append('title', rawFd.get('title') || '');
          fd.append('body', rawFd.get('body') || '');
          fd.append('category', rawFd.get('category') || 'تبليغ عام');
          fd.append('priority', rawFd.get('priority') || 'normal');
          fd.append('issuer', rawFd.get('issuer') || '');
          fd.append('doc_number', rawFd.get('doc_number') || '');
          fd.append('doc_date', rawFd.get('doc_date') || '');
          fd.append('target_type', rawFd.get('target_type') || 'all');
          fd.append('send_email', pubForm.querySelector('input[name="send_email"]').checked ? 'true' : 'false');
          fd.append('target_group_ids', JSON.stringify(rawFd.getAll('target_group_ids')));
          fd.append('target_user_ids', JSON.stringify(rawFd.getAll('target_user_ids')));
          for (const file of state.publishFiles) fd.append('attachments', file);

          const res = await api('/api/admin/announcements', { method: 'POST', body: fd });
          state.publishFiles = [];
          state.publishTargetType = 'all';
          showToast(res.message, 'success');
          state.adminSection = 'announcements';
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }

    appEl.querySelectorAll('[data-open-receipts]').forEach((btn) => {
      btn.addEventListener('click', () => openReceiptsModal(btn.getAttribute('data-open-receipts')));
    });

    appEl.querySelectorAll('[data-delete-ann]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('هل أنت متأكد من حذف هذا التبليغ وجميع مرفقاته؟')) return;
        try {
          await api(`/api/admin/announcements/${btn.getAttribute('data-delete-ann')}`, { method: 'DELETE' });
          showToast('تم حذف التبليغ بنجاح.', 'success');
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    const createGrpForm = document.getElementById('create-group-form');
    if (createGrpForm) {
      createGrpForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(createGrpForm);
        try {
          await api('/api/admin/groups', {
            method: 'POST',
            body: { name: fd.get('name'), description: fd.get('description') }
          });
          showToast('تم إنشاء الكروب السري بنجاح.', 'success');
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    appEl.querySelectorAll('[data-manage-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const g = state.adminGroups.find((x) => x.id === btn.getAttribute('data-manage-group'));
        if (g) openManageGroupModal(g);
      });
    });

    appEl.querySelectorAll('[data-delete-group]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('هل تريد حذف هذا الكروب السري؟ (لن يُحذف الأعضاء أنفسهم)')) return;
        try {
          await api(`/api/admin/groups/${btn.getAttribute('data-delete-group')}`, { method: 'DELETE' });
          showToast('تم حذف الكروب بنجاح.', 'success');
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    const setForm = document.getElementById('settings-form');
    if (setForm) {
      setForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(setForm);
        try {
          const res = await api('/api/admin/settings', {
            method: 'PUT',
            body: {
              site_name: fd.get('site_name'),
              site_subtitle: fd.get('site_subtitle'),
              site_url: fd.get('site_url'),
              allow_self_registration: setForm.querySelector('input[name="allow_self_registration"]').checked,
              smtp_enabled: setForm.querySelector('input[name="smtp_enabled"]').checked,
              smtp_from_name: fd.get('smtp_from_name')
            }
          });
          state.adminSettings = res.settings;
          await loadPublicConfig();
          showToast(res.message, 'success');
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    document.getElementById('btn-test-email')?.addEventListener('click', async () => {
      const target = window.prompt('أدخل البريد الإلكتروني لإرسال رسالة الاختبار إليه:', state.user.email);
      if (!target) return;
      try {
        const res = await api('/api/admin/settings/test-email', {
          method: 'POST',
          body: { email: target }
        });
        showToast(res.message, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    appEl.querySelectorAll('[data-resend-notif]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const res = await api(`/api/admin/notifications/${btn.getAttribute('data-resend-notif')}/resend`, { method: 'POST' });
          showToast(res.message, res.result?.status === 'failed' ? 'error' : 'info');
          await loadAdminSettingsAndLogs();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  // ===== Admin Modals =====
  function openComposeMessageModal() {
    const approvedUsers = state.adminUsers.filter((u) => u.status === 'approved');
    const targetType = state.adminComposeTargetType || 'all';

    openModal(`
      <div class="modal-header">
        <h3>رسالة جديدة (تصل لكل عضو بشكل مستقل)</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
      </div>
      <form id="compose-msg-form">
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">المرسل إليهم</label>
            <select name="target_type" id="compose-target-type" class="form-control">
              <option value="all" ${targetType === 'all' ? 'selected' : ''}>جميع الأعضاء المعتمدين (${approvedUsers.length})</option>
              <option value="groups" ${targetType === 'groups' ? 'selected' : ''}>كروبات سرية محددة</option>
              <option value="users" ${targetType === 'users' ? 'selected' : ''}>أعضاء محددون بالاسم</option>
            </select>
            <div class="form-hint">تصل الرسالة لكل عضو في محادثته الفردية الخاصة دون علم الآخرين، ويرد كل عضو بشكل مستقل.</div>
          </div>

          ${targetType === 'groups' ? `
            <div class="form-group">
              <label class="form-label">اختر الكروبات:</label>
              ${state.adminGroups.length === 0 ? '<p class="form-hint">لا توجد كروبات سرية بعد.</p>' : `
                <div class="picker-box">
                  ${state.adminGroups.map((g) => `
                    <label class="picker-item">
                      <input type="checkbox" name="target_group_ids" value="${esc(g.id)}" />
                      <span><strong>${esc(g.name)}</strong> (${g.member_count} عضو)</span>
                    </label>
                  `).join('')}
                </div>
              `}
            </div>
          ` : ''}

          ${targetType === 'users' ? `
            <div class="form-group">
              <label class="form-label">اختر الأعضاء:</label>
              ${approvedUsers.length === 0 ? '<p class="form-hint">لا يوجد أعضاء معتمدون بعد.</p>' : `
                <div class="picker-box">
                  ${approvedUsers.map((u) => `
                    <label class="picker-item">
                      <input type="checkbox" name="target_user_ids" value="${esc(u.id)}" />
                      <span><strong>${esc(u.full_name)}</strong><br/><small style="color:var(--slate-500);">${esc(u.department || u.email)}</small></span>
                    </label>
                  `).join('')}
                </div>
              `}
            </div>
          ` : ''}

          <div class="form-group">
            <label class="form-label">نص الرسالة *</label>
            <textarea name="body" class="form-control" rows="4" placeholder="اكتب رسالتك هنا..."></textarea>
          </div>

          <div class="form-group">
            <label class="form-label">إرفاق ملف (اختياري)</label>
            <input type="file" name="attachment" class="form-control" accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.webp,.txt" />
          </div>

          <div class="form-group" style="margin-bottom:0;">
            <label class="checkbox-line">
              <input type="checkbox" name="send_email" checked />
              إرسال إشعار بريدي فردي لكل عضو مستهدف
            </label>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" data-close-modal>إلغاء</button>
          <button type="submit" class="btn btn-primary">إرسال</button>
        </div>
      </form>
    `);

    document.getElementById('compose-target-type')?.addEventListener('change', (e) => {
      state.adminComposeTargetType = e.target.value;
      openComposeMessageModal();
    });

    document.getElementById('compose-msg-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const rawFd = new FormData(e.target);
        const fd = new FormData();
        fd.append('body', rawFd.get('body') || '');
        fd.append('target_type', rawFd.get('target_type') || 'all');
        fd.append('target_group_ids', JSON.stringify(rawFd.getAll('target_group_ids')));
        fd.append('target_user_ids', JSON.stringify(rawFd.getAll('target_user_ids')));
        fd.append('send_email', e.target.querySelector('input[name="send_email"]').checked ? 'true' : 'false');
        const attFile = rawFd.get('attachment');
        if (attFile && attFile.size > 0) fd.append('attachment', attFile);

        const res = await api('/api/admin/messages/send', { method: 'POST', body: fd });
        closeModal();
        showToast(res.message, 'success');
        await loadAdminMessageThreads();
        if (state.adminSelectedChatMode === 'group') {
          await loadAdminGroupConversation(state.adminSelectedGroupKey || 'all');
        } else if (state.adminSelectedThreadUserId) {
          await loadAdminThreadConversation(state.adminSelectedThreadUserId);
        }
        render();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  function openAddUserModal() {
    openModal(`
      <div class="modal-header">
        <h3>إضافة عضو جديد يدوياً</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
      </div>
      <form id="add-user-form">
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">الاسم الرباعي واللقب *</label>
            <input type="text" name="full_name" class="form-control" required />
          </div>
          <div class="form-group">
            <label class="form-label">القسم *</label>
            <input type="text" name="department" class="form-control" required />
          </div>
          <div class="form-grid-2">
            <div class="form-group">
              <label class="form-label">نوع الهوية</label>
              <select name="id_type" class="form-control">
                <option value="الهوية الوزارية">الهوية الوزارية</option>
                <option value="البطاقة الموحدة">البطاقة الموحدة</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">رقم الهوية / البطاقة</label>
              <input type="text" name="id_number" class="form-control" />
            </div>
          </div>
          <div class="form-group">
            <label class="form-label">البريد الإلكتروني *</label>
            <input type="email" name="email" class="form-control" required />
          </div>
          <div class="form-grid-2">
            <div class="form-group">
              <label class="form-label">رقم الهاتف (اختياري)</label>
              <input type="text" name="phone" class="form-control" />
            </div>
            <div class="form-group">
              <label class="form-label">كلمة المرور الأولية *</label>
              <input type="text" name="password" class="form-control" required minlength="6" />
            </div>
          </div>
          ${state.adminGroups.length > 0 ? `
            <div class="form-group">
              <label class="form-label">إضافة إلى كروبات سرية (اختياري):</label>
              <div class="picker-box">
                ${state.adminGroups.map((g) => `
                  <label class="picker-item">
                    <input type="checkbox" name="group_ids" value="${esc(g.id)}" />
                    <span>${esc(g.name)}</span>
                  </label>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" data-close-modal>إلغاء</button>
          <button type="submit" class="btn btn-emerald">حفظ وتفعيل العضو</button>
        </div>
      </form>
    `);

    document.getElementById('add-user-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await api('/api/admin/users', {
          method: 'POST',
          body: {
            full_name: fd.get('full_name'),
            department: fd.get('department'),
            id_type: fd.get('id_type'),
            id_number: fd.get('id_number'),
            email: fd.get('email'),
            phone: fd.get('phone'),
            password: fd.get('password'),
            group_ids: fd.getAll('group_ids')
          }
        });
        closeModal();
        showToast(res.message, 'success');
        await loadAdminCoreData();
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function openEditUserModal(user) {
    const userGroups = new Set(user.group_ids || []);
    openModal(`
      <div class="modal-header">
        <h3>تعديل بيانات العضو</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
      </div>
      <form id="edit-user-form">
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">الاسم الرباعي واللقب</label>
            <input type="text" name="full_name" class="form-control" value="${esc(user.full_name)}" required />
          </div>
          <div class="form-group">
            <label class="form-label">القسم</label>
            <input type="text" name="department" class="form-control" value="${esc(user.department || user.department_note || '')}" />
          </div>
          <div class="form-grid-2">
            <div class="form-group">
              <label class="form-label">نوع الهوية</label>
              <select name="id_type" class="form-control">
                <option value="الهوية الوزارية" ${user.id_type === 'الهوية الوزارية' ? 'selected' : ''}>الهوية الوزارية</option>
                <option value="البطاقة الموحدة" ${user.id_type === 'البطاقة الموحدة' ? 'selected' : ''}>البطاقة الموحدة</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">رقم الهوية / البطاقة</label>
              <input type="text" name="id_number" class="form-control" value="${esc(user.id_number || '')}" />
            </div>
          </div>
          <div class="form-grid-2">
            <div class="form-group">
              <label class="form-label">رقم الهاتف</label>
              <input type="text" name="phone" class="form-control" value="${esc(user.phone || '')}" />
            </div>
            <div class="form-group">
              <label class="form-label">الحالة</label>
              <select name="status" class="form-control">
                <option value="approved" ${user.status === 'approved' ? 'selected' : ''}>معتمد</option>
                <option value="pending" ${user.status === 'pending' ? 'selected' : ''}>بانتظار الموافقة</option>
                <option value="suspended" ${user.status === 'suspended' ? 'selected' : ''}>معلّق</option>
              </select>
            </div>
          </div>
          <div class="form-group">
            <label class="form-label">تعيين كلمة مرور جديدة (اختياري)</label>
            <input type="text" name="new_password" class="form-control" minlength="6" />
          </div>
          ${state.adminGroups.length > 0 ? `
            <div class="form-group">
              <label class="form-label">الكروبات السرية التابع لها:</label>
              <div class="picker-box">
                ${state.adminGroups.map((g) => `
                  <label class="picker-item">
                    <input type="checkbox" name="group_ids" value="${esc(g.id)}" ${userGroups.has(g.id) ? 'checked' : ''} />
                    <span>${esc(g.name)}</span>
                  </label>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" data-close-modal>إلغاء</button>
          <button type="submit" class="btn btn-primary">حفظ التعديلات</button>
        </div>
      </form>
    `);

    document.getElementById('edit-user-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = {
        full_name: fd.get('full_name'),
        department: fd.get('department'),
        id_type: fd.get('id_type'),
        id_number: fd.get('id_number'),
        phone: fd.get('phone'),
        status: fd.get('status'),
        group_ids: fd.getAll('group_ids')
      };
      if (fd.get('new_password')) body.new_password = fd.get('new_password');
      try {
        await api(`/api/admin/users/${user.id}`, { method: 'PATCH', body });
        closeModal();
        showToast('تم تحديث بيانات العضو بنجاح.', 'success');
        await loadAdminCoreData();
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function openManageGroupModal(group) {
    const membersSet = new Set(group.member_ids || []);
    openModal(`
      <div class="modal-header">
        <h3>إدارة أعضاء الكروب السري: ${esc(group.name)}</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
      </div>
      <form id="manage-group-form">
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">اسم الكروب</label>
            <input type="text" name="name" class="form-control" value="${esc(group.name)}" required />
          </div>
          <div class="form-group">
            <label class="form-label">الوصف</label>
            <input type="text" name="description" class="form-control" value="${esc(group.description || '')}" />
          </div>
          <div class="form-group">
            <label class="form-label">اختر الأعضاء ضمن هذا الكروب السري:</label>
            ${state.adminUsers.length === 0 ? '<p class="form-hint">لا يوجد أعضاء بعد.</p>' : `
              <div class="picker-box">
                ${state.adminUsers.map((u) => `
                  <label class="picker-item">
                    <input type="checkbox" name="member_ids" value="${esc(u.id)}" ${membersSet.has(u.id) ? 'checked' : ''} />
                    <span><strong>${esc(u.full_name)}</strong><br/><small style="color:var(--slate-500);">${esc(u.department || u.email)}</small></span>
                  </label>
                `).join('')}
              </div>
            `}
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" data-close-modal>إلغاء</button>
          <button type="submit" class="btn btn-primary">حفظ الأعضاء</button>
        </div>
      </form>
    `);

    document.getElementById('manage-group-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api(`/api/admin/groups/${group.id}`, {
          method: 'PATCH',
          body: { name: fd.get('name'), description: fd.get('description'), member_ids: fd.getAll('member_ids') }
        });
        closeModal();
        showToast('تم حفظ أعضاء الكروب السري.', 'success');
        await loadAdminCoreData();
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  async function openReceiptsModal(annId) {
    try {
      const data = await api(`/api/admin/announcements/${annId}/receipts`);
      const rows = data.receipts || [];
      openModal(`
        <div class="modal-header">
          <h3>تقرير الاستلام والقراءة والتحميل — ${esc(data.announcement.title)}</h3>
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
        </div>
        <div class="modal-body">
          ${rows.length === 0 ? '<p style="color:var(--slate-500);">لا يوجد أعضاء معتمدون ضمن نطاق هذا التبليغ.</p>' : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>العضو</th>
                    <th>حالة الإشعار البريدي</th>
                    <th>الاطلاع</th>
                    <th>تنزيل الكتاب</th>
                    <th>إجراء</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map((r) => {
                    const es = emailStatusInfo(r.email_status);
                    return `
                      <tr>
                        <td>
                          <strong>${esc(r.full_name)}</strong>
                          <div style="font-size:12px;color:var(--slate-500);">${esc(r.email)}</div>
                        </td>
                        <td>
                          <span class="badge ${es.cls}">${es.label}</span>
                          ${r.email_error ? `<div style="font-size:11px;color:var(--red-600);margin-top:3px;">${esc(r.email_error)}</div>` : ''}
                        </td>
                        <td>
                          ${r.read_at ? `<span class="badge badge-emerald">قرأه</span><div style="font-size:11px;color:var(--slate-500);">${formatDate(r.read_at)}</div>` : '<span class="badge badge-slate">لم يقرأ بعد</span>'}
                        </td>
                        <td>
                          ${r.downloaded_at ? `<span class="badge badge-navy">تم التنزيل</span><div style="font-size:11px;color:var(--slate-500);">${formatDate(r.downloaded_at)}</div>` : '—'}
                        </td>
                        <td>
                          ${r.notification_id ? `<button type="button" class="btn btn-outline btn-sm" data-modal-resend="${esc(r.notification_id)}">إعادة إرسال</button>` : '—'}
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-primary" data-close-modal>إغلاق</button>
        </div>
      `, 'modal-lg');

      modalRoot.querySelectorAll('[data-modal-resend]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const res = await api(`/api/admin/notifications/${btn.getAttribute('data-modal-resend')}/resend`, { method: 'POST' });
            showToast(res.message, res.result?.status === 'failed' ? 'error' : 'info');
            await openReceiptsModal(annId);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function openChangePasswordModal() {
    const isAdmin = state.user && state.user.role === 'admin';
    openModal(`
      <div class="modal-header">
        <h3>${isAdmin ? 'تعديل بريد الأدمن وكلمة المرور' : 'تغيير كلمة المرور'}</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
      </div>
      <form id="change-pw-form">
        <div class="modal-body">
          ${isAdmin ? `
            <div class="form-group">
              <label class="form-label">البريد الإلكتروني للأدمن</label>
              <input type="email" name="new_email" class="form-control" value="${esc(state.user.email)}" required />
            </div>
          ` : ''}
          <div class="form-group">
            <label class="form-label">كلمة المرور الحالية *</label>
            <input type="password" name="current_password" class="form-control" required />
          </div>
          <div class="form-group">
            <label class="form-label">كلمة المرور الجديدة ${isAdmin ? '(اختياري)' : '(6 أحرف على الأقل)'}</label>
            <input type="password" name="new_password" class="form-control" ${isAdmin ? '' : 'required'} minlength="6" />
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" data-close-modal>إلغاء</button>
          <button type="submit" class="btn btn-primary">حفظ التغييرات</button>
        </div>
      </form>
    `, 'modal-sm');

    document.getElementById('change-pw-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const body = {
          current_password: fd.get('current_password'),
          new_password: fd.get('new_password') || ''
        };
        if (isAdmin) body.new_email = fd.get('new_email');
        const res = await api('/api/auth/change-password', { method: 'POST', body });
        if (res.user) state.user = res.user;
        closeModal();
        showToast(res.message, 'success');
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  async function handleLogout() {
    stopSSE();
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.user = null;
    state.mobileChatOpen = false;
    showToast('تم تسجيل الخروج بأمان.', 'info');
    render();
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-install-app]')) {
      triggerInstallApp();
    }
  });

  registerServiceWorker();
  init();
})();
