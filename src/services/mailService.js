const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const nodemailer = require('nodemailer');
const sanitizeHtml = require('sanitize-html');

const Settings = require('../models/Settings');
const Enquiry = require('../models/Enquiry');
const { decrypt } = require('../utils/crypto');

const BATCH_SIZE = 100;

let syncing = false;

const SAFE_HTML = {
  allowedTags: [
    'p', 'br', 'b', 'strong', 'i', 'em', 'u', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
    'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
    'div', 'span', 'hr', 'sub', 'sup',
  ],
  allowedAttributes: { a: ['href', 'title'] },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer nofollow' }),
  },
};

function buildImap(settings) {
  return new ImapFlow({
    host: settings.imapHost,
    port: settings.imapPort,
    secure: settings.imapPort === 993,
    auth: { user: settings.enquiryEmail, pass: decrypt(settings.appPasswordEnc) },
    logger: false,
    socketTimeout: 60_000,
  });
}

function humanizeError(err) {
  const msg = err?.responseText || err?.message || String(err);
  if (/AUTHENTICATIONFAILED|Invalid credentials|authentication failed|Application-specific password/i.test(msg + (err?.response || ''))) {
    return 'Gmail rejected the login. Use a 16-character App Password (Google Account → Security → 2-Step Verification → App passwords) and make sure IMAP is enabled in Gmail settings.';
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(msg)) {
    return `Could not reach the mail server (${msg}).`;
  }
  return msg;
}

function ensureConfigured(settings) {
  if (!settings.enquiryEmail || !settings.appPasswordEnc) {
    const e = new Error('Enquiry email is not configured. Add the Gmail address and App Password in Settings.');
    e.status = 400;
    throw e;
  }
}

async function testConnection(settings) {
  ensureConfigured(settings);
  const client = buildImap(settings);
  try {
    await client.connect();
    const lock = await client.getMailboxLock(settings.mailbox || 'INBOX');
    const total = client.mailbox.exists;
    lock.release();
    return { ok: true, messages: total };
  } catch (err) {
    const e = new Error(humanizeError(err));
    e.status = 400;
    throw e;
  } finally {
    try { await client.logout(); } catch { /* ignore */ }
  }
}

function toEnquiryDoc(parsed, uid, uidValidity, settings) {
  const replyTo = parsed.replyTo?.value?.[0];
  const from = parsed.from?.value?.[0];
  const contact = replyTo?.address ? replyTo : from;
  if (!contact?.address) return null;

  const rawHtml = typeof parsed.html === 'string' ? parsed.html : '';
  const html = rawHtml ? sanitizeHtml(rawHtml, SAFE_HTML) : '';
  let text = (parsed.text || '').trim();
  if (!text && rawHtml) {
    text = sanitizeHtml(rawHtml, { allowedTags: [], allowedAttributes: {} }).replace(/\s+\n/g, '\n').trim();
  }
  const snippet = text.replace(/\s+/g, ' ').slice(0, 200);

  return {
    messageId: parsed.messageId || `${uidValidity}:${uid}`,
    uid,
    threadRefs: [].concat(parsed.references || [], parsed.inReplyTo || []).filter(Boolean),
    fromName: (contact.name || '').trim(),
    fromEmail: contact.address.toLowerCase(),
    toEmail: settings.enquiryEmail,
    subject: (parsed.subject || '(no subject)').trim(),
    text,
    html,
    snippet,
    attachments: (parsed.attachments || []).map((a) => ({
      filename: a.filename || 'attachment',
      size: a.size,
      contentType: a.contentType,
    })),
    receivedAt: parsed.date || new Date(),
    lastActivityAt: parsed.date || new Date(),
  };
}

/* ------------------------------ Conversation threading ------------------------------ */

const normSubject = (s = '') => s.replace(/^\s*((re|fwd?|aw)\s*:\s*)+/i, '').trim().toLowerCase();

