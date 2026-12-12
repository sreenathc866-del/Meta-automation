require('dotenv').config();
const axios = require('axios');
const nodemailer = require('nodemailer');
const { db } = require('./firebase');

const DEFAULT_ALERT_EMAIL = process.env.ALERT_EMAIL || 'sreenathc866@gmail.com';
const DEFAULT_ALERT_PHONE = process.env.ALERT_WHATSAPP_NUMBER || '919497694866';
const COOLDOWN_MS = 5 * 60 * 1000; // 5-minute cooldown per unique error key to prevent spam

const recentAlertTimestamps = new Map();
let isSendingAlert = false;

let cachedConfig = {
  email: DEFAULT_ALERT_EMAIL,
  whatsappNumber: normalizePhone(DEFAULT_ALERT_PHONE),
  smtpUser: process.env.ALERT_SMTP_USER || process.env.GMAIL_USER || DEFAULT_ALERT_EMAIL,
  smtpPass: process.env.ALERT_SMTP_PASS || process.env.GMAIL_APP_PASSWORD || '',
  enabled: true
};

function normalizePhone(num) {
  const digits = String(num || '').replace(/\D/g, '');
  if (!digits) return '919497694866';
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

// Load saved alert config from Firestore on startup
(async function loadAlertConfigFromFirestore() {
  try {
    const doc = await db.collection('ai_settings').doc('alerts').get();
    if (doc.exists) {
      const data = doc.data();
      cachedConfig = {
        email: data.email || cachedConfig.email,
        whatsappNumber: normalizePhone(data.whatsappNumber || cachedConfig.whatsappNumber),
        smtpUser: data.smtpUser || cachedConfig.smtpUser,
        smtpPass: data.smtpPass || cachedConfig.smtpPass,
        enabled: data.enabled !== false
      };
      console.log(`[Alerts] Loaded alert config from Firestore -> Email: ${cachedConfig.email}, WhatsApp: ${cachedConfig.whatsappNumber}`);
    }
  } catch (err) {
    console.warn('[Alerts] Firestore config load skipped:', err.message);
  }
})();

function getAlertConfigSafe() {
  return {
    email: cachedConfig.email,
    whatsappNumber: cachedConfig.whatsappNumber,
    smtpUser: cachedConfig.smtpUser,
    hasSmtpPass: Boolean(cachedConfig.smtpPass),
    enabled: cachedConfig.enabled
  };
}

async function saveAlertConfig({ email, whatsappNumber, smtpUser, smtpPass, enabled }) {
  const updated = {
    email: (email || cachedConfig.email || DEFAULT_ALERT_EMAIL).trim(),
    whatsappNumber: normalizePhone(whatsappNumber || cachedConfig.whatsappNumber || DEFAULT_ALERT_PHONE),
    smtpUser: (smtpUser || email || cachedConfig.smtpUser || DEFAULT_ALERT_EMAIL).trim(),
    smtpPass: (smtpPass && smtpPass.trim() !== '') ? smtpPass.replace(/\s+/g, '') : cachedConfig.smtpPass,
    enabled: enabled !== undefined ? Boolean(enabled) : cachedConfig.enabled,
    updatedAt: new Date().toISOString()
  };

  cachedConfig = {
    email: updated.email,
    whatsappNumber: updated.whatsappNumber,
    smtpUser: updated.smtpUser,
    smtpPass: updated.smtpPass,
    enabled: updated.enabled
  };

  await db.collection('ai_settings').doc('alerts').set(updated, { merge: true });
  return getAlertConfigSafe();
}

async function getRecentAlerts(limit = 20) {
  try {
    const snap = await db.collection('system_alerts').orderBy('timestamp', 'desc').limit(limit).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    try {
      const snap = await db.collection('system_alerts').limit(limit).get();
      return snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
    } catch (e2) {
      return [];
    }
  }
}

async function sendEmailAlert({ category, title, message, details, timestampStr }) {
  if (!cachedConfig.email) {
    return { sent: false, reason: 'No alert email configured' };
  }

  // Option A: Resend API if RESEND_API_KEY is set
  if (process.env.RESEND_API_KEY) {
    try {
      await axios.post(
        'https://api.resend.com/emails',
        {
          from: process.env.RESEND_FROM || 'Street Talks Alerts <onboarding@resend.dev>',
          to: [cachedConfig.email],
          subject: `🚨 [URGENT - Street Talks] ${category}: ${title}`,
          html: buildAlertEmailHtml({ category, title, message, details, timestampStr })
        },
        {
          headers: {
            Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
            'Content-Type': 'application/json'
          },
          timeout: 10000
        }
      );
      return { sent: true, via: 'Resend API' };
    } catch (err) {
      console.error('[Alerts] Resend email error:', err.response?.data || err.message);
    }
  }

  // Option B: Gmail SMTP via Nodemailer
  const smtpUser = cachedConfig.smtpUser || cachedConfig.email;
  const smtpPass = cachedConfig.smtpPass;

  if (!smtpPass) {
    return {
      sent: false,
      reason: 'Gmail App Password not configured yet (add it in Settings -> Alerts or set GMAIL_APP_PASSWORD in .env/Render)'
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: smtpUser,
        pass: smtpPass
      }
    });

    await transporter.sendMail({
      from: `"Street Talks System Alerts" <${smtpUser}>`,
      to: cachedConfig.email,
      subject: `🚨 [URGENT - Street Talks] ${category}: ${title}`,
      text: `VERY IMPORTANT SYSTEM ALERT — STREET TALKS\n\nCategory: ${category}\nIssue: ${title}\nTime: ${timestampStr}\nError: ${message}\n${details ? `\nDetails:\n${details}` : ''}`,
      html: buildAlertEmailHtml({ category, title, message, details, timestampStr })
    });

    return { sent: true, via: 'Gmail SMTP' };
  } catch (err) {
    console.error('[Alerts] Gmail SMTP error:', err.message);
    return { sent: false, reason: err.message };
  }
}

