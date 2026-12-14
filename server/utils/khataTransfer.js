// Automatic post-payment Khata transfer to the next month.
//
// When Khata is entered into a month whose salary was already settled (Paid, Khata
// closed), that salary can no longer deduct it. Instead of leaving it open in the closed
// month, it is moved to the next month as a pair of ledger rows:
//
//   month M   : 'Khata Transfer Out'  (cancels the late entry, so M's Khata becomes 0)
//   month M+1 : 'Khata Transfer In'   (the same amount, shown as previous-month Khata)
//
// The two rows cancel out, so the Khata account balance never changes. Both point at
// the late entry (transfer_source_id) and a unique index allows one pair per entry, so
// a transfer happens only once. Deleting the late entry deletes its pair (ON DELETE
// CASCADE). A transfer that lands in a month that is closed as well is moved on again.
//
// Timing: Khata entered after the salary was paid keeps accumulating in its month until
// that month ends; the transfer happens from the 1st of the next month (KSA time), and only
// when the month's salary is fully settled (Paid, including Paid through Carry Forward).
// A month that is unpaid or partly paid keeps its Khata: its own salary deducts it.
//
// Which entries are "late" uses the same rule as utils/khataCarryIn.js (the payroll
// report and the settlement at payment), so Khata is never deducted twice: Khata that a
// later salary already deducted is not moved.

const pool = require('../db');
const salaryLock = require('./salaryLock');
const { isSalaryMonthLocked } = salaryLock;
const {
  khataAmount,
  monthOfEntry,
  nextMonth,
  timeOf,
  isSalaryDeduction,
  isClosedSalaryMonth,
  salarySettledAt
} = require('./khataCarryIn');

const TRANSFER_OUT = 'Khata Transfer Out';
const TRANSFER_IN = 'Khata Transfer In';
const TRANSFER_METHOD = 'Khata Transfer';
const TRANSFER_CLASSIFICATIONS = [TRANSFER_OUT, TRANSFER_IN];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const isTransferRow = (t) => TRANSFER_CLASSIFICATIONS.includes(t.classification);

// Signed Khata effect of a ledger row (transfer rows included).
const signedEffect = (t) => round2(khataAmount(t));

/**
 * Pure planning step (unit tested). Which transfers to create and which pairs are stale.
 *
 * @param {object} p
 * @param {Array}  p.entries   the account's credit_transactions
 *                             ({ id, type, amount, billing_month, classification,
 *                                payment_method, created_at, transfer_source_id })
 * @param {Array}  p.records   the employee's employee_payroll_records
 * @param {object} [p.lastPaymentAt] { [month]: last salary payment time }
 * @param {object} [p.paidByMonth]   { [month]: sum of salary payments }
 * @param {function} [p.isLocked]
 * @param {string} [p.currentMonth] 'YYYY-MM' (KSA): only months before it are transferred
 * @returns {{ create: Array<{ source, fromMonth, toMonth, amount }>, stale: Array<number> }}
 *          amount is signed (positive = owed by the employee). stale lists source ids
 *          whose pair no longer matches the source and may be rebuilt.
 */
