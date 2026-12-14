const router = require('express').Router();
const Settings = require('../models/Settings');
const Enquiry = require('../models/Enquiry');
const { protect } = require('../middleware/auth');
const { encrypt } = require('../utils/crypto');
const { testConnection, syncAll, purgeNonMatching, isSyncing } = require('../services/mailService');

router.use(protect);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const toList = (v) =>
  (Array.isArray(v) ? v : String(v || '').split(','))
    .map((s) => String(s).trim())
    .filter(Boolean);

function present(s) {
  return {
    enquiryEmail: s.enquiryEmail,
    hasPassword: Boolean(s.appPasswordEnc),
    imapHost: s.imapHost,
    imapPort: s.imapPort,
    smtpHost: s.smtpHost,
    smtpPort: s.smtpPort,
    mailbox: s.mailbox,
    autoSync: s.autoSync,
    includeSpam: s.includeSpam,
    syncIntervalMin: s.syncIntervalMin,
    importDays: s.importDays,
    subjectKeywords: s.subjectKeywords,
    excludeKeywords: s.excludeKeywords,
    blockedSenders: s.blockedSenders,
    companyName: s.companyName,
    companyEmail: s.companyEmail,
    companyPhone: s.companyPhone,
    companyAddress: s.companyAddress,
    companyGstin: s.companyGstin,
    companyWebsite: s.companyWebsite,
    companyLogo: s.companyLogo,
    defaultTaxPercent: s.defaultTaxPercent,
    defaultTaxLabel: s.defaultTaxLabel,
    defaultCurrency: s.defaultCurrency,
    defaultTerms: s.defaultTerms,
    quoteIntro: s.quoteIntro,
    lastSyncAt: s.lastSyncAt,
    lastSyncStatus: s.lastSyncStatus,
    lastSyncError: s.lastSyncError,
    lastSyncImported: s.lastSyncImported,
    syncing: isSyncing(),
  };
}

router.get('/', async (req, res) => {
  res.json(present(await Settings.get()));
});

