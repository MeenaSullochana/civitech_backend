const router = require('express').Router();
const Enquiry = require('../models/Enquiry');
const Settings = require('../models/Settings');
const { protect } = require('../middleware/auth');

router.use(protect);

router.get('/stats', async (req, res) => {
  const s = await Settings.get();
  const base = { toEmail: s.enquiryEmail || '__none__' };
  if (!s.includeSpam) base.folder = { $ne: 'spam' };

  const days = 14;
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - (days - 1));

  const [byStatus, daily, topSenders, recent, starred] = await Promise.all([
    Enquiry.aggregate([{ $match: base }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    Enquiry.aggregate([
      { $match: { ...base, receivedAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$receivedAt' } }, count: { $sum: 1 } } },
    ]),
    Enquiry.aggregate([
      { $match: base },
      { $group: { _id: '$fromEmail', name: { $last: '$fromName' }, count: { $sum: 1 }, last: { $max: '$receivedAt' } } },
      { $sort: { count: -1, last: -1 } },
      { $limit: 5 },
    ]),
    Enquiry.find(base).select('-html -text -replies -threadRefs').sort({ lastActivityAt: -1, receivedAt: -1 }).limit(6).lean(),
    Enquiry.countDocuments({ ...base, starred: true }),
  ]);

  const counts = { new: 0, read: 0, replied: 0, archived: 0 };
  byStatus.forEach((r) => { counts[r._id] = r.count; });
  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  const map = Object.fromEntries(daily.map((d) => [d._id, d.count]));
  const series = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(since);
    d.setDate(since.getDate() + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    series.push({ date: key, count: map[key] || 0 });
  }

  const responded = counts.replied;
  res.json({
    total,
    counts,
    starred,
    responseRate: total ? Math.round((responded / total) * 100) : 0,
    series,
    topSenders: topSenders.map((t) => ({ email: t._id, name: t.name, count: t.count, last: t.last })),
    recent,
    includeSpam: s.includeSpam,
    configured: Boolean(s.enquiryEmail && s.appPasswordEnc),
    enquiryEmail: s.enquiryEmail,
    lastSyncAt: s.lastSyncAt,
    lastSyncStatus: s.lastSyncStatus,
  });
});

module.exports = router;