function planKhataTransfers({ entries = [], records = [], lastPaymentAt = {}, paidByMonth = {}, isLocked = () => false, currentMonth = null }) {
  const recByMonth = {};
  records.forEach(r => { recByMonth[String(r.month)] = r; });
  const isClosed = (m) => isClosedSalaryMonth(recByMonth[m], m, { paidByMonth, isLocked });
  const settledAt = (m) => salarySettledAt(m, recByMonth[m], { lastPaymentAt, entries });

  // Effective cutoff of a closed month: Khata of month m entered after its settlement
  // but before the settlement of the following closed month(s) was already deducted by
  // those salaries (khataCarryIn walks back with the same cumulative cutoff).
  const cutoffCache = {};
  const effCutoff = (m) => {
    if (m in cutoffCache) return cutoffCache[m];
    cutoffCache[m] = null; // guard
    let c = settledAt(m);
    const n = nextMonth(m);
    if (isClosed(n)) {
      const nc = effCutoff(n);
      if (nc !== null) c = c === null ? nc : Math.max(c, nc);
    }
    cutoffCache[m] = c;
    return c;
  };

  const byId = {};
  entries.forEach(t => { byId[t.id] = t; });
  const pairs = {}; // source id -> { out, in }
  entries.forEach(t => {
    if (t.transfer_source_id === null || t.transfer_source_id === undefined || !isTransferRow(t)) return;
    const p = pairs[t.transfer_source_id] || (pairs[t.transfer_source_id] = {});
    if (t.classification === TRANSFER_OUT) p.out = t; else p.in = t;
  });

  const stale = [];
  Object.entries(pairs).forEach(([srcId, p]) => {
    const src = byId[srcId];
    if (!src) return; // the database deletes the pair with its source
    const from = monthOfEntry(src);
    const expected = signedEffect(src);
    const ok = p.out && p.in &&
      monthOfEntry(p.out) === from &&
      monthOfEntry(p.in) === nextMonth(from) &&
      signedEffect(p.out) === -expected &&
      signedEffect(p.in) === expected;
    // Rebuild only while the receiving month is still open: a salary that already
    // deducted the transferred amount is never changed behind its back.
    if (!ok && !isClosed(nextMonth(from))) stale.push(Number(srcId));
  });

  const create = [];
  entries.forEach(t => {
    if (t.id === undefined || t.id === null) return;
    if (pairs[t.id] && !stale.includes(Number(t.id))) return; // already transferred
    if (t.classification === TRANSFER_OUT || isSalaryDeduction(t)) return;
    const amount = signedEffect(t);
    if (amount === 0) return;
    const m = monthOfEntry(t);
    if (!m || !isClosed(m)) return;
    if (currentMonth && m >= currentMonth) return; // month not over yet: keeps accumulating
    const cutoff = effCutoff(m);
    const created = timeOf(t.created_at);
    if (cutoff === null || created === null || created <= cutoff) return;
    create.push({ source: t, fromMonth: m, toMonth: nextMonth(m), amount });
  });
  create.sort((a, b) => (a.fromMonth < b.fromMonth ? -1 : a.fromMonth > b.fromMonth ? 1 : (timeOf(a.source.created_at) - timeOf(b.source.created_at))));
  return { create, stale };
}

// ---------------------------------------------------------------------------------------

