const router = require('express').Router();
const mongoose = require('mongoose');
const Enquiry = require('../models/Enquiry');
const Settings = require('../models/Settings');
const { protect } = require('../middleware/auth');
const { sendReply } = require('../services/mailService');

router.use(protect);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const STATUSES = ['new', 'read', 'replied', 'archived'];

// Only enquiries that belong to the currently configured Gmail are shown.
async function scope() {
  const s = await Settings.get();
  const f = { toEmail: s.enquiryEmail || '__none__' };
  if (!s.includeSpam) f.folder = { $ne: 'spam' };
  return f;
}

router.get('/', async (req, res) => {
  const { status, q, starred, page = 1, limit = 20, sort = 'newest' } = req.query;
  const filter = await scope();

  if (status === 'inbox') filter.status = { $ne: 'archived' };
  else if (STATUSES.includes(status)) filter.status = status;
  if (starred === 'true') filter.starred = true;
  if (req.query.folder === 'spam' && filter.folder === undefined) filter.folder = 'spam';
  if (q?.trim()) {
    const re = new RegExp(escapeRe(q.trim()), 'i');
    filter.$or = [{ subject: re }, { text: re }, { fromName: re }, { fromEmail: re }];
  }

  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));

  const [items, total] = await Promise.all([
    Enquiry.find(filter)
      .select('-html -text -replies -threadRefs')
      .sort(sort === 'oldest' ? { lastActivityAt: 1, receivedAt: 1 } : { lastActivityAt: -1, receivedAt: -1 })
      .skip((p - 1) * l)
      .limit(l)
      .lean(),
    Enquiry.countDocuments(filter),
  ]);

  res.json({ items, total, page: p, pages: Math.max(1, Math.ceil(total / l)) });
});

router.post('/bulk', async (req, res) => {
  const { ids, action } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ message: 'No enquiries selected' });
  const valid = ids.filter((i) => mongoose.isValidObjectId(i));
  const filter = { ...(await scope()), _id: { $in: valid } };

  if (action === 'delete') await Enquiry.deleteMany(filter);
  else if (action === 'archive') await Enquiry.updateMany(filter, { status: 'archived' });
  else if (action === 'read') await Enquiry.updateMany({ ...filter, status: 'new' }, { status: 'read' });
  else if (action === 'unread') await Enquiry.updateMany({ ...filter, status: { $in: ['read', 'archived'] } }, { status: 'new' });
  else return res.status(400).json({ message: 'Unknown action' });

  res.json({ ok: true, count: valid.length });
});

router.get('/:id', async (req, res) => {
  const enquiry = await Enquiry.findOne({ _id: req.params.id, ...(await scope()) });
  if (!enquiry) return res.status(404).json({ message: 'Enquiry not found' });
  if (enquiry.status === 'new') {
    enquiry.status = 'read';
    await enquiry.save();
  }
  res.json(enquiry);
});

router.patch('/:id', async (req, res) => {
  const { status, starred, note } = req.body || {};
  const update = {};
  if (status !== undefined) {
    if (!STATUSES.includes(status)) return res.status(400).json({ message: 'Invalid status' });
    update.status = status;
  }
  if (starred !== undefined) update.starred = Boolean(starred);
  if (note !== undefined) update.note = String(note).slice(0, 5000);

  const enquiry = await Enquiry.findOneAndUpdate(
    { _id: req.params.id, ...(await scope()) },
    update,
    { new: true }
  );
  if (!enquiry) return res.status(404).json({ message: 'Enquiry not found' });
  res.json(enquiry);
});

router.post('/:id/reply', async (req, res) => {
  const { message, subject } = req.body || {};
  if (!message?.trim()) return res.status(400).json({ message: 'Reply message is required' });
  const enquiry = await Enquiry.findOne({ _id: req.params.id, ...(await scope()) });
  if (!enquiry) return res.status(404).json({ message: 'Enquiry not found' });
  const updated = await sendReply(enquiry, { subject, message: message.trim(), adminName: req.admin.name });
  res.json(updated);
});

router.delete('/:id', async (req, res) => {
  const r = await Enquiry.deleteOne({ _id: req.params.id, ...(await scope()) });
  if (!r.deletedCount) return res.status(404).json({ message: 'Enquiry not found' });
  res.json({ ok: true });
});

module.exports = router;
