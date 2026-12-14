const cron = require('node-cron');
const { reconcileAllKhataTransfers } = require('../utils/khataTransfer');

// Safety net for the automatic post-payment Khata transfer (utils/khataTransfer.js):
// Khata entries and salary payments trigger it directly; this catches anything those
// missed (e.g. a failed check) shortly after startup and then every 10 minutes.
let running = false;
async function runKhataTransferCheck() {
  if (running) return;
  running = true;
  try {
    const created = await reconcileAllKhataTransfers();
    if (created > 0) console.log(`Khata transfer check: ${created} entr${created === 1 ? 'y' : 'ies'} moved to the next month.`);
  } catch (err) {
    console.error('Khata transfer check failed:', err.message);
  } finally {
    running = false;
  }
}

function initKhataTransferCron() {
  cron.schedule('*/10 * * * *', runKhataTransferCheck, { timezone: 'Asia/Riyadh' });
  setTimeout(runKhataTransferCheck, 20000);
  console.log('✅ Khata transfer check cron initialized (every 10 minutes)');
}

module.exports = { initKhataTransferCron, runKhataTransferCheck };
