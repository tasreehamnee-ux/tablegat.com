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
<body style="margin:0;padding:24px;background:#F4F6F9;font-family:'Segoe UI',Tahoma,Arial,sans-serif;color:#1E293B;direction:rtl;">
  <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #E2E8F0;box-shadow:0 4px 20px rgba(15,41,66,0.06);">
    <div style="background:#0F2942;color:#FFFFFF;padding:24px 28px;">
      <div style="font-size:13px;opacity:0.85;margin-bottom:6px;">${escapeHtml(settings.site_name)}</div>
      <h1 style="margin:0;font-size:20px;line-height:1.5;">إشعار بتبليغ جديد</h1>
    </div>
    <div style="padding:26px 28px;">
      <p style="margin:0 0 16px;font-size:15px;">مرحباً <strong>${escapeHtml(recipient.full_name)}</strong>،</p>
      <p style="margin:0 0 18px;font-size:14px;color:#475569;">تم نشر تبليغ / كتاب رسمي جديد مخصّص لك في البوابة:</p>

      <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-right:4px solid #0F2942;border-radius:10px;padding:18px;margin-bottom:20px;">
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
        <div style="margin-top:14px;padding-top:12px;border-top:1px dashed #CBD5E1;font-size:13px;color:#0F2942;font-weight:bold;">
          📎 يحتوي هذا التبليغ على (${attachmentsCount}) مرفق / كتاب رسمي قابل للتنزيل داخل البوابة.
        </div>` : ''}
      </div>

      <div style="text-align:center;margin:24px 0;">
        <a href="${escapeHtml(siteUrl)}" style="display:inline-block;background:#0F2942;color:#FFFFFF;text-decoration:none;padding:12px 28px;border-radius:8px;font-size:15px;font-weight:bold;">عرض التبليغ وتنزيل الكتاب الرسمي</a>
      </div>

      <p style="margin:18px 0 0;font-size:12px;color:#64748B;border-top:1px solid #F1F5F9;padding-top:14px;">
        هذا الإشعار مُرسل إليك بشكل فردي وسري تماماً، ولا يمكن لأي مشترك آخر الاطلاع على بريدك أو بياناتك.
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
<body style="margin:0;padding:24px;background:#F4F6F9;font-family:'Segoe UI',Tahoma,Arial,sans-serif;color:#1E293B;direction:rtl;">
  <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #E2E8F0;">
    <div style="background:#0F2942;color:#FFFFFF;padding:22px 26px;">
      <h1 style="margin:0;font-size:19px;">${escapeHtml(settings.site_name)}</h1>
    </div>
    <div style="padding:26px;">
      <p style="font-size:15px;margin-top:0;">مرحباً <strong>${escapeHtml(recipient.full_name)}</strong>،</p>
      <p style="font-size:14px;line-height:1.8;color:#334155;">تمت الموافقة على طلب اشتراكك من قبل الإدارة بنجاح. يمكنك الآن تسجيل الدخول للاطلاع على التبليغات وتنزيل الكتب الرسمية الخاصة بك بخصوصية تامة.</p>
      <div style="text-align:center;margin:24px 0;">
        <a href="${escapeHtml(siteUrl)}" style="display:inline-block;background:#059669;color:#FFFFFF;text-decoration:none;padding:12px 26px;border-radius:8px;font-size:15px;font-weight:bold;">الدخول إلى البوابة</a>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function isEmailConfigured(settings) {
  if (!settings.smtp_enabled) return false;
  const provider = settings.email_provider || 'brevo';
  if (provider === 'brevo') {
    return Boolean(settings.brevo_api_key && (settings.smtp_from_email || settings.smtp_user));
  }
  if (provider === 'resend') {
    return Boolean(settings.resend_api_key && (settings.smtp_from_email || settings.smtp_user));
  }
  return Boolean(settings.smtp_host && settings.smtp_user && settings.smtp_pass);
}

/**
 * Unified 1-to-1 email sender supporting:
 * - Brevo HTTPS API (works on Render Free Tier / Netlify / Vercel without custom domain!)
 * - Resend HTTPS API (works over HTTPS port 443)
 * - Traditional SMTP (Nodemailer)
 */
async function dispatchSingleEmail({ settings, toEmail, toName, subject, html }) {
  const provider = settings.email_provider || 'brevo';
  const fromEmail = settings.smtp_from_email || settings.smtp_user;
  const fromName = settings.smtp_from_name || settings.site_name || 'بوابة التبليغات';

  if (provider === 'brevo') {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': settings.brevo_api_key,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        sender: { name: fromName, email: fromEmail },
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

  if (provider === 'resend') {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.resend_api_key}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: `${fromName} <${fromEmail}>`,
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
    host: settings.smtp_host,
    port: Number(settings.smtp_port || 587),
    secure: Boolean(settings.smtp_secure),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    auth: {
      user: settings.smtp_user,
      pass: settings.smtp_pass
    }
  });

  await transporter.sendMail({
    from: `"${fromName}" <${fromEmail}>`,
    to: toEmail, // STRICTLY single recipient — zero visibility of other subscribers
    subject,
    html
  });
}

async function sendIndividualAnnouncementEmail({ recipient, announcement, notificationId }) {
  const store = getStore();
  const settings = await store.getSettings();

  if (!isEmailConfigured(settings)) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'simulated',
        email_error: 'إرسال البريد غير مفعّل بعد — يمكنك تفعيله من تبويب (الإعدادات والبريد) في لوحة الأدمن'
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

async function sendAccountApprovedEmail(recipient) {
  const store = getStore();
  const settings = await store.getSettings();
  if (!isEmailConfigured(settings)) return { status: 'simulated' };

  try {
    await dispatchSingleEmail({
      settings,
      toEmail: recipient.email,
      toName: recipient.full_name,
      subject: `تم تفعيل حسابك في ${settings.site_name}`,
      html: buildApprovalEmailHtml({ settings, recipient })
    });
    return { status: 'sent' };
  } catch (err) {
    return { status: 'failed', error: err.message };
  }
}

async function sendTestEmail(targetEmail) {
  const store = getStore();
  const settings = await store.getSettings();
  if (!isEmailConfigured(settings)) {
    throw new Error('يرجى تفعيل البريد وإدخال بيانات مزود الإرسال (Brevo أو Resend أو SMTP) وحفظها أولاً.');
  }

  await dispatchSingleEmail({
    settings,
    toEmail: targetEmail,
    toName: targetEmail,
    subject: `رسالة اختبار - ${settings.site_name}`,
    html: `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;padding:20px;">
      <h2 style="color:#0F2942;">نجح إعداد إرسال الإشعارات البريدية ✅</h2>
      <p>إعدادات البريد في <strong>${escapeHtml(settings.site_name)}</strong> تعمل بشكل صحيح وسيتم إرسال إشعارات التبليغات لكل مشترك بشكل فردي وسري.</p>
    </div>`
  });
}

module.exports = {
  sendIndividualAnnouncementEmail,
  sendAccountApprovedEmail,
  sendTestEmail
};
