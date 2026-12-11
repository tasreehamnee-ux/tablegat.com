const nodemailer = require('nodemailer');
const { getStore } = require('./db');

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function priorityBadge(priority) {
  if (priority === 'urgent') {
    return { label: 'عاجل جداً', bg: '#FEE2E2', color: '#991B1B' };
  }
  if (priority === 'important') {
    return { label: 'مهم', bg: '#FEF3C7', color: '#92400E' };
  }
  return { label: 'رسمي', bg: '#E0F2FE', color: '#075985' };
}

function buildAnnouncementEmailHtml({ settings, recipient, announcement }) {
  const badge = priorityBadge(announcement.priority);
  const siteUrl = (settings.site_url || 'http://localhost:3000').replace(/\/+$/, '');
  const attachmentsCount = (announcement.attachments || []).length;
  const excerpt = String(announcement.body || '').slice(0, 450);

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:24px;background:#F4F6F9;font-family:Arial,Tahoma,sans-serif;font-weight:bold;color:#1E293B;direction:rtl;">
  <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #E2E8F0;box-shadow:0 4px 20px rgba(15,41,66,0.06);">
    <div style="background:#003B8E;color:#FFFFFF;padding:24px 28px;">
      <div style="font-size:13px;opacity:0.85;margin-bottom:6px;">${escapeHtml(settings.site_name)}</div>
      <h1 style="margin:0;font-size:20px;line-height:1.5;">إشعار بتبليغ جديد</h1>
    </div>
    <div style="padding:26px 28px;">
      <p style="margin:0 0 16px;font-size:15px;">مرحباً <strong>${escapeHtml(recipient.full_name)}</strong>،</p>
      <p style="margin:0 0 18px;font-size:14px;color:#475569;">تم نشر تبليغ / كتاب رسمي جديد مخصّص لك في البوابة:</p>

      <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-right:4px solid #003B8E;border-radius:10px;padding:18px;margin-bottom:20px;">
        <div style="margin-bottom:10px;">
          <span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:bold;background:${badge.bg};color:${badge.color};">${badge.label}</span>
          <span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;background:#E2E8F0;color:#334155;margin-right:6px;">${escapeHtml(announcement.category || 'تبليغ')}</span>
        </div>
        <h2 style="margin:0 0 10px;font-size:18px;color:#0F172A;">${escapeHtml(announcement.title)}</h2>
        ${announcement.doc_number || announcement.doc_date || announcement.issuer ? `
        <div style="font-size:13px;color:#475569;margin-bottom:12px;line-height:1.8;">
          ${announcement.doc_number ? `<div><strong>رقم الكتاب:</strong> ${escapeHtml(announcement.doc_number)}</div>` : ''}
          ${announcement.doc_date ? `<div><strong>تاريخ الكتاب:</strong> ${escapeHtml(announcement.doc_date)}</div>` : ''}
          ${announcement.issuer ? `<div><strong>الجهة المصدرة:</strong> ${escapeHtml(announcement.issuer)}</div>` : ''}
        </div>` : ''}
        <p style="margin:0;font-size:14px;line-height:1.8;color:#334155;white-space:pre-line;">${escapeHtml(excerpt)}${announcement.body && announcement.body.length > 450 ? '...' : ''}</p>
        ${attachmentsCount > 0 ? `
        <div style="margin-top:14px;padding-top:12px;border-top:1px dashed #CBD5E1;font-size:13px;color:#003B8E;font-weight:bold;">
          يحتوي هذا التبليغ على (${attachmentsCount}) مرفق / كتاب رسمي قابل للتنزيل داخل البوابة.
        </div>` : ''}
      </div>

      <div style="text-align:center;margin:24px 0;">
        <a href="${escapeHtml(siteUrl)}" style="display:inline-block;background:#003B8E;color:#FFFFFF;text-decoration:none;padding:12px 28px;border-radius:8px;font-size:15px;font-weight:bold;">عرض التبليغ وتنزيل الكتاب الرسمي</a>
      </div>

      <p style="margin:18px 0 0;font-size:12px;color:#64748B;border-top:1px solid #F1F5F9;padding-top:14px;">
        هذا الإشعار مُرسل إليك بشكل فردي وسري تماماً، ولا يمكن لأي مشترك آخر الاطلاع على بريدك أو بياناتك.
      </p>
    </div>
  </div>
</body>
</html>`;
}

function buildRegistrationReceivedEmailHtml({ settings, recipient }) {
  const siteUrl = (settings.site_url || 'http://localhost:3000').replace(/\/+$/, '');
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:24px;background:#F4F6F9;font-family:Arial,Tahoma,sans-serif;font-weight:bold;color:#1E293B;direction:rtl;">
  <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #E2E8F0;">
    <div style="background:#003B8E;color:#FFFFFF;padding:22px 26px;">
      <h1 style="margin:0;font-size:19px;">${escapeHtml(settings.site_name)}</h1>
    </div>
    <div style="padding:26px;">
      <p style="font-size:15px;margin-top:0;">مرحباً <strong>${escapeHtml(recipient.full_name)}</strong>،</p>
      <p style="font-size:14px;line-height:1.8;color:#334155;">تم استلام طلب انضمامك بنجاح وهو الآن قيد المراجعة من قبل الإدارة. سيصلك إشعار بريدي فور الموافقة على حسابك وتفعيله.</p>
      <div style="text-align:center;margin:24px 0;">
        <a href="${escapeHtml(siteUrl)}" style="display:inline-block;background:#003B8E;color:#FFFFFF;text-decoration:none;padding:12px 26px;border-radius:8px;font-size:15px;font-weight:bold;">زيارة البوابة</a>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildPrivateMessageEmailHtml({ settings, recipient, messageBody, hasAttachment }) {
  const siteUrl = (settings.site_url || 'http://localhost:3000').replace(/\/+$/, '');
  const excerpt = String(messageBody || '').slice(0, 400);
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:24px;background:#F4F6F9;font-family:Arial,Tahoma,sans-serif;font-weight:bold;color:#1E293B;direction:rtl;">
  <div style="max-width:580px;margin:0 auto;background:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #E2E8F0;">
    <div style="background:#003B8E;color:#FFFFFF;padding:22px 26px;">
      <div style="font-size:13px;opacity:0.85;margin-bottom:4px;">${escapeHtml(settings.site_name)}</div>
      <h1 style="margin:0;font-size:19px;">رسالة خاصة جديدة من الإدارة</h1>
    </div>
    <div style="padding:26px;">
      <p style="font-size:15px;margin-top:0;">مرحباً <strong>${escapeHtml(recipient.full_name)}</strong>،</p>
      <p style="font-size:14px;color:#475569;margin-bottom:14px;">لديك رسالة خاصة جديدة من الإدارة يمكنك الاطلاع عليها والرد عليها بشكل مستقل داخل البوابة:</p>
      <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-right:4px solid #003B8E;border-radius:10px;padding:16px;margin-bottom:18px;">
        <p style="margin:0;font-size:14px;line-height:1.8;color:#1E293B;white-space:pre-line;">${escapeHtml(excerpt)}${messageBody && messageBody.length > 400 ? '...' : ''}</p>
        ${hasAttachment ? `<div style="margin-top:10px;padding-top:10px;border-top:1px dashed #CBD5E1;font-size:13px;color:#003B8E;font-weight:bold;">تحتوي هذه الرسالة على ملف مرفق قابل للتنزيل داخل البوابة.</div>` : ''}
      </div>
      <div style="text-align:center;margin:22px 0;">
        <a href="${escapeHtml(siteUrl)}" style="display:inline-block;background:#003B8E;color:#FFFFFF;text-decoration:none;padding:12px 26px;border-radius:8px;font-size:15px;font-weight:bold;">فتح المراسلة والرد على الإدارة</a>
      </div>
      <p style="margin:16px 0 0;font-size:12px;color:#64748B;border-top:1px solid #F1F5F9;padding-top:12px;">
        هذه الرسالة خاصة بك ومستقلة تماماً؛ ردّك عليها يصل إلى الإدارة فقط ولا يطلع عليه أي مشترك آخر.
      </p>
    </div>
  </div>
</body>
</html>`;
}

