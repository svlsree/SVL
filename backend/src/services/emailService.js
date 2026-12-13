const { google } = require('googleapis');
const nodemailer = require('nodemailer');
const { env } = require('../config/env');
const logger = require('../lib/logger');

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function resolveProductPageUrl(quote) {
  const baseUrl = (env.customerSiteUrl || 'https://www.svlmachines.com').replace(/\/+$/, '');
  const raw = String(quote?.product_url || '').trim();

  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/\/product\.html(\?|$)/i, '/product$1');
  }
  if (raw) {
    const cleanRel = raw.replace(/^\/+/, '').replace(/^product\.html(\?|$)/i, 'product$1');
    if (cleanRel.startsWith('product')) {
      return `${baseUrl}/${cleanRel}`;
    }
  }
  if (quote?.category_slug && quote?.product_slug) {
    return `${baseUrl}/product?cat=${encodeURIComponent(quote.category_slug)}&id=${encodeURIComponent(quote.product_slug)}`;
  }
  return '';
}

function buildQuotationEmailSubject(quote) {
  return `${quote?.request_code || 'Quotation Request'} — SVL Machines`;
}

function buildQuotationEmailHtml(quote) {
  const submittedAt = new Date(quote.created_at || Date.now()).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata'
  });
  const productPageUrl = resolveProductPageUrl(quote);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(buildQuotationEmailSubject(quote))}</title>
</head>
<body style="margin:0;padding:24px;background:#0a1628;font-family:'Segoe UI',Arial,sans-serif;color:#e2e8f0;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;margin:0 auto;background:#0f2038;border:1px solid #1e3a5f;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="padding:24px 28px;background:#081426;border-bottom:2px solid #f4b323;">
        <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#20b8f0;font-weight:700;">SVL MACHINES &bull; QUOTATION DESK</div>
        <h1 style="margin:8px 0 0;font-size:22px;color:#ffffff;">New Quotation Request</h1>
      </td>
    </tr>
    <tr>
      <td style="padding:24px 28px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#94a3b8;width:180px;font-size:13px;">Quotation Request ID</td>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#f4b323;font-weight:700;font-size:14px;">${escapeHtml(quote.request_code)}</td>
          </tr>
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#94a3b8;font-size:13px;">Submission Date &amp; Time</td>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#ffffff;font-size:14px;">${escapeHtml(submittedAt)} IST</td>
          </tr>
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#94a3b8;font-size:13px;">Customer Name</td>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#ffffff;font-weight:600;font-size:14px;">${escapeHtml(quote.customer_name)}</td>
          </tr>
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#94a3b8;font-size:13px;">Company Name</td>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#ffffff;font-size:14px;">${escapeHtml(quote.company_name || 'Not specified')}</td>
          </tr>
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#94a3b8;font-size:13px;">Email Address</td>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#20b8f0;font-size:14px;"><a href="mailto:${escapeHtml(quote.email)}" style="color:#20b8f0;text-decoration:none;">${escapeHtml(quote.email)}</a></td>
          </tr>
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#94a3b8;font-size:13px;">Phone Number</td>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#ffffff;font-size:14px;">${escapeHtml(quote.phone)}</td>
          </tr>
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#94a3b8;font-size:13px;">Product Category</td>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#cbd5e1;font-size:14px;">${escapeHtml(quote.category_title || 'General Inquiry')}</td>
          </tr>
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#94a3b8;font-size:13px;">Product Name</td>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#ffffff;font-weight:600;font-size:14px;">${escapeHtml(quote.product)}</td>
          </tr>
          ${
            productPageUrl
              ? `<tr>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;color:#94a3b8;font-size:13px;">Product Link</td>
            <td style="padding:10px 0;border-bottom:1px solid #1e3a5f;font-size:14px;">
              <a href="${escapeHtml(productPageUrl)}" target="_blank" rel="noopener noreferrer" style="color:#20b8f0;font-weight:600;text-decoration:underline;">Open Product Page &rarr;</a>
              <div style="margin-top:4px;font-size:12px;color:#94a3b8;word-break:break-all;">${escapeHtml(productPageUrl)}</div>
            </td>
          </tr>`
              : ''
          }
          <tr>
            <td style="padding:12px 0 0;color:#94a3b8;font-size:13px;vertical-align:top;">Message / Requirements</td>
            <td style="padding:12px 0 0;color:#e2e8f0;font-size:14px;line-height:1.55;">${escapeHtml(quote.message || 'No additional notes provided.').replace(/\n/g, '<br>')}</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function encodeMimeEmail({ to, replyTo, subject, html }) {
  const utf8Subject = `=?utf-8?B?${Buffer.from(subject).toString('base64')}?=`;
  const lines = [
    `To: ${to}`,
    ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
    `Subject: ${utf8Subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    '',
    html
  ];
  return Buffer.from(lines.join('\r\n'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function sendViaGmailApi({ to, replyTo, subject, html }) {
  if (!env.emailClientId || !env.emailClientSecret || !env.emailRefreshToken) {
    throw new Error('Gmail API OAuth credentials are not configured.');
  }
  const oauth2Client = new google.auth.OAuth2(
    env.emailClientId,
    env.emailClientSecret
  );
  oauth2Client.setCredentials({
    refresh_token: env.emailRefreshToken
  });
  const gmail = google.gmail({ version: 'v1', auth: oauth2Client });
  const raw = encodeMimeEmail({ to, replyTo, subject, html });
  const response = await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw }
  });
  return { messageId: response.data?.id || null };
}

async function sendViaGmailSmtp({ to, replyTo, subject, html }) {
  if (!env.emailSmtpUser || !env.emailSmtpAppPassword) {
    throw new Error('Gmail SMTP credentials (EMAIL_SMTP_USER / EMAIL_SMTP_APP_PASSWORD) are not configured.');
  }
  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: {
      user: env.emailSmtpUser,
      pass: env.emailSmtpAppPassword
    }
  });
  const info = await transporter.sendMail({
    from: `"${env.emailFromName}" <${env.emailSmtpUser}>`,
    to,
    replyTo,
    subject,
    html
  });
  return { messageId: info.messageId || null };
}

async function sendQuotationNotification(quote) {
  if (!env.adminEmail) {
    return {
      sent: false,
      error: 'ADMIN_EMAIL environment variable is not configured.'
    };
  }

  const subject = buildQuotationEmailSubject(quote);
  const html = buildQuotationEmailHtml(quote);
  const replyTo = quote.email || undefined;

  try {
    const result =
      env.emailProvider === 'gmail_smtp'
        ? await sendViaGmailSmtp({ to: env.adminEmail, replyTo, subject, html })
        : await sendViaGmailApi({ to: env.adminEmail, replyTo, subject, html });

    return {
      sent: true,
      messageId: result.messageId
    };
  } catch (err) {
    logger.error('quotation_email_delivery_failed', {
      requestCode: quote.request_code,
      provider: env.emailProvider,
      message: err.message
    });
    return {
      sent: false,
      error: err.message || 'Email delivery failed.'
    };
  }
}

module.exports = {
  sendQuotationNotification,
  buildQuotationEmailHtml,
  buildQuotationEmailSubject,
  resolveProductPageUrl
};