/** Remove the quoted earlier conversation from a reply ("On ... wrote:", "> ...", Outlook headers). */
function stripQuoted(text = '') {
  const lines = text.split(/\r?\n/);
  const cut = lines.findIndex((l, i) => {
    const t = l.trim();
    if (/^>/.test(t)) return true;
    if (/^-{2,}\s*(original|forwarded) message/i.test(t)) return true;
    if (/^_{5,}$/.test(t)) return true;
    // "On <date>, <name> <email> wrote:" — mail apps often wrap it over 2–3 lines
    if (/^On\s/i.test(t) && /^On\s.{5,250}?wrote:/i.test(lines.slice(i, i + 3).join(' ').replace(/\s+/g, ' '))) return true;
    if (/^From:\s.+/i.test(t) && lines.slice(i + 1, i + 4).some((x) => /^(Sent|Date):/i.test(x.trim()))) return true;
    return false;
  });
  const out = (cut >= 0 ? lines.slice(0, cut) : lines).join('\n').trim();
  return out || text.trim();
}

/**
 * If this email is a reply to an enquiry we already hold (by Message-ID chain, or by
 * "Re:" subject + same sender), add it to that enquiry's conversation instead of
 * creating a new one. Thread replies are never dropped by the keyword filters.
 * Returns 'added' (new message stored), 'duplicate' (already stored) or false (not a reply).
 */
async function attachToThread(parsed, settings, fallbackId) {
  const own = settings.enquiryEmail.toLowerCase();
  const from = parsed.from?.value?.[0];
  const fromEmail = from?.address?.toLowerCase();
  if (!fromEmail || fromEmail === own) return false;

  const refs = [].concat(parsed.inReplyTo || [], parsed.references || []).filter(Boolean);
  const base = { toEmail: own };
  let parent = null;

  if (refs.length) {
    parent = await Enquiry.findOne({
      ...base,
      $or: [{ messageId: { $in: refs } }, { 'replies.messageId': { $in: refs } }],
    });
  }
  if (!parent && /^\s*(re|aw)\s*:/i.test(parsed.subject || '')) {
    const senders = [fromEmail, parsed.replyTo?.value?.[0]?.address?.toLowerCase()].filter(Boolean);
    const wanted = normSubject(parsed.subject);
    const candidates = await Enquiry.find({ ...base, fromEmail: { $in: senders } }).sort({ lastActivityAt: -1 }).limit(25);
    parent = candidates.find((c) => normSubject(c.subject) === wanted) || null;
  }
  if (!parent) return false;

  const mid = parsed.messageId || fallbackId;
  if (parent.messageId === mid || parent.replies.some((r) => r.messageId === mid)) return 'duplicate';

  let text = (parsed.text || '').trim();
  if (!text && typeof parsed.html === 'string') {
    text = sanitizeHtml(parsed.html, { allowedTags: [], allowedAttributes: {} }).replace(/\s+\n/g, '\n').trim();
  }
  text = stripQuoted(text);
  const when = parsed.date || new Date();

  parent.replies.push({
    direction: 'in',
    text,
    subject: (parsed.subject || '').trim(),
    messageId: mid,
    fromName: (from.name || '').trim(),
    fromEmail,
    attachments: (parsed.attachments || []).map((a) => ({ filename: a.filename || 'attachment', size: a.size, contentType: a.contentType })),
    sentAt: when,
  });
  parent.status = 'new'; // needs attention again
  parent.lastFrom = 'customer';
  parent.snippet = `↩ ${text.replace(/\s+/g, ' ').slice(0, 190)}`;
  if (!parent.lastActivityAt || when > parent.lastActivityAt) parent.lastActivityAt = when;
  await parent.save();
  return 'added';
}