function buildApprovalEmailHtml({ settings, recipient }) {
  const siteUrl = (settings.site_url || 'http://localhost:3000').replace(/\/+$/, '');
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:24px;background:#F4F6F9;font-family:Arial,Tahoma,sans-serif;font-weight:bold;color:#1E293B;direction:rtl;">
  <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #E2E8F0;">
    <div style="background:#003B8E;color:#FFFFFF;padding:22px 26px;">
      <h1 style="margin:0;font-size:19px;">${escapeHtml(settings.site_name)}</h1>
    </div>
    <div style="padding:26px;">
      <p style="font-size:15px;margin-top:0;">مرحباً <strong>${escapeHtml(recipient.full_name)}</strong>،</p>
      <p style="font-size:14px;line-height:1.8;color:#334155;">تمت الموافقة على طلب اشتراكك من قبل الإدارة بنجاح. يمكنك الآن تسجيل الدخول للاطلاع على التبليغات وتنزيل الكتب الرسمية الخاصة بك بخصوصية تامة.</p>
      <div style="text-align:center;margin:24px 0;">
        <a href="${escapeHtml(siteUrl)}" style="display:inline-block;background:#004AAD;color:#FFFFFF;text-decoration:none;padding:12px 26px;border-radius:8px;font-size:15px;font-weight:bold;">الدخول إلى البوابة</a>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function resolveRuntimeMailConfig(settings) {
  const gasUrl = (process.env.GAS_EMAIL_URL || '').trim();
  const gasSecret = (process.env.GAS_EMAIL_SECRET || '').trim();
  const brevoApiKey = (process.env.BREVO_API_KEY || settings.brevo_api_key || '').trim();
  const resendApiKey = (process.env.RESEND_API_KEY || settings.resend_api_key || '').trim();
  const smtpHost = (process.env.SMTP_HOST || settings.smtp_host || '').trim();
  const smtpPort = Number(process.env.SMTP_PORT || settings.smtp_port || 587);
  const smtpSecure = process.env.SMTP_SECURE !== undefined
    ? String(process.env.SMTP_SECURE).toLowerCase() === 'true'
    : Boolean(settings.smtp_secure);
  const smtpUser = (process.env.SMTP_USER || settings.smtp_user || '').trim();
  const smtpPass = (process.env.SMTP_PASS || settings.smtp_pass || '').trim();
  const fromEmail = (process.env.SMTP_FROM_EMAIL || settings.smtp_from_email || smtpUser || '').trim();
  const fromName = (settings.smtp_from_name || process.env.SMTP_FROM_NAME || settings.site_name || 'بوابة التبليغات والكتب الرسمية').trim();

  const readyByProvider = {
    gas: Boolean(gasUrl),
    brevo: Boolean(brevoApiKey && fromEmail),
    resend: Boolean(resendApiKey && fromEmail),
    smtp: Boolean(smtpHost && smtpUser && smtpPass)
  };

  // Prefer explicitly configured provider IF it actually has credentials; otherwise fall back to any configured provider
  const requested = (process.env.EMAIL_PROVIDER || settings.email_provider || '').trim().toLowerCase();
  let provider = requested;
  if (!readyByProvider[provider]) {
    if (readyByProvider.gas) provider = 'gas';
    else if (readyByProvider.brevo) provider = 'brevo';
    else if (readyByProvider.resend) provider = 'resend';
    else if (readyByProvider.smtp) provider = 'smtp';
    else provider = requested || 'gas';
  }

  const hasProviderCreds = Boolean(readyByProvider[provider]);
  const envEnabled = String(process.env.SMTP_ENABLED || '').toLowerCase() === 'true';
  const enabled = hasProviderCreds && (settings.smtp_enabled !== false || envEnabled);

  return {
    enabled,
    hasProviderCreds,
    provider,
    gasUrl,
    gasSecret,
    brevoApiKey,
    resendApiKey,
    smtpHost,
    smtpPort,
    smtpSecure,
    smtpUser,
    smtpPass,
    fromEmail,
    fromName
  };
}

/**
 * Unified 1-to-1 email sender configured strictly via server environment variables.
 */
async function dispatchSingleEmail({ settings, toEmail, toName, subject, html }) {
  const cfg = resolveRuntimeMailConfig(settings);

  if (cfg.provider === 'gas') {
    const res = await fetch(cfg.gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'follow',
      body: JSON.stringify({
        secret: cfg.gasSecret,
        to: toEmail,
        subject,
        html,
        fromName: cfg.fromName
      }),
      signal: AbortSignal.timeout(20000)
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch {}
    if (!res.ok || !parsed || parsed.ok !== true) {
      const snippet = text ? text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180) : '';
      throw new Error(parsed?.error || `استجابة غير صالحة من Google Script (HTTP ${res.status}): ${snippet}`);
    }
    return;
  }

  if (cfg.provider === 'brevo') {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': cfg.brevoApiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        sender: { name: cfg.fromName, email: cfg.fromEmail },
        to: [{ email: toEmail, name: toName || toEmail }],
        subject,
        htmlContent: html
      }),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.message || `Brevo API Error (HTTP ${res.status})`);
    }
    return;
  }

  if (cfg.provider === 'resend') {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.resendApiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: `${cfg.fromName} <${cfg.fromEmail}>`,
        to: [toEmail],
        subject,
        html
      }),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.message || `Resend API Error (HTTP ${res.status})`);
    }
    return;
  }

  // Traditional SMTP
  const transporter = nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpSecure,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    auth: {
      user: cfg.smtpUser,
      pass: cfg.smtpPass
    }
  });

  await transporter.sendMail({
    from: `"${cfg.fromName}" <${cfg.fromEmail}>`,
    to: toEmail, // STRICTLY single recipient — zero visibility of other subscribers
    subject,
    html
  });
}