router.put('/', async (req, res) => {
  const b = req.body || {};
  const s = await Settings.get();

  let credentialsChanged = false;

  if (b.enquiryEmail !== undefined) {
    const email = String(b.enquiryEmail).toLowerCase().trim();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ message: 'Enter a valid email address' });
    if (email !== s.enquiryEmail) credentialsChanged = true;
    s.enquiryEmail = email;
  }

  if (b.appPassword) {
    const pass = String(b.appPassword).replace(/\s+/g, '');
    if (pass.length < 8) return res.status(400).json({ message: 'App password looks too short' });
    s.appPasswordEnc = encrypt(pass);
    credentialsChanged = true;
  }

  if (!s.enquiryEmail && s.appPasswordEnc) {
    return res.status(400).json({ message: 'Enquiry email is required' });
  }

  if (b.autoSync !== undefined) s.autoSync = Boolean(b.autoSync);
  let spamToggledOn = false;
  if (b.includeSpam !== undefined) {
    const v = Boolean(b.includeSpam);
    spamToggledOn = v && !s.includeSpam;
    s.includeSpam = v;
    // Start the spam folder from scratch whenever it is switched on.
    if (spamToggledOn) { s.spamUidValidity = ''; s.spamLastUid = 0; }
  }
  if (b.syncIntervalMin !== undefined) {
    const n = Number(b.syncIntervalMin);
    if (!Number.isFinite(n) || n < 1 || n > 1440) return res.status(400).json({ message: 'Sync interval must be 1–1440 minutes' });
    s.syncIntervalMin = Math.round(n);
  }
  if (b.importDays !== undefined) {
    const n = Number(b.importDays);
    if (!Number.isFinite(n) || n < 1 || n > 3650) return res.status(400).json({ message: 'Import window must be 1–3650 days' });
    s.importDays = Math.round(n);
  }
  const snapshot = () => JSON.stringify([s.subjectKeywords, s.excludeKeywords, s.blockedSenders]);
  const before = snapshot();
  if (b.subjectKeywords !== undefined) s.subjectKeywords = toList(b.subjectKeywords);
  if (b.excludeKeywords !== undefined) s.excludeKeywords = toList(b.excludeKeywords);
  if (b.blockedSenders !== undefined) s.blockedSenders = toList(b.blockedSenders);
  const changed = before !== snapshot();

  if (b.companyName !== undefined) s.companyName = String(b.companyName).trim();
  if (b.companyEmail !== undefined) s.companyEmail = String(b.companyEmail).trim();
  if (b.companyPhone !== undefined) s.companyPhone = String(b.companyPhone).trim();
  if (b.companyAddress !== undefined) s.companyAddress = String(b.companyAddress).trim();
  if (b.companyGstin !== undefined) s.companyGstin = String(b.companyGstin).trim();
  if (b.companyWebsite !== undefined) s.companyWebsite = String(b.companyWebsite).trim();
  if (b.companyLogo !== undefined) s.companyLogo = String(b.companyLogo).trim();
  if (b.defaultTaxPercent !== undefined) {
    const n = Number(b.defaultTaxPercent);
    if (!Number.isFinite(n) || n < 0 || n > 100) return res.status(400).json({ message: 'Tax % must be 0–100' });
    s.defaultTaxPercent = n;
  }
  if (b.defaultTaxLabel !== undefined) s.defaultTaxLabel = String(b.defaultTaxLabel).trim() || 'GST';
  if (b.defaultCurrency !== undefined) s.defaultCurrency = String(b.defaultCurrency).toUpperCase().trim() || 'INR';
  if (b.defaultTerms !== undefined) s.defaultTerms = String(b.defaultTerms);
  if (b.quoteIntro !== undefined) s.quoteIntro = String(b.quoteIntro);

  let removed = 0;
  const filterFieldsSent = ['subjectKeywords', 'excludeKeywords', 'blockedSenders'].some((k) => b[k] !== undefined);
  if (filterFieldsSent && s.enquiryEmail) {
    // Always remove what doesn't match the current filters (even if the text is unchanged,
    // e.g. mail imported before the filter existed), then rescan if the filters changed.
    removed = await purgeNonMatching(s);
    if (changed) { s.lastUid = 0; s.spamLastUid = 0; }
  }
  const filtersChanged = changed || removed > 0 || spamToggledOn;

  if (credentialsChanged) {
    // A different mailbox/account: start importing from scratch.
    s.uidValidity = '';
    s.lastUid = 0;
    s.spamUidValidity = '';
    s.spamLastUid = 0;
    s.lastSyncAt = null;
    s.lastSyncStatus = 'idle';
    s.lastSyncError = '';
    s.lastSyncImported = 0;
  }

  await s.save();
  res.json({ ...present(s), filtersChanged, removed });
});

// Verify credentials (the ones in the body, or the saved ones) without saving.
router.post('/test', async (req, res) => {
  const saved = await Settings.get();
  const b = req.body || {};
  const probe = {
    enquiryEmail: (b.enquiryEmail || saved.enquiryEmail || '').toLowerCase().trim(),
    appPasswordEnc: b.appPassword ? encrypt(String(b.appPassword).replace(/\s+/g, '')) : saved.appPasswordEnc,
    imapHost: saved.imapHost,
    imapPort: saved.imapPort,
    mailbox: saved.mailbox,
  };
  const result = await testConnection(probe);
  res.json({ ...result, message: `Connected to ${probe.enquiryEmail} — ${result.messages} messages in mailbox` });
});

router.post('/sync', async (req, res) => {
  const result = await syncAll({ force: Boolean(req.body?.full) });
  if (result.skipped) return res.status(409).json({ message: result.reason });
  res.json(result);
});

router.get('/summary-count', async (req, res) => {
  const s = await Settings.get();
  res.json({ total: await Enquiry.countDocuments({ toEmail: s.enquiryEmail }) });
});

module.exports = router;