function buildAlertEmailHtml({ category, title, message, details, timestampStr }) {
  const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #fecaca; border-radius: 10px; overflow: hidden;">
      <div style="background: #dc2626; color: #ffffff; padding: 16px 20px;">
        <h2 style="margin: 0; font-size: 18px;">🚨 VERY IMPORTANT SYSTEM ALERT</h2>
        <div style="font-size: 13px; opacity: 0.9; margin-top: 4px;">Street Talks WhatsApp Automation & CRM</div>
      </div>
      <div style="padding: 20px; background: #ffffff; color: #111827;">
        <p style="margin: 0 0 12px 0; font-size: 14px;"><strong>Category:</strong> <span style="background: #fee2e2; color: #b91c1c; padding: 2px 8px; border-radius: 999px; font-weight: 700;">${esc(category)}</span></p>
        <p style="margin: 0 0 12px 0; font-size: 15px;"><strong>Issue:</strong> ${esc(title)}</p>
        <p style="margin: 0 0 12px 0; font-size: 13px; color: #6b7280;"><strong>Time (IST):</strong> ${esc(timestampStr)}</p>
        <div style="background: #fef2f2; border-left: 4px solid #ef4444; padding: 12px 14px; border-radius: 6px; font-size: 13.5px; color: #991b1b; white-space: pre-wrap;">${esc(message)}</div>
        ${details ? `<div style="margin-top: 14px; background: #f8fafc; border: 1px solid #e2e8f0; padding: 12px; border-radius: 6px; font-family: monospace; font-size: 12px; color: #334155; white-space: pre-wrap;">${esc(details)}</div>` : ''}
      </div>
      <div style="background: #f9fafb; padding: 12px 20px; font-size: 12px; color: #6b7280; border-top: 1px solid #e5e7eb;">
        Sent automatically by Street Talks Health & Error Monitor.
      </div>
    </div>
  `;
}

async function sendWhatsAppAlert({ category, title, message, timestampStr }) {
  const WHATSAPP_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN || process.env.WHATSAPP_TOKEN;
  const WHATSAPP_PHONE_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.WHATSAPP_PHONE_ID;
  const targetPhone = normalizePhone(cachedConfig.whatsappNumber);

  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_ID) {
    return { sent: false, reason: 'WhatsApp API credentials missing' };
  }

  const urgentBody =
    `🚨 VERY IMPORTANT ALERT — STREET TALKS 🚨\n\n` +
    `Type: ${category}\n` +
    `Issue: ${title}\n` +
    `Error: ${String(message || '').slice(0, 400)}\n` +
    `Time: ${timestampStr}\n\n` +
    `Please check your Street Talks server / Meta / AI dashboard immediately.`;

  try {
    const res = await axios.post(
      `https://graph.facebook.com/v20.0/${WHATSAPP_PHONE_ID}/messages`,
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: targetPhone,
        type: 'text',
        text: { body: urgentBody }
      },
      {
        headers: {
          Authorization: `Bearer ${WHATSAPP_TOKEN}`,
          'Content-Type': 'application/json'
        },
        timeout: 10000
      }
    );
    return { sent: true, messageId: res.data?.messages?.[0]?.id || null };
  } catch (err) {
    const apiErr = err.response?.data?.error;
    const reason = apiErr ? `${apiErr.message} (code ${apiErr.code})` : err.message;
    console.error('[Alerts] WhatsApp alert send error:', reason);
    return { sent: false, reason };
  }
}

/**
 * Send a critical system alert to BOTH Email (sreenathc866@gmail.com) and WhatsApp (919497694866).
 */
async function sendSystemAlert({ category = 'SERVER', title = 'System Error', message = 'Unknown error', details = '', force = false }) {
  if (!cachedConfig.enabled && !force) {
    return { skipped: true, reason: 'Alerts disabled' };
  }
  if (isSendingAlert && !force) {
    return { skipped: true, reason: 'Alert already in progress' };
  }

  const dedupeKey = `${category}:${title}`;
  const lastSent = recentAlertTimestamps.get(dedupeKey) || 0;
  if (!force && Date.now() - lastSent < COOLDOWN_MS) {
    return { skipped: true, reason: 'Cooldown active (already alerted within 5 mins)' };
  }

  recentAlertTimestamps.set(dedupeKey, Date.now());
  isSendingAlert = true;

  const timestampIso = new Date().toISOString();
  const timestampStr = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'medium'
  });

  try {
    const [emailResult, whatsappResult] = await Promise.all([
      sendEmailAlert({ category, title, message, details, timestampStr }),
      sendWhatsAppAlert({ category, title, message, timestampStr })
    ]);

    // Log alert to Firestore (non-blocking)
    db.collection('system_alerts').add({
      category,
      title,
      message: String(message || '').slice(0, 1000),
      details: String(details || '').slice(0, 1500),
      emailTo: cachedConfig.email,
      whatsappTo: cachedConfig.whatsappNumber,
      emailStatus: emailResult.sent ? `Sent (${emailResult.via})` : `Failed: ${emailResult.reason}`,
      whatsappStatus: whatsappResult.sent ? 'Sent' : `Failed: ${whatsappResult.reason}`,
      timestamp: timestampIso
    }).catch(() => {});

    return {
      success: true,
      email: emailResult,
      whatsapp: whatsappResult
    };
  } finally {
    isSendingAlert = false;
  }
}

module.exports = {
  sendSystemAlert,
  getAlertConfigSafe,
  saveAlertConfig,
  getRecentAlerts,
  normalizePhone
};