function hasValidEmail(recipient) {
  return Boolean(recipient && recipient.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(recipient.email).trim()));
}

async function sendIndividualAnnouncementEmail({ recipient, announcement, notificationId }) {
  const store = getStore();
  if (!hasValidEmail(recipient)) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'skipped',
        email_error: 'لا يوجد بريد إلكتروني مسجّل لهذا الموظف'
      });
    }
    return { status: 'skipped' };
  }
  const settings = await store.getSettings();
  const cfg = resolveRuntimeMailConfig(settings);

  if (!cfg.enabled) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'simulated',
        email_error: 'خدمة البريد غير مفعّلة على الخادم حالياً'
      });
    }
    return { status: 'simulated' };
  }

  try {
    const subjectPrefix = announcement.priority === 'urgent' ? '[عاجل] ' : '';
    await dispatchSingleEmail({
      settings,
      toEmail: recipient.email,
      toName: recipient.full_name,
      subject: `${subjectPrefix}تبليغ جديد: ${announcement.title}`,
      html: buildAnnouncementEmailHtml({ settings, recipient, announcement })
    });

    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'sent',
        email_error: null
      });
    }
    return { status: 'sent' };
  } catch (err) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'failed',
        email_error: err.message
      });
    }
    return { status: 'failed', error: err.message };
  }
}

