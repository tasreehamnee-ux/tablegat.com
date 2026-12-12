(() => {
  'use strict';

  const state = {
    authenticated: false,
    developer: null,
    tab: 'overview', // 'overview' | 'users' | 'groups' | 'logs' | 'security'
    data: null,
    userSearch: '',
    userRoleFilter: 'all', // 'all' | 'admin' | 'approved' | 'pending' | 'disabled'
    loading: false,
    accountFeedback: null
  };

  const appEl = document.getElementById('dev-app');
  const modalRoot = document.getElementById('modal-root');
  const toastContainer = document.getElementById('toast-container');

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDate(iso) {
    if (!iso) return '—';
    try {
      return new Intl.DateTimeFormat('ar-IQ', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      }).format(new Date(iso));
    } catch {
      return iso;
    }
  }

  function formatBytes(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatUptime(sec) {
    const s = Number(sec || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const parts = [];
    if (d > 0) parts.push(`${d} يوم`);
    if (h > 0) parts.push(`${h} ساعة`);
    parts.push(`${m} دقيقة`);
    return parts.join(' و ');
  }

  function showToast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    toastContainer.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  function openModal(html, sizeClass = '') {
    modalRoot.innerHTML = `<div class="modal-box ${sizeClass}">${html}</div>`;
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

  async function api(url, { method = 'GET', body } = {}) {
    const headers = {};
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(url, {
      method,
      headers,
      body: payload,
      credentials: 'same-origin'
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && data.code === 'DEV_UNAUTHORIZED' && state.authenticated) {
        state.authenticated = false;
        state.data = null;
        render();
      }
      throw new Error(data.error || `خطأ في الخادم (${res.status})`);
    }
    return data;
  }

  async function copyText(text, label = 'تم النسخ') {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label, 'success');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(label, 'success');
    }
  }

  function statusBadge(u) {
    if (u.role === 'admin') return '<span class="badge badge-navy">أدمن النظام</span>';
    if (u.status === 'approved') return '<span class="badge badge-blue">معتمد</span>';
    if (u.status === 'pending') return '<span class="badge badge-amber">بانتظار الموافقة</span>';
    return '<span class="badge badge-red">معطّل</span>';
  }

  function emailStatusBadge(status) {
    if (status === 'sent') return '<span class="badge badge-blue">تم الإرسال</span>';
    if (status === 'failed') return '<span class="badge badge-red">فشل</span>';
    if (status === 'simulated') return '<span class="badge badge-amber">محاكاة</span>';
    return '<span class="badge badge-slate">متخطى / قيد الانتظار</span>';
  }

  async function loadDashboard() {
    state.loading = true;
    try {
      const d = await api('/api/dev/dashboard');
      state.data = d;
      state.developer = d.developer;
    } finally {
      state.loading = false;
    }
  }

  async function init() {
    try {
      const me = await api('/api/dev/me');
      state.authenticated = Boolean(me.authenticated);
      state.developer = me.developer;
      if (state.authenticated) {
        await loadDashboard();
      }
      render();
    } catch (err) {
      appEl.innerHTML = `<div class="loading-screen"><p>${esc(err.message)}</p></div>`;
    }
  }

  function render() {
    if (!state.authenticated) {
      appEl.innerHTML = renderLoginView();
      bindLoginEvents();
      return;
    }
    appEl.innerHTML = renderDashboardShell();
    bindDashboardEvents();
  }

  function renderLoginView() {
    return `
      <div class="auth-wrapper">
        <div class="auth-card">
          <div class="auth-hero">
            <div class="auth-logo-mark"><img src="/icons/moys-logo.png" alt="الشعار الرسمي" /></div>
            <h1>لوحة تحكم المبرمج</h1>
            <p>بوابة إدارية وتقنية مستقلة عن حساب الأدمن والمشتركين</p>
            <div class="privacy-pill-auth">وصول محمي ومستقل للمبرمج فقط</div>
          </div>
          <div class="auth-body">
            <form id="dev-login-form" autocomplete="off">
              <div class="form-group">
                <label class="form-label">البريد الإلكتروني للمبرمج</label>
                <input type="email" name="email" class="form-control" required placeholder="أدخل بريد المبرمج" autocomplete="off" />
              </div>
              <div class="form-group">
                <label class="form-label">رمز الدخول للمبرمج</label>
                <input type="password" name="password" class="form-control" required placeholder="أدخل رمز الدخول" autocomplete="new-password" />
              </div>
              <button type="submit" class="btn btn-primary btn-block">دخول إلى لوحة المبرمج</button>
            </form>
          </div>
          <div class="credit-footer">إعداد وتصميم: <strong>م.م رنا علي ذويب</strong></div>
        </div>
      </div>
    `;
  }

  function bindLoginEvents() {
    document.getElementById('dev-login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const fd = new FormData(e.target);
        const res = await api('/api/dev/login', {
          method: 'POST',
          body: {
            email: fd.get('email'),
            password: fd.get('password')
          }
        });
        state.authenticated = true;
        state.developer = res.developer;
        await loadDashboard();
        showToast('مرحباً بك في لوحة تحكم المبرمج.', 'success');
        render();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  function renderDashboardShell() {
    const d = state.data || { system: {}, stats: {}, users: [], groups: [], announcements: [], email_logs: [], push_devices: [] };
    const defaultWarn = state.developer?.using_default_password;

    return `
      <div class="messenger-app">
        <nav class="msg-rail" aria-label="قائمة المبرمج">
          <div class="rail-brand"><img src="/icons/moys-logo.png" alt="الشعار الرسمي" /></div>

          <button type="button" class="rail-btn ${state.tab === 'overview' ? 'active' : ''}" data-dev-tab="overview">
            <span>المعلومات</span>
          </button>

          <button type="button" class="rail-btn ${state.tab === 'users' ? 'active' : ''}" data-dev-tab="users">
            <span>الأعضاء والرموز</span>
            ${(d.stats?.pending_subscribers || 0) > 0 ? `<span class="rail-badge">${d.stats.pending_subscribers}</span>` : ''}
          </button>

          <button type="button" class="rail-btn ${state.tab === 'groups' ? 'active' : ''}" data-dev-tab="groups">
            <span>الكروبات والكتب</span>
          </button>

          <button type="button" class="rail-btn ${state.tab === 'logs' ? 'active' : ''}" data-dev-tab="logs">
            <span>البريد والأجهزة</span>
          </button>

          <button type="button" class="rail-btn ${state.tab === 'security' ? 'active' : ''}" data-dev-tab="security">
            <span>حساب المبرمج</span>
          </button>

          <div class="rail-spacer"></div>

          <button type="button" class="rail-btn" id="btn-dev-refresh">
            <span>تحديث</span>
          </button>

          <button type="button" class="rail-btn" id="btn-dev-logout">
            <span>خروج</span>
          </button>
        </nav>

        <main class="admin-workspace">
          <div class="admin-workspace-inner">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:18px;">
              <div style="display:flex;align-items:center;gap:12px;">
                <div class="sidebar-brand-logo"><img src="/icons/moys-logo.png" alt="الشعار الرسمي" /></div>
                <div>
                  <h1 style="margin:0;font-size:20px;color:var(--navy-900);">لوحة تحكم المبرمج المستقلة</h1>
                  <div style="font-size:12.5px;color:var(--slate-500);">${esc(d.system?.site_name || 'بوابة التبليغات والكتب الرسمية')} — ${esc(state.developer?.email || '')}</div>
                </div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-soft btn-sm" id="btn-dev-refresh-top">تحديث البيانات</button>
                <a href="/" class="btn btn-outline btn-sm" target="_blank" rel="noopener">فتح البوابة الرئيسية</a>
              </div>
            </div>

            ${defaultWarn ? `
              <div style="padding:12px 16px;margin-bottom:16px;border-radius:12px;background:#fef3c7;border:1px solid #f5d08a;color:#7c4a03;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:13px;">
                <span>تنبيه أمني: ما زلت تستخدم رمز الدخول الافتراضي للمبرمج. يُنصح بتغييره فوراً من تبويب «حساب المبرمج».</span>
                <button type="button" class="btn btn-primary btn-sm" data-dev-tab="security">تغيير الرمز الآن</button>
              </div>
            ` : ''}

            ${renderActiveTab(d)}
            <div class="workspace-credit">إعداد وتصميم: <strong>م.م رنا علي ذويب</strong></div>
          </div>
        </main>
      </div>
    `;
  }

  function renderActiveTab(d) {
    if (state.tab === 'users') return renderUsersTab(d);
    if (state.tab === 'groups') return renderGroupsTab(d);
    if (state.tab === 'logs') return renderLogsTab(d);
    if (state.tab === 'security') return renderSecurityTab(d);
    return renderOverviewTab(d);
  }

  function renderOverviewTab(d) {
    const s = d.stats || {};
    const sys = d.system || {};
    const st = d.storage || {
      quota_bytes: 1024 * 1024 * 1024,
      estimated_used_bytes: 0,
      used_percent: 0,
      metadata_bytes: 0,
      announcement_files: { count: 0, bytes: 0 },
      message_files: { count: 0, bytes: 0 },
      id_documents: { count: 0, bytes: 0 }
    };
    const barColor = st.used_percent >= 80 ? '#c81e1e' : st.used_percent >= 50 ? '#b7791f' : '#0f7a35';
    const barLabel = st.used_percent >= 80 ? 'قارب على الامتلاء' : st.used_percent >= 50 ? 'استخدام متوسط' : 'المساحة آمنة وممتازة';
    const barBadge = st.used_percent >= 80 ? 'badge-red' : st.used_percent >= 50 ? 'badge-amber' : 'badge-blue';
    const admins = (d.users || []).filter((u) => u.role === 'admin');

    return `
      <div class="kpi-grid" style="margin-bottom:18px;">
        <div class="kpi-card">
          <div class="kpi-label">إجمالي الأعضاء</div>
          <div class="kpi-value">${s.total_subscribers ?? 0}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">المعتمدون / قيد الانتظار</div>
          <div class="kpi-value">${s.approved_subscribers ?? 0} / ${s.pending_subscribers ?? 0}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">التبليغات / الرسائل</div>
          <div class="kpi-value">${s.total_announcements ?? 0} / ${s.total_messages ?? 0}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">أجهزة إشعارات الهاتف</div>
          <div class="kpi-value">${s.total_push_devices ?? 0}</div>
        </div>
      </div>

      <div class="card" style="margin-bottom:16px;">
        <div class="card-header">
          <h3>استهلاك مساحة قاعدة البيانات (خطة Firebase المجانية — 1 GB)</h3>
          <span class="badge ${barBadge}">${barLabel} (${st.used_percent}%)</span>
        </div>
        <div class="card-body">
          <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
            <span>المساحة المستخدمة التقديرية: <strong>${formatBytes(st.estimated_used_bytes)}</strong> من أصل <strong>1024 MB (1 GB)</strong></span>
            <span style="color:var(--slate-500);">المتبقي: ${formatBytes(Math.max(0, st.quota_bytes - st.estimated_used_bytes))}</span>
          </div>
          <div style="width:100%;height:14px;background:#e6f4ea;border-radius:999px;overflow:hidden;margin-bottom:14px;">
            <div style="height:100%;width:${Math.max(st.used_percent, st.estimated_used_bytes > 0 ? 1 : 0)}%;background:${barColor};border-radius:999px;transition:width 0.3s ease;"></div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;font-size:12.5px;">
            <div style="padding:10px 12px;border:1px solid var(--slate-200);border-radius:10px;background:#f8fbff;">
              <div style="color:var(--slate-500);">الكتب الرسمية (${st.announcement_files?.count ?? 0} ملف)</div>
              <div style="font-size:15px;color:var(--navy-900);margin-top:3px;">${formatBytes(st.announcement_files?.bytes)}</div>
            </div>
            <div style="padding:10px 12px;border:1px solid var(--slate-200);border-radius:10px;background:#f8fbff;">
              <div style="color:var(--slate-500);">مرفقات المراسلات (${st.message_files?.count ?? 0} ملف)</div>
              <div style="font-size:15px;color:var(--navy-900);margin-top:3px;">${formatBytes(st.message_files?.bytes)}</div>
            </div>
            <div style="padding:10px 12px;border:1px solid var(--slate-200);border-radius:10px;background:#f8fbff;">
              <div style="color:var(--slate-500);">وثائق الهوية (${st.id_documents?.count ?? 0} ملف)</div>
              <div style="font-size:15px;color:var(--navy-900);margin-top:3px;">${formatBytes(st.id_documents?.bytes)}</div>
            </div>
            <div style="padding:10px 12px;border:1px solid var(--slate-200);border-radius:10px;background:#f8fbff;">
              <div style="color:var(--slate-500);">النصوص والبيانات والسجلات</div>
              <div style="font-size:15px;color:var(--navy-900);margin-top:3px;">${formatBytes(st.metadata_bytes)}</div>
            </div>
          </div>
        </div>
      </div>

      <div class="card" style="margin-bottom:16px;">
        <div class="card-header">
          <h3>حساب الأدمن (مدير النظام)</h3>
          <button type="button" class="btn btn-soft btn-sm" data-dev-tab="users">إدارة جميع الحسابات والرموز</button>
        </div>
        <div class="card-body">
          ${admins.map((a) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px;border:1px solid var(--slate-200);border-radius:12px;margin-bottom:8px;background:#f8fbff;">
              <div>
                <div style="font-size:15px;color:var(--navy-900);">${esc(a.full_name)} <span class="badge badge-navy">أدمن</span></div>
                <div style="font-size:13px;color:var(--slate-700);margin-top:4px;">البريد الإلكتروني: <strong>${esc(a.email)}</strong></div>
                <div style="font-size:12px;color:var(--slate-500);margin-top:3px;">
                  آخر دخول: ${formatDate(a.last_login_at)} | آخر إعادة تعيين للرمز: ${formatDate(a.last_code_reset_at)}
                </div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-outline btn-sm" data-copy-email="${esc(a.email)}">نسخ البريد</button>
                <button type="button" class="btn btn-soft btn-sm" data-edit-user="${esc(a.id)}">تعديل البريد</button>
                <button type="button" class="btn btn-primary btn-sm" data-reset-code="${esc(a.id)}">تعيين / توليد رمز دخول</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>المعلومات التقنية وحالة الخادم</h3>
        </div>
        <div class="card-body">
          <div class="table-wrap">
            <table class="data-table">
              <tbody>
                <tr>
                  <td style="width:240px;color:var(--slate-500);">قاعدة البيانات</td>
                  <td>
                    <span class="badge ${sys.db_mode === 'firebase' ? 'badge-blue' : 'badge-amber'}">
                      ${sys.db_mode === 'firebase' ? 'Firebase Cloud Firestore' : 'وضع محلي تجريبي'}
                    </span>
                    ${sys.firebase_project_id ? ` — المشروع: <strong>${esc(sys.firebase_project_id)}</strong>` : ''}
                  </td>
                </tr>
                <tr>
                  <td style="color:var(--slate-500);">وضع تخزين المرفقات</td>
                  <td>${esc(sys.storage_mode || '—')}</td>
                </tr>
                <tr>
                  <td style="color:var(--slate-500);">خدمة البريد الإلكتروني</td>
                  <td>
                    <span class="badge ${sys.email_enabled ? 'badge-blue' : 'badge-red'}">
                      ${sys.email_enabled ? 'مفعّلة وجاهزة' : 'غير مفعّلة'}
                    </span>
                    — المزوّد: <strong>${esc(sys.email_provider || '—')}</strong>
                    ${sys.email_from ? ` (${esc(sys.email_from)})` : ''}
                  </td>
                </tr>
                <tr>
                  <td style="color:var(--slate-500);">إشعارات الهاتف (Web Push)</td>
                  <td>
                    <span class="badge ${sys.vapid_configured ? 'badge-blue' : 'badge-amber'}">
                      ${sys.vapid_configured ? 'مفاتيح VAPID مهيّأة' : 'لم تُولّد بعد'}
                    </span>
                    — عدد الأجهزة المسجلة: <strong>${sys.total_push_devices ?? 0}</strong>
                  </td>
                </tr>
                <tr>
                  <td style="color:var(--slate-500);">إصدار الخادم ومدة التشغيل</td>
                  <td>Node.js ${esc(sys.node_version || '—')} — يعمل منذ ${formatUptime(sys.uptime_seconds)}</td>
                </tr>
                <tr>
                  <td style="color:var(--slate-500);">رابط البوابة المعتمد</td>
                  <td>${esc(sys.site_url || '—')}</td>
                </tr>
                <tr>
                  <td style="color:var(--slate-500);">التسجيل الذاتي للأعضاء</td>
                  <td>${sys.allow_self_registration ? 'مفتوح (بانتظار موافقة الأدمن)' : 'مغلق (إضافة يدوية فقط)'}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function renderUsersTab(d) {
    const users = d.users || [];
    const q = state.userSearch.trim().toLowerCase();
    const filtered = users.filter((u) => {
      if (state.userRoleFilter === 'admin' && u.role !== 'admin') return false;
      if (state.userRoleFilter === 'approved' && (u.role !== 'subscriber' || u.status !== 'approved')) return false;
      if (state.userRoleFilter === 'pending' && (u.role !== 'subscriber' || u.status !== 'pending')) return false;
      if (state.userRoleFilter === 'disabled' && (u.role !== 'subscriber' || u.status !== 'disabled')) return false;
      if (q) {
        const hay = `${u.full_name} ${u.email} ${u.department} ${u.id_number} ${u.phone} ${(u.group_names || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return `
      <div class="card">
        <div class="card-header" style="flex-wrap:wrap;gap:10px;">
          <div>
            <h3 style="margin:0;">جميع الحسابات والأعضاء ورموز الدخول (${filtered.length})</h3>
            <div style="font-size:12px;color:var(--slate-500);margin-top:3px;">
              رموز الدخول مشفّرة أمنياً (bcrypt) لحماية الحسابات؛ يمكنك تعيين أو توليد رمز دخول جديد لأي حساب (أدمن أو عضو) بضغطة زر.
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <input type="search" id="dev-user-search" class="form-control" style="width:230px;" value="${esc(state.userSearch)}" placeholder="بحث بالاسم، البريد، القسم، الهوية..." />
            <select id="dev-user-filter" class="form-control" style="width:165px;">
              <option value="all" ${state.userRoleFilter === 'all' ? 'selected' : ''}>الكل (${users.length})</option>
              <option value="admin" ${state.userRoleFilter === 'admin' ? 'selected' : ''}>الأدمن فقط</option>
              <option value="approved" ${state.userRoleFilter === 'approved' ? 'selected' : ''}>الأعضاء المعتمدون</option>
              <option value="pending" ${state.userRoleFilter === 'pending' ? 'selected' : ''}>بانتظار الموافقة</option>
              <option value="disabled" ${state.userRoleFilter === 'disabled' ? 'selected' : ''}>المعطلون</option>
            </select>
          </div>
        </div>
        <div class="card-body">
          ${filtered.length === 0 ? `
            <div class="empty-state">لا توجد حسابات مطابقة للبحث.</div>
          ` : `
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>الاسم الكامل</th>
                    <th>البريد الإلكتروني</th>
                    <th>الحالة / الصلاحية</th>
                    <th>القسم والهوية</th>
                    <th>الكروبات الخاصة</th>
                    <th>أجهزة الإشعار</th>
                    <th>آخر دخول</th>
                    <th>الإجراءات ورمز الدخول</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered.map((u) => `
                    <tr>
                      <td>
                        <div style="color:var(--navy-900);">${esc(u.full_name)}</div>
                        ${u.phone ? `<div style="font-size:11.5px;color:var(--slate-500);">${esc(u.phone)}</div>` : ''}
                      </td>
                      <td>
                        <div style="direction:ltr;text-align:right;font-size:13px;">${esc(u.email)}</div>
                        <button type="button" class="btn btn-ghost btn-sm" style="padding:2px 6px;font-size:11px;" data-copy-email="${esc(u.email)}">نسخ البريد</button>
                      </td>
                      <td>${statusBadge(u)}</td>
                      <td style="font-size:12.5px;">
                        <div>${esc(u.department || '—')}</div>
                        ${(u.id_type || u.id_number) ? `<div style="color:var(--slate-500);">${esc(u.id_type)} ${esc(u.id_number)}</div>` : ''}
                        ${u.has_id_document ? `<a href="/api/dev/users/${esc(u.id)}/id-document" target="_blank" rel="noopener" style="font-size:11.5px;color:var(--msg-blue);">عرض صورة الهوية</a>` : ''}
                      </td>
                      <td style="font-size:12px;">
                        ${(u.group_names && u.group_names.length)
                          ? u.group_names.map((g) => `<span class="badge badge-slate" style="margin:2px;">${esc(g)}</span>`).join('')
                          : '—'}
                      </td>
                      <td>
                        <span class="badge ${u.push_device_count > 0 ? 'badge-blue' : 'badge-slate'}">${u.push_device_count}</span>
                      </td>
                      <td style="font-size:12px;color:var(--slate-500);">${formatDate(u.last_login_at)}</td>
                      <td>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                          <button type="button" class="btn btn-primary btn-sm" data-reset-code="${esc(u.id)}">رمز الدخول</button>
                          <button type="button" class="btn btn-soft btn-sm" data-edit-user="${esc(u.id)}">تعديل</button>
                          ${u.role !== 'admin' && u.status !== 'approved' ? `<button type="button" class="btn btn-outline btn-sm" data-set-status="${esc(u.id)}" data-status="approved">تفعيل</button>` : ''}
                          ${u.role !== 'admin' && u.status === 'approved' ? `<button type="button" class="btn btn-outline btn-sm" data-set-status="${esc(u.id)}" data-status="disabled">تعطيل</button>` : ''}
                          ${u.role !== 'admin' ? `<button type="button" class="btn btn-danger btn-sm" data-delete-user="${esc(u.id)}">حذف</button>` : ''}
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

  function renderGroupsTab(d) {
    const groups = d.groups || [];
    const anns = d.announcements || [];

    return `
      <div class="card" style="margin-bottom:18px;">
        <div class="card-header">
          <h3>الكروبات الخاصة والأعضاء المنتسبون (${groups.length})</h3>
        </div>
        <div class="card-body">
          ${groups.length === 0 ? `<div class="empty-state">لا توجد كروبات خاصة حالياً.</div>` : `
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>اسم الكروب الخاص</th>
                    <th>الوصف</th>
                    <th>عدد الأعضاء</th>
                    <th>الأعضاء</th>
                  </tr>
                </thead>
                <tbody>
                  ${groups.map((g) => `
                    <tr>
                      <td>${esc(g.name)}</td>
                      <td style="color:var(--slate-500);font-size:12.5px;">${esc(g.description || '—')}</td>
                      <td><span class="badge badge-navy">${g.member_count}</span></td>
                      <td style="font-size:12.5px;">
                        ${g.members.length
                          ? g.members.map((m) => `<span class="badge badge-slate" style="margin:2px;">${esc(m.full_name)}</span>`).join('')
                          : 'لا يوجد أعضاء'}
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
          <h3>التبليغات والكتب الرسمية المنشورة (${anns.length})</h3>
        </div>
        <div class="card-body">
          ${anns.length === 0 ? `<div class="empty-state">لا توجد تبليغات منشورة بعد.</div>` : `
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>العنوان</th>
                    <th>التصنيف / الرقم</th>
                    <th>النطاق</th>
                    <th>المرفقات</th>
                    <th>القراءة / التنزيل</th>
                    <th>التاريخ</th>
                  </tr>
                </thead>
                <tbody>
                  ${anns.map((a) => `
                    <tr>
                      <td>${esc(a.title)}</td>
                      <td style="font-size:12.5px;">${esc(a.category)} ${a.doc_number ? `— ${esc(a.doc_number)}` : ''}</td>
                      <td><span class="badge badge-slate">${a.target_type === 'all' ? 'الجميع' : a.target_type === 'groups' ? 'كروبات خاصة' : 'محددين'}</span></td>
                      <td>${a.attachment_count}</td>
                      <td>${a.read_count} قراءة / ${a.download_count} تنزيل</td>
                      <td style="font-size:12px;color:var(--slate-500);">${formatDate(a.created_at)}</td>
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

  function renderLogsTab(d) {
    const logs = d.email_logs || [];
    const devices = d.push_devices || [];

    return `
      <div class="card" style="margin-bottom:18px;">
        <div class="card-header">
          <h3>اختبار إرسال البريد الإلكتروني من الخادم</h3>
        </div>
        <div class="card-body">
          <form id="dev-test-email-form" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
            <input type="email" name="email" class="form-control" style="max-width:340px;" required placeholder="أدخل البريد الإلكتروني لإرسال رسالة اختبار" />
            <button type="submit" class="btn btn-primary">إرسال بريد تجريبي</button>
          </form>
        </div>
      </div>

      <div class="card" style="margin-bottom:18px;">
        <div class="card-header">
          <h3>أجهزة إشعارات الهاتف المسجّلة (${devices.length})</h3>
        </div>
        <div class="card-body">
          ${devices.length === 0 ? `<div class="empty-state">لا توجد أجهزة مسجّلة لإشعارات الهاتف بعد.</div>` : `
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>المستخدم</th>
                    <th>البريد الإلكتروني</th>
                    <th>الصلاحية</th>
                    <th>نوع الجهاز / مزوّد الإشعار</th>
                    <th>تاريخ التفعيل</th>
                  </tr>
                </thead>
                <tbody>
                  ${devices.map((p) => `
                    <tr>
                      <td>${esc(p.user_name)}</td>
                      <td style="font-size:12.5px;">${esc(p.user_email)}</td>
                      <td><span class="badge ${p.user_role === 'admin' ? 'badge-navy' : 'badge-blue'}">${p.user_role === 'admin' ? 'أدمن' : 'عضو'}</span></td>
                      <td style="font-size:12.5px;">${esc(p.provider)}</td>
                      <td style="font-size:12px;color:var(--slate-500);">${formatDate(p.created_at)}</td>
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
          <h3>سجل إرسال الإشعارات البريدية (${logs.length})</h3>
        </div>
        <div class="card-body">
          ${logs.length === 0 ? `<div class="empty-state">لا توجد سجلات بريدية بعد.</div>` : `
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>المستلم</th>
                    <th>العنوان</th>
                    <th>الحالة</th>
                    <th>تفاصيل الخطأ (إن وجد)</th>
                    <th>التوقيت</th>
                  </tr>
                </thead>
                <tbody>
                  ${logs.map((l) => `
                    <tr>
                      <td>
                        <div>${esc(l.recipient_name || '—')}</div>
                        <div style="font-size:11.5px;color:var(--slate-500);">${esc(l.recipient_email || '')}</div>
                      </td>
                      <td style="font-size:12.5px;">${esc(l.title)}</td>
                      <td>${emailStatusBadge(l.email_status)}</td>
                      <td style="font-size:12px;color:var(--red-600);">${esc(l.email_error || '—')}</td>
                      <td style="font-size:12px;color:var(--slate-500);">${formatDate(l.created_at)}</td>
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

  function renderSecurityTab() {
    const fb = state.accountFeedback;
    return `
      <div class="card" style="max-width:580px;">
        <div class="card-header">
          <h3>إعدادات حساب المبرمج ورمز الدخول</h3>
        </div>
        <div class="card-body">
          <div style="padding:10px 14px;border-radius:10px;background:#f4f7f5;border:1px solid var(--slate-200);margin-bottom:16px;font-size:13px;">
            البريد الحالي للمبرمج: <strong dir="ltr">${esc(state.developer?.email || '')}</strong>
          </div>

          ${fb && fb.type === 'error' ? `
            <div style="padding:12px 14px;border-radius:10px;background:#fee2e2;border:1px solid #fecaca;color:#991b1b;margin-bottom:14px;font-size:13px;">
              ${esc(fb.message)}
            </div>
          ` : ''}

          ${fb && fb.type === 'success' ? `
            <div style="padding:14px;border-radius:12px;background:#e7f5ec;border:1px solid #b7dec4;color:#0b5726;margin-bottom:16px;font-size:13.5px;line-height:1.9;">
              <div><strong>${esc(fb.message)}</strong></div>
              <div style="direction:ltr;text-align:left;margin-top:6px;">
                <div>Email: <strong>${esc(fb.email)}</strong></div>
                ${fb.newPassword ? `<div>Password: <strong>${esc(fb.newPassword)}</strong></div>` : ''}
              </div>
              <button type="button" class="btn btn-soft btn-sm" id="btn-copy-dev-creds" style="margin-top:8px;">نسخ البيانات الجديدة</button>
            </div>
          ` : ''}

          <form id="dev-account-form" autocomplete="off" novalidate>
            <div class="form-group">
              <label class="form-label">البريد الإلكتروني الجديد للمبرمج</label>
              <input type="email" name="new_email" id="dev-new-email" class="form-control" dir="ltr" value="${esc(state.developer?.email || '')}" required placeholder="example@domain.com" />
            </div>
            <div class="form-group">
              <label class="form-label">رمز الدخول الجديد للمبرمج (6 أحرف على الأقل)</label>
              <div style="display:flex;gap:8px;">
                <input type="text" name="new_password" id="dev-new-password" class="form-control" dir="ltr" minlength="6" placeholder="اكتب الرمز الجديد أو اضغط توليد تلقائي" autocomplete="new-password" />
                <button type="button" class="btn btn-soft" id="btn-gen-dev-password">توليد تلقائي</button>
              </div>
              <small style="color:var(--slate-500);display:block;margin-top:4px;">اتركه فارغاً إذا أردت تغيير البريد الإلكتروني فقط.</small>
            </div>
            <button type="submit" class="btn btn-primary">حفظ بيانات المبرمج</button>
          </form>
        </div>
      </div>
    `;
  }

  function openResetCodeModal(user) {
    openModal(`
      <div class="modal-header">
        <h3>تعيين / توليد رمز دخول</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>X</button>
      </div>
      <form id="dev-reset-code-form">
        <div class="modal-body">
          <div style="padding:10px 12px;border-radius:10px;background:#f4f7f5;border:1px solid var(--slate-200);margin-bottom:14px;font-size:13px;">
            <div>الحساب: <strong>${esc(user.full_name)}</strong> (${user.role === 'admin' ? 'أدمن النظام' : 'مشترك'})</div>
            <div style="margin-top:4px;">البريد الإلكتروني: <strong>${esc(user.email)}</strong></div>
          </div>

          <div class="form-group">
            <label class="form-label">أدخل رمز دخول مخصص (أو اضغط توليد تلقائي)</label>
            <div style="display:flex;gap:8px;">
              <input type="text" name="new_password" id="reset-code-input" class="form-control" placeholder="مثال: HKM-AB123456" minlength="6" required />
              <button type="button" class="btn btn-soft" id="btn-gen-random-code">توليد تلقائي</button>
            </div>
          </div>

          <label class="checkbox-line" style="font-size:13px;">
            <input type="checkbox" name="logout_user" checked />
            إنهاء الجلسات السابقة لهذا الحساب فور التغيير
          </label>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" data-close-modal>إلغاء</button>
          <button type="submit" class="btn btn-primary">حفظ رمز الدخول الجديد</button>
        </div>
      </form>
    `, 'modal-sm');

    document.getElementById('btn-gen-random-code')?.addEventListener('click', () => {
      const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
      const c1 = letters[Math.floor(Math.random() * letters.length)];
      const c2 = letters[Math.floor(Math.random() * letters.length)];
      const num = Math.floor(100000 + Math.random() * 900000);
      document.getElementById('reset-code-input').value = `HKM-${c1}${c2}${num}`;
    });

    document.getElementById('dev-reset-code-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await api(`/api/dev/users/${user.id}/reset-code`, {
          method: 'POST',
          body: {
            new_password: fd.get('new_password'),
            logout_user: fd.get('logout_user') === 'on'
          }
        });
        await loadDashboard();
        render();
        openModal(`
          <div class="modal-header">
            <h3>تم تعيين رمز الدخول بنجاح</h3>
            <button type="button" class="btn btn-ghost btn-sm" data-close-modal>X</button>
          </div>
          <div class="modal-body" style="font-size:14px;">
            <p style="margin-top:0;">تم تحديث رمز الدخول للحساب <strong>${esc(res.full_name)}</strong>:</p>
            <div style="padding:14px;border-radius:12px;background:#e7f5ec;border:1px solid #b7dec4;direction:ltr;text-align:left;line-height:1.9;">
              <div>Email: <strong>${esc(res.email)}</strong></div>
              <div>Code: <strong style="font-size:17px;color:#0b5726;">${esc(res.login_code)}</strong></div>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-soft" id="btn-copy-creds">نسخ البريد والرمز</button>
            <button type="button" class="btn btn-primary" data-close-modal>إغلاق</button>
          </div>
        `, 'modal-sm');
        document.getElementById('btn-copy-creds')?.addEventListener('click', () => {
          copyText(`البريد الإلكتروني: ${res.email}\nرمز الدخول: ${res.login_code}`, 'تم نسخ البريد ورمز الدخول.');
        });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function openEditUserModal(user) {
    openModal(`
      <div class="modal-header">
        <h3>تعديل بيانات الحساب</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal>X</button>
      </div>
      <form id="dev-edit-user-form">
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">الاسم الكامل</label>
            <input type="text" name="full_name" class="form-control" value="${esc(user.full_name)}" required />
          </div>
          <div class="form-group">
            <label class="form-label">البريد الإلكتروني</label>
            <input type="email" name="email" class="form-control" value="${esc(user.email)}" required />
          </div>
          <div class="form-group">
            <label class="form-label">القسم</label>
            <input type="text" name="department" class="form-control" value="${esc(user.department || '')}" />
          </div>
          <div class="form-group">
            <label class="form-label">رقم الهاتف</label>
            <input type="text" name="phone" class="form-control" value="${esc(user.phone || '')}" />
          </div>
          ${user.role !== 'admin' ? `
            <div class="form-group">
              <label class="form-label">حالة الحساب</label>
              <select name="status" class="form-control">
                <option value="approved" ${user.status === 'approved' ? 'selected' : ''}>معتمد</option>
                <option value="pending" ${user.status === 'pending' ? 'selected' : ''}>بانتظار الموافقة</option>
                <option value="disabled" ${user.status === 'disabled' ? 'selected' : ''}>معطّل</option>
              </select>
            </div>
          ` : ''}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" data-close-modal>إلغاء</button>
          <button type="submit" class="btn btn-primary">حفظ التغييرات</button>
        </div>
      </form>
    `, 'modal-sm');

    document.getElementById('dev-edit-user-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const body = {
          full_name: fd.get('full_name'),
          email: fd.get('email'),
          department: fd.get('department'),
          phone: fd.get('phone')
        };
        if (user.role !== 'admin') body.status = fd.get('status');
        const res = await api(`/api/dev/users/${user.id}`, { method: 'PATCH', body });
        closeModal();
        await loadDashboard();
        showToast(res.message, 'success');
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function bindDashboardEvents() {
    appEl.querySelectorAll('[data-dev-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tab = btn.getAttribute('data-dev-tab');
        render();
      });
    });

    const doRefresh = async () => {
      try {
        await loadDashboard();
        showToast('تم تحديث بيانات لوحة المبرمج.', 'info');
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    document.getElementById('btn-dev-refresh')?.addEventListener('click', doRefresh);
    document.getElementById('btn-dev-refresh-top')?.addEventListener('click', doRefresh);

    document.getElementById('btn-dev-logout')?.addEventListener('click', async () => {
      await api('/api/dev/logout', { method: 'POST' }).catch(() => {});
      state.authenticated = false;
      state.developer = null;
      state.data = null;
      showToast('تم تسجيل الخروج من لوحة المبرمج بأمان.', 'info');
      render();
    });

    const searchInput = document.getElementById('dev-user-search');
    searchInput?.addEventListener('input', (e) => {
      state.userSearch = e.target.value;
      render();
      const el = document.getElementById('dev-user-search');
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });

    document.getElementById('dev-user-filter')?.addEventListener('change', (e) => {
      state.userRoleFilter = e.target.value;
      render();
    });

    appEl.querySelectorAll('[data-copy-email]').forEach((btn) => {
      btn.addEventListener('click', () => {
        copyText(btn.getAttribute('data-copy-email'), 'تم نسخ البريد الإلكتروني.');
      });
    });

    const allUsers = state.data?.users || [];

    appEl.querySelectorAll('[data-reset-code]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const u = allUsers.find((x) => x.id === btn.getAttribute('data-reset-code'));
        if (u) openResetCodeModal(u);
      });
    });

    appEl.querySelectorAll('[data-edit-user]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const u = allUsers.find((x) => x.id === btn.getAttribute('data-edit-user'));
        if (u) openEditUserModal(u);
      });
    });

    appEl.querySelectorAll('[data-set-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-set-status');
        const nextStatus = btn.getAttribute('data-status');
        try {
          const res = await api(`/api/dev/users/${uid}`, { method: 'PATCH', body: { status: nextStatus } });
          await loadDashboard();
          showToast(res.message, 'success');
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    appEl.querySelectorAll('[data-delete-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-delete-user');
        const u = allUsers.find((x) => x.id === uid);
        if (!confirm(`هل أنت متأكد من حذف حساب المشترك (${u?.full_name || ''}) نهائياً؟`)) return;
        try {
          const res = await api(`/api/dev/users/${uid}`, { method: 'DELETE' });
          await loadDashboard();
          showToast(res.message, 'success');
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    document.getElementById('dev-test-email-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const fd = new FormData(e.target);
        const res = await api('/api/dev/test-email', {
          method: 'POST',
          body: { email: fd.get('email') }
        });
        showToast(res.message, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('btn-gen-dev-password')?.addEventListener('click', () => {
      const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
      const c1 = letters[Math.floor(Math.random() * letters.length)];
      const c2 = letters[Math.floor(Math.random() * letters.length)];
      const num = Math.floor(100000 + Math.random() * 900000);
      const input = document.getElementById('dev-new-password');
      if (input) input.value = `Dev-${c1}${c2}${num}`;
    });

    document.getElementById('btn-copy-dev-creds')?.addEventListener('click', () => {
      const fb = state.accountFeedback;
      if (!fb) return;
      const lines = [`البريد الإلكتروني للمبرمج: ${fb.email}`];
      if (fb.newPassword) lines.push(`رمز الدخول للمبرمج: ${fb.newPassword}`);
      copyText(lines.join('\n'), 'تم نسخ بيانات دخول المبرمج الجديدة.');
    });

    document.getElementById('dev-account-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type="submit"]');
      const fd = new FormData(e.target);
      const newEmail = String(fd.get('new_email') || '').trim().toLowerCase();
      const newPassword = String(fd.get('new_password') || '').trim();

      if (newEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
        state.accountFeedback = { type: 'error', message: 'يرجى إدخال بريد إلكتروني صحيح (مثال: name@domain.com).' };
        showToast(state.accountFeedback.message, 'error');
        render();
        return;
      }
      if (newPassword && newPassword.length < 6) {
        state.accountFeedback = { type: 'error', message: 'رمز الدخول الجديد يجب أن لا يقل عن 6 أحرف.' };
        showToast(state.accountFeedback.message, 'error');
        render();
        return;
      }

      btn.disabled = true;
      try {
        const res = await api('/api/dev/account', {
          method: 'POST',
          body: {
            new_email: newEmail,
            new_password: newPassword
          }
        });
        await loadDashboard();
        state.developer = res.developer;
        state.accountFeedback = {
          type: 'success',
          message: res.message,
          email: res.developer.email,
          newPassword: newPassword || ''
        };
        showToast(res.message, 'success');
        render();
      } catch (err) {
        state.accountFeedback = { type: 'error', message: err.message };
        showToast(err.message, 'error');
        render();
      } finally {
        btn.disabled = false;
      }
    });
  }

  init();
})();
