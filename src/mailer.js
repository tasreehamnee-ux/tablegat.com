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

function createTransporter(settings) {
  if (!settings.smtp_enabled || !settings.smtp_host || !settings.smtp_user || !settings.smtp_pass) {
    return null;
  }
  return nodemailer.createTransport({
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
}

/**
 * Sends a strictly 1-to-1 email to a single subscriber (NEVER CC/BCC/bulk To).
 */
async function sendIndividualAnnouncementEmail({ recipient, announcement, notificationId }) {
  const store = getStore();
  const settings = await store.getSettings();
  const transporter = createTransporter(settings);

  if (!transporter) {
    if (notificationId) {
      await store.updateNotification(notificationId, {
        email_status: 'simulated',
        email_error: 'بريد SMTP غير مفعّل بعد — يمكنك تفعيله من إعدادات البريد في لوحة الأدمن'
      });
    }
    return { status: 'simulated' };
  }

  try {
    const fromEmail = settings.smtp_from_email || settings.smtp_user;
    const fromName = settings.smtp_from_name || settings.site_name;
    const subjectPrefix = announcement.priority === 'urgent' ? '[عاجل] ' : '';

    await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: recipient.email, // STRICTLY single recipient — zero visibility of other subscribers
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
  const transporter = createTransporter(settings);
  if (!transporter) return { status: 'simulated' };

  try {
    const fromEmail = settings.smtp_from_email || settings.smtp_user;
    const fromName = settings.smtp_from_name || settings.site_name;
    await transporter.sendMail({
      from: `"${fromName}" <${fromEmail}>`,
      to: recipient.email,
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
  const transporter = createTransporter(settings);
  if (!transporter) {
    throw new Error('يرجى تفعيل البريد وإدخال بيانات خادم SMTP وحفظها أولاً.');
  }

  const fromEmail = settings.smtp_from_email || settings.smtp_user;
  const fromName = settings.smtp_from_name || settings.site_name;

  await transporter.sendMail({
    from: `"${fromName}" <${fromEmail}>`,
    to: targetEmail,
    subject: `رسالة اختبار - ${settings.site_name}`,
    html: `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;padding:20px;">
      <h2 style="color:#0F2942;">نجح الاتصال بخادم البريد الإلكتروني ✅</h2>
      <p>إعدادات SMTP في <strong>${escapeHtml(settings.site_name)}</strong> تعمل بشكل صحيح وسيتم إرسال إشعارات التبليغات لكل مشترك بشكل فردي وسري.</p>
    </div>`
  });
}

module.exports = {
  sendIndividualAnnouncementEmail,
  sendAccountApprovedEmail,
  sendTestEmail
};