async function sendRegistrationReceivedEmail(recipient, notificationId = null) {
  const store = getStore();
  if (!hasValidEmail(recipient)) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'skipped',
        email_error: 'لا يوجد بريد إلكتروني مسجّل لهذا الموظف'
      });
    }
    return { status: 'skipped' };
  }
  const settings = await store.getSettings();
  const cfg = resolveRuntimeMailConfig(settings);
  if (!cfg.enabled) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'simulated',
        email_error: 'خدمة البريد غير مفعّلة على الخادم حالياً'
      });
    }
    return { status: 'simulated' };
  }

  try {
    await dispatchSingleEmail({
      settings,
      toEmail: recipient.email,
      toName: recipient.full_name,
      subject: `تم استلام طلب انضمامك في ${settings.site_name}`,
      html: buildRegistrationReceivedEmailHtml({ settings, recipient })
    });
    if (notificationId) {
      await store.updateNotification(notificationId, { email_status: 'sent', email_error: null });
    }
    return { status: 'sent' };
  } catch (err) {
    if (notificationId) {
      await store.updateNotification(notificationId, { email_status: 'failed', email_error: err.message });
    }
    return { status: 'failed', error: err.message };
  }
}

async function sendAccountApprovedEmail(recipient, notificationId = null) {
  const store = getStore();
  if (!hasValidEmail(recipient)) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'skipped',
        email_error: 'لا يوجد بريد إلكتروني مسجّل لهذا الموظف'
      });
    }
    return { status: 'skipped' };
  }
  const settings = await store.getSettings();
  const cfg = resolveRuntimeMailConfig(settings);
  if (!cfg.enabled) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'simulated',
        email_error: 'خدمة البريد غير مفعّلة على الخادم حالياً'
      });
    }
    return { status: 'simulated' };
  }

  try {
    await dispatchSingleEmail({
      settings,
      toEmail: recipient.email,
      toName: recipient.full_name,
      subject: `تم تفعيل حسابك في ${settings.site_name}`,
      html: buildApprovalEmailHtml({ settings, recipient })
    });
    if (notificationId) {
      await store.updateNotification(notificationId, { email_status: 'sent', email_error: null });
    }
    return { status: 'sent' };
  } catch (err) {
    if (notificationId) {
      await store.updateNotification(notificationId, { email_status: 'failed', email_error: err.message });
    }
    return { status: 'failed', error: err.message };
  }
}

