(() => {
  'use strict';

  const state = {
    config: {
      site_name: 'بوابة التبليغات والكتب الرسمية',
      site_subtitle: 'منصة رسمية آمنة للتبليغات والكتب الرسمية بخصوصية تامة',
      allow_self_registration: true
    },
    user: null,
    authTab: 'login',
    // Subscriber state
    announcements: [],
    notifications: [],
    unreadNotifCount: 0,
    notifDropdownOpen: false,
    subSearch: '',
    subCategory: 'الكل',
    subUnreadOnly: false,
    sseSource: null,
    // Admin state
    adminTab: 'overview',
    adminOverview: null,
    adminUsers: [],
    adminGroups: [],
    adminAnnouncements: [],
    adminEmailLogs: [],
    adminSettings: null,
    adminFirebase: null,
    userStatusFilter: 'all',
    userSearch: '',
    publishFiles: [],
    publishTargetType: 'all'
  };

  const appEl = document.getElementById('app');
  const modalRoot = document.getElementById('modal-root');
  const toastContainer = document.getElementById('toast-container');

  // ===== Utilities =====
  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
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

  function formatSize(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} بايت`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} ك.ب`;
    return `${(n / (1024 * 1024)).toFixed(2)} م.ب`;
  }

  function priorityInfo(p) {
    if (p === 'urgent') return { label: 'عاجل جداً', cls: 'badge-red' };
    if (p === 'important') return { label: 'مهم', cls: 'badge-amber' };
    return { label: 'عادي', cls: 'badge-navy' };
  }

  function statusInfo(s) {
    if (s === 'approved') return { label: 'معتمد', cls: 'badge-emerald' };
    if (s === 'pending') return { label: 'بانتظار الموافقة', cls: 'badge-amber' };
    return { label: 'معلّق', cls: 'badge-red' };
  }

  function emailStatusInfo(s) {
    if (s === 'sent') return { label: 'تم الإرسال بالبريد', cls: 'badge-emerald' };
    if (s === 'simulated') return { label: 'مسجّل (SMTP غير مفعّل)', cls: 'badge-amber' };
    if (s === 'failed') return { label: 'فشل الإرسال', cls: 'badge-red' };
    if (s === 'skipped') return { label: 'إشعار داخلي فقط', cls: 'badge-slate' };
    return { label: 'قيد الإرسال', cls: 'badge-navy' };
  }

  function showToast(message, type = 'info') {
    const div = document.createElement('div');
    div.className = `toast ${type}`;
    div.textContent = message;
    toastContainer.appendChild(div);
    setTimeout(() => {
      div.remove();
    }, 4500);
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

  // ===== SSE / Polling for Live Subscriber Notifications =====
  let pollTimer = null;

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

  function startSSE() {
    stopSSE();
    if (!state.user || state.user.role !== 'subscriber' || state.user.status !== 'approved') {
      return;
    }

    // On Vercel Serverless, use lightweight polling instead of long-lived SSE connections
    if (state.config.realtime_mode === 'poll') {
      pollTimer = setInterval(async () => {
        if (document.hidden) return;
        try {
          const prevUnread = state.unreadNotifCount;
          await loadSubscriberNotifications();
          if (state.unreadNotifCount > prevUnread) {
            await loadSubscriberAnnouncements();
            showToast('وصلك تبليغ / كتاب رسمي جديد!', 'info');
            render();
          }
        } catch {
          // ignore transient network glitches
        }
      }, 25000);
      return;
    }

    try {
      const es = new EventSource('/api/events');
      es.addEventListener('new_announcement', async (evt) => {
        try {
          const payload = JSON.parse(evt.data);
          showToast(`تبليغ جديد: ${payload.title}`, 'info');
          await Promise.all([loadSubscriberAnnouncements(), loadSubscriberNotifications()]);
          render();
        } catch {
          // ignore malformed event
        }
      });
      state.sseSource = es;
    } catch {
      // ignore if browser blocks SSE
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

  async function loadAdminCoreData() {
    const [ov, usersRes, groupsRes, annRes] = await Promise.all([
      api('/api/admin/overview'),
      api('/api/admin/users'),
      api('/api/admin/groups'),
      api('/api/admin/announcements')
    ]);
    state.adminOverview = ov;
    state.adminFirebase = ov.firebase;
    state.adminUsers = usersRes.users || [];
    state.adminGroups = groupsRes.groups || [];
    state.adminAnnouncements = annRes.announcements || [];
  }

  async function loadAdminSettingsAndLogs() {
    const [setRes, logsRes] = await Promise.all([
      api('/api/admin/settings'),
      api('/api/admin/email-logs')
    ]);
    state.adminSettings = setRes.settings;
    state.adminFirebase = setRes.firebase;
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
      if (state.adminTab === 'settings') {
        await loadAdminSettingsAndLogs();
      }
    } else if (state.user.status === 'approved') {
      await Promise.all([loadSubscriberAnnouncements(), loadSubscriberNotifications()]);
      startSSE();
    }
  }

  // ===== Render Dispatcher =====
  function render() {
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
      appEl.innerHTML = renderAdminView();
      bindAdminEvents();
      return;
    }

    appEl.innerHTML = renderSubscriberView();
    bindSubscriberEvents();
  }

  // =========================================================================
  // 1. AUTH VIEW (LOGIN + SELF-REGISTRATION)
  // =========================================================================
  function renderAuthView() {
    const canReg = state.config.allow_self_registration;
    const tab = canReg ? state.authTab : 'login';

    return `
      <div class="auth-wrapper">
        <div class="auth-card">
          <div class="auth-hero">
            <div class="auth-emblem">📜</div>
            <h1>${esc(state.config.site_name)}</h1>
            <p>${esc(state.config.site_subtitle)}</p>
            <div class="privacy-pill-auth">🔒 خصوصية تامة — لا أحد يعلم بالمشتركين الآخرين</div>
          </div>

          ${canReg ? `
          <div class="auth-tabs">
            <button type="button" class="auth-tab ${tab === 'login' ? 'active' : ''}" data-auth-tab="login">تسجيل الدخول</button>
            <button type="button" class="auth-tab ${tab === 'register' ? 'active' : ''}" data-auth-tab="register">طلب انضمام مشترك جديد</button>
          </div>` : ''}

          <div class="auth-body">
            ${tab === 'login' ? `
              <form id="login-form">
                <div class="form-group">
                  <label class="form-label">البريد الإلكتروني</label>
                  <input type="email" name="email" class="form-control" required placeholder="example@domain.com" autocomplete="email" />
                </div>
                <div class="form-group">
                  <label class="form-label">كلمة المرور</label>
                  <input type="password" name="password" class="form-control" required placeholder="••••••••" autocomplete="current-password" />
                </div>
                <button type="submit" class="btn btn-primary btn-block">دخول إلى البوابة</button>
              </form>
            ` : `
              <form id="register-form">
                <div class="form-group">
                  <label class="form-label">الاسم الكامل *</label>
                  <input type="text" name="full_name" class="form-control" required placeholder="الاسم الثلاثي أو الكامل" />
                </div>
                <div class="form-group">
                  <label class="form-label">البريد الإلكتروني * (تصلك عليه إشعارات التبليغات)</label>
                  <input type="email" name="email" class="form-control" required placeholder="name@example.com" />
                </div>
                <div class="form-group">
                  <label class="form-label">رقم الهاتف (اختياري — يراه الأدمن فقط)</label>
                  <input type="text" name="phone" class="form-control" placeholder="07xxxxxxxxx" />
                </div>
                <div class="form-group">
                  <label class="form-label">الجهة / القسم / ملاحظة للتعريف (تظهر للأدمن فقط)</label>
                  <input type="text" name="department_note" class="form-control" placeholder="مثال: الشعبة الإدارية أو المسمى الوظيفي" />
                </div>
                <div class="form-group">
                  <label class="form-label">كلمة المرور * (6 أحرف على الأقل)</label>
                  <input type="password" name="password" class="form-control" required minlength="6" placeholder="••••••••" />
                </div>
                <p class="form-hint" style="margin-bottom:14px;">
                  بعد التسجيل سيظهر طلبك لدى الأدمن فقط للموافقة عليه، ولن يتمكن أي مشترك آخر من رؤية اسمك أو بريدك الإلكتروني نهائياً.
                </p>
                <button type="submit" class="btn btn-emerald btn-block">إرسال طلب الانضمام</button>
              </form>
            `}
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
            body: {
              email: fd.get('email'),
              password: fd.get('password')
            }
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
          const res = await api('/api/auth/register', {
            method: 'POST',
            body: {
              full_name: fd.get('full_name'),
              email: fd.get('email'),
              phone: fd.get('phone'),
              department_note: fd.get('department_note'),
              password: fd.get('password')
            }
          });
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
            <div class="auth-emblem">⏳</div>
            <h1>طلبك قيد المراجعة</h1>
            <p>${esc(state.config.site_name)}</p>
          </div>
          <div class="auth-body">
            <div class="pending-icon">🔐</div>
            <h2 style="margin:0 0 10px;font-size:19px;">مرحباً ${esc(state.user.full_name)}</h2>
            <p style="color:var(--slate-500);margin:0 0 18px;font-size:14.5px;">
              تم استلام طلب انضمامك بالبريد الإلكتروني <strong>${esc(state.user.email)}</strong> وهو الآن بانتظار موافقة مدير النظام.
              فور الموافقة سيصلك إشعار عبر البريد الإلكتروني وتتمكن من رؤية التبليغات وتنزيل الكتب الرسمية الخاصة بك.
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
        showToast('الطلب ما زال بانتظار موافقة الأدمن.', 'info');
      }
      render();
    });
    document.getElementById('btn-logout')?.addEventListener('click', handleLogout);
  }

  // =========================================================================
  // 3. SUBSCRIBER PORTAL (ZERO VISIBILITY OF OTHER SUBSCRIBERS)
  // =========================================================================
  function renderSubscriberView() {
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
      <header class="topbar">
        <div class="topbar-inner">
          <div class="brand">
            <div class="brand-icon">📜</div>
            <div>
              <div class="brand-title">${esc(state.config.site_name)}</div>
              <div class="brand-sub">مرحباً، ${esc(state.user.full_name)}</div>
            </div>
          </div>
          <div class="topbar-actions">
            <button type="button" class="topbar-btn bell-btn" id="btn-toggle-notifs" title="الإشعارات">
              🔔 الإشعارات
              ${state.unreadNotifCount > 0 ? `<span class="bell-badge">${state.unreadNotifCount}</span>` : ''}
            </button>
            <button type="button" class="topbar-btn" id="btn-change-pw">🔑 كلمة المرور</button>
            <button type="button" class="topbar-btn" id="btn-logout">خروج</button>

            ${state.notifDropdownOpen ? renderNotifDropdown() : ''}
          </div>
        </div>
      </header>

      <main class="portal-container">
        <div class="privacy-banner">
          <span style="font-size:20px;">🛡️</span>
          <div>
            <strong>خصوصية وسرية تامة:</strong> التبليغات والكتب الرسمية المعروضة هنا خاصة بحسابك فقط، ولا يمكن لأي مشترك آخر معرفة وجودك أو الاطلاع على بياناتك.
          </div>
        </div>

        <div class="filter-bar">
          <div class="search-input-wrap">
            <input type="search" id="sub-search" class="form-control" value="${esc(state.subSearch)}" placeholder="ابحث بعنوان التبليغ، رقم الكتاب الرسمي، أو الجهة المصدرة..." />
          </div>
          <label class="checkbox-line">
            <input type="checkbox" id="sub-unread-only" ${state.subUnreadOnly ? 'checked' : ''} />
            غير المقروءة فقط
          </label>
          <button type="button" class="btn btn-outline btn-sm" id="btn-refresh-sub">🔄 تحديث</button>
        </div>

        <div class="category-pills">
          ${categories.map((cat) => `
            <button type="button" class="pill-btn ${state.subCategory === cat ? 'active' : ''}" data-sub-cat="${esc(cat)}">${esc(cat)}</button>
          `).join('')}
        </div>

        ${filtered.length === 0 ? `
          <div class="card empty-state">
            <div class="empty-state-icon">📭</div>
            <h3 style="margin:0 0 6px;">لا توجد تبليغات مطابقة حالياً</h3>
            <p style="margin:0;font-size:14px;">عند نشر أي تبليغ أو كتاب رسمي جديد سيصلك إشعار فوري هنا وعلى بريدك الإلكتروني.</p>
          </div>
        ` : `
          <div class="announcement-list">
            ${filtered.map(renderSubscriberCard).join('')}
          </div>
        `}
      </main>
    `;
  }

  function renderNotifDropdown() {
    return `
      <div class="notif-dropdown" id="notif-dropdown">
        <div class="notif-dropdown-header">
          <strong style="font-size:14px;">إشعاراتك الخاصة</strong>
          ${state.unreadNotifCount > 0 ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-read-all-notifs">تحديد الكل كمقروء</button>` : ''}
        </div>
        <div class="notif-list">
          ${state.notifications.length === 0 ? `
            <div style="padding:26px;text-align:center;color:var(--slate-500);font-size:13.5px;">لا توجد إشعارات بعد</div>
          ` : state.notifications.map((n) => `
            <div class="notif-item ${n.is_read ? '' : 'unread'}" data-open-notif="${esc(n.id)}" data-ann-id="${esc(n.announcement_id || '')}">
              <div class="notif-item-title">${esc(n.title)}</div>
              ${n.message ? `<div style="font-size:12.5px;color:var(--slate-700);margin-top:2px;">${esc(n.message)}</div>` : ''}
              <div class="notif-item-meta">${formatDate(n.created_at)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  function renderSubscriberCard(ann) {
    const p = priorityInfo(ann.priority);
    const attCount = (ann.attachments || []).length;
    return `
      <article class="ann-card priority-${esc(ann.priority)} ${ann.is_read ? '' : 'unread'}">
        <div class="ann-card-top">
          <div class="ann-badges">
            ${!ann.is_read ? '<span class="badge badge-emerald">جديد</span>' : ''}
            <span class="badge ${p.cls}">${p.label}</span>
            <span class="badge badge-slate">${esc(ann.category)}</span>
            <span class="badge badge-navy">${esc(ann.scope_label)}</span>
          </div>
          <span style="font-size:12.5px;color:var(--slate-500);">${formatDate(ann.created_at)}</span>
        </div>

        <h2 class="ann-title">${esc(ann.title)}</h2>

        ${(ann.doc_number || ann.doc_date || ann.issuer) ? `
        <div class="ann-meta-row">
          ${ann.doc_number ? `<span>📄 <strong>رقم الكتاب:</strong> ${esc(ann.doc_number)}</span>` : ''}
          ${ann.doc_date ? `<span>📅 <strong>التاريخ:</strong> ${esc(ann.doc_date)}</span>` : ''}
          ${ann.issuer ? `<span>🏛️ <strong>الجهة:</strong> ${esc(ann.issuer)}</span>` : ''}
        </div>` : ''}

        ${ann.body ? `<p class="ann-excerpt">${esc(ann.body)}</p>` : ''}

        <div class="ann-footer">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${attCount > 0 ? `<span class="badge badge-navy">📎 ${attCount} كتاب / مرفق رسمي</span>` : '<span style="font-size:12.5px;color:var(--slate-500);">بدون مرفقات</span>'}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${attCount === 1 ? `
              <a class="btn btn-emerald btn-sm" href="/api/attachments/${esc(ann.attachments[0].id)}/download">⬇ تنزيل الكتاب الرسمي</a>
            ` : ''}
            <button type="button" class="btn btn-primary btn-sm" data-view-ann="${esc(ann.id)}">
              ${attCount > 0 ? 'عرض التبليغ والمرفقات' : 'عرض التفاصيل'}
            </button>
          </div>
        </div>
      </article>
    `;
  }

  function bindSubscriberEvents() {
    document.getElementById('btn-logout')?.addEventListener('click', handleLogout);
    document.getElementById('btn-change-pw')?.addEventListener('click', openChangePasswordModal);

    document.getElementById('btn-toggle-notifs')?.addEventListener('click', (e) => {
      e.stopPropagation();
      state.notifDropdownOpen = !state.notifDropdownOpen;
      render();
    });

    document.getElementById('btn-read-all-notifs')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      await api('/api/notifications/read-all', { method: 'POST' });
      await loadSubscriberNotifications();
      render();
    });

    appEl.querySelectorAll('[data-open-notif]').forEach((el) => {
      el.addEventListener('click', async () => {
        const nid = el.getAttribute('data-open-notif');
        const aid = el.getAttribute('data-ann-id');
        state.notifDropdownOpen = false;
        await api(`/api/notifications/${nid}/read`, { method: 'POST' }).catch(() => {});
        await loadSubscriberNotifications();
        if (aid) {
          await openAnnouncementReader(aid);
        } else {
          render();
        }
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
      showToast('تم تحديث قائمة التبليغات.', 'info');
      render();
    });

    appEl.querySelectorAll('[data-sub-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.subCategory = btn.getAttribute('data-sub-cat');
        render();
      });
    });

    appEl.querySelectorAll('[data-view-ann]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openAnnouncementReader(btn.getAttribute('data-view-ann'));
      });
    });
  }

  async function openAnnouncementReader(id) {
    try {
      const res = await api(`/api/announcements/${id}`);
      const ann = res.announcement;
      // Update local read status
      const idx = state.announcements.findIndex((a) => a.id === ann.id);
      if (idx !== -1) state.announcements[idx] = ann;
      await loadSubscriberNotifications().catch(() => {});
      render();

      const p = priorityInfo(ann.priority);
      const attachments = ann.attachments || [];

      openModal(`
        <div class="modal-header">
          <h3>📜 تفاصيل التبليغ والكتاب الرسمي</h3>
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
              <span style="font-size:12.5px;color:var(--slate-500);">${formatDate(ann.created_at)}</span>
            </div>

            <h2 style="margin:0 0 14px;font-size:20px;color:var(--navy-900);">${esc(ann.title)}</h2>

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
              <h4 style="margin:0 0 10px;font-size:15px;color:var(--navy-900);">📎 الكتب الرسمية والمرفقات (${attachments.length})</h4>
              ${attachments.map((att) => {
                const canPreview = String(att.mime_type || '').includes('pdf') || String(att.mime_type || '').startsWith('image/');
                return `
                  <div class="attachment-card">
                    <div>
                      <div style="font-weight:700;font-size:14px;">${esc(att.original_name)}</div>
                      <div style="font-size:12px;color:var(--slate-500);">${formatSize(att.size_bytes)}</div>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                      ${canPreview ? `<a class="btn btn-outline btn-sm" href="/api/attachments/${esc(att.id)}/preview" target="_blank" rel="noopener">👁 معاينة</a>` : ''}
                      <a class="btn btn-emerald btn-sm" href="/api/attachments/${esc(att.id)}/download">⬇ تنزيل الكتاب</a>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          ` : ''}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" id="btn-print-official">🖨 طباعة التبليغ</button>
          <button type="button" class="btn btn-primary" data-close-modal>إغلاق</button>
        </div>
      `);

      document.getElementById('btn-print-official')?.addEventListener('click', () => window.print());
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // =========================================================================
  // 4. ADMIN CONTROL CENTER
  // =========================================================================
  function renderAdminView() {
    const pendingCount = state.adminUsers.filter((u) => u.status === 'pending').length;
    const fb = state.adminFirebase || { mode: 'local_preview' };
    const fbBadge = fb.mode === 'firebase'
      ? `<span class="badge badge-emerald">🔥 Firebase Firestore متصل</span>`
      : `<span class="badge badge-amber">⚡ وضع محلي (بانتظار مفتاح Firebase)</span>`;

    return `
      <header class="topbar">
        <div class="topbar-inner">
          <div class="brand">
            <div class="brand-icon">🛡️</div>
            <div>
              <div class="brand-title">لوحة تحكم الأدمن — ${esc(state.config.site_name)}</div>
              <div class="brand-sub">إدارة المشتركين والتبليغات بسرية تامة</div>
            </div>
          </div>
          <div class="topbar-actions">
            ${fbBadge}
            <button type="button" class="topbar-btn" id="btn-change-pw">🔑 كلمة المرور</button>
            <button type="button" class="topbar-btn" id="btn-logout">خروج</button>
          </div>
        </div>
      </header>

      <div class="admin-shell">
        <aside class="admin-sidebar">
          <button type="button" class="nav-item ${state.adminTab === 'overview' ? 'active' : ''}" data-admin-tab="overview">
            <span>📊 نظرة عامة</span>
          </button>
          <button type="button" class="nav-item ${state.adminTab === 'publish' ? 'active' : ''}" data-admin-tab="publish">
            <span>📢 نشر تبليغ / كتاب رسمي</span>
          </button>
          <button type="button" class="nav-item ${state.adminTab === 'announcements' ? 'active' : ''}" data-admin-tab="announcements">
            <span>📜 التبليغات والمتابعة</span>
          </button>
          <button type="button" class="nav-item ${state.adminTab === 'subscribers' ? 'active' : ''}" data-admin-tab="subscribers">
            <span>👥 المشتركون والطلبات</span>
            ${pendingCount > 0 ? `<span class="nav-count">${pendingCount}</span>` : ''}
          </button>
          <button type="button" class="nav-item ${state.adminTab === 'groups' ? 'active' : ''}" data-admin-tab="groups">
            <span>🗂️ المجموعات السرية</span>
          </button>
          <button type="button" class="nav-item ${state.adminTab === 'settings' ? 'active' : ''}" data-admin-tab="settings">
            <span>⚙️ Firebase والبريد</span>
          </button>
        </aside>

        <section class="admin-content">
          ${renderAdminTabContent()}
        </section>
      </div>
    `;
  }

  function renderAdminTabContent() {
    switch (state.adminTab) {
      case 'publish': return renderAdminPublishTab();
      case 'announcements': return renderAdminAnnouncementsTab();
      case 'subscribers': return renderAdminSubscribersTab();
      case 'groups': return renderAdminGroupsTab();
      case 'settings': return renderAdminSettingsTab();
      default: return renderAdminOverviewTab();
    }
  }

  function renderAdminOverviewTab() {
    const ov = state.adminOverview || { stats: {}, pending_users: [], recent_announcements: [] };
    const st = ov.stats || {};
    const fb = state.adminFirebase || {};

    return `
      <div class="status-box ${fb.mode === 'firebase' ? 'firebase-live' : 'firebase-pending'}">
        <strong>${fb.mode === 'firebase' ? '🔥 قاعدة بيانات Firebase Cloud Firestore نشطة' : 'ℹ️ وضع التشغيل التجريبي المحلي'}</strong>
        <div style="margin-top:4px;">${esc(fb.message || '')}</div>
        ${fb.mode !== 'firebase' ? `
          <div style="margin-top:8px;">
            <button type="button" class="btn btn-outline btn-sm" data-admin-tab="settings">عرض خطوات ربط Firebase الآن</button>
          </div>
        ` : ''}
      </div>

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

      <div style="display:grid;grid-template-columns:1fr;gap:18px;">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">⏳ طلبات الانضمام بانتظار الموافقة (${(ov.pending_users || []).length})</h3>
            <button type="button" class="btn btn-primary btn-sm" id="btn-open-add-user">+ إضافة مشترك يدوياً</button>
          </div>
          <div class="card-body">
            ${(ov.pending_users || []).length === 0 ? `
              <p style="margin:0;color:var(--slate-500);font-size:14px;">لا توجد طلبات انضمام معلّقة حالياً.</p>
            ` : `
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>الاسم الكامل</th>
                      <th>البريد الإلكتروني</th>
                      <th>ملاحظة / جهة</th>
                      <th>تاريخ الطلب</th>
                      <th>إجراء</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${ov.pending_users.map((u) => `
                      <tr>
                        <td><strong>${esc(u.full_name)}</strong></td>
                        <td>${esc(u.email)}</td>
                        <td>${esc(u.department_note || '—')}</td>
                        <td>${formatDate(u.created_at)}</td>
                        <td>
                          <div style="display:flex;gap:6px;">
                            <button type="button" class="btn btn-emerald btn-sm" data-approve-user="${esc(u.id)}">موافقة</button>
                            <button type="button" class="btn btn-danger btn-sm" data-delete-user="${esc(u.id)}">رفض وحذف</button>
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

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">📜 آخر التبليغات المنشورة</h3>
            <button type="button" class="btn btn-primary btn-sm" data-admin-tab="publish">+ نشر تبليغ جديد</button>
          </div>
          <div class="card-body">
            ${(ov.recent_announcements || []).length === 0 ? `
              <p style="margin:0;color:var(--slate-500);font-size:14px;">لم يتم نشر أي تبليغات بعد.</p>
            ` : `
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>العنوان</th>
                      <th>رقم الكتاب</th>
                      <th>المستهدفون</th>
                      <th>قرأوه</th>
                      <th>نزّلوا المرفق</th>
                      <th>تاريخ النشر</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${ov.recent_announcements.map((a) => `
                      <tr>
                        <td><strong>${esc(a.title)}</strong></td>
                        <td>${esc(a.doc_number || '—')}</td>
                        <td>${a.target_count}</td>
                        <td><span class="badge badge-emerald">${a.read_count} / ${a.target_count}</span></td>
                        <td><span class="badge badge-navy">${a.download_count}</span></td>
                        <td>${formatDate(a.created_at)}</td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            `}
          </div>
        </div>
      </div>
    `;
  }

  function renderAdminPublishTab() {
    const approvedUsers = state.adminUsers.filter((u) => u.status === 'approved');
    const today = new Date().toISOString().slice(0, 10);

    return `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">📢 نشر تبليغ أو كتاب رسمي جديد</h3>
          <span class="badge badge-emerald">🔒 يُرسل بشكل فردي بدون كشف أسماء المشتركين</span>
        </div>
        <div class="card-body">
          <form id="publish-form">
            <div class="form-group">
              <label class="form-label">عنوان التبليغ / موضوع الكتاب الرسمي *</label>
              <input type="text" name="title" class="form-control" required placeholder="مثال: تعميم بشأن الدوام الرسمي / كتاب رسمي رقم..." />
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
              <textarea name="body" class="form-control" rows="5" placeholder="اكتب تفاصيل التبليغ أو ملخص الكتاب الرسمي هنا..."></textarea>
            </div>

            <div class="form-group">
              <label class="form-label">نطاق الاستهداف السري (من يرى هذا التبليغ؟)</label>
              <select name="target_type" id="publish-target-type" class="form-control">
                <option value="all" ${state.publishTargetType === 'all' ? 'selected' : ''}>جميع المشتركين المعتمدين (${approvedUsers.length})</option>
                <option value="groups" ${state.publishTargetType === 'groups' ? 'selected' : ''}>أقسام / مجموعات سرية محددة</option>
                <option value="users" ${state.publishTargetType === 'users' ? 'selected' : ''}>مشتركون محددون بالاسم</option>
              </select>
              <div class="form-hint">حتى عند الاستهداف الجماعي، يرى كل مشترك التبليغ بمفرده ولا يعلم من هم باقي المستلمين.</div>
            </div>

            ${state.publishTargetType === 'groups' ? `
              <div class="form-group">
                <label class="form-label">اختر المجموعات السرية:</label>
                ${state.adminGroups.length === 0 ? `
                  <p class="form-hint">لا توجد مجموعات سرية بعد — يمكنك إنشاؤها من قسم "المجموعات السرية".</p>
                ` : `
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
                <label class="form-label">اختر المشتركين المستهدفين:</label>
                ${approvedUsers.length === 0 ? `
                  <p class="form-hint">لا يوجد مشتركون معتمدون بعد.</p>
                ` : `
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
                <div style="font-size:28px;margin-bottom:6px;">📎</div>
                <div style="font-weight:700;">اضغط لاختيار ملفات الكتب الرسمية أو اسحبها وأفلتها هنا</div>
                <div class="form-hint">الحد الأقصى ${esc(state.config.max_upload_mb || 25)} ميجابايت لكل رفع — تُحفظ الكتب الرسمية بشكل آمن ولا يمكن الوصول إليها إلا للمصرح لهم</div>
                <input type="file" id="publish-file-input" multiple class="hidden" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.webp,.txt" />
              </div>
              ${state.publishFiles.length > 0 ? `
                <div class="file-chip-list">
                  ${state.publishFiles.map((f, i) => `
                    <div class="file-chip">
                      <span>📄 <strong>${esc(f.name)}</strong> (${formatSize(f.size)})</span>
                      <button type="button" class="btn btn-ghost btn-sm" data-remove-file="${i}">✕ إزالة</button>
                    </div>
                  `).join('')}
                </div>
              ` : ''}
            </div>

            <div class="form-group">
              <label class="checkbox-line">
                <input type="checkbox" name="send_email" checked />
                إرسال إشعار بريد إلكتروني فردي وسري لكل مشترك مستهدف فور النشر
              </label>
            </div>

            <button type="submit" class="btn btn-primary" style="min-width:220px;">🚀 نشر التبليغ وإرسال الإشعارات</button>
          </form>
        </div>
      </div>
    `;
  }

  function renderAdminAnnouncementsTab() {
    return `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">📜 جميع التبليغات والكتب الرسمية (${state.adminAnnouncements.length})</h3>
          <button type="button" class="btn btn-primary btn-sm" data-admin-tab="publish">+ نشر تبليغ جديد</button>
        </div>
        <div class="card-body">
          ${state.adminAnnouncements.length === 0 ? `
            <div class="empty-state">
              <div class="empty-state-icon">📭</div>
              <p>لم يتم نشر أي تبليغات أو كتب رسمية بعد.</p>
            </div>
          ` : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>التبليغ / الكتاب</th>
                    <th>الاستهداف</th>
                    <th>المرفقات</th>
                    <th>القراءة والتحميل</th>
                    <th>حالة الإشعار البريدي</th>
                    <th>تاريخ النشر</th>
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
                          <div style="font-weight:800;color:var(--navy-900);">${esc(a.title)}</div>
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
                              <a href="/api/attachments/${esc(att.id)}/download" style="color:var(--navy-800);font-weight:700;text-decoration:none;">📎 ${esc(att.original_name)}</a>
                            </div>
                          `).join('')}
                        </td>
                        <td>
                          <div><span class="badge badge-emerald">قرأ: ${s.read || 0} / ${s.targeted || 0}</span></div>
                          <div style="margin-top:4px;"><span class="badge badge-navy">نزّل: ${s.downloaded || 0}</span></div>
                        </td>
                        <td style="font-size:12px;">
                          ${s.emails_sent ? `<div style="color:var(--emerald-600);font-weight:700;">✔ أُرسل: ${s.emails_sent}</div>` : ''}
                          ${s.emails_simulated ? `<div style="color:var(--amber-600);font-weight:700;">⏳ مسجّل: ${s.emails_simulated}</div>` : ''}
                          ${s.emails_failed ? `<div style="color:var(--red-600);font-weight:700;">✖ فشل: ${s.emails_failed}</div>` : ''}
                          ${!s.emails_sent && !s.emails_simulated && !s.emails_failed ? '—' : ''}
                        </td>
                        <td style="white-space:nowrap;font-size:12.5px;">${formatDate(a.created_at)}</td>
                        <td>
                          <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            <button type="button" class="btn btn-outline btn-sm" data-open-receipts="${esc(a.id)}">📊 تقرير الاستلام</button>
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

  function renderAdminSubscribersTab() {
    const q = state.userSearch.trim().toLowerCase();
    const groupMap = new Map(state.adminGroups.map((g) => [g.id, g.name]));

    const filtered = state.adminUsers.filter((u) => {
      if (state.userStatusFilter !== 'all' && u.status !== state.userStatusFilter) return false;
      if (q) {
        const hay = `${u.full_name} ${u.email} ${u.phone} ${u.department_note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">👥 إدارة المشتركين وطلبات الانضمام (${state.adminUsers.length})</h3>
          <button type="button" class="btn btn-primary btn-sm" id="btn-open-add-user">+ إضافة مشترك يدوياً</button>
        </div>
        <div class="card-body">
          <div class="filter-bar">
            <div class="search-input-wrap">
              <input type="search" id="admin-user-search" class="form-control" value="${esc(state.userSearch)}" placeholder="ابحث بالاسم، البريد الإلكتروني، الهاتف، أو الملاحظة..." />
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
            <div class="empty-state">
              <div class="empty-state-icon">👤</div>
              <p>لا يوجد مشتركون في هذا القسم حالياً.</p>
            </div>
          ` : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>المشترك</th>
                    <th>الهاتف / الملاحظة</th>
                    <th>المجموعات السرية</th>
                    <th>الحالة</th>
                    <th>تاريخ الانضمام</th>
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
                          <div style="font-size:12.5px;color:var(--slate-500);">${esc(u.email)}</div>
                        </td>
                        <td style="font-size:12.5px;">
                          ${u.phone ? `<div>📞 ${esc(u.phone)}</div>` : ''}
                          ${u.department_note ? `<div style="color:var(--slate-500);">${esc(u.department_note)}</div>` : ''}
                          ${!u.phone && !u.department_note ? '—' : ''}
                        </td>
                        <td>
                          ${gNames.length === 0 ? '<span style="color:var(--slate-500);font-size:12.5px;">عام فقط</span>' : gNames.map((n) => `<span class="badge badge-navy" style="margin:2px;">${esc(n)}</span>`).join('')}
                        </td>
                        <td><span class="badge ${st.cls}">${st.label}</span></td>
                        <td style="font-size:12.5px;white-space:nowrap;">${formatDate(u.created_at)}</td>
                        <td>
                          <div style="display:flex;gap:5px;flex-wrap:wrap;">
                            ${u.status === 'pending' ? `<button type="button" class="btn btn-emerald btn-sm" data-approve-user="${esc(u.id)}">موافقة</button>` : ''}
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

  function renderAdminGroupsTab() {
    return `
      <div class="card" style="margin-bottom:18px;">
        <div class="card-header">
          <h3 class="card-title">➕ إنشاء قسم أو مجموعة سرية جديدة</h3>
        </div>
        <div class="card-body">
          <form id="create-group-form" class="form-grid-3" style="align-items:end;">
            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label">اسم المجموعة / القسم السري *</label>
              <input type="text" name="name" class="form-control" required placeholder="مثال: رؤساء الأقسام، الشعبة القانونية..." />
            </div>
            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label">وصف مختصر (اختياري)</label>
              <input type="text" name="description" class="form-control" placeholder="ملاحظة إدارية للأدمن فقط" />
            </div>
            <div>
              <button type="submit" class="btn btn-primary btn-block">إنشاء المجموعة</button>
            </div>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">🗂️ المجموعات السرية الحالية (${state.adminGroups.length})</h3>
          <span class="badge badge-emerald">لا يعلم أي عضو بأسماء أو وجود باقي الأعضاء في المجموعة</span>
        </div>
        <div class="card-body">
          ${state.adminGroups.length === 0 ? `
            <div class="empty-state">
              <div class="empty-state-icon">🗂️</div>
              <p>لم تقم بإنشاء أي مجموعات سرية بعد. تفيدك المجموعات في توجيه كتب رسمية لأقسام محددة دون علم الآخرين.</p>
            </div>
          ` : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>اسم المجموعة</th>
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
                      <td><span class="badge badge-navy">${g.member_count} مشترك</span></td>
                      <td>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                          <button type="button" class="btn btn-primary btn-sm" data-manage-group="${esc(g.id)}">إدارة الأعضاء</button>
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

  function renderAdminSettingsTab() {
    const s = state.adminSettings || {};
    const fb = state.adminFirebase || {};

    return `
      <div class="card" style="margin-bottom:18px;">
        <div class="card-header">
          <h3 class="card-title">🔥 حالة قاعدة بيانات Firebase (Cloud Firestore & Storage)</h3>
          <span class="badge ${fb.mode === 'firebase' ? 'badge-emerald' : 'badge-amber'}">
            ${fb.mode === 'firebase' ? 'متصل بـ Firebase' : 'الوضع المحلي المؤقت'}
          </span>
        </div>
        <div class="card-body">
          <div class="status-box ${fb.mode === 'firebase' ? 'firebase-live' : 'firebase-pending'}" style="margin-bottom:12px;">
            <div><strong>الحالة:</strong> ${esc(fb.message || '')}</div>
            ${fb.projectId ? `<div style="margin-top:4px;"><strong>معرّف المشروع (Project ID):</strong> <code>${esc(fb.projectId)}</code></div>` : ''}
            ${fb.storageBucket ? `<div style="margin-top:4px;"><strong>حزمة التخزين (Firebase Storage):</strong> <code>${esc(fb.storageBucket)}</code></div>` : ''}
          </div>
          ${fb.mode !== 'firebase' ? `
            <div style="font-size:13.5px;color:var(--slate-700);line-height:1.9;">
              <strong>خطوات الربط الفوري بقاعدة بيانات Firebase الخاصة بك:</strong>
              <ol style="margin:6px 0 0;padding-right:20px;">
                <li>ادخل إلى <strong>Firebase Console</strong> وأنشئ مشروعاً جديداً، ثم فعّل <strong>Firestore Database</strong>.</li>
                <li>اذهب إلى <strong>Project Settings ← Service Accounts</strong> واضغط <strong>Generate new private key</strong>.</li>
                <li>احفظ الملف المحمّل باسم <code>serviceAccountKey.json</code> داخل المجلد الرئيسي للمشروع.</li>
                <li>أعد تشغيل الخادم — وسيتصل الموقع فوراً بـ <strong>Firebase Cloud Firestore</strong> (وراجع ملف <code>FIREBASE_SETUP.md</code> للتفاصيل).</li>
              </ol>
            </div>
          ` : ''}
        </div>
      </div>

      <div class="card" style="margin-bottom:18px;">
        <div class="card-header">
          <h3 class="card-title">⚙️ إعدادات البوابة وإشعارات البريد الإلكتروني (SMTP)</h3>
        </div>
        <div class="card-body">
          <form id="settings-form">
            <div class="form-grid-2">
              <div class="form-group">
                <label class="form-label">اسم البوابة</label>
                <input type="text" name="site_name" class="form-control" value="${esc(s.site_name || '')}" required />
              </div>
              <div class="form-group">
                <label class="form-label">رابط الموقع (يظهر داخل رسائل البريد)</label>
                <input type="url" name="site_url" class="form-control" value="${esc(s.site_url || '')}" placeholder="https://notices.yourdomain.com" />
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">الوصف الفرعي للبوابة</label>
              <input type="text" name="site_subtitle" class="form-control" value="${esc(s.site_subtitle || '')}" />
            </div>

            <div class="form-group">
              <label class="checkbox-line">
                <input type="checkbox" name="allow_self_registration" ${s.allow_self_registration ? 'checked' : ''} />
                السماح للمشتركين بإرسال طلبات انضمام ذاتية (بانتظار موافقة الأدمن)
              </label>
            </div>

            <hr style="border:none;border-top:1px solid var(--slate-200);margin:20px 0;" />

            <h4 style="margin:0 0 12px;color:var(--navy-900);">📧 إعدادات إرسال إشعارات البريد الإلكتروني الفردية</h4>
            <div class="form-group">
              <label class="checkbox-line">
                <input type="checkbox" name="smtp_enabled" ${s.smtp_enabled ? 'checked' : ''} />
                تفعيل إرسال البريد الإلكتروني الحقيقي (يُرسل لكل مشترك برسالة منفصلة تماماً)
              </label>
            </div>

            <div class="form-group">
              <label class="form-label">طريقة الإرسال (مزوّد البريد)</label>
              <select name="email_provider" id="settings-email-provider" class="form-control">
                <option value="brevo" ${(s.email_provider || 'brevo') === 'brevo' ? 'selected' : ''}>Brevo HTTPS API — موصى به لـ Render المجاني (300 رسالة يومياً مجاناً بدون دومين)</option>
                <option value="resend" ${s.email_provider === 'resend' ? 'selected' : ''}>Resend HTTPS API — يعمل على Render/Netlify/Vercel (يتطلب دومين خاص)</option>
                <option value="smtp" ${s.email_provider === 'smtp' ? 'selected' : ''}>SMTP تقليدي (Gmail/Outlook — يعمل على الخادم المحلي أو Netlify/Vercel فقط، محجوب على Render المجاني)</option>
              </select>
            </div>

            ${(s.email_provider || 'brevo') === 'brevo' ? `
              <div class="form-group">
                <label class="form-label">مفتاح Brevo API Key *</label>
                <input type="password" name="brevo_api_key" class="form-control" value="${esc(s.brevo_api_key || '')}" placeholder="xkeysib-..." />
                <div class="form-hint">مجاني من brevo.com ← Settings ← SMTP &amp; API ← API Keys ← Generate a new API key (ولا يحتاج دومين خاص — استخدم بريدك في Gmail كعنوان مرسل).</div>
              </div>
            ` : ''}

            ${s.email_provider === 'resend' ? `
              <div class="form-group">
                <label class="form-label">مفتاح Resend API Key *</label>
                <input type="password" name="resend_api_key" class="form-control" value="${esc(s.resend_api_key || '')}" placeholder="re_..." />
                <div class="form-hint">من resend.com ← API Keys.</div>
              </div>
            ` : ''}

            ${s.email_provider === 'smtp' ? `
              <div class="form-grid-3">
                <div class="form-group">
                  <label class="form-label">خادم SMTP</label>
                  <input type="text" name="smtp_host" class="form-control" value="${esc(s.smtp_host || 'smtp.gmail.com')}" placeholder="smtp.gmail.com" />
                </div>
                <div class="form-group">
                  <label class="form-label">المنفذ (Port)</label>
                  <input type="number" name="smtp_port" class="form-control" value="${esc(s.smtp_port || 587)}" />
                </div>
                <div class="form-group" style="display:flex;align-items:flex-end;padding-bottom:8px;">
                  <label class="checkbox-line">
                    <input type="checkbox" name="smtp_secure" ${s.smtp_secure ? 'checked' : ''} />
                    اتصال آمن SSL (للمنفذ 465)
                  </label>
                </div>
              </div>

              <div class="form-grid-2">
                <div class="form-group">
                  <label class="form-label">بريد المرسل / اسم المستخدم (SMTP User)</label>
                  <input type="text" name="smtp_user" class="form-control" value="${esc(s.smtp_user || '')}" placeholder="yourname@gmail.com" />
                </div>
                <div class="form-group">
                  <label class="form-label">كلمة مرور التطبيقات (App Password)</label>
                  <input type="password" name="smtp_pass" class="form-control" value="${esc(s.smtp_pass || '')}" placeholder="كلمة مرور التطبيقات من Google" />
                </div>
              </div>
            ` : ''}

            <div class="form-grid-2">
              <div class="form-group">
                <label class="form-label">اسم المرسل الظاهر للمشترك</label>
                <input type="text" name="smtp_from_name" class="form-control" value="${esc(s.smtp_from_name || '')}" placeholder="بوابة التبليغات والكتب الرسمية" />
              </div>
              <div class="form-group">
                <label class="form-label">عنوان بريد المرسل (From Email) *</label>
                <input type="email" name="smtp_from_email" class="form-control" value="${esc(s.smtp_from_email || '')}" placeholder="نفس البريد الموثق في Brevo مثل name@gmail.com" />
              </div>
            </div>

            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
              <button type="submit" class="btn btn-primary">💾 حفظ الإعدادات</button>
              <button type="button" class="btn btn-emerald" id="btn-test-email">✉️ إرسال رسالة اختبار لبريدي</button>
            </div>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">📬 سجل إشعارات البريد الفردية الأخيرة (${state.adminEmailLogs.length})</h3>
        </div>
        <div class="card-body">
          ${state.adminEmailLogs.length === 0 ? `
            <p style="margin:0;color:var(--slate-500);font-size:14px;">لا توجد إشعارات مرسلة بعد.</p>
          ` : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>المستلم</th>
                    <th>التبليغ</th>
                    <th>حالة البريد</th>
                    <th>الوقت</th>
                    <th>إعادة المحاولة</th>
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
                          ${log.email_error ? `<div style="font-size:11.5px;color:var(--slate-500);margin-top:3px;">${esc(log.email_error)}</div>` : ''}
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

    appEl.querySelectorAll('[data-admin-tab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.adminTab = btn.getAttribute('data-admin-tab');
        if (state.adminTab === 'settings') {
          await loadAdminSettingsAndLogs();
        } else {
          await loadAdminCoreData();
        }
        render();
      });
    });

    document.getElementById('btn-open-add-user')?.addEventListener('click', openAddUserModal);

    // Quick approve / suspend / edit / delete subscribers
    appEl.querySelectorAll('[data-approve-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-approve-user');
        try {
          await api(`/api/admin/users/${uid}`, {
            method: 'PATCH',
            body: { status: 'approved' }
          });
          showToast('تمت الموافقة وتفعيل حساب المشترك.', 'success');
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    appEl.querySelectorAll('[data-suspend-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-suspend-user');
        try {
          await api(`/api/admin/users/${uid}`, {
            method: 'PATCH',
            body: { status: 'suspended' }
          });
          showToast('تم تعليق حساب المشترك وإغلاق جلساته.', 'info');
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
        if (!window.confirm('هل أنت متأكد من حذف هذا المشترك نهائياً؟')) return;
        const uid = btn.getAttribute('data-delete-user');
        try {
          await api(`/api/admin/users/${uid}`, { method: 'DELETE' });
          showToast('تم حذف المشترك بنجاح.', 'success');
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    // Subscriber filters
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

    // Publish form bindings
    const targetSel = document.getElementById('publish-target-type');
    targetSel?.addEventListener('change', (e) => {
      state.publishTargetType = e.target.value;
      render();
    });

    const dropzone = document.getElementById('publish-dropzone');
    const fileInput = document.getElementById('publish-file-input');
    if (dropzone && fileInput) {
      dropzone.addEventListener('click', () => fileInput.click());
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
      });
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
        const idx = Number(btn.getAttribute('data-remove-file'));
        state.publishFiles.splice(idx, 1);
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

          const groupIds = rawFd.getAll('target_group_ids');
          const userIds = rawFd.getAll('target_user_ids');
          fd.append('target_group_ids', JSON.stringify(groupIds));
          fd.append('target_user_ids', JSON.stringify(userIds));

          for (const file of state.publishFiles) {
            fd.append('attachments', file);
          }

          const res = await api('/api/admin/announcements', {
            method: 'POST',
            body: fd
          });

          state.publishFiles = [];
          state.publishTargetType = 'all';
          showToast(res.message, 'success');
          state.adminTab = 'announcements';
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }

    // Announcements tab actions
    appEl.querySelectorAll('[data-open-receipts]').forEach((btn) => {
      btn.addEventListener('click', () => openReceiptsModal(btn.getAttribute('data-open-receipts')));
    });

    appEl.querySelectorAll('[data-delete-ann]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('هل أنت متأكد من حذف هذا التبليغ وجميع مرفقاته الرسمية؟')) return;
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

    // Groups tab actions
    const grpForm = document.getElementById('create-group-form');
    if (grpForm) {
      grpForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(grpForm);
        try {
          await api('/api/admin/groups', {
            method: 'POST',
            body: {
              name: fd.get('name'),
              description: fd.get('description')
            }
          });
          showToast('تم إنشاء المجموعة السرية بنجاح.', 'success');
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
        if (!window.confirm('هل تريد حذف هذه المجموعة السرية؟ (لن يُحذف المشتركون أنفسهم)')) return;
        try {
          await api(`/api/admin/groups/${btn.getAttribute('data-delete-group')}`, { method: 'DELETE' });
          showToast('تم حذف المجموعة بنجاح.', 'success');
          await loadAdminCoreData();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    // Settings tab actions
    document.getElementById('settings-email-provider')?.addEventListener('change', (e) => {
      if (state.adminSettings) {
        state.adminSettings.email_provider = e.target.value;
        render();
      }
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
              email_provider: fd.get('email_provider') || 'brevo',
              brevo_api_key: fd.get('brevo_api_key') || undefined,
              resend_api_key: fd.get('resend_api_key') || undefined,
              smtp_host: fd.get('smtp_host') || undefined,
              smtp_port: Number(fd.get('smtp_port') || 587),
              smtp_secure: Boolean(setForm.querySelector('input[name="smtp_secure"]')?.checked),
              smtp_user: fd.get('smtp_user') || undefined,
              smtp_pass: fd.get('smtp_pass') || undefined,
              smtp_from_name: fd.get('smtp_from_name'),
              smtp_from_email: fd.get('smtp_from_email')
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
  function openAddUserModal() {
    openModal(`
      <div class="modal-header">
        <h3>➕ إضافة مشترك جديد يدوياً</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
      </div>
      <form id="add-user-form">
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">الاسم الكامل *</label>
            <input type="text" name="full_name" class="form-control" required />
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
              <input type="text" name="password" class="form-control" required minlength="6" placeholder="6 أحرف على الأقل" />
            </div>
          </div>
          <div class="form-group">
            <label class="form-label">ملاحظة / جهة العمل (يرى الأدمن فقط)</label>
            <input type="text" name="department_note" class="form-control" />
          </div>
          ${state.adminGroups.length > 0 ? `
            <div class="form-group">
              <label class="form-label">إضافة إلى مجموعات سرية (اختياري):</label>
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
          <button type="submit" class="btn btn-emerald">حفظ وتفعيل المشترك</button>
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
            email: fd.get('email'),
            phone: fd.get('phone'),
            password: fd.get('password'),
            department_note: fd.get('department_note'),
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
        <h3>✏️ تعديل بيانات المشترك</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
      </div>
      <form id="edit-user-form">
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">الاسم الكامل</label>
            <input type="text" name="full_name" class="form-control" value="${esc(user.full_name)}" required />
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
            <label class="form-label">ملاحظة / جهة</label>
            <input type="text" name="department_note" class="form-control" value="${esc(user.department_note || '')}" />
          </div>
          <div class="form-group">
            <label class="form-label">تعيين كلمة مرور جديدة (اتركه فارغاً للإبقاء على الحالية)</label>
            <input type="text" name="new_password" class="form-control" minlength="6" placeholder="اختياري" />
          </div>
          ${state.adminGroups.length > 0 ? `
            <div class="form-group">
              <label class="form-label">المجموعات السرية التابع لها:</label>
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
        phone: fd.get('phone'),
        status: fd.get('status'),
        department_note: fd.get('department_note'),
        group_ids: fd.getAll('group_ids')
      };
      if (fd.get('new_password')) body.new_password = fd.get('new_password');
      try {
        await api(`/api/admin/users/${user.id}`, { method: 'PATCH', body });
        closeModal();
        showToast('تم تحديث بيانات المشترك بنجاح.', 'success');
        await loadAdminCoreData();
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function openManageGroupModal(group) {
    const membersSet = new Set(group.member_ids || []);
    const subscribers = state.adminUsers;
    openModal(`
      <div class="modal-header">
        <h3>🗂️ إدارة أعضاء المجموعة السرية: ${esc(group.name)}</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
      </div>
      <form id="manage-group-form">
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">اسم المجموعة</label>
            <input type="text" name="name" class="form-control" value="${esc(group.name)}" required />
          </div>
          <div class="form-group">
            <label class="form-label">الوصف</label>
            <input type="text" name="description" class="form-control" value="${esc(group.description || '')}" />
          </div>
          <div class="form-group">
            <label class="form-label">اختر المشتركين ضمن هذه المجموعة السرية:</label>
            ${subscribers.length === 0 ? '<p class="form-hint">لا يوجد مشتركون بعد.</p>' : `
              <div class="picker-box">
                ${subscribers.map((u) => `
                  <label class="picker-item">
                    <input type="checkbox" name="member_ids" value="${esc(u.id)}" ${membersSet.has(u.id) ? 'checked' : ''} />
                    <span><strong>${esc(u.full_name)}</strong><br/><small style="color:var(--slate-500);">${esc(u.email)}</small></span>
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
          body: {
            name: fd.get('name'),
            description: fd.get('description'),
            member_ids: fd.getAll('member_ids')
          }
        });
        closeModal();
        showToast('تم حفظ أعضاء المجموعة السرية.', 'success');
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
          <h3>📊 تقرير الاستلام والقراءة والتحميل — ${esc(data.announcement.title)}</h3>
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
        </div>
        <div class="modal-body">
          <p style="margin-top:0;font-size:13.5px;color:var(--slate-500);">
            هذا التقرير مرئي لمدير النظام فقط. لا يرى أي مشترك من قرأ أو نزّل التبليغ.
          </p>
          ${rows.length === 0 ? `
            <p style="color:var(--slate-500);">لا يوجد مشتركون معتمدون ضمن نطاق هذا التبليغ.</p>
          ` : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>المشترك</th>
                    <th>حالة الإشعار البريدي</th>
                    <th>الاطلاع على التبليغ</th>
                    <th>تنزيل الكتاب الرسمي</th>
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
                          ${r.email_error ? `<div style="font-size:11px;color:var(--slate-500);margin-top:3px;">${esc(r.email_error)}</div>` : ''}
                        </td>
                        <td>
                          ${r.read_at ? `<span class="badge badge-emerald">✔ قرأه</span><div style="font-size:11.5px;color:var(--slate-500);">${formatDate(r.read_at)}</div>` : '<span class="badge badge-slate">لم يقرأ بعد</span>'}
                        </td>
                        <td>
                          ${r.downloaded_at ? `<span class="badge badge-navy">⬇ تم التنزيل</span><div style="font-size:11.5px;color:var(--slate-500);">${formatDate(r.downloaded_at)}</div>` : '<span style="color:var(--slate-500);font-size:12.5px;">—</span>'}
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

  // ===== Shared Modals & Actions =====
  function openChangePasswordModal() {
    openModal(`
      <div class="modal-header">
        <h3>🔑 تغيير كلمة المرور</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
      </div>
      <form id="change-pw-form">
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">كلمة المرور الحالية</label>
            <input type="password" name="current_password" class="form-control" required />
          </div>
          <div class="form-group">
            <label class="form-label">كلمة المرور الجديدة (6 أحرف على الأقل)</label>
            <input type="password" name="new_password" class="form-control" required minlength="6" />
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" data-close-modal>إلغاء</button>
          <button type="submit" class="btn btn-primary">تحديث كلمة المرور</button>
        </div>
      </form>
    `, 'modal-sm');

    document.getElementById('change-pw-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await api('/api/auth/change-password', {
          method: 'POST',
          body: {
            current_password: fd.get('current_password'),
            new_password: fd.get('new_password')
          }
        });
        closeModal();
        showToast(res.message, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  async function handleLogout() {
    stopSSE();
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.user = null;
    state.notifDropdownOpen = false;
    showToast('تم تسجيل الخروج بأمان.', 'info');
    render();
  }

  // Close notification dropdown on outside click
  document.addEventListener('click', (e) => {
    if (state.notifDropdownOpen && !e.target.closest('#notif-dropdown') && !e.target.closest('#btn-toggle-notifs')) {
      state.notifDropdownOpen = false;
      render();
    }
  });

  init();
})();
