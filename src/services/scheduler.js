const Settings = require('../models/Settings');
const { syncAll, isSyncing } = require('./mailService');

// Ticks every 30s and syncs when the configured interval has elapsed.
function startScheduler() {
  const tick = async () => {
    try {
      if (isSyncing()) return;
      const s = await Settings.get();
      if (!s.autoSync || !s.enquiryEmail || !s.appPasswordEnc) return;
      const due = !s.lastSyncAt || Date.now() - s.lastSyncAt.getTime() >= s.syncIntervalMin * 60_000;
      if (!due) return;
      const r = await syncAll();
      if (r?.imported || r?.newReplies) console.log(`[sync] ${r.imported} new enquiries, ${r.newReplies} new customer replies`);
    } catch (err) {
      console.error('[sync] failed:', err.message);
    }
  };
  setTimeout(tick, 3000);
  return setInterval(tick, 30_000);
}

module.exports = { startScheduler };