function passesFilters(doc, settings) {
  const own = settings.enquiryEmail.toLowerCase();
  if (doc.fromEmail === own) return false;
  if (/^(mailer-daemon|postmaster)@/i.test(doc.fromEmail)) return false;

  const blocked = (settings.blockedSenders || []).map((s) => s.toLowerCase());
  const fromDomainMatch = (b) => {
    const d = b.replace(/^@/, '');
    return doc.fromEmail === b || doc.fromEmail.endsWith(`@${d}`) || doc.fromEmail.endsWith(`.${d}`);
  };
  if (blocked.some(fromDomainMatch)) {
    return false;
  }

  // Whole-word / whole-phrase match, so "app" does not hit "happy" or "apple".
  const hasAny = (words, haystack) =>
    words.some((k) => {
      const phrase = k.replace(/\s+/g, ' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(^|[^\\p{L}\\p{N}])${phrase}($|[^\\p{L}\\p{N}])`, 'u').test(haystack);
    });
  const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');
  const clean = (list) => (list || []).map((k) => k.toLowerCase().trim()).filter(Boolean);

  // Block list: subject, full message AND sender (name + address) are all checked.
  const blockWords = clean(settings.excludeKeywords);
  if (blockWords.length) {
    const hay = norm(`${doc.subject || ''}\n${doc.text || ''}\n${doc.fromName || ''} ${doc.fromEmail || ''}`);
    if (hasAny(blockWords, hay)) return false;
  }

  // Keywords are matched against the subject AND the full message text.
  const kws = clean(settings.subjectKeywords);
  if (kws.length && !hasAny(kws, norm(`${doc.subject || ''}\n${doc.text || ''}`))) return false;
  return true;
}

/**
 * Pull new mail from the configured Gmail account into MongoDB.
 * Only mail that arrives in that mailbox becomes an enquiry.
 */
async function findSpamPath(client) {
  try {
    const boxes = await client.list();
    const junk = boxes.find((m) => m.specialUse === '\\Junk');
    if (junk) return junk.path;
  } catch { /* fall through */ }
  return '[Gmail]/Spam';
}

/** Import one IMAP folder (inbox or spam). Keeps its own UID bookmark on `settings`. */
async function syncFolder(client, settings, { path, folder, validityKey, lastKey, force }) {
  let imported = 0;
  let newReplies = 0;
  let scanned = 0;
  const lock = await client.getMailboxLock(path);
  try {
      const uidValidity = String(client.mailbox.uidValidity);
      const reset = force || settings[validityKey] !== uidValidity;
      let lastUid = reset ? 0 : settings[lastKey] || 0;

      let uids;
      if (lastUid === 0) {
        const since = new Date(Date.now() - settings.importDays * 86_400_000);
        uids = await client.search({ since }, { uid: true });
      } else {
        uids = (await client.search({ uid: `${lastUid + 1}:*` }, { uid: true })) || [];
        uids = uids.filter((u) => u > lastUid);
      }
      uids = (uids || []).sort((a, b) => a - b);
      const batch = uids.slice(0, BATCH_SIZE);
      scanned = batch.length;

      const raw = [];
      if (batch.length) {
        for await (const msg of client.fetch(batch, { uid: true, source: true }, { uid: true })) {
          raw.push({ uid: msg.uid, source: msg.source });
        }
      }

      for (const { uid, source } of raw) {
        try {
          const parsed = await simpleParser(source);

          // A reply to an existing enquiry joins that conversation (and is never filtered out).
          const threaded = await attachToThread(parsed, settings, `${folder}:${uidValidity}:${uid}`);
          if (threaded) {
            if (threaded === 'added') newReplies += 1;
            lastUid = Math.max(lastUid, uid);
            continue;
          }

          const doc = toEnquiryDoc(parsed, uid, folder === 'spam' ? `spam-${uidValidity}` : uidValidity, settings);
          if (doc && passesFilters(doc, settings)) {
            doc.folder = folder;
            const res = await Enquiry.updateOne(
              { messageId: doc.messageId },
              { $setOnInsert: { ...doc, status: 'new' } },
              { upsert: true }
            );
            if (res.upsertedCount) imported += 1;
          }
        } catch (err) {
          console.error(`[mail] failed to process uid ${uid}:`, err.message);
        }
        lastUid = Math.max(lastUid, uid);
      }

      settings[validityKey] = uidValidity;
      settings[lastKey] = lastUid;

      return { imported, newReplies, scanned, hasMore: uids.length > BATCH_SIZE };
  } finally {
    lock.release();
  }
}

async function syncEnquiries({ force = false } = {}) {
  if (syncing) return { skipped: true, reason: 'A sync is already running' };
  const settings = await Settings.get();
  ensureConfigured(settings);
  syncing = true;

  const client = buildImap(settings);

  try {
    await client.connect();
    const inbox = await syncFolder(client, settings, {
      path: settings.mailbox || 'INBOX',
      folder: 'inbox',
      validityKey: 'uidValidity',
      lastKey: 'lastUid',
      force,
    });
    let { imported, newReplies, scanned, hasMore } = inbox;

    if (settings.includeSpam) {
      try {
        const spam = await syncFolder(client, settings, {
          path: await findSpamPath(client),
          folder: 'spam',
          validityKey: 'spamUidValidity',
          lastKey: 'spamLastUid',
          force,
        });
        imported += spam.imported;
        newReplies += spam.newReplies;
        scanned += spam.scanned;
        hasMore = hasMore || spam.hasMore;
      } catch (err) {
        console.error('[mail] spam folder sync failed:', err.message);
      }
    }

    settings.lastSyncAt = new Date();
    settings.lastSyncStatus = 'success';
    settings.lastSyncError = '';
    settings.lastSyncImported = imported + newReplies;
    await settings.save();
    return { imported, newReplies, scanned, hasMore };
  } catch (err) {
    const message = humanizeError(err);
    settings.lastSyncAt = new Date();
    settings.lastSyncStatus = 'error';
    settings.lastSyncError = message;
    await settings.save();
    const e = new Error(message);
    e.status = err.status || 502;
    throw e;
  } finally {
    syncing = false;
    try { await client.logout(); } catch { /* ignore */ }
  }
}

async function sendReply(enquiry, { subject, message, adminName }) {
  const settings = await Settings.get();
  ensureConfigured(settings);

  const transporter = nodemailer.createTransport({
    host: settings.smtpHost,
    port: settings.smtpPort,
    secure: settings.smtpPort === 465,
    auth: { user: settings.enquiryEmail, pass: decrypt(settings.appPasswordEnc) },
  });

  const finalSubject = subject?.trim() || (/^re:/i.test(enquiry.subject) ? enquiry.subject : `Re: ${enquiry.subject}`);
  const isRealId = (id) => typeof id === 'string' && id.startsWith('<');

  // Reply to the most recent message in the conversation and keep the whole reference chain,
  // so Gmail and the customer's mail app thread it correctly.
  const chain = [enquiry.messageId, ...enquiry.replies.map((r) => r.messageId)].filter(isRealId);
  const lastId = chain[chain.length - 1];
  let info;
  try {
    info = await transporter.sendMail({
      from: settings.enquiryEmail,
      to: enquiry.fromName ? `"${enquiry.fromName.replace(/"/g, '')}" <${enquiry.fromEmail}>` : enquiry.fromEmail,
      subject: finalSubject,
      text: message,
      inReplyTo: lastId,
      references: chain.length ? [...(enquiry.threadRefs || []).filter(isRealId), ...chain] : undefined,
    });
  } catch (err) {
    const e = new Error(humanizeError(err));
    e.status = 502;
    throw e;
  }

  enquiry.replies.push({
    direction: 'out',
    text: message,
    subject: finalSubject,
    messageId: info?.messageId,
    fromEmail: settings.enquiryEmail,
    sentBy: adminName,
  });
  enquiry.status = 'replied';
  enquiry.lastFrom = 'you';
  enquiry.lastActivityAt = new Date();
  await enquiry.save();
  return enquiry;
}

/**
 * After the subject/sender filters change, drop already-imported enquiries that no longer
 * match them (they can always be re-imported by a sync if the filter is loosened again).
 */
async function purgeNonMatching(settings) {
  // Enquiries that already have a conversation are never auto-removed.
  const docs = await Enquiry.find({ toEmail: settings.enquiryEmail, 'replies.0': { $exists: false } })
    .select('subject text fromEmail fromName')
    .lean();
  const ids = docs.filter((d) => !passesFilters(d, settings)).map((d) => d._id);
  if (ids.length) await Enquiry.deleteMany({ _id: { $in: ids } });
  return ids.length;
}

/** Run sync batches until the whole import window has been processed. */
async function syncAll({ force = false } = {}) {
  let imported = 0;
  let newReplies = 0;
  let scanned = 0;
  let first = true;
  for (let i = 0; i < 30; i += 1) {
    const r = await syncEnquiries({ force: force && first });
    first = false;
    if (r.skipped) return { skipped: true, reason: r.reason };
    imported += r.imported;
    newReplies += r.newReplies;
    scanned += r.scanned;
    if (!r.hasMore) break;
  }
  return { imported, newReplies, scanned };
}

module.exports = { stripQuoted, attachToThread, passesFilters, syncEnquiries, syncAll, testConnection, sendReply, purgeNonMatching, isSyncing: () => syncing };