async function sendPrivateMessageEmail({ recipient, messageBody, hasAttachment, notificationId = null }) {
  const store = getStore();
  if (!hasValidEmail(recipient)) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'skipped',
        email_error: 'لا يوجد بريد إلكتروني مسجّل لهذا الموظف'
      });
    }
    return { status: 'skipped' };
  }
  const settings = await store.getSettings();
  const cfg = resolveRuntimeMailConfig(settings);
  if (!cfg.enabled) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'simulated',
        email_error: 'خدمة البريد غير مفعّلة على الخادم حالياً'
      });
    }
    return { status: 'simulated' };
  }

  try {
    await dispatchSingleEmail({
      settings,
      toEmail: recipient.email,
      toName: recipient.full_name,
      subject: `رسالة خاصة جديدة من الإدارة — ${settings.site_name}`,
      html: buildPrivateMessageEmailHtml({ settings, recipient, messageBody, hasAttachment })
    });
    if (notificationId) {
      await store.updateNotification(notificationId, { email_status: 'sent', email_error: null });
    }
    return { status: 'sent' };
  } catch (err) {
    if (notificationId) {
      await store.updateNotification(notificationId, { email_status: 'failed', email_error: err.message });
    }
    return { status: 'failed', error: err.message };
  }
}

async function sendTestEmail(targetEmail) {
  const store = getStore();
  const settings = await store.getSettings();
  const cfg = resolveRuntimeMailConfig(settings);
  if (!cfg.hasProviderCreds) {
    throw new Error('خدمة البريد الإلكتروني غير مهيّأة على الخادم بعد. يرجى التواصل مع المبرمج لضبط إعدادات الخادم.');
  }

  await dispatchSingleEmail({
    settings,
    toEmail: targetEmail,
    toName: targetEmail,
    subject: `رسالة اختبار - ${settings.site_name}`,
    html: `<div dir="rtl" style="font-family:Arial,Tahoma,sans-serif;font-weight:bold;padding:20px;">
      <h2 style="color:#003B8E;">نجح إعداد إرسال الإشعارات البريدية</h2>
      <p>إعدادات البريد في <strong>${escapeHtml(settings.site_name)}</strong> تعمل بشكل صحيح وسيتم إرسال إشعارات التبليغات لكل مشترك بشكل فردي وسري.</p>
    </div>`
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Dispatches individual 1-to-1 emails safely without triggering Google Apps Script
 * simultaneous-invocation throttling. Runs strictly sequentially with a brief pause
 * and 1 automatic retry on transient errors.
 */
async function dispatchEmailQueue(items, sendOneFn) {
  const summary = { sent: 0, simulated: 0, failed: 0, errors: [] };
  if (!Array.isArray(items) || items.length === 0) return summary;

  for (let i = 0; i < items.length; i++) {
    let result;
    try {
      result = await sendOneFn(items[i]);
    } catch (err) {
      result = { status: 'failed', error: err.message };
    }

    // Automatic single retry on transient failure (e.g. Google Apps Script burst throttle)
    if (result?.status === 'failed') {
      await sleep(1400);
      try {
        result = await sendOneFn(items[i]);
      } catch (err) {
        result = { status: 'failed', error: err.message };
      }
    }

    const st = result?.status || 'failed';
    if (st === 'sent') summary.sent += 1;
    else if (st === 'simulated') summary.simulated += 1;
    else {
      summary.failed += 1;
      if (result?.error) summary.errors.push(result.error);
    }

    // Brief spacing between individual emails so Gmail / Apps Script never rate-limits
    if (i < items.length - 1 && st !== 'simulated') {
      await sleep(450);
    }
  }

  return summary;
}

module.exports = {
  resolveRuntimeMailConfig,
  sendIndividualAnnouncementEmail,
  sendRegistrationReceivedEmail,
  sendAccountApprovedEmail,
  sendPrivateMessageEmail,
  sendTestEmail,
  dispatchEmailQueue
};