let schemaReady = null;
function ensureTransferSchema(db = pool) {
  if (!schemaReady) {
    schemaReady = (async () => {
      await db.query(`ALTER TABLE credit_transactions
        ADD COLUMN IF NOT EXISTS transfer_source_id INTEGER REFERENCES credit_transactions(id) ON DELETE CASCADE`);
      await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_transactions_transfer_source
        ON credit_transactions (transfer_source_id, classification) WHERE transfer_source_id IS NOT NULL`);
    })().catch(err => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// Salary session-record logger, registered by routes/payroll.js (avoids a require cycle).
let auditLogger = null;
function setKhataTransferAuditLogger(fn) { auditLogger = fn; }

const monthLabel = (m) => {
  const [y, mo] = String(m).split('-').map(Number);
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${names[mo - 1] || m} ${y}`;
};

// Transfer rows are not money received: flagged closed so shift/daily closings skip them.
// clock_timestamp(): always later than the entry being moved.
const ROW_INSERT = `INSERT INTO credit_transactions
  (credit_customer_id, type, amount, billing_month, comments, classification, payment_method,
   branch, cashier_name, is_shift_closed, is_daily_closed, transfer_source_id, created_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'System', TRUE, TRUE, $9, clock_timestamp())
  RETURNING id`;

async function loadInputs(client, cust) {
  // One client runs one query at a time.
  const entries = await client.query(
    `SELECT id, type, amount, billing_month, classification, payment_method, created_at,
            transfer_source_id, branch, order_id, comments
     FROM credit_transactions WHERE credit_customer_id = $1 ORDER BY created_at, id`,
    [cust.id]
  );
  const records = await client.query(
    'SELECT month, status, net_salary, paid_amount, paid_date FROM employee_payroll_records WHERE employee_id = $1',
    [cust.employee_id]
  );
  const payments = await client.query(
    `SELECT month, MAX(created_at) AS last_at, SUM(amount) AS paid
     FROM employee_payroll_payments WHERE employee_id = $1 GROUP BY month`,
    [cust.employee_id]
  );
  const lastPaymentAt = {};
  const paidByMonth = {};
  payments.rows.forEach(p => { lastPaymentAt[p.month] = p.last_at; paidByMonth[p.month] = p.paid; });
  return { entries: entries.rows, records: records.rows, lastPaymentAt, paidByMonth, isLocked: isSalaryMonthLocked, currentMonth: salaryLock.ksaCurrentMonth() };
}

const describeSource = (t) => {
  const kind = t.classification === TRANSFER_IN ? 'transferred Khata'
    : t.type === 'CREDIT_ORDER' ? `Khata order${t.order_id ? ` #${t.order_id}` : ''}`
      : t.type === 'ORDER_CANCELLED' ? `order cancellation${t.order_id ? ` #${t.order_id}` : ''}`
        : t.type === 'PAYMENT' ? 'Khata payment'
          : t.type === 'PAYMENT_CANCELLED' ? 'cancelled Khata payment'
            : 'Khata entry';
  return `${kind} #${t.id}`;
};

/**
 * Bring one Khata account's transfers up to date. Safe to call any time and repeatedly.
 * Opens its own transaction unless `client` is given (then the caller commits).
 * Returns the number of transfers created.
 */
async function reconcileCustomerKhataTransfers(customerId, { client = null, performedBy = 'System' } = {}) {
  if (!customerId) return 0;
  await ensureTransferSchema();
  const own = !client;
  const db = client || await pool.connect();
  let created = 0;
  try {
    if (own) await db.query('BEGIN');
    // Serialises with other transfers and with the Khata settlement at salary payment.
    const cust = (await db.query(
      'SELECT id, name, employee_id FROM credit_customers WHERE id = $1 FOR UPDATE',
      [customerId]
    )).rows[0];
    if (!cust || !cust.employee_id) {
      if (own) await db.query('COMMIT');
      return 0;
    }

    // Each pass may move a transfer that landed in a closed month on to the next month.
    for (let pass = 0; pass < 36; pass++) {
      const inputs = await loadInputs(db, cust);
      const { create, stale } = planKhataTransfers(inputs);
      if (stale.length > 0) {
        await db.query(
          `DELETE FROM credit_transactions
           WHERE credit_customer_id = $1 AND transfer_source_id = ANY($2::int[])
             AND classification = ANY($3::text[])`,
          [cust.id, stale, TRANSFER_CLASSIFICATIONS]
        );
        continue; // rebuild from the corrected ledger
      }
      if (create.length === 0) break;

      for (const tr of create) {
        const amt = Math.abs(tr.amount);
        const owed = tr.amount > 0;
        const what = describeSource(tr.source);
        const outId = (await db.query(ROW_INSERT, [
          cust.id, owed ? 'PAYMENT' : 'CHARGE', amt, tr.fromMonth,
          `Transferred to ${monthLabel(tr.toMonth)} (Previous Month Khata): ${what} was entered after the ${monthLabel(tr.fromMonth)} salary was settled`,
          TRANSFER_OUT, TRANSFER_METHOD, tr.source.branch || null, tr.source.id
        ])).rows[0].id;
        const inId = (await db.query(ROW_INSERT, [
          cust.id, owed ? 'CHARGE' : 'PAYMENT', amt, tr.toMonth,
          `Previous Month Khata from ${monthLabel(tr.fromMonth)}: ${what} entered after that salary was settled`,
          TRANSFER_IN, TRANSFER_METHOD, tr.source.branch || null, tr.source.id
        ])).rows[0].id;
        created += 1;

        if (auditLogger) {
          const details = {
            khata_customer_id: cust.id,
            source_transaction_id: tr.source.id,
            transfer_out_id: outId,
            transfer_in_id: inId,
            from_month: tr.fromMonth,
            to_month: tr.toMonth,
            amount: tr.amount
          };
          const signed = `${tr.amount < 0 ? '-' : ''}${amt.toFixed(2)}`;
          await auditLogger(db, {
            employee_id: cust.employee_id,
            month: tr.fromMonth,
            action: 'KHATA_TRANSFERRED_OUT',
            amount: tr.amount,
            description: `Khata ${signed} (${what}) entered after the ${monthLabel(tr.fromMonth)} salary was settled was transferred to ${monthLabel(tr.toMonth)}. ${monthLabel(tr.fromMonth)} Khata is now 0; the paid salary is unchanged.`,
            details,
            performed_by: performedBy
          });
          await auditLogger(db, {
            employee_id: cust.employee_id,
            month: tr.toMonth,
            action: 'KHATA_TRANSFERRED_IN',
            amount: tr.amount,
            description: `Previous Month Khata ${signed} received from ${monthLabel(tr.fromMonth)} (${what}); included in the ${monthLabel(tr.toMonth)} salary Khata.`,
            details,
            performed_by: performedBy
          });
        }
      }
    }
    if (own) await db.query('COMMIT');
    return created;
  } catch (err) {
    if (own) await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (own) db.release();
  }
}

// Fire-and-forget form for routes. Runs shortly after the caller's transaction has
// committed (and waits for the account row lock if it has not); logs failures.
function queueKhataTransferCheck(customerId, delayMs = 1500) {
  if (!customerId) return;
  setTimeout(() => {
    reconcileCustomerKhataTransfers(customerId).catch(err => {
      console.error(`Khata transfer check failed for account ${customerId}:`, err.message);
    });
  }, delayMs).unref?.();
}

// Linked Khata accounts that have a transfer to make, found with three bulk reads
// (cheap enough to run before every payroll report).
async function findAccountsNeedingTransfer(db = pool) {
  await ensureTransferSchema();
  const custRes = await db.query('SELECT id, employee_id FROM credit_customers WHERE employee_id IS NOT NULL');
  if (custRes.rows.length === 0) return [];
  const custIds = custRes.rows.map(c => c.id);
  const empIds = custRes.rows.map(c => c.employee_id);
  const [entries, records, payments] = await Promise.all([
    db.query(
      `SELECT id, credit_customer_id, type, amount, billing_month, classification, payment_method,
              created_at, transfer_source_id
       FROM credit_transactions WHERE credit_customer_id = ANY($1::int[])`,
      [custIds]
    ),
    db.query(
      `SELECT employee_id, month, status, net_salary, paid_amount, paid_date
       FROM employee_payroll_records WHERE employee_id = ANY($1::int[])`,
      [empIds]
    ),
    db.query(
      `SELECT employee_id, month, MAX(created_at) AS last_at, SUM(amount) AS paid
       FROM employee_payroll_payments WHERE employee_id = ANY($1::int[]) GROUP BY employee_id, month`,
      [empIds]
    ).catch(() => ({ rows: [] }))
  ]);
  const byCust = {};
  custRes.rows.forEach(c => {
    byCust[c.id] = { entries: [], records: [], lastPaymentAt: {}, paidByMonth: {}, isLocked: isSalaryMonthLocked, currentMonth: salaryLock.ksaCurrentMonth(), employee_id: c.employee_id };
  });
  const custByEmp = {};
  custRes.rows.forEach(c => { (custByEmp[c.employee_id] = custByEmp[c.employee_id] || []).push(c.id); });
  entries.rows.forEach(t => { if (byCust[t.credit_customer_id]) byCust[t.credit_customer_id].entries.push(t); });
  records.rows.forEach(r => (custByEmp[r.employee_id] || []).forEach(id => byCust[id].records.push(r)));
  payments.rows.forEach(p => (custByEmp[p.employee_id] || []).forEach(id => {
    byCust[id].lastPaymentAt[p.month] = p.last_at;
    byCust[id].paidByMonth[p.month] = p.paid;
  }));
  return Object.keys(byCust).map(Number).filter(id => {
    const plan = planKhataTransfers(byCust[id]);
    return plan.create.length > 0 || plan.stale.length > 0;
  });
}

// Every linked Khata account that needs it (cron and payroll report).
async function reconcileAllKhataTransfers({ customerIds = null } = {}) {
  await ensureTransferSchema();
  const ids = customerIds || await findAccountsNeedingTransfer();
  let created = 0;
  for (const id of ids) {
    try {
      created += await reconcileCustomerKhataTransfers(id);
    } catch (err) {
      console.error(`Khata transfer check failed for account ${id}:`, err.message);
    }
  }
  return created;
}

module.exports = {
  TRANSFER_OUT,
  TRANSFER_IN,
  TRANSFER_METHOD,
  TRANSFER_CLASSIFICATIONS,
  planKhataTransfers,
  ensureTransferSchema,
  setKhataTransferAuditLogger,
  reconcileCustomerKhataTransfers,
  reconcileAllKhataTransfers,
  findAccountsNeedingTransfer,
  queueKhataTransferCheck
};
