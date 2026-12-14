const nodemailer = require('nodemailer');
const { decrypt } = require('../utils/crypto');

const RELAY_URLS = [
  process.env.MAIL_RELAY_URL,
  'https://civi-tech.netlify.app/.netlify/functions/send-quote-email',
  'https://www.madrastrends.com/.netlify/functions/send-quote-email',
].filter((v, i, a) => v && a.indexOf(v) === i);
const RELAY_KEY = process.env.MAIL_RELAY_KEY || 'civitech-relay-9f3a2c';

function isTimeout(err) {
  const msg = `${err?.code || ''} ${err?.message || ''}`;
  return /timeout|ETIMEDOUT|ECONNREFUSED|ENETUNREACH|ESOCKET|ECONNRESET/i.test(msg);
}

function smtpTransport(settings, port) {
  return nodemailer.createTransport({
    host: settings.smtpHost || 'smtp.gmail.com',
    port,
    secure: port === 465,
    requireTLS: port === 587,
    family: 4,
    auth: { user: settings.enquiryEmail, pass: decrypt(settings.appPasswordEnc) },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 20000,
  });
}

async function sendSmtp(settings, mail) {
  const preferred = Number(settings.smtpPort) === 587 ? [587, 465] : [465, 587];
  let last;
  for (const port of preferred) {
    try {
      return await smtpTransport(settings, port).sendMail(mail);
    } catch (err) {
      last = err;
      if (!isTimeout(err)) throw err;
    }
  }
  throw last;
}

async function sendRelay(settings, mail) {
  const payload = JSON.stringify({
    user: settings.enquiryEmail,
    pass: decrypt(settings.appPasswordEnc),
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    attachments: (mail.attachments || []).map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      contentBase64: Buffer.isBuffer(a.content) ? a.content.toString('base64') : Buffer.from(a.content || '').toString('base64'),
    })),
  });

  let last;
  for (const url of RELAY_URLS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-relay-key': RELAY_KEY,
        },
        signal: ctrl.signal,
        body: payload,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        last = new Error(data.message || `Mail relay failed (${res.status})`);
        last.status = 502;
        continue;
      }
      return data;
    } catch (err) {
      last = err.name === 'AbortError' ? new Error('Email relay timed out. Try again in a minute.') : err;
      last.status = 502;
    } finally {
      clearTimeout(timer);
    }
  }
  throw last || new Error('Failed to send email');
}

/**
 * Render free web services block SMTP ports 25/465/587 (connection timeout).
 * In production, send through the Netlify function, which can reach Gmail.
 */
async function deliverMail(settings, mail) {
  const onRender = Boolean(process.env.RENDER);
  if (onRender) {
    try {
      return await sendRelay(settings, mail);
    } catch (relayErr) {
      try {
        return await sendSmtp(settings, mail);
      } catch (smtpErr) {
        const e = new Error(relayErr.message || smtpErr.message || 'Failed to send email');
        e.status = 502;
        throw e;
      }
    }
  }

  try {
    return await sendSmtp(settings, mail);
  } catch (err) {
    if (!isTimeout(err)) {
      const e = new Error(err.responseText || err.message || 'Failed to send email');
      e.status = 502;
      throw e;
    }
    return await sendRelay(settings, mail);
  }
}

module.exports = { deliverMail };
