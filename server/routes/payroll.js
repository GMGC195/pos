const express = require('express');
const router = express.Router();
const net = require('net');
const Pusher = require('pusher');
const pool = require('../db');
const { authenticateToken, isAdmin } = require('../middleware/auth');
const { clampBreakLogsToDutyWindow } = require('../utils/attendanceHelper');
const { khataCarryIn } = require('../utils/khataCarryIn');
const {
  TRANSFER_CLASSIFICATIONS: KHATA_TRANSFER_CLASSIFICATIONS,
  setKhataTransferAuditLogger,
  reconcileAllKhataTransfers
} = require('../utils/khataTransfer');
const { computeTotalExpense, EXPENSE_COMPONENTS, DEFAULT_EXPENSE_RULES, normalizeExpenseRules } = require('../utils/totalExpense');
const {
  adjustmentAddAction,
  adjustmentInfo,
  adjustmentName,
  salarySnapshot,
  diffRows,
  money,
  round2,
  num
} = require('../utils/salaryLog');
const { isSalaryMonthLocked, salaryLockMessage, monthOfDate, editableWindow } = require('../utils/salaryLock');

// Months older than the rolling editing window (current + two previous) are read-only
// for everyone, Admin and Developer included. Returns true when it has already replied.
function rejectLockedSalaryMonth(res, ...months) {
  const locked = months.find(m => m && isSalaryMonthLocked(m));
  if (!locked) return false;
  res.status(423).json({ error: salaryLockMessage(locked), locked: true, month: locked });
  return true;
}

// remaining_amount on a recurring loan shrinks with every Paid month, so the amount actually
// handed over is kept in principal_amount; Total Expense counts it in the loan's start month.
let principalColumnReady = null;
function ensureRecurringPrincipalColumn() {
  if (!principalColumnReady) {
    principalColumnReady = (async () => {
      await pool.query('ALTER TABLE employee_recurring_adjustments ADD COLUMN IF NOT EXISTS principal_amount NUMERIC(10, 2)');
      await pool.query('ALTER TABLE employee_recurring_adjustments ADD COLUMN IF NOT EXISTS continued_from INTEGER');
      // Backfill rows created before the column existed: each Paid month since the start
      // recovered one fixed installment. Fully recovered rows (remaining 0) are left NULL
      // because the months paid after they reached zero cannot be told apart.
      await pool.query(`
        UPDATE employee_recurring_adjustments r
        SET principal_amount = r.remaining_amount + r.amount * (
          SELECT COUNT(*) FROM employee_payroll_records p
          WHERE p.employee_id = r.employee_id
            AND p.status = 'Paid'
            AND p.month >= TO_CHAR(COALESCE(r.start_date, r.created_at::date), 'YYYY-MM')
        )
        WHERE r.principal_amount IS NULL
          AND r.remaining_amount IS NOT NULL
          AND r.remaining_amount > 0
          AND r.action_type = 'Deduct'
          AND COALESCE(r.amount_type, 'Fixed') = 'Fixed'
      `);
    })().catch(err => {
      principalColumnReady = null;
      throw err;
    });
  }
  return principalColumnReady;
}

const isValidMonth = (m) => typeof m === 'string' && /^\d{4}-\d{2}$/.test(m);

// A recurring adjustment is one row that applies to every month from start_date to end_date.
// Changing that row in place would rewrite earlier months, so a change made while viewing a
// later month closes the row at the end of the previous month and continues it in a new row
// from `month`. Earlier months keep the exact values they had.
async function loadRecurringForChange(db, id) {
  const res = await db.query(
    `SELECT *, TO_CHAR(COALESCE(start_date, created_at::date), 'YYYY-MM') AS start_month
     FROM employee_recurring_adjustments WHERE id = $1 FOR UPDATE`,
    [id]
  );
  return res.rows[0] || null;
}

async function updateRecurringFromMonth(db, id, month, changes) {
  const adj = await loadRecurringForChange(db, id);
  if (!adj) return null;
  const next = { ...adj, ...changes };

  if (!isValidMonth(month) || adj.start_month >= month) {
    // The row starts in this month (or later): no earlier month uses it, edit in place.
    const res = await db.query(
      `UPDATE employee_recurring_adjustments
       SET custom_label = $1, amount = $2, action_type = $3, remaining_amount = $4, notes = $5,
           principal_amount = CASE
             WHEN continued_from IS NOT NULL THEN NULL
             WHEN $4::numeric IS NULL THEN NULL
             WHEN remaining_amount IS NULL THEN $4::numeric
             WHEN principal_amount IS NOT NULL THEN principal_amount + ($4::numeric - remaining_amount)
             ELSE principal_amount
           END
       WHERE id = $6 RETURNING *`,
      [next.custom_label, next.amount, next.action_type, next.remaining_amount, next.notes, id]
    );
    return res.rows[0];
  }

  await db.query(
    `UPDATE employee_recurring_adjustments SET end_date = ($1 || '-01')::date - 1 WHERE id = $2`,
    [month, id]
  );
  const res = await db.query(
    `INSERT INTO employee_recurring_adjustments
       (employee_id, type, custom_label, amount, amount_type, action_type, remaining_amount,
        principal_amount, continued_from, start_date, end_date, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, ($9 || '-01')::date, $10, $11)
     RETURNING *`,
    [adj.employee_id, adj.type, next.custom_label, next.amount, adj.amount_type || 'Fixed', next.action_type,
     next.remaining_amount, adj.id, month, adj.end_date, next.notes]
  );
  return res.rows[0];
}

async function removeRecurringFromMonth(db, id, month) {
  const adj = await loadRecurringForChange(db, id);
  if (!adj) return null;
  if (!isValidMonth(month) || adj.start_month >= month) {
    await db.query('DELETE FROM employee_recurring_adjustments WHERE id = $1', [id]);
    return { ...adj, removed: true };
  }
  // Used by earlier months: stop it from `month` onward instead of erasing its history.
  const res = await db.query(
    `UPDATE employee_recurring_adjustments SET end_date = ($1 || '-01')::date - 1 WHERE id = $2 RETURNING *`,
    [month, id]
  );
  return { ...res.rows[0], removed: false };
}

// Initialize Pusher for Cloud Printing
let pusher = null;
try {
  if (process.env.PUSHER_APP_ID && process.env.PUSHER_KEY && process.env.PUSHER_SECRET && process.env.PUSHER_CLUSTER) {
    pusher = new Pusher({
      appId: process.env.PUSHER_APP_ID,
      key: process.env.PUSHER_KEY,
      secret: process.env.PUSHER_SECRET,
      cluster: process.env.PUSHER_CLUSTER,
      useTLS: true
    });
  }
} catch (err) {
  console.warn('Pusher initialization in payroll skipped/failed:', err.message);
}

// Helper: Check if user role is Salary Pay Operator
function isSalaryPayOperatorRole(role) {
  const r = (role || '').toString().toLowerCase().trim().replace(/[-_]/g, ' ');
  return r === 'salary pay operator' || r === 'salary operator' || r.includes('salary');
}

// KSA Current Month Helper (Asia/Riyadh - UTC+3)
const getKsaCurrentMonthStr = () => {
  const now = new Date();
  const ksaDate = new Date(now.getTime() + (3 * 60 + now.getTimezoneOffset()) * 60000);
  const year = ksaDate.getFullYear();
  const month = String(ksaDate.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
};

// The authenticated user behind a request; operations with no user are SYSTEM.
function actorOf(req) {
  const u = req && req.user;
  if (!u) return 'SYSTEM';
  return u.username || u.name || u.email || (u.id ? `User #${u.id}` : 'SYSTEM');
}

let salaryLogColumnsReady = null;
function ensureSalaryLogColumns() {
  if (!salaryLogColumnsReady) {
    salaryLogColumnsReady = pool.query(`
      ALTER TABLE salary_audit_logs ADD COLUMN IF NOT EXISTS details JSONB;
      ALTER TABLE salary_audit_logs ADD COLUMN IF NOT EXISTS previous_amount NUMERIC(12, 2);
      ALTER TABLE salary_audit_logs ADD COLUMN IF NOT EXISTS new_amount NUMERIC(12, 2);
      ALTER TABLE salary_audit_logs ADD COLUMN IF NOT EXISTS difference NUMERIC(12, 2);
      ALTER TABLE salary_audit_logs ADD COLUMN IF NOT EXISTS performed_by_id INTEGER;
      CREATE INDEX IF NOT EXISTS idx_salary_audit_logs_month_created ON salary_audit_logs(month, created_at DESC);
    `).catch(err => {
      salaryLogColumnsReady = null;
      throw err;
    });
  }
  return salaryLogColumnsReady;
}

/**
 * Append one entry to salary_audit_logs and return its id. Entries are never updated
 * afterwards, except that attachSalaryAfter() fills in the "after" totals of the entry it
 * was given once the change has committed.
 *
 * Inside a transaction (a client, not the pool) a failure is thrown so the financial change
 * rolls back with it: a change is never saved without its log entry.
 */
async function recordSalaryAuditLog(clientOrPool, {
  employee_id,
  employee_name = null,
  employee_code = null,
  month = null,
  action,
  previous_value = null,
  new_value = null,
  amount = null,
  previous_amount = null,
  new_amount = null,
  details = null,
  description = '',
  performed_by = 'SYSTEM',
  performed_by_id = null
}) {
  try {
    await ensureSalaryLogColumns();
    let empName = employee_name;
    let empCode = employee_code;

    if ((!empName || !empCode) && employee_id) {
      const empRes = await clientOrPool.query(
        'SELECT name, employee_id FROM employees WHERE id = $1',
        [employee_id]
      );
      if (empRes.rows.length > 0) {
        empName = empName || empRes.rows[0].name;
        empCode = empCode || empRes.rows[0].employee_id || `EMP-${String(employee_id).padStart(4, '0')}`;
      }
    }

    const toNum = (v) => (v !== undefined && v !== null && v !== '' && !isNaN(parseFloat(v))) ? parseFloat(v) : null;
    const safeAmount = toNum(amount);
    const prevAmt = toNum(previous_amount);
    const newAmt = toNum(new_amount);
    const difference = (prevAmt !== null || newAmt !== null)
      ? Math.round(((newAmt || 0) - (prevAmt || 0)) * 100) / 100
      : null;

    const safeMonth = month || getKsaCurrentMonthStr();
    const safeUser = performed_by || 'SYSTEM';
    // A change made when part of the month's salary was already paid is flagged as such.
    if (details && details.after_payment === undefined && details.salary_before && Number(details.salary_before.paid) > 0) {
      details = { ...details, after_payment: true };
    }

    const result = await clientOrPool.query(
      `INSERT INTO salary_audit_logs (
         employee_id, employee_name, employee_code, month, action,
         previous_value, new_value, amount, description, performed_by,
         details, previous_amount, new_amount, difference, performed_by_id, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW())
       RETURNING id`,
      [
        employee_id || null,
        empName || 'Staff',
        empCode || (employee_id ? `EMP-${employee_id}` : 'EMP-0000'),
        safeMonth,
        action,
        previous_value !== null && previous_value !== undefined ? String(previous_value) : (prevAmt !== null ? prevAmt.toFixed(2) : null),
        new_value !== null && new_value !== undefined ? String(new_value) : (newAmt !== null ? newAmt.toFixed(2) : null),
        safeAmount,
        description || '',
        safeUser,
        details ? JSON.stringify(details) : null,
        prevAmt,
        newAmt,
        difference,
        performed_by_id || null
      ]
    );
    return result.rows[0]?.id || null;
  } catch (err) {
    console.error('Failed to write salary audit log:', err.message);
    if (clientOrPool !== pool) throw err;
    return null;
  }
}

// Khata moved to the next month after a salary was settled is recorded in the salary
// session records (utils/khataTransfer.js).
setKhataTransferAuditLogger(recordSalaryAuditLog);

// One employee's month totals, computed exactly like the payroll page (read-only).
async function getSalarySnapshot(employeeId, month) {
  if (!employeeId || !isValidMonthStr(month)) return null;
  try {
    const rows = await computeMonthlyPayrollReport(month, null, { employeeId: Number(employeeId), skipSync: true });
    return salarySnapshot(rows.find(r => Number(r.id) === Number(employeeId)));
  } catch (err) {
    console.error('Salary snapshot failed:', err.message);
    return null;
  }
}

// Completes a just-written log entry with the totals after the change has committed.
// Runs after the response is sent; a failure only leaves "after" empty on that entry.
function attachSalaryAfter(logId, employeeId, month) {
  if (!logId) return;
  getSalarySnapshot(employeeId, month)
    .then(after => {
      if (!after) return null;
      return pool.query(
        `UPDATE salary_audit_logs
         SET details = COALESCE(details, '{}'::jsonb) || jsonb_build_object('salary_after', $1::jsonb)
         WHERE id = $2`,
        [JSON.stringify(after), logId]
      );
    })
    .catch(err => console.error('Failed to attach salary totals to log', logId, err.message));
}

const isValidMonthStr = (m) => typeof m === 'string' && /^\d{4}-\d{2}$/.test(m);




const getNextMonthStr = (monthStr) => {
  const [year, monthNum] = monthStr.split('-').map(Number);
  let nextYear = year;
  let nextMonthNum = monthNum + 1;
  if (nextMonthNum > 12) {
    nextMonthNum = 1;
    nextYear = year + 1;
  }
  return `${nextYear}-${String(nextMonthNum).padStart(2, '0')}`;
};

const getMonthName = (monthStr) => {
  const [year, monthNum] = monthStr.split('-').map(Number);
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${months[monthNum - 1]} ${year}`;
};

// Everything utils/khataCarryIn.js needs for these Khata accounts, before `month`:
// ledger entries, payroll records and the time of the last salary payment per month.
// Returns { [employeeId]: { entries, records, lastPaymentAt } }.
async function loadKhataCarryInputs(db, accounts, month) {
  const out = {};
  const custToEmp = {};
  accounts.forEach(a => {
    out[a.employee_id] = { entries: [], records: [], lastPaymentAt: {}, paidByMonth: {} };
    custToEmp[a.customer_id] = a.employee_id;
  });
  const custIds = accounts.map(a => a.customer_id);
  const empIds = accounts.map(a => a.employee_id);
  if (custIds.length === 0) return out;

  const [entriesRes, recordsRes, paymentsRes] = await Promise.all([
    db.query(
      `SELECT credit_customer_id, type, amount, billing_month, classification, payment_method, created_at
       FROM credit_transactions
       WHERE credit_customer_id = ANY($1::int[])
         AND COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) < $2`,
      [custIds, month]
    ),
    db.query(
      `SELECT employee_id, month, status, net_salary, paid_amount, paid_date
       FROM employee_payroll_records WHERE employee_id = ANY($1::int[]) AND month < $2`,
      [empIds, month]
    ),
    db.query(
      `SELECT employee_id, month, MAX(created_at) AS last_at, SUM(amount) AS paid
       FROM employee_payroll_payments WHERE employee_id = ANY($1::int[]) AND month < $2
       GROUP BY employee_id, month`,
      [empIds, month]
    )
  ]);
  entriesRes.rows.forEach(t => { const e = custToEmp[t.credit_customer_id]; if (out[e]) out[e].entries.push(t); });
  recordsRes.rows.forEach(r => { if (out[r.employee_id]) out[r.employee_id].records.push(r); });
  paymentsRes.rows.forEach(p => {
    if (!out[p.employee_id]) return;
    out[p.employee_id].lastPaymentAt[p.month] = p.last_at;
    out[p.employee_id].paidByMonth[p.month] = p.paid;
  });
  return out;
}

// Khata the salary of `month` must deduct, calculated now from the ledger with the
// same rule the payroll report uses: this month's Khata (salary-deduction payments
// excluded) plus earlier Khata still owed (utils/khataCarryIn.js).
async function computeKhataDueForSalary(client, custId, employeeId, month) {
  const r = (await client.query(
    `SELECT
       COALESCE(SUM(CASE WHEN COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) = $2 THEN
         CASE WHEN type IN ('CHARGE', 'CREDIT_ORDER', 'PAYMENT_CANCELLED') THEN amount
              WHEN type IN ('PAYMENT', 'ORDER_CANCELLED')
                AND COALESCE(classification, '') != 'Salary Deduction'
                AND COALESCE(payment_method, '') != 'Salary Deduction' THEN -amount
              ELSE 0 END
       ELSE 0 END), 0) AS this_month
     FROM credit_transactions WHERE credit_customer_id = $1`,
    [custId, month]
  )).rows[0];
  const inputs = (await loadKhataCarryInputs(client, [{ customer_id: custId, employee_id: employeeId }], month))[employeeId];
  // Signed: positive = the employee owes the shop (deducted from salary),
  // negative = the employee paid more than they took (added to salary).
  const thisMonth = round2(r.this_month);
  const prior = khataCarryIn({ month, ...inputs, isLocked: isSalaryMonthLocked });
  return round2(thisMonth + prior);
}

/**
 * Close the employee's Khata for a salary month once that salary is Paid.
 * Runs inside the caller's transaction (salary, Khata and record change together).
 *
 *  - The amount settled is the Khata due now (not a stale copy saved earlier). If the
 *    salary record deducted a different amount, the record is corrected first, so the
 *    same Khata is deducted from salary exactly once and the month's Khata becomes 0.
 *  - When the Khata is more than the salary, net salary goes negative; that negative
 *    remaining is what the next month receives (carry forward / previous balance).
 *  - One 'Salary Deduction' payment per month: repeating changes nothing.
 * Returns { settled, amount, netSalary } or null when the employee has no Khata account.
 */
async function settleEmployeeKhataForPayroll(client, employeeId, month, _khataDeductVal, performedBy = 'System', performedById = null) {
  const khataCustRes = await client.query(
    'SELECT id, balance, name FROM credit_customers WHERE employee_id = $1 ORDER BY id LIMIT 1 FOR UPDATE',
    [employeeId]
  );
  if (khataCustRes.rows.length === 0) return null;
  const cust = khataCustRes.rows[0];

  const rec = (await client.query(
    'SELECT khata_deduction, net_salary, paid_amount, status FROM employee_payroll_records WHERE employee_id = $1 AND month = $2 FOR UPDATE',
    [employeeId, month]
  )).rows[0];

  const empRes = await client.query('SELECT name, employee_id FROM employees WHERE id = $1', [employeeId]);
  const empName = empRes.rows[0]?.name || cust.name || 'Employee';
  const empCode = empRes.rows[0]?.employee_id || `EMP-${employeeId}`;
  const prevMonthName = getMonthName(month);
  const nextMonth = getNextMonthStr(month);
  const ref = `(Ref: PR-${month}-${employeeId})`;

  const due = await computeKhataDueForSalary(client, cust.id, employeeId, month);

  // 1. The salary must deduct exactly the Khata being settled.
  let netSalary = rec ? round2(rec.net_salary) : null;
  if (rec && Math.round(num(rec.khata_deduction) * 100) !== Math.round(due * 100)) {
    const oldDed = round2(rec.khata_deduction);
    const newNet = round2(num(rec.net_salary) + oldDed - due);
    await client.query(
      'UPDATE employee_payroll_records SET khata_deduction = $1, net_salary = $2 WHERE employee_id = $3 AND month = $4',
      [due, newNet, employeeId, month]
    );
    await recordSalaryAuditLog(client, {
      employee_id: employeeId,
      employee_name: empName,
      employee_code: empCode,
      month,
      action: 'KHAATA_DEDUCTION_UPDATED',
      amount: due,
      previous_amount: oldDed,
      new_amount: due,
      description: `Khaata deduction for ${month} updated to the current Khaata ${money(due)} (was ${money(oldDed)}) when the salary was paid. Net salary ${money(rec.net_salary)} → ${money(newNet)}.`,
      details: {
        kind: 'khata',
        changes: diffRows([
          ['Khaata deduction', oldDed, due],
          ['Net salary', round2(rec.net_salary), newNet],
          ['Remaining', round2(num(rec.net_salary) - num(rec.paid_amount)), round2(newNet - num(rec.paid_amount))]
        ])
      },
      performed_by: performedBy,
      performed_by_id: performedById
    });
    netSalary = newNet;
  }

  // 2. One salary-deduction payment for the month, equal to the amount deducted.
  const existing = (await client.query(
    `SELECT id, amount FROM credit_transactions
     WHERE credit_customer_id = $1 AND billing_month = $2 AND classification = 'Salary Deduction'
     ORDER BY id FOR UPDATE`,
    [cust.id, month]
  )).rows;
  const alreadySettled = round2(existing.reduce((s, t) => s + num(t.amount), 0));
  let changed = false;
  if (Math.round(alreadySettled * 100) !== Math.round(due * 100)) {
    changed = true;
    // Replace whatever was there with a single entry for the exact amount.
    if (existing.length > 0) {
      await client.query('DELETE FROM credit_transactions WHERE id = ANY($1::int[])', [existing.map(t => t.id)]);
    }
    if (due !== 0) {
      // Signed amount: positive = Khata deducted from salary; negative = Khata credit
      // (extra paid by the employee) added to salary. Either way the month's Khata becomes 0.
      const comment = due > 0
        ? `${prevMonthName} salary paid – Khata deduction settled ${ref}`
        : `${prevMonthName} salary paid – Khata credit ${money(-due)} added to salary ${ref}`;
      await client.query(
        `INSERT INTO credit_transactions (
          credit_customer_id, type, amount, payment_method, classification, comments, billing_month, created_at
        ) VALUES ($1, 'PAYMENT', $2, 'Salary Deduction', 'Salary Deduction', $3, $4, NOW())`,
        [cust.id, due, comment, month]
      );
    }
    await client.query('UPDATE credit_customers SET balance = balance - $1 WHERE id = $2', [round2(due - alreadySettled), cust.id]);
  }

  // 3. Settlement History entry in next month (informational, no balance effect)
  const noticeComments = `${prevMonthName.split(' ')[0]} salary paid – Previous month Khata cleared`;
  const existingNotice = (await client.query(
    "SELECT id, amount FROM credit_transactions WHERE credit_customer_id = $1 AND billing_month = $2 AND classification = 'Settlement History'",
    [cust.id, nextMonth]
  )).rows;
  if (due <= 0) {
    if (existingNotice.length) {
      await client.query("DELETE FROM credit_transactions WHERE credit_customer_id = $1 AND billing_month = $2 AND classification = 'Settlement History'", [cust.id, nextMonth]);
    }
  } else if (existingNotice.length === 0) {
    await client.query(
      `INSERT INTO credit_transactions (
        credit_customer_id, type, amount, payment_method, classification, comments, billing_month, created_at
      ) VALUES ($1, 'SETTLEMENT_NOTICE', $2, 'Salary Settlement', 'Settlement History', $3, $4, NOW())`,
      [cust.id, due, `${noticeComments} (Emp: ${empName}, Ref: PR-${month}-${employeeId})`, nextMonth]
    );
  } else if (Math.round(num(existingNotice[0].amount) * 100) !== Math.round(due * 100)) {
    await client.query('UPDATE credit_transactions SET amount = $1 WHERE id = $2', [due, existingNotice[0].id]);
  }

  // 4. Salary audit log (only when the Khata actually changed)
  if (changed && due < 0) {
    await recordSalaryAuditLog(client, {
      employee_id: employeeId,
      employee_name: empName,
      employee_code: empCode,
      month: month,
      action: 'KHAATA_DEDUCTED',
      amount: due,
      previous_amount: alreadySettled,
      new_amount: due,
      description: `${performedBy} added ${money(-due)} Khaata credit (extra paid by ${empName}) to the ${month} salary; ${month} Khaata is now settled (0).`,
      details: { kind: 'khata', info: [{ label: 'Khaata credit added to salary', value: round2(-due) }] },
      performed_by: performedBy,
      performed_by_id: performedById
    });
  }
  if (changed && due > 0) {
    const excess = netSalary !== null && netSalary < 0 ? round2(-netSalary) : 0;
    await recordSalaryAuditLog(client, {
      employee_id: employeeId,
      employee_name: empName,
      employee_code: empCode,
      month: month,
      action: 'KHAATA_DEDUCTED',
      amount: due,
      previous_amount: alreadySettled,
      new_amount: due,
      description: `${performedBy} deducted ${money(due)} Khaata from ${empName}'s ${month} salary; ${month} Khaata is now settled (0).` +
        (excess > 0 ? ` Khaata exceeded the salary by ${money(excess)}, which goes to ${nextMonth} as a negative remaining amount.` : '') +
        ` Settlement history recorded in ${nextMonth}.`,
      details: {
        kind: 'khata',
        info: [
          { label: 'Khaata deducted', value: due },
          ...(excess > 0 ? [{ label: `Excess to ${nextMonth}`, value: -excess }] : []),
          { label: 'Settlement recorded in', value: nextMonth }
        ]
      },
      performed_by: performedBy,
      performed_by_id: performedById
    });
  }

  return { settled: due > 0, amount: due, netSalary };
}

async function revertEmployeeKhataForPayroll(client, employeeId, month, performedBy = 'System', performedById = null) {
  const khataCustRes = await client.query(
    'SELECT id, balance, name FROM credit_customers WHERE employee_id = $1 ORDER BY id LIMIT 1 FOR UPDATE',
    [employeeId]
  );
  if (khataCustRes.rows.length === 0) return;

  const cust = khataCustRes.rows[0];
  const nextMonth = getNextMonthStr(month);

  // 1. Remove the month's salary-deduction payment(s) and give the Khata balance back.
  //    Nothing there (already reverted) = nothing to do, so this can never apply twice.
  const existingTx = (await client.query(
    "SELECT id, amount FROM credit_transactions WHERE credit_customer_id = $1 AND billing_month = $2 AND classification = 'Salary Deduction' FOR UPDATE",
    [cust.id, month]
  )).rows;
  if (existingTx.length > 0) {
    const txAmt = round2(existingTx.reduce((sum, t) => sum + num(t.amount), 0));
    await client.query('DELETE FROM credit_transactions WHERE id = ANY($1::int[])', [existingTx.map(t => t.id)]);
    await client.query('UPDATE credit_customers SET balance = balance + $1 WHERE id = $2', [txAmt, cust.id]);
    await recordSalaryAuditLog(client, {
      employee_id: employeeId,
      month,
      action: 'KHAATA_REVERTED',
      amount: Math.abs(txAmt),
      previous_amount: Math.abs(txAmt),
      new_amount: 0,
      description: `${performedBy} reverted the ${money(Math.abs(txAmt))} Khaata deduction from ${month} (salary no longer Paid). The ${month} Khaata is open again.`,
      details: { kind: 'khata', info: [{ label: 'Khaata deduction reverted', value: Math.abs(txAmt) }] },
      performed_by: performedBy,
      performed_by_id: performedById
    });
  }

  // 2. Remove next month's settlement history entry
  await client.query(
    "DELETE FROM credit_transactions WHERE credit_customer_id = $1 AND billing_month = $2 AND classification = 'Settlement History'",
    [cust.id, nextMonth]
  );
}


// ---------------------------------------------------------------------------
// Total Expense rules: which components (salary, Khata, adjustments, Internet...) are counted.
//   Default rules        utils/totalExpense.js DEFAULT_EXPENSE_RULES (no row anywhere)
//   All Users rule       payroll_settings key 'expense_rules_global' (JSON)
//   Custom / Individual  employee_payroll_settings.expense_rules (+ scope, updated_at, updated_by)
// A user-specific rule (custom or individual) always beats the All Users rule, and saving the
// All Users rule never touches it. Custom and Individual share one slot per employee, so the
// one configured last for that employee is the one in effect.
// ---------------------------------------------------------------------------
const GLOBAL_EXPENSE_RULES_KEY = 'expense_rules_global';
let expenseRuleColumnsReady = null;
function ensureExpenseRuleColumns() {
  if (!expenseRuleColumnsReady) {
    expenseRuleColumnsReady = (async () => {
      await pool.query(`
        ALTER TABLE employee_payroll_settings
          ADD COLUMN IF NOT EXISTS expense_rules JSONB,
          ADD COLUMN IF NOT EXISTS expense_rules_scope VARCHAR(20),
          ADD COLUMN IF NOT EXISTS expense_rules_updated_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS expense_rules_updated_by VARCHAR(150)
      `);
    })().catch(err => {
      expenseRuleColumnsReady = null;
      throw err;
    });
  }
  return expenseRuleColumnsReady;
}

function parseGlobalExpenseRules(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.rules) return null;
    return {
      rules: normalizeExpenseRules(parsed.rules),
      updated_at: parsed.updated_at || null,
      updated_by: parsed.updated_by || null
    };
  } catch (e) {
    return null;
  }
}

// The rules in effect for one employee, and where they come from.
function resolveExpenseRules(override, globalRules) {
  if (override && override.expense_rules) {
    const scope = override.expense_rules_scope === 'custom' ? 'custom' : 'individual';
    return {
      rules: normalizeExpenseRules(override.expense_rules),
      source: scope,
      updated_at: override.expense_rules_updated_at || null,
      updated_by: override.expense_rules_updated_by || null
    };
  }
  if (globalRules) {
    return { rules: globalRules.rules, source: 'all_users', updated_at: globalRules.updated_at, updated_by: globalRules.updated_by };
  }
  return { rules: { ...DEFAULT_EXPENSE_RULES }, source: 'default', updated_at: null, updated_by: null };
}

// Only known component keys with real booleans are accepted; anything left out is excluded,
// because the rule editors send every component explicitly.
function readSubmittedExpenseRules(body) {
  const src = body && body.rules;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  const out = {};
  for (const { key } of EXPENSE_COMPONENTS) {
    if (src[key] !== undefined && typeof src[key] !== 'boolean') return null;
    out[key] = src[key] === true;
  }
  return out;
}

// GET all payroll settings
router.get('/settings', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM payroll_settings');
    const settings = {};
    result.rows.forEach(row => {
      settings[row.key] = row.value;
    });
    res.json(settings);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST update payroll settings
router.post('/settings', authenticateToken, isAdmin, async (req, res) => {
  const { global_overtime_rate, allowed_leaves } = req.body;
  try {
    if (global_overtime_rate !== undefined) {
      await pool.query(
        'INSERT INTO payroll_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
        ['global_overtime_rate', String(global_overtime_rate)]
      );
    }
    if (allowed_leaves !== undefined) {
      await pool.query(
        'INSERT INTO payroll_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
        ['allowed_leaves', String(allowed_leaves)]
      );
    }
    res.json({ message: 'Global settings updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ---------------------------------------------------------------------------
// Total Expense rules API
// ---------------------------------------------------------------------------

// GET everything needed to inspect the rules: components, defaults, All Users rule,
// every employee with a custom/individual rule, and the employees that can be picked.
router.get('/expense-rules', authenticateToken, async (req, res) => {
  try {
    await ensureExpenseRuleColumns();
    const [globalRes, overridesRes, employeesRes] = await Promise.all([
      pool.query('SELECT value FROM payroll_settings WHERE key = $1', [GLOBAL_EXPENSE_RULES_KEY]),
      pool.query(`
        SELECT s.employee_id, s.expense_rules, s.expense_rules_scope, s.expense_rules_updated_at, s.expense_rules_updated_by,
               e.name, e.employee_id AS employee_code, e.branch
        FROM employee_payroll_settings s
        JOIN employees e ON e.id = s.employee_id
        WHERE s.expense_rules IS NOT NULL
        ORDER BY e.name ASC
      `),
      pool.query(`
        SELECT id, name, employee_id AS employee_code, branch
        FROM employees
        WHERE COALESCE(is_active_payroll, (status = 'Active')) = TRUE
        ORDER BY name ASC
      `)
    ]);
    const globalRules = parseGlobalExpenseRules(globalRes.rows[0]?.value);
    res.json({
      components: EXPENSE_COMPONENTS,
      defaults: DEFAULT_EXPENSE_RULES,
      all_users: globalRules,
      overrides: overridesRes.rows.map(r => ({
        employee_id: r.employee_id,
        name: r.name,
        employee_code: r.employee_code,
        branch: r.branch,
        ...resolveExpenseRules(r, globalRules)
      })),
      employees: employeesRes.rows
    });
  } catch (err) {
    console.error('Error loading expense rules:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT the All Users rule. Custom and individual rules are left as they are.
router.put('/expense-rules/all-users', authenticateToken, isAdmin, async (req, res) => {
  const rules = readSubmittedExpenseRules(req.body);
  if (!rules) return res.status(400).json({ error: 'Invalid rules: send { rules: { salary: true|false, ... } }.' });
  try {
    const value = { rules, updated_at: new Date().toISOString(), updated_by: actorOf(req) };
    await pool.query(
      'INSERT INTO payroll_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
      [GLOBAL_EXPENSE_RULES_KEY, JSON.stringify(value)]
    );
    res.json({ message: 'Expense rule applied to all users.', all_users: value });
  } catch (err) {
    console.error('Error saving All Users expense rule:', err.message);
    res.status(500).json({ error: err.message });
  }
});

async function saveEmployeeExpenseRules(employeeIds, rules, scope, actor) {
  await ensureExpenseRuleColumns();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id FROM employees WHERE id = ANY($1::int[])', [employeeIds]);
    if (found.rows.length !== employeeIds.length) {
      const known = new Set(found.rows.map(r => r.id));
      const missing = employeeIds.filter(id => !known.has(id));
      const err = new Error(`Employee not found: ${missing.join(', ')}`);
      err.status = 404;
      throw err;
    }
    for (const id of employeeIds) {
      // Only the expense rule columns are written: salary, overtime and leave overrides stay.
      await client.query(
        `INSERT INTO employee_payroll_settings (employee_id, expense_rules, expense_rules_scope, expense_rules_updated_at, expense_rules_updated_by)
         VALUES ($1, $2::jsonb, $3, NOW(), $4)
         ON CONFLICT (employee_id) DO UPDATE SET
           expense_rules = EXCLUDED.expense_rules,
           expense_rules_scope = EXCLUDED.expense_rules_scope,
           expense_rules_updated_at = EXCLUDED.expense_rules_updated_at,
           expense_rules_updated_by = EXCLUDED.expense_rules_updated_by`,
        [id, JSON.stringify(rules), scope, actor]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const parseEmployeeIds = (list) => {
  if (!Array.isArray(list)) return null;
  const ids = [...new Set(list.map(Number))];
  if (ids.length === 0 || ids.some(id => !Number.isInteger(id) || id <= 0)) return null;
  return ids;
};

// PUT a Custom Users rule: the same rule for every selected employee, nobody else.
router.put('/expense-rules/custom', authenticateToken, isAdmin, async (req, res) => {
  const rules = readSubmittedExpenseRules(req.body);
  const ids = parseEmployeeIds(req.body?.employee_ids);
  if (!ids) return res.status(400).json({ error: 'Select at least one user.' });
  if (!rules) return res.status(400).json({ error: 'Invalid rules: send { rules: { salary: true|false, ... } }.' });
  try {
    await saveEmployeeExpenseRules(ids, rules, 'custom', actorOf(req));
    res.json({ message: `Expense rule applied to ${ids.length} selected user${ids.length === 1 ? '' : 's'}.`, employee_ids: ids, rules });
  } catch (err) {
    console.error('Error saving custom expense rule:', err.message);
    res.status(err.status || 500).json({ error: err.message });
  }
});

// PUT one employee's individual rule.
router.put('/expense-rules/employee/:employee_id', authenticateToken, isAdmin, async (req, res) => {
  const rules = readSubmittedExpenseRules(req.body);
  const ids = parseEmployeeIds([req.params.employee_id]);
  if (!ids) return res.status(400).json({ error: 'Invalid employee.' });
  if (!rules) return res.status(400).json({ error: 'Invalid rules: send { rules: { salary: true|false, ... } }.' });
  try {
    await saveEmployeeExpenseRules(ids, rules, 'individual', actorOf(req));
    res.json({ message: 'Expense rule saved for this user.', employee_id: ids[0], rules });
  } catch (err) {
    console.error('Error saving individual expense rule:', err.message);
    res.status(err.status || 500).json({ error: err.message });
  }
});

// DELETE an employee's custom/individual rule: they follow the All Users rule (or defaults) again.
router.delete('/expense-rules/employee/:employee_id', authenticateToken, isAdmin, async (req, res) => {
  const ids = parseEmployeeIds([req.params.employee_id]);
  if (!ids) return res.status(400).json({ error: 'Invalid employee.' });
  try {
    await ensureExpenseRuleColumns();
    await pool.query(
      `UPDATE employee_payroll_settings
       SET expense_rules = NULL, expense_rules_scope = NULL, expense_rules_updated_at = NOW(), expense_rules_updated_by = $2
       WHERE employee_id = $1`,
      [ids[0], actorOf(req)]
    );
    res.json({ message: 'User now follows the All Users / default rule.' });
  } catch (err) {
    console.error('Error clearing expense rule:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET all employee payroll settings overrides
router.get('/overrides', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM employee_payroll_settings');
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST save/update employee payroll overrides
router.post('/overrides/:employee_id', authenticateToken, isAdmin, async (req, res) => {
  const employee_id = req.params.employee_id;
  const { overtime_rate, base_salary, allowed_leaves, month } = req.body;
  const performedBy = actorOf(req);
  const logMonth = isValidMonthStr(month) ? month : getKsaCurrentMonthStr();
  const changingSalary = base_salary !== undefined && base_salary !== '';
  const before = changingSalary ? await getSalarySnapshot(employee_id, logMonth) : null;
  const client = await pool.connect();
  let logId = null;
  try {
    await client.query('BEGIN');
    if (changingSalary) {
      const curEmp = await client.query('SELECT name, employee_id, salary FROM employees WHERE id = $1', [employee_id]);
      const oldSal = curEmp.rows.length > 0 ? parseFloat(curEmp.rows[0].salary || 0) : 0;
      const newSal = parseFloat(base_salary);
      await client.query('UPDATE employees SET salary = $1 WHERE id = $2', [newSal, employee_id]);

      if (curEmp.rows.length > 0 && Math.round(oldSal * 100) !== Math.round(newSal * 100)) {
        logId = await recordSalaryAuditLog(client, {
          employee_id,
          employee_name: curEmp.rows[0]?.name,
          employee_code: curEmp.rows[0]?.employee_id,
          month: logMonth,
          action: 'SALARY_UPDATED',
          amount: newSal,
          previous_amount: oldSal,
          new_amount: newSal,
          description: `${performedBy} changed the base salary ${money(oldSal)} → ${money(newSal)}${before && before.paid > 0 ? ' after payment' : ''}.`,
          details: {
            kind: 'salary',
            after_payment: !!(before && before.paid > 0),
            changes: diffRows([['Base salary (monthly)', oldSal, newSal]]),
            salary_before: before
          },
          performed_by: performedBy,
          performed_by_id: req.user?.id
        });
      }
    }
    const result = await client.query(
      `INSERT INTO employee_payroll_settings (employee_id, overtime_rate, base_salary, allowed_leaves)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (employee_id) 
       DO UPDATE SET overtime_rate = $2, base_salary = $3, allowed_leaves = $4
       RETURNING *`,
      [
        employee_id,
        overtime_rate === undefined || overtime_rate === '' ? null : parseFloat(overtime_rate),
        base_salary === undefined || base_salary === '' ? null : parseFloat(base_salary),
        allowed_leaves === undefined || allowed_leaves === '' ? null : parseInt(allowed_leaves)
      ]
    );
    await client.query('COMMIT');
    res.json(result.rows[0]);
    attachSalaryAfter(logId, employee_id, logMonth);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST log manual leave in employee_attendance table
router.post('/leave', authenticateToken, isAdmin, async (req, res) => {
  const { employee_id, date, is_paid } = req.body;
  if (!employee_id || !date) {
    return res.status(400).json({ error: 'Employee ID and date are required' });
  }
  if (rejectLockedSalaryMonth(res, monthOfDate(date))) return;

  try {
    // Delete existing records for that employee on that date to prevent duplicates
    await pool.query(
      'DELETE FROM employee_attendance WHERE employee_id = $1 AND date = $2',
      [employee_id, date]
    );

    // Insert new leave record using local midnight string to prevent timezone shifts
    const result = await pool.query(
      "INSERT INTO employee_attendance (employee_id, check_in, status, date, is_paid) VALUES ($1, $2, 'Leave', $3, $4) RETURNING *",
      [employee_id, `${date} 00:00:00`, date, is_paid !== false]
    );

    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE remove manual leave from employee_attendance table
router.delete('/leave', authenticateToken, isAdmin, async (req, res) => {
  const { employee_id, date } = req.body;
  if (!employee_id || !date) {
    return res.status(400).json({ error: 'Employee ID and date are required' });
  }
  if (rejectLockedSalaryMonth(res, monthOfDate(date))) return;

  try {
    const result = await pool.query(
      "DELETE FROM employee_attendance WHERE employee_id = $1 AND date = $2 AND status = 'Leave' RETURNING *",
      [employee_id, date]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Leave log not found.' });
    }

    res.json({ message: 'Leave removed successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET Calculate Monthly Payroll
/**
 * Reusable function to calculate full monthly payroll report for a given month ('YYYY-MM')
 */
// opts.employeeId: compute one employee only. opts.skipSync: read-only (no auto-sync of pending
// records), used for the before/after totals in salary log entries.
async function computeMonthlyPayrollReport(month, branchFilter = null, opts = {}) {
    const normalizeBranch = (b) => {
      if (!b) return '';
      return b.toString().trim().toLowerCase()
        .replace(/^restaurant\s*/i, 'b')
        .replace(/^branch\s*/i, 'b')
        .replace(/\s+/g, '');
    };
    const matchBranch = (b1, b2) => {
      if (!b1 || !b2) return false;
      const n1 = normalizeBranch(b1);
      const n2 = normalizeBranch(b2);
      if (n1 === n2) return true;
      if (n1 === 'all' || n2 === 'all') return true;
      const b1Lower = b1.toString().toLowerCase();
      const b2Lower = b2.toString().toLowerCase();
      return b1Lower.includes(b2Lower) || b2Lower.includes(b1Lower);
    };
    const [year, monthNum] = month.split('-').map(Number);
    const totalDaysInMonth = new Date(year, monthNum, 0).getDate();
    
    // Get global settings
    const settingsRes = await pool.query('SELECT * FROM "payroll_settings"');
    const settings = {};
    settingsRes.rows.forEach(r => { settings[r.key] = r.value; });
    const globalOvertimeRate = parseFloat(settings.global_overtime_rate || 150.00);
    const globalAllowedLeaves = parseInt(settings.allowed_leaves || 2);
    const globalExpenseRules = parseGlobalExpenseRules(settings[GLOBAL_EXPENSE_RULES_KEY]);

    // Get adjustment types
    const adjTypesRes = await pool.query('SELECT * FROM "payroll_adjustment_types"');
    const adjTypes = adjTypesRes.rows;

    // Get employees: active for payroll, or existing saved records for this month
    let employeesRes = await pool.query(`
      SELECT * FROM "employees" 
      WHERE (COALESCE(is_active_payroll, (status = 'Active')) = TRUE 
         OR id IN (SELECT employee_id FROM employee_payroll_records WHERE month = $1))
        ${opts.employeeId ? 'AND id = $2' : ''}
      ORDER BY id ASC
    `, opts.employeeId ? [month, opts.employeeId] : [month]);
    if (branchFilter && branchFilter !== 'All') {
      employeesRes.rows = employeesRes.rows.filter(e => matchBranch(e.branch, branchFilter));
    }
    
    // Get overrides (these also hold per-employee Total Expense rules)
    await ensureExpenseRuleColumns();
    const overridesRes = await pool.query('SELECT * FROM "employee_payroll_settings"');
    const overridesMap = {};
    overridesRes.rows.forEach(r => { overridesMap[r.employee_id] = r; });

    // Get saved payroll records for the month
    const savedRecordsRes = await pool.query(
      'SELECT * FROM employee_payroll_records WHERE month = $1',
      [month]
    );
    const savedRecordsMap = {};
    savedRecordsRes.rows.forEach(r => {
      savedRecordsMap[r.employee_id] = r;
    });

    // Calculate previous month string (YYYY-MM)
    let prevYear = year;
    let prevMonthNum = monthNum - 1;
    if (prevMonthNum === 0) {
      prevMonthNum = 12;
      prevYear = year - 1;
    }
    const prevMonthStr = `${prevYear}-${String(prevMonthNum).padStart(2, '0')}`;

    // Get previous month's saved records to calculate unpaid balance / overpaid adjustment / carry forward
    const prevRecordsRes = await pool.query(
      'SELECT employee_id, net_salary, paid_amount, status, carried_forward_to_next FROM employee_payroll_records WHERE month = $1',
      [prevMonthStr]
    );
    const prevRecordsMap = {};
    prevRecordsRes.rows.forEach(r => {
      prevRecordsMap[r.employee_id] = r;
    });

    // Calculate next month string (YYYY-MM) to check if already carried forward to next month
    let nextYear = year;
    let nextMonthNum = monthNum + 1;
    if (nextMonthNum > 12) {
      nextMonthNum = 1;
      nextYear = year + 1;
    }
    const nextMonthStr = `${nextYear}-${String(nextMonthNum).padStart(2, '0')}`;

    const nextRecordsRes = await pool.query(
      'SELECT employee_id, last_month_balance FROM employee_payroll_records WHERE month = $1',
      [nextMonthStr]
    );
    const nextRecordsMap = {};
    nextRecordsRes.rows.forEach(r => {
      nextRecordsMap[r.employee_id] = r;
    });

    // Carry Forward transactions out of this month (deletable here) and into it.
    const carryOutMap = {};
    const carryInMap = {};
    let carryTableOk = false;
    try {
      await ensureCarryForwardTable();
      const carryRes = await pool.query(
        `SELECT * FROM employee_carry_forwards
         WHERE (from_month = $1 OR to_month = $1) ${opts.employeeId ? 'AND employee_id = $2' : ''}
         ORDER BY created_at, id`,
        opts.employeeId ? [month, opts.employeeId] : [month]
      );
      carryRes.rows.forEach(c => {
        const target = c.from_month === month ? carryOutMap : carryInMap;
        (target[c.employee_id] ||= []).push(c);
      });
      carryTableOk = true;
    } catch (carryErr) {
      console.error('Notice loading carry forward transactions:', carryErr.message);
    }

    // Get recurring adjustments (only active for this month: started on or before this month, and not ended before this month)
    try {
      await ensureRecurringPrincipalColumn();
    } catch (principalErr) {
      console.error('Notice preparing loan principal column:', principalErr.message);
    }
    const recurringRes = await pool.query(
      `SELECT * FROM employee_recurring_adjustments 
       WHERE TO_CHAR(COALESCE(start_date, created_at::date), 'YYYY-MM') <= $1 
         AND (end_date IS NULL OR TO_CHAR(end_date, 'YYYY-MM') >= $1)`,
      [month]
    );
    const recurringMap = {};
    recurringRes.rows.forEach(r => {
      if (!recurringMap[r.employee_id]) recurringMap[r.employee_id] = [];
      recurringMap[r.employee_id].push(r);
    });

    // Get financial adjustments (one-time) for the month
    const financialRes = await pool.query(
      "SELECT * FROM employee_financial_adjustments WHERE TO_CHAR(COALESCE(date, created_at::date), 'YYYY-MM') = $1",
      [month]
    );
    const financialMap = {};
    financialRes.rows.forEach(r => {
      if (!financialMap[r.employee_id]) financialMap[r.employee_id] = [];
      financialMap[r.employee_id].push(r);
    });

    // Get individual payment logs / installments for the month
    let paymentsMap = {};
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS employee_payroll_payments (
          id SERIAL PRIMARY KEY,
          employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
          month VARCHAR(7) NOT NULL,
          payment_method VARCHAR(20) NOT NULL,
          amount NUMERIC(10, 2) NOT NULL,
          paid_by VARCHAR(100),
          notes TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      const paymentsRes = await pool.query(
        'SELECT * FROM employee_payroll_payments WHERE month = $1 ORDER BY created_at ASC',
        [month]
      );
      paymentsRes.rows.forEach(p => {
        if (!paymentsMap[p.employee_id]) paymentsMap[p.employee_id] = [];
        paymentsMap[p.employee_id].push({
          ...p,
          amount: parseFloat(p.amount)
        });
      });
    } catch (payErr) {
      console.error('Notice loading payments:', payErr.message);
    }

    // Get Khata credit customers mapped to employees with separate monthly balances
    const khataMap = {};
    if (!opts.skipSync) {
      // Khata entered after a salary was settled moves to the next month first, so the
      // cards below show it as previous-month Khata. The deduction itself does not depend
      // on it: khataCarryIn() counts the same Khata either way.
      try {
        await reconcileAllKhataTransfers();
      } catch (trErr) {
        console.error('Notice: automatic Khata transfer check failed:', trErr.message);
      }
    }
    try {
      const khataRes = await pool.query(
        'SELECT id, name, employee_id, balance, is_extra_pay, status FROM credit_customers WHERE employee_id IS NOT NULL'
      );
      const custIds = khataRes.rows.map(c => c.id);
      const khataTransactionDeductionByEmployee = {};
      
      let breakdownMap = {};
      if (custIds.length > 0) {
        const breakdownRes = await pool.query(
          `SELECT 
             credit_customer_id,
             COALESCE(SUM(CASE 
               WHEN COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) = $1 THEN
                 CASE 
                   WHEN type IN ('CHARGE', 'CREDIT_ORDER', 'PAYMENT_CANCELLED') THEN amount
                   WHEN type IN ('PAYMENT', 'ORDER_CANCELLED')
                     AND COALESCE(classification, '') != 'Salary Deduction'
                     AND COALESCE(payment_method, '') != 'Salary Deduction' THEN -amount
                   ELSE 0
                 END
               ELSE 0
             END), 0) AS this_month_khata,
             -- Breakdown of this_month_khata (same month + type rules, so the
             -- three parts always add up to it): order-generated entries,
             -- manual charges / extra pay, and manual cash paid back.
             COALESCE(SUM(CASE
               WHEN COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) = $1 THEN
                 CASE
                   WHEN type IN ('CREDIT_ORDER', 'PAYMENT_CANCELLED') THEN amount
                   WHEN (type = 'ORDER_CANCELLED' OR (type = 'PAYMENT' AND order_id IS NOT NULL))
                     AND COALESCE(classification, '') != 'Salary Deduction'
                     AND COALESCE(payment_method, '') != 'Salary Deduction' THEN -amount
                   ELSE 0
                 END
               ELSE 0
             END), 0) AS this_month_khata_orders,
             COALESCE(SUM(CASE
               WHEN COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) = $1
                 AND type = 'CHARGE'
                 AND NOT (COALESCE(classification, '') = ANY($3::text[])) THEN amount
               ELSE 0
             END), 0) AS this_month_khata_manual,
             COALESCE(SUM(CASE
               WHEN COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) = $1
                 AND type = 'PAYMENT' AND order_id IS NULL
                 AND NOT (COALESCE(classification, '') = ANY($3::text[]))
                 AND COALESCE(classification, '') != 'Salary Deduction'
                 AND COALESCE(payment_method, '') != 'Salary Deduction' THEN amount
               ELSE 0
             END), 0) AS this_month_khata_paid_back,
             -- Automatic post-payment transfers (signed, positive = owed by the employee):
             -- Khata received from the previous month, and Khata of this month moved on.
             COALESCE(SUM(CASE
               WHEN COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) = $1
                 AND classification = 'Khata Transfer In' THEN
                 CASE WHEN type = 'CHARGE' THEN amount WHEN type = 'PAYMENT' THEN -amount ELSE 0 END
               ELSE 0
             END), 0) AS this_month_khata_transfer_in,
             COALESCE(SUM(CASE
               WHEN COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) = $1
                 AND classification = 'Khata Transfer Out' THEN
                 CASE WHEN type = 'CHARGE' THEN amount WHEN type = 'PAYMENT' THEN -amount ELSE 0 END
               ELSE 0
             END), 0) AS this_month_khata_transfer_out,
             COALESCE(SUM(CASE
               WHEN COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) < $1 THEN
                 CASE 
                   WHEN type IN ('CHARGE', 'CREDIT_ORDER', 'PAYMENT_CANCELLED') THEN amount
                   WHEN type IN ('PAYMENT', 'ORDER_CANCELLED') THEN -amount
                   ELSE 0
                 END
               ELSE 0
             END), 0) AS prev_month_remaining_khata,
             SUM(CASE
               WHEN COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) = $1
                 AND type = 'PAYMENT'
                 AND (classification = 'Salary Deduction' OR payment_method = 'Salary Deduction')
               THEN ABS(amount)
             END) AS khata_transaction_deduction,
             COALESCE(
               JSON_AGG(JSON_BUILD_OBJECT(
                 'created_at', created_at,
                 'billing_month', billing_month,
                 'type', type,
                 'amount', amount,
                 'payment_method', payment_method,
                 'classification', classification
               ) ORDER BY created_at) FILTER (
                 WHERE COALESCE(billing_month, TO_CHAR(created_at, 'YYYY-MM')) = $1
               ),
               '[]'::json
             ) AS khata_transactions
           FROM credit_transactions
           WHERE credit_customer_id = ANY($2::int[])
           GROUP BY credit_customer_id`,
          [month, custIds, KHATA_TRANSFER_CLASSIFICATIONS]
        );
        breakdownRes.rows.forEach(b => {
          breakdownMap[b.credit_customer_id] = {
            this_month_khata: parseFloat(b.this_month_khata || 0),
            this_month_khata_orders: parseFloat(b.this_month_khata_orders || 0),
            this_month_khata_manual: parseFloat(b.this_month_khata_manual || 0),
            this_month_khata_paid_back: parseFloat(b.this_month_khata_paid_back || 0),
            this_month_khata_transfer_in: parseFloat(b.this_month_khata_transfer_in || 0),
            this_month_khata_transfer_out: parseFloat(b.this_month_khata_transfer_out || 0),
            prev_month_remaining_khata: parseFloat(b.prev_month_remaining_khata || 0),
            khata_transaction_deduction: b.khata_transaction_deduction === null
              ? null
              : parseFloat(b.khata_transaction_deduction),
            khata_transactions: Array.isArray(b.khata_transactions) ? b.khata_transactions : []
          };
        });
      }

      const khataTransactionsByEmployee = {};
      khataRes.rows.forEach(c => {
        const transactionDeduction = breakdownMap[c.id]?.khata_transaction_deduction;
        if (transactionDeduction !== null && transactionDeduction !== undefined) {
          khataTransactionDeductionByEmployee[c.employee_id] =
            (khataTransactionDeductionByEmployee[c.employee_id] || 0) + transactionDeduction;
        }
        const transactions = breakdownMap[c.id]?.khata_transactions || [];
        if (!khataTransactionsByEmployee[c.employee_id]) {
          khataTransactionsByEmployee[c.employee_id] = [];
        }
        khataTransactionsByEmployee[c.employee_id].push(...transactions);
      });

      // Earlier Khata still owed (incl. Khata entered late into an already settled month)
      const carryInputs = await loadKhataCarryInputs(
        pool,
        khataRes.rows.map(c => ({ customer_id: c.id, employee_id: c.employee_id })),
        month
      );

      khataRes.rows.forEach(c => {
        const b = breakdownMap[c.id] || { this_month_khata: 0, prev_month_remaining_khata: 0 };
        khataMap[c.employee_id] = {
          carry_in_khata: khataCarryIn({ month, ...(carryInputs[c.employee_id] || {}), isLocked: isSalaryMonthLocked }),
          customer_id: c.id,
          name: c.name,
          balance: parseFloat(c.balance || 0),
          this_month_khata: b.this_month_khata,
          this_month_khata_orders: b.this_month_khata_orders || 0,
          this_month_khata_manual: b.this_month_khata_manual || 0,
          this_month_khata_paid_back: b.this_month_khata_paid_back || 0,
          this_month_khata_transfer_in: b.this_month_khata_transfer_in || 0,
          this_month_khata_transfer_out: b.this_month_khata_transfer_out || 0,
          prev_month_remaining_khata: b.prev_month_remaining_khata,
          khata_transaction_deduction: khataTransactionDeductionByEmployee[c.employee_id] ?? null,
          khata_transactions: khataTransactionsByEmployee[c.employee_id] || [],
          is_extra_pay: !!c.is_extra_pay,
          status: c.status
        };
      });
    } catch (kErr) {
      console.error('Notice loading Khata customer mappings:', kErr.message);
    }

    // Get attendance/leave logs for the selected month
    const logsRes = await pool.query(
      `SELECT ea.id, ea.employee_id, ea.check_in, ea.check_out, ea.status, ea.is_paid, ea.shift_hours, ea.total_break_duration_seconds, ea.break_logs, TO_CHAR(ea.date, 'YYYY-MM-DD') as date
       FROM employee_attendance ea
       WHERE TO_CHAR(ea.date, 'YYYY-MM') = $1
       ORDER BY ea.date ASC, ea.check_in ASC`,
      [month]
    );

    // Group logs by employee and by date, pre-computing hours_worked identically to the attendance route
    const logsMap = {};
    logsRes.rows.forEach(row => {
      if (!logsMap[row.employee_id]) logsMap[row.employee_id] = {};
      if (!logsMap[row.employee_id][row.date]) logsMap[row.employee_id][row.date] = [];
      
      // Pre-compute hours_worked exactly like the attendance /reports endpoint
      let hours_worked = 0;
      if (row.status !== 'Holiday' && row.status !== 'Leave') {
        const checkInTime = row.check_in ? new Date(row.check_in).getTime() : null;
        const checkOutTime = row.check_out ? new Date(row.check_out).getTime() : null;
        
        const rowBreakLogs = Array.isArray(row.break_logs) 
          ? row.break_logs 
          : (typeof row.break_logs === 'string' ? JSON.parse(row.break_logs || '[]') : []);
        
        let breakSecs = parseInt(row.total_break_duration_seconds) || 0;
        if (rowBreakLogs.length > 0 && checkOutTime) {
          const clamped = clampBreakLogsToDutyWindow(rowBreakLogs, row.check_in, row.check_out);
          breakSecs = clamped.totalBreakSecs;
        } else if (checkOutTime && checkInTime) {
          const maxPossibleBreak = Math.max(0, Math.floor((checkOutTime - checkInTime) / 1000));
          breakSecs = Math.min(breakSecs, maxPossibleBreak);
        }
        
        if (checkInTime && checkOutTime) {
          const netMs = checkOutTime - checkInTime - (breakSecs * 1000);
          hours_worked = Math.max(0, netMs / (1000 * 60 * 60));
        } else if (checkInTime && !checkOutTime) {
          // Active session (no checkout yet) — use current time, same as attendance route
          const netMs = Date.now() - checkInTime - (breakSecs * 1000);
          hours_worked = Math.max(0, netMs / (1000 * 60 * 60));
        }
      }
      row.hours_worked = hours_worked;
      
      logsMap[row.employee_id][row.date].push(row);
    });

    const payrollReport = employeesRes.rows.map(emp => {
      const override = overridesMap[emp.id] || {};
      const baseSalary = override.base_salary !== undefined && override.base_salary !== null ? parseFloat(override.base_salary) : parseFloat(emp.salary || 0.0);
      const overtimeRate = override.overtime_rate !== undefined && override.overtime_rate !== null ? parseFloat(override.overtime_rate) : globalOvertimeRate;
      const allowedLeaves = override.allowed_leaves !== undefined && override.allowed_leaves !== null ? parseInt(override.allowed_leaves) : globalAllowedLeaves;

      // Calculate recurring and one-time adjustments dynamically
      let recurringAdjustmentsTotal = 0;
      let financialAdjustmentsTotal = 0;
      let calcAdvanceDeduction = 0;
      let calcBonus = 0;
      let calcLastMonthAdj = 0;
      let calcInternet = 0;
      let calcKafalat = 0;

      const calcDynamicAdjustments = {};

      const processAdjustment = (adj, isRecurring) => {
        let adjValue = 0;
        if (adj.amount_type === 'Percentage') {
          adjValue = baseSalary * (parseFloat(adj.amount) / 100);
        } else {
          adjValue = parseFloat(adj.amount);
        }

        if (isRecurring && adj.remaining_amount !== null && adj.remaining_amount !== undefined) {
           const remaining = parseFloat(adj.remaining_amount);
           if (adj.action_type === 'Deduct' && adjValue > remaining) {
             adjValue = remaining;
           }
        }

        const signedValue = (adj.action_type === 'Give' || adj.action_type === 'Add') ? adjValue : -adjValue;
        const label = (adj.custom_label || adj.type || '').toLowerCase();
        const originalLabel = adj.custom_label || adj.type || '';

        if (label.includes('advance') || label.includes('loan') || label === 'this m. adv' || label === 'adv') {
          calcAdvanceDeduction += (adj.action_type === 'Deduct') ? adjValue : -adjValue;
        } else if (label.includes('bonus')) {
          calcBonus += signedValue;
        } else if (label.includes('last month') || label === 'last month adjustment' || label === 'last month bal') {
          calcLastMonthAdj += signedValue;
        } else if (label.includes('internet') || label === 'net' || label.includes('wifi')) {
          calcInternet += (adj.action_type === 'Deduct') ? adjValue : -adjValue;
        } else if (label.includes('kafalat')) {
          calcKafalat += (adj.action_type === 'Deduct') ? adjValue : -adjValue;
        } else {
          // Check if it matches a dynamic column type
          const isDynamic = adjTypes.find(a => a.label.toLowerCase() === label);
          if (isDynamic) {
             if (!calcDynamicAdjustments[isDynamic.label]) calcDynamicAdjustments[isDynamic.label] = 0;
             // The dynamic column values in the UI are absolute. Let's make it so if it's 'Deduct' column, Deduct adds to the absolute value.
             const isDeductColumn = isDynamic.action === 'Deduct';
             if (isDeductColumn) {
                calcDynamicAdjustments[isDynamic.label] += (adj.action_type === 'Deduct') ? adjValue : -adjValue;
             } else {
                calcDynamicAdjustments[isDynamic.label] += ((adj.action_type === 'Give' || adj.action_type === 'Add') ? adjValue : -adjValue);
             }
          } else {
            if (isRecurring) recurringAdjustmentsTotal += signedValue;
            else financialAdjustmentsTotal += signedValue;
          }
        }
      };

      const recurringList = recurringMap[emp.id] || [];
      recurringList.forEach(adj => processAdjustment(adj, true));

      const financialList = financialMap[emp.id] || [];
      financialList.forEach(adj => processAdjustment(adj, false));

      // Get saved details if they exist
      const savedRecord = savedRecordsMap[emp.id];
      const isSavedPaid = savedRecord && savedRecord.status === 'Paid';
      
      let manualAdjustments = financialAdjustmentsTotal;
      let finalRecurringAdjustments = recurringAdjustmentsTotal;
      let paymentStatus = savedRecord?.status || 'Pending';
      let savedPaidAmount = null;
      let notes = savedRecord?.notes || '';

      if (isSavedPaid) {
        if (savedRecord.other_adjustments !== undefined && savedRecord.other_adjustments !== null) {
          manualAdjustments = parseFloat(savedRecord.other_adjustments);
        }
        if (savedRecord.recurring_adjustments !== undefined && savedRecord.recurring_adjustments !== null) {
          finalRecurringAdjustments = parseFloat(savedRecord.recurring_adjustments);
        }
        savedPaidAmount = savedRecord.paid_amount !== undefined && savedRecord.paid_amount !== null ? parseFloat(savedRecord.paid_amount) : null;
      }

      const otherAdjustments = manualAdjustments + finalRecurringAdjustments;

      let presents = 0;
      let absents = 0;
      let holidays = 0;
      let leavesCount = 0;
      let paidLeaves = 0;
      let unpaidLeaves = 0;
      let paidLeaveHours = 0;
      
      const standardShiftHours = parseFloat(emp.shift_hours || 12.0);
      // Scheduled hours for the full month (e.g. 31 days * 12h = 372h)
      const expectedMonthlyHours = standardShiftHours * totalDaysInMonth;
      const expectedMonthlyMinutes = expectedMonthlyHours * 60;
      const perMinuteRate = expectedMonthlyMinutes > 0 ? (baseSalary / expectedMonthlyMinutes) : 0;
      const perHourRate = expectedMonthlyHours > 0 ? (baseSalary / expectedMonthlyHours) : 0;

      const empLogs = logsMap[emp.id] || {};
      const todayStr = new Date().toISOString().split('T')[0];

      let expectedDutyHours = 0;
      let workedDutyHours = 0;
      let onlyOvertimeDays = 0;
      let onlyOvertimeHours = 0;
      let otherOvertimeHours = 0;
      let lateDays = 0;

      const dailyBreakdown = [];
      let calOvertimeMins = 0;
      let calShortageMins = 0;

      // Loop through each day of the month to run calculations identical to AttendanceReports
      for (let day = 1; day <= totalDaysInMonth; day++) {
        const dayStr = `${month}-${String(day).padStart(2, '0')}`;
        const daySessions = empLogs[dayStr] || [];
        const dateObj = new Date(`${dayStr}T12:00:00+03:00`);
        const dayFormatted = dateObj.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

        // Check if date is in the future
        if (dayStr > todayStr) {
          dailyBreakdown.push({
            date: dayStr,
            formattedDate: dayFormatted,
            day,
            status: 'Future',
            hours_worked: 0,
            shift_hours: standardShiftHours,
            ot_minutes: 0,
            short_minutes: 0,
            isFuture: true,
            sessions: []
          });
          continue;
        }

        let dayStatus = 'Present';
        let dayHours = 0;
        let dayOtMinutes = 0;
        let dayShortMinutes = 0;
        let currentDayShiftHours = standardShiftHours;

        if (daySessions.length > 0) {
          if (daySessions.some(s => s.status === 'Late' || s.is_late)) {
            lateDays++;
            dayStatus = 'Late';
          }

          const mainSession = daySessions[0];
          currentDayShiftHours = parseFloat(mainSession.shift_hours || emp.shift_hours || 12.0);

          if (mainSession.status === 'Holiday') {
            holidays++;
            dayStatus = 'Holiday';
          } else if (mainSession.status === 'Leave') {
            leavesCount++;
            dayStatus = 'Leave';
            if (mainSession.is_paid) {
              paidLeaves++;
              paidLeaveHours += standardShiftHours;
            } else {
              unpaidLeaves++;
            }
          } else {
            // Sum all hours worked on this day using pre-computed hours_worked
            daySessions.forEach(s => {
              dayHours += s.hours_worked || 0;
            });
            dayHours = Math.min(24, dayHours); // Cap to 24 hours max per day

            if (dayHours >= 6.0) {
              presents++;
              expectedDutyHours += currentDayShiftHours;
              workedDutyHours += Math.min(currentDayShiftHours, dayHours);
              otherOvertimeHours += Math.max(0, dayHours - currentDayShiftHours);

              const diffMins = Math.round((dayHours - currentDayShiftHours) * 60);
              if (diffMins > 0) {
                dayOtMinutes = diffMins;
                calOvertimeMins += diffMins;
              } else if (diffMins < 0) {
                dayShortMinutes = Math.abs(diffMins);
                calShortageMins += Math.abs(diffMins);
              }
            } else if (dayHours > 0) {
              // Under 6h is an "Only Overtime" day (same rule as Attendance Reports): no duty is
              // expected, so there is no shortage, and every minute worked is overtime.
              onlyOvertimeDays++;
              onlyOvertimeHours += dayHours;
              dayStatus = 'Only Overtime';
              dayOtMinutes = Math.round(dayHours * 60);
              calOvertimeMins += dayOtMinutes;
            } else {
              // A session with no hours worked: the whole shift is short, as before.
              dayShortMinutes = Math.round(currentDayShiftHours * 60);
              calShortageMins += dayShortMinutes;
            }
          }
        } else {
          // No record means absent for past days
          absents++;
          dayStatus = 'Absent';
          dayShortMinutes = Math.round(standardShiftHours * 60);
          calShortageMins += dayShortMinutes;
        }

        dailyBreakdown.push({
          date: dayStr,
          formattedDate: dayFormatted,
          day,
          status: dayStatus,
          hours_worked: parseFloat(dayHours.toFixed(2)),
          shift_hours: currentDayShiftHours,
          ot_minutes: dayOtMinutes,
          short_minutes: dayShortMinutes,
          isFuture: false,
          sessions: daySessions
        });
      }

      // If paid leaves exceed allowed leaves, convert excess to unpaid leaves
      if (paidLeaves > allowedLeaves) {
        const excess = paidLeaves - allowedLeaves;
        paidLeaves = allowedLeaves;
        unpaidLeaves += excess;
        paidLeaveHours = paidLeaves * standardShiftHours;
      }

      // Calculate attendance sheet metrics
      expectedDutyHours = Math.round(expectedDutyHours * 100) / 100;
      workedDutyHours = Math.round(workedDutyHours * 100) / 100;
      const shortDutyHours = Math.max(0, Math.round((expectedDutyHours - workedDutyHours) * 100) / 100);
      const rawOvertimeHours = Math.round((onlyOvertimeHours + otherOvertimeHours) * 100) / 100;
      const netOvertimeHours = Math.round((rawOvertimeHours - shortDutyHours) * 100) / 100; // Total OT (±)
      
      // attendanceTotalHours is Total (Duty ± OT) from Attendance Sheet = workedDutyHours + rawOvertimeHours
      const attendanceTotalHours = Math.max(0, Math.round((workedDutyHours + rawOvertimeHours) * 100) / 100);

      // Total actual working hours credited for salary including paid leaves & holidays
      const totalActualHours = Math.max(0, Math.round((attendanceTotalHours + paidLeaveHours + (holidays * standardShiftHours)) * 100) / 100);
      const totalActualMinutes = Math.round(totalActualHours * 60);

      // Salary calculations:
      // totalActualMinutes is (workedDutyHours + rawOvertimeHours + paidLeaveHours + holidays) * 60.
      // Net Overtime is reflected in the Overtime column and earnedSalary.
      let earnedSalary = Math.round(totalActualMinutes * perMinuteRate * 100) / 100;
      let deductions = Math.max(0, Math.round((baseSalary - earnedSalary) * 100) / 100);
      const netOvertimeMinutes = Math.round(netOvertimeHours * 60);
      let overtimePay = Math.round(netOvertimeMinutes * perMinuteRate * 100) / 100;
      let overtimeHours = netOvertimeHours;
      
      const advanceBalance = emp.advance_balance ? parseFloat(emp.advance_balance) : 0;
      
      let advanceDeduction = calcAdvanceDeduction;
      let bonus = calcBonus;
      let lastMonthAdj = calcLastMonthAdj;
      let internet = calcInternet;
      let kafalat = calcKafalat;
      let dynamicAdjustmentsObj = { ...calcDynamicAdjustments };

      // Only preserve frozen adjustments if record was already Paid and locked
      if (isSavedPaid) {
        if (savedRecord.advance_deduction !== undefined) advanceDeduction = parseFloat(savedRecord.advance_deduction);
        if (savedRecord.bonus !== undefined) bonus = parseFloat(savedRecord.bonus);
        if (savedRecord.last_month_adjustment !== undefined) lastMonthAdj = parseFloat(savedRecord.last_month_adjustment);
        if (savedRecord.internet !== undefined) internet = parseFloat(savedRecord.internet);
        if (savedRecord.kafalat !== undefined) kafalat = parseFloat(savedRecord.kafalat);
        dynamicAdjustmentsObj = { ...(savedRecord.dynamic_adjustments || {}), ...calcDynamicAdjustments };
      }
      
      let dynamicAdjustmentsTotal = 0;
      adjTypes.forEach(adj => {
        const val = parseFloat(dynamicAdjustmentsObj[adj.label] || 0);
        if (adj.action === 'Add' || adj.action === 'Both') {
          dynamicAdjustmentsTotal += val;
        } else if (adj.action === 'Deduct') {
          dynamicAdjustmentsTotal -= val;
        }
      });

      // Last month balance calculation (unpaid balance or overpaid carryover / carry forward)
      let lastMonthBalance = 0;
      const prevRecord = prevRecordsMap[emp.id];
      const prevCarried = (prevRecord && prevRecord.carried_forward_to_next !== undefined && prevRecord.carried_forward_to_next !== null && parseFloat(prevRecord.carried_forward_to_next) !== 0)
        ? parseFloat(prevRecord.carried_forward_to_next)
        : null;

      if (savedRecord && savedRecord.last_month_balance !== undefined && savedRecord.last_month_balance !== null && parseFloat(savedRecord.last_month_balance) !== 0) {
        lastMonthBalance = parseFloat(savedRecord.last_month_balance || 0);
      } else if (prevCarried !== null) {
        // Prioritize the exact carry-forward amount from the previous month
        lastMonthBalance = prevCarried;
      } else {
        if (prevRecord) {
          const prevNet = parseFloat(prevRecord.net_salary || 0);
          const prevPaid = parseFloat(prevRecord.paid_amount || 0);
          lastMonthBalance = Math.round((prevNet - prevPaid) * 100) / 100;
        } else if (savedRecord && savedRecord.last_month_balance !== undefined && savedRecord.last_month_balance !== null) {
          lastMonthBalance = parseFloat(savedRecord.last_month_balance || 0);
        }
      }

      // Total adjustments (Expenses / Deductions & Additions)
      const totalAdjustments = Math.round((lastMonthBalance + bonus + lastMonthAdj - internet - kafalat - advanceDeduction + otherAdjustments + dynamicAdjustmentsTotal) * 100) / 100;

      // Khata Balance & Deduction Integration
      const khataInfo = khataMap[emp.id] || null;
      const isKhataRegistered = !!khataInfo;
      // Month-specific Khata deduction:
      // Signed: a negative Khata (employee paid more than they took) is owed to the
      // employee, so it becomes a negative deduction, i.e. it is added to the salary.
      const thisMKhata = parseFloat(khataInfo?.this_month_khata || 0);
      // Earlier Khata still owed: all open earlier Khata when there is no previous-month
      // record (as before), plus Khata entered after an earlier salary was already settled
      // (previously skipped). Same rule as the settlement at payment (utils/khataCarryIn.js).
      const priorUnsettledKhata = parseFloat(khataInfo?.carry_in_khata || 0);
      const khataBalance = Math.round((thisMKhata + priorUnsettledKhata) * 100) / 100;
      let khataDeduction = 0;

      if (isKhataRegistered) {
        if (isSavedPaid && savedRecord.khata_deduction !== undefined && savedRecord.khata_deduction !== null) {
          // Paid: the amount actually deducted and settled stays frozen
          khataDeduction = parseFloat(savedRecord.khata_deduction);
        } else if (khataBalance !== 0) {
          // Not paid yet: always the live Khata (a saved copy goes stale when new orders arrive)
          // Full Khata balance is deducted, allowing Net Salary to be negative when Khata exceeds salary.
          // A negative balance (extra paid by the employee) is added to the salary instead.
          khataDeduction = Math.round(khataBalance * 100) / 100;
        }
      }

      // Net salary = Payable salary (earnedSalary) + totalAdjustments - khataDeduction
      const dynamicNetSalary = Math.round((earnedSalary + totalAdjustments - khataDeduction) * 100) / 100;

      // Auto-sync database employee_payroll_records for pending records so it never holds stale data
      if (savedRecord && !isSavedPaid && !opts.skipSync && !isSalaryMonthLocked(month)) {
        pool.query(
          `UPDATE employee_payroll_records SET 
            advance_deduction = $1, bonus = $2, last_month_adjustment = $3, 
            internet = $4, kafalat = $5, other_adjustments = $6, recurring_adjustments = $7,
            dynamic_adjustments = $8, total_adjustments = $9, net_salary = $10,
            payable_salary = $11, deductions = $12, khata_deduction = $13
           WHERE employee_id = $14 AND month = $15 AND status != 'Paid'`,
          [
            advanceDeduction, bonus, lastMonthAdj,
            internet, kafalat, manualAdjustments, finalRecurringAdjustments,
            JSON.stringify(dynamicAdjustmentsObj), totalAdjustments, dynamicNetSalary,
            parseFloat(earnedSalary.toFixed(2)), parseFloat(deductions.toFixed(2)), khataDeduction,
            emp.id, month
          ]
        ).catch(err => console.error('Error auto-syncing pending payroll record:', err));
      }

      // Cash and Bank paid defaults - Only set from actual recorded payments or previously saved records
      const empPayments = paymentsMap[emp.id] || [];
      let cashPaid = 0;
      let bankPaid = 0;

      if (empPayments.length > 0) {
        const recordedCash = empPayments
          .filter(p => (p.payment_method || '').toLowerCase() === 'cash')
          .reduce((sum, p) => sum + p.amount, 0);
        const recordedBank = empPayments
          .filter(p => (p.payment_method || '').toLowerCase() === 'bank')
          .reduce((sum, p) => sum + p.amount, 0);
        cashPaid = Math.round(recordedCash * 100) / 100;
        bankPaid = Math.round(recordedBank * 100) / 100;
      } else if (savedRecord && savedRecord.status === 'Paid') {
        if (savedRecord.cash_paid !== undefined && savedRecord.cash_paid !== null) {
          cashPaid = parseFloat(savedRecord.cash_paid);
        } else if (savedRecord.paid_amount !== undefined && savedRecord.paid_amount !== null) {
          cashPaid = parseFloat(savedRecord.paid_amount);
        }
        if (savedRecord.bank_paid !== undefined && savedRecord.bank_paid !== null) {
          bankPaid = parseFloat(savedRecord.bank_paid);
        }
      }
      const paidAmount = Math.round((cashPaid + bankPaid) * 100) / 100;

      const expenseRules = resolveExpenseRules(overridesMap[emp.id], globalExpenseRules);
      const totalExpense = computeTotalExpense({
        month,
        baseSalary,
        payments: empPayments,
        fallbackCashPaid: cashPaid,
        fallbackBankPaid: bankPaid,
        kafalat,
        internet,
        khataDeduction,
        dynamicAdjustments: dynamicAdjustmentsObj,
        adjustmentTypes: adjTypes,
        recurringAdjustments: recurringList,
        financialAdjustments: financialList,
        rules: expenseRules.rules
      });

      const activeCarryOut = (carryOutMap[emp.id] || []).filter(c => c.status === 'Completed');
      const carriedOut = carryTableOk
        ? round2(activeCarryOut.reduce((s, c) => s + num(c.amount), 0))
        : round2(savedRecordsMap[emp.id]?.carried_forward_to_next);

      // Status determination: unpaid salaries must remain Pending, not Paid
      paymentStatus = 'Pending';
      if (savedRecord?.status === 'Paid' && (paidAmount > 0 || isSavedPaid)) {
        paymentStatus = 'Paid';
      } else if (empPayments.length > 0) {
        if (dynamicNetSalary > 0 && paidAmount >= dynamicNetSalary) {
          paymentStatus = 'Paid';
        } else if (paidAmount > 0) {
          paymentStatus = 'Partial';
        }
      }

      return {
        id: emp.id,
        employee_id: emp.employee_id || `EMP-${String(emp.id).padStart(4, '0')}`,
        month: month,
        branch: emp.branch || 'Main',
        name: emp.name,
        role: emp.role,
        position: emp.position || '',
        shift: emp.shift || 'R1',
        shift_hours: standardShiftHours,
        expected_hours: parseFloat(expectedMonthlyHours.toFixed(2)),
        expected_minutes: Math.round(expectedMonthlyMinutes),
        actual_hours: parseFloat(attendanceTotalHours.toFixed(2)),
        actual_minutes: Math.round(attendanceTotalHours * 60),
        per_minute_rate: perMinuteRate,
        per_hour_rate: perHourRate,
        attendance_total_hours: parseFloat(attendanceTotalHours.toFixed(2)),
        req_duty_hours: parseFloat(expectedDutyHours.toFixed(2)),
        worked_duty_hours: parseFloat(workedDutyHours.toFixed(2)),
        short_duty_hours: parseFloat(shortDutyHours.toFixed(2)),
        only_overtime_hours: parseFloat(onlyOvertimeHours.toFixed(2)),
        other_overtime_hours: parseFloat(otherOvertimeHours.toFixed(2)),
        net_overtime_hours: parseFloat(netOvertimeHours.toFixed(2)),
        base_salary: baseSalary,
        payable_salary: parseFloat(earnedSalary.toFixed(2)),
        overtime_rate: overtimeRate,
        allowed_leaves: allowedLeaves,
        presents,
        absents,
        only_overtime_days: onlyOvertimeDays,
        holidays,
        leaves: leavesCount,
        late_days: lateDays,
        paid_leaves: paidLeaves,
        unpaid_leaves: unpaidLeaves,
        overtime_hours: parseFloat(overtimeHours.toFixed(2)),
        overtime_pay: parseFloat(overtimePay.toFixed(2)),
        deductions: parseFloat(deductions.toFixed(2)),
        other_adjustments: manualAdjustments,
        recurring_adjustments: finalRecurringAdjustments,
        last_month_balance: parseFloat(lastMonthBalance.toFixed(2)),
        bonus,
        last_month_adjustment: lastMonthAdj,
        internet,
        kafalat,
        total_adjustments: parseFloat(totalAdjustments.toFixed(2)),
        is_khata_registered: isKhataRegistered,
        khata_customer_id: khataInfo?.customer_id || null,
        khata_account_name: khataInfo?.name || null,
        khata_balance: khataBalance,
        khata_account_balance: khataInfo ? khataInfo.balance : 0,
        this_month_khata: khataInfo ? khataInfo.this_month_khata : 0,
        this_month_khata_orders: khataInfo ? khataInfo.this_month_khata_orders : 0,
        this_month_khata_manual: khataInfo ? khataInfo.this_month_khata_manual : 0,
        this_month_khata_paid_back: khataInfo ? khataInfo.this_month_khata_paid_back : 0,
        this_month_khata_transfer_in: khataInfo ? khataInfo.this_month_khata_transfer_in : 0,
        this_month_khata_transfer_out: khataInfo ? khataInfo.this_month_khata_transfer_out : 0,
        prev_month_remaining_khata: khataInfo ? khataInfo.prev_month_remaining_khata : 0,
        khata_transaction_deduction: khataInfo ? khataInfo.khata_transaction_deduction : null,
        khata_transactions: khataInfo ? khataInfo.khata_transactions : [],
        khata_deduction: khataDeduction,
        // Khata actually settled on the Khata ledger for this month's salary (the
        // 'Salary Deduction' entry written when the salary is paid); null until then.
        khata_settlement: (() => {
          const settlements = (khataInfo?.khata_transactions || [])
            .filter(t => t.type === 'PAYMENT' && (t.classification === 'Salary Deduction' || t.payment_method === 'Salary Deduction'));
          if (settlements.length === 0) return null;
          const times = settlements.map(t => t.created_at).filter(Boolean).sort();
          return {
            // signed: positive = Khata deducted from salary, negative = Khata credit added to salary
            amount: round2(settlements.reduce((sum, t) => sum + num(t.amount), 0)),
            settled_at: times.length ? times[times.length - 1] : null
          };
        })(),
        attendance_days: empLogs,
        advance_balance: advanceBalance,
        advance_deduction: advanceDeduction,
        calc_advance_deduction: calcAdvanceDeduction,
        calc_bonus: calcBonus,
        calc_last_month_adjustment: calcLastMonthAdj,
        calc_internet: calcInternet,
        calc_kafalat: calcKafalat,
        dynamic_adjustments: dynamicAdjustmentsObj,
        net_salary: parseFloat(dynamicNetSalary.toFixed(2)),
        cash_paid: parseFloat(cashPaid.toFixed(2)),
        bank_paid: parseFloat(bankPaid.toFixed(2)),
        paid_amount: parseFloat(paidAmount.toFixed(2)),
        total_expense: totalExpense.total,
        expense_breakdown: totalExpense,
        expense_rules: expenseRules,
        // Amount moved to next month by an active Carry Forward. It leaves this
        // month, so Remaining = net_salary - paid_amount - carried_out (0 after a carry).
        carried_forward_to_next: carriedOut,
        carried_out: carriedOut,
        remaining_amount: round2(dynamicNetSalary - paidAmount - carriedOut),
        carry_forwards: [
          ...(carryOutMap[emp.id] || []).map(c => formatCarryForward(c, 'out')),
          ...(carryInMap[emp.id] || []).map(c => formatCarryForward(c, 'in'))
        ],
        status: paymentStatus,
        notes: notes,
        payments: empPayments,
        branch: emp.branch || '',
        department: emp.department || '',
        daily_breakdown: dailyBreakdown,
        calendar_summary: {
          total_overtime_minutes: calOvertimeMins,
          total_shortage_minutes: calShortageMins,
          net_minutes: calOvertimeMins - calShortageMins,
          absent_days: absents,
          target_hours: standardShiftHours
        }
      };
    });

  return payrollReport;
}

// Helper: Fetch Salary Pay Operator permissions & independent allowed months (view & pay)
async function getSalaryPayOperatorPermissions(userId) {
  try {
    const res = await pool.query(
      'SELECT permission_type, allowed_months, allowed_view_months, allowed_pay_months FROM salary_payable_permissions WHERE user_id = $1',
      [userId]
    );
    if (res.rows.length === 0) {
      return { 
        permission_type: 'pay_now', 
        allowed_months: [], 
        allowed_view_months: [], 
        allowed_pay_months: [] 
      };
    }

    const parseM = (val) => {
      if (!val) return [];
      if (Array.isArray(val)) return val;
      if (typeof val === 'string') {
        try { return JSON.parse(val); } catch (e) { return []; }
      }
      return [];
    };

    const legacyMonths = parseM(res.rows[0].allowed_months);
    let viewMonths = parseM(res.rows[0].allowed_view_months);
    let payMonths = parseM(res.rows[0].allowed_pay_months);

    if (viewMonths.length === 0 && legacyMonths.length > 0) viewMonths = legacyMonths;
    if (payMonths.length === 0 && res.rows[0].permission_type === 'pay_now' && legacyMonths.length > 0) payMonths = legacyMonths;

    return {
      permission_type: res.rows[0].permission_type || 'pay_now',
      allowed_months: viewMonths,
      allowed_view_months: viewMonths,
      allowed_pay_months: payMonths
    };
  } catch (err) {
    console.error('Error fetching salary payable permissions:', err);
    return { 
      permission_type: 'pay_now', 
      allowed_months: [], 
      allowed_view_months: [], 
      allowed_pay_months: [] 
    };
  }
}

// GET /api/payroll/my-permissions - Retrieve current user's salary payable permissions & allowed months
router.get('/my-permissions', authenticateToken, async (req, res) => {
  try {
    const isSalaryPayOp = isSalaryPayOperatorRole(req.user?.role);
    if (!isSalaryPayOp) {
      return res.json({
        is_salary_pay_operator: false,
        permission_type: 'pay_now',
        allowed_months: [],
        allowed_view_months: [],
        allowed_pay_months: []
      });
    }

    const perms = await getSalaryPayOperatorPermissions(req.user.id);
    return res.json({
      is_salary_pay_operator: true,
      permission_type: perms.permission_type,
      allowed_months: perms.allowed_view_months,
      allowed_view_months: perms.allowed_view_months,
      allowed_pay_months: perms.allowed_pay_months
    });
  } catch (err) {
    console.error('Error in /my-permissions:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET Calculate Monthly Payroll
router.get('/calculate', authenticateToken, async (req, res) => {
  const { month } = req.query; // format 'YYYY-MM'
  if (!month) {
    return res.status(400).json({ error: 'Month (YYYY-MM) is required' });
  }

  const isSalaryPayOp = isSalaryPayOperatorRole(req.user?.role);
  if (isSalaryPayOp) {
    const perms = await getSalaryPayOperatorPermissions(req.user.id);
    const viewMonths = perms.allowed_view_months || [];
    if (viewMonths.length > 0 && !viewMonths.includes(month)) {
      return res.status(403).json({ error: `Permission denied: You are not authorized to view payroll for month ${month}.` });
    }
  }

  try {
    const payrollReport = await computeMonthlyPayrollReport(month);
    res.json(payrollReport);
  } catch (err) {
    console.error('Error in /calculate:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET Salary Pay Summary for Salary Pay Operator Dashboard
router.get('/salary-pay-summary', authenticateToken, async (req, res) => {
  try {
    const month = req.query.month || getKsaCurrentMonthStr();
    let branch = req.query.branch || null;
    const isSalaryPayOp = isSalaryPayOperatorRole(req.user?.role);
    if (isSalaryPayOp) {
      const perms = await getSalaryPayOperatorPermissions(req.user.id);
      const viewMonths = perms.allowed_view_months || [];
      if (viewMonths.length > 0 && !viewMonths.includes(month)) {
        return res.status(403).json({ error: `Permission denied: You are not authorized to view payroll for month ${month}.` });
      }
      branch = req.query.branch || req.user.branch || null;
    }
    if (branch === 'All' || branch === 'all') branch = null;

    const [year, monthNum] = month.split('-').map(Number);
    let prevYear = year;
    let prevMonthNum = monthNum - 1;
    if (prevMonthNum < 1) {
      prevMonthNum = 12;
      prevYear = year - 1;
    }
    const prevMonthStr = `${prevYear}-${String(prevMonthNum).padStart(2, '0')}`;

    // 1. Get live computed payroll report for the month with branch filter applied
    const payrollReport = await computeMonthlyPayrollReport(month, branch);

    let totalSalaryPaid = 0;
    let totalOvertimePaid = 0;
    let totalOvertimeEarned = 0;
    let totalDeductions = 0;
    let carryForwardToNext = 0;
    let previousMonthCarryForward = 0;

    payrollReport.forEach(emp => {
      const paid = parseFloat(emp.paid_amount || 0);
      const net = parseFloat(emp.net_salary || 0);
      const ot = parseFloat(emp.overtime_pay || 0);
      const cfNext = parseFloat(emp.carried_forward_to_next || 0);
      const prevBal = parseFloat(emp.last_month_balance || 0);
      const ded = (parseFloat(emp.deductions || 0) + parseFloat(emp.advance_deduction || 0) + parseFloat(emp.khata_deduction || 0));

      totalSalaryPaid += paid;
      totalOvertimeEarned += ot;
      totalDeductions += ded;
      carryForwardToNext += cfNext;
      previousMonthCarryForward += prevBal;

      if (paid > 0 && ot > 0) {
        if (paid >= net || emp.status === 'Paid') {
          totalOvertimePaid += ot;
        } else {
          const prop = net > 0 ? (paid / net) : 1;
          totalOvertimePaid += Math.min(ot, ot * prop);
        }
      }
    });

    // Query recorded payment vouchers from employee_payroll_payments table
    let paymentsRows = [];
    try {
      const paymentsRes = await pool.query(
        `SELECT p.id, p.employee_id, e.name as employee_name, e.employee_id as employee_code, e.branch as employee_branch,
                p.month, p.payment_method, p.amount, p.paid_by, p.notes, p.created_at
         FROM employee_payroll_payments p
         LEFT JOIN employees e ON e.id = p.employee_id
         WHERE p.month = $1
         ORDER BY p.created_at DESC`,
        [month]
      );
      paymentsRows = paymentsRes.rows;
      if (branch && branch !== 'All') {
        const normalizeB = (b) => (b || '').toString().toLowerCase().replace(/^restaurant\s*/i, 'b').replace(/^branch\s*/i, 'b').replace(/\s+/g, '');
        const targetB = normalizeB(branch);
        paymentsRows = paymentsRows.filter(p => normalizeB(p.employee_branch) === targetB);
      }
      const totalPaymentsLogged = paymentsRows.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);
      if (totalPaymentsLogged > totalSalaryPaid) {
        totalSalaryPaid = totalPaymentsLogged;
      }
    } catch (payErr) {
      console.error('Error fetching payments for summary:', payErr.message);
    }

    const paidEmployeesCount = payrollReport.filter(e => e.status === 'Paid').length;
    const totalEmployees = payrollReport.length;

    res.json({
      month,
      prev_month: prevMonthStr,
      branch: branch || 'All',
      total_employees: totalEmployees,
      salary_paid_employees_count: paidEmployeesCount,
      total_salary_paid: parseFloat(totalSalaryPaid.toFixed(2)),
      total_overtime_paid: parseFloat(totalOvertimePaid.toFixed(2)),
      total_overtime_earned: parseFloat(totalOvertimeEarned.toFixed(2)),
      total_deductions: parseFloat(totalDeductions.toFixed(2)),
      carry_forward_to_next: parseFloat(carryForwardToNext.toFixed(2)),
      previous_month_carry_forward: parseFloat(previousMonthCarryForward.toFixed(2)),
      employee_count: totalEmployees,
      paid_employees_count: paidEmployeesCount,
      partial_employees_count: payrollReport.filter(e => e.status === 'Partial').length,
      unpaid_employees_count: payrollReport.filter(e => e.status === 'Pending' || e.status === 'Unpaid' || !e.status).length,
      recent_payments: paymentsRows.slice(0, 10)
    });
  } catch (err) {
    console.error('Error generating salary pay summary:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/payroll/payment-history (12 columns for Salary Pay Operator dashboard & auditing)
router.get('/payment-history', authenticateToken, async (req, res) => {
  try {
    const isSalaryPayOp = isSalaryPayOperatorRole(req.user?.role);
    const month = req.query.month || null;
    let branch = req.query.branch || null;
    if (isSalaryPayOp) {
      if (month) {
        const perms = await getSalaryPayOperatorPermissions(req.user.id);
        const viewMonths = perms.allowed_view_months || [];
        if (viewMonths.length > 0 && !viewMonths.includes(month)) {
          return res.status(403).json({ error: `Permission denied: You are not authorized to view payment history for month ${month}.` });
        }
      }
      branch = req.query.branch || req.user.branch || null;
    }
    if (branch === 'All' || branch === 'all') branch = null;

    const normalizeB = (b) => (b || '').toString().toLowerCase().replace(/^restaurant\s*/i, 'b').replace(/^branch\s*/i, 'b').replace(/\s+/g, '');
    const matchB = (b1, b2) => {
      if (!b1 || !b2) return false;
      const n1 = normalizeB(b1);
      const n2 = normalizeB(b2);
      if (n1 === n2 || n1 === 'all' || n2 === 'all') return true;
      return b1.toLowerCase().includes(b2.toLowerCase()) || b2.toLowerCase().includes(b1.toLowerCase());
    };

    // 1. First get payments from employee_payroll_payments
    let paymentsQuery = `
      SELECT 
        p.id,
        p.employee_id,
        e.name as employee_name,
        e.employee_id as employee_code,
        e.branch as employee_branch,
        COALESCE(r.base_salary, e.salary, 0) as base_salary,
        p.month,
        p.payment_method,
        p.amount as salary_amount,
        p.paid_by,
        p.notes,
        p.created_at,
        COALESCE(r.payable_salary, 0) as payable_salary,
        COALESCE(r.net_salary, 0) as net_salary,
        COALESCE(r.paid_amount, p.amount, 0) as paid_amount,
        COALESCE(r.cash_paid, 0) as cash_paid,
        COALESCE(r.bank_paid, 0) as bank_paid,
        COALESCE(e.advance_balance, 0) as advance_balance,
        COALESCE(r.advance_deduction, 0) as advance_deduction,
        COALESCE(r.bonus, 0) as bonus,
        COALESCE(r.internet, 0) as internet,
        COALESCE(r.kafalat, 0) as kafalat,
        COALESCE(r.khata_deduction, 0) as khata_deduction,
        COALESCE(r.other_adjustments, 0) as other_adjustments,
        COALESCE(r.presents, 0) as presents,
        COALESCE(r.absents, 0) as absents,
        COALESCE(r.leaves, 0) as leaves,
        COALESCE(r.holidays, 0) as holidays,
        COALESCE(r.overtime_hours, 0) as overtime_hours,
        COALESCE(r.overtime_pay, 0) as overtime_amount,
        COALESCE(r.expected_hours, 0) as expected_hours,
        COALESCE(r.actual_hours, 0) as actual_hours,
        COALESCE(r.last_month_balance, 0) as last_month_balance,
        r.dynamic_adjustments,
        COALESCE(r.deductions, 0) as absence_deductions,
        (COALESCE(r.deductions, 0) + COALESCE(r.advance_deduction, 0) + COALESCE(r.khata_deduction, 0)) as deduction_amount,
        COALESCE(r.carried_forward_to_next, 0) as carry_forward_amount,
        cc.id as khata_customer_id,
        cc.name as khata_account_name,
        COALESCE((SELECT SUM(balance) FROM credit_customers WHERE employee_id = p.employee_id), 0) as khata_account_balance,
        (
          SELECT COALESCE(SUM(CASE
            WHEN ct.type IN ('CHARGE', 'CREDIT_ORDER', 'PAYMENT_CANCELLED') THEN ct.amount
            WHEN ct.type IN ('PAYMENT', 'ORDER_CANCELLED')
              AND COALESCE(ct.classification, '') != 'Salary Deduction'
              AND COALESCE(ct.payment_method, '') != 'Salary Deduction' THEN -ct.amount
            ELSE 0
          END), 0)
          FROM credit_transactions ct
          JOIN credit_customers linked_khata ON linked_khata.id = ct.credit_customer_id
          WHERE linked_khata.employee_id = p.employee_id
            AND COALESCE(ct.billing_month, TO_CHAR(ct.created_at, 'YYYY-MM')) = p.month
        ) as this_month_khata,
        (
          SELECT COALESCE(SUM(CASE
            WHEN ct.type IN ('CHARGE', 'CREDIT_ORDER', 'PAYMENT_CANCELLED') THEN ct.amount
            WHEN ct.type IN ('PAYMENT', 'ORDER_CANCELLED') THEN -ct.amount
            ELSE 0
          END), 0)
          FROM credit_transactions ct
          JOIN credit_customers linked_khata ON linked_khata.id = ct.credit_customer_id
          WHERE linked_khata.employee_id = p.employee_id
            AND COALESCE(ct.billing_month, TO_CHAR(ct.created_at, 'YYYY-MM')) < p.month
        ) as prev_month_remaining_khata,
        (
          SELECT COALESCE(JSON_AGG(JSON_BUILD_OBJECT(
            'created_at', ct.created_at,
            'billing_month', ct.billing_month,
            'type', ct.type,
            'amount', ct.amount,
            'payment_method', ct.payment_method,
            'classification', ct.classification
          ) ORDER BY ct.created_at), '[]'::json)
          FROM credit_transactions ct
          JOIN credit_customers linked_khata ON linked_khata.id = ct.credit_customer_id
          WHERE linked_khata.employee_id = p.employee_id
            AND COALESCE(ct.billing_month, TO_CHAR(ct.created_at, 'YYYY-MM')) = p.month
        ) as khata_transactions,
        (
          SELECT SUM(ABS(ct.amount))
          FROM credit_transactions ct
          JOIN credit_customers linked_khata ON linked_khata.id = ct.credit_customer_id
          WHERE linked_khata.employee_id = p.employee_id
            AND COALESCE(ct.billing_month, TO_CHAR(ct.created_at, 'YYYY-MM')) = p.month
            AND ct.type = 'PAYMENT'
            AND (ct.classification = 'Salary Deduction' OR ct.payment_method = 'Salary Deduction')
        ) as khata_transaction_deduction,
        (cc.id IS NOT NULL) as is_khata_registered,
        COALESCE(r.status, 'Paid') as payment_status
      FROM employee_payroll_payments p
      LEFT JOIN employees e ON e.id = p.employee_id
      LEFT JOIN employee_payroll_records r ON (r.employee_id = p.employee_id AND r.month = p.month)
      LEFT JOIN LATERAL (
        SELECT id, balance, name
        FROM credit_customers
        WHERE employee_id = p.employee_id
        ORDER BY id
        LIMIT 1
      ) cc ON TRUE
      WHERE ($1::text IS NULL OR p.month = $1)
      ORDER BY p.created_at DESC
    `;
    const paymentsRes = await pool.query(paymentsQuery, [month]);
    let rows = paymentsRes.rows;

    if (branch && branch !== 'All') {
      rows = rows.filter(r => matchB(r.employee_branch, branch));
    }

    // 2. Also include any saved records from employee_payroll_records that don't have vouchers in employee_payroll_payments
    const existingEmpIds = new Set(rows.map(r => r.employee_id));
    const fbQuery = `
      SELECT 
        r.id,
        r.employee_id,
        e.name as employee_name,
        e.employee_id as employee_code,
        e.branch as employee_branch,
        COALESCE(r.base_salary, e.salary, 0) as base_salary,
        r.month,
        'Cash' as payment_method,
        COALESCE(r.paid_amount, r.net_salary, 0) as salary_amount,
        'Operator' as paid_by,
        r.notes,
        COALESCE(r.paid_date, NOW()) as created_at,
        COALESCE(r.payable_salary, 0) as payable_salary,
        COALESCE(r.net_salary, 0) as net_salary,
        COALESCE(r.paid_amount, 0) as paid_amount,
        COALESCE(r.cash_paid, 0) as cash_paid,
        COALESCE(r.bank_paid, 0) as bank_paid,
        COALESCE(e.advance_balance, 0) as advance_balance,
        COALESCE(r.advance_deduction, 0) as advance_deduction,
        COALESCE(r.bonus, 0) as bonus,
        COALESCE(r.internet, 0) as internet,
        COALESCE(r.kafalat, 0) as kafalat,
        COALESCE(r.khata_deduction, 0) as khata_deduction,
        COALESCE(r.other_adjustments, 0) as other_adjustments,
        COALESCE(r.presents, 0) as presents,
        COALESCE(r.absents, 0) as absents,
        COALESCE(r.leaves, 0) as leaves,
        COALESCE(r.holidays, 0) as holidays,
        COALESCE(r.overtime_hours, 0) as overtime_hours,
        COALESCE(r.overtime_pay, 0) as overtime_amount,
        COALESCE(r.expected_hours, 0) as expected_hours,
        COALESCE(r.actual_hours, 0) as actual_hours,
        COALESCE(r.last_month_balance, 0) as last_month_balance,
        r.dynamic_adjustments,
        COALESCE(r.deductions, 0) as absence_deductions,
        (COALESCE(r.deductions, 0) + COALESCE(r.advance_deduction, 0) + COALESCE(r.khata_deduction, 0)) as deduction_amount,
        COALESCE(r.carried_forward_to_next, 0) as carry_forward_amount,
        cc.id as khata_customer_id,
        cc.name as khata_account_name,
        COALESCE((SELECT SUM(balance) FROM credit_customers WHERE employee_id = r.employee_id), 0) as khata_account_balance,
        (
          SELECT COALESCE(SUM(CASE
            WHEN ct.type IN ('CHARGE', 'CREDIT_ORDER', 'PAYMENT_CANCELLED') THEN ct.amount
            WHEN ct.type IN ('PAYMENT', 'ORDER_CANCELLED')
              AND COALESCE(ct.classification, '') != 'Salary Deduction'
              AND COALESCE(ct.payment_method, '') != 'Salary Deduction' THEN -ct.amount
            ELSE 0
          END), 0)
          FROM credit_transactions ct
          JOIN credit_customers linked_khata ON linked_khata.id = ct.credit_customer_id
          WHERE linked_khata.employee_id = r.employee_id
            AND COALESCE(ct.billing_month, TO_CHAR(ct.created_at, 'YYYY-MM')) = r.month
        ) as this_month_khata,
        (
          SELECT COALESCE(SUM(CASE
            WHEN ct.type IN ('CHARGE', 'CREDIT_ORDER', 'PAYMENT_CANCELLED') THEN ct.amount
            WHEN ct.type IN ('PAYMENT', 'ORDER_CANCELLED') THEN -ct.amount
            ELSE 0
          END), 0)
          FROM credit_transactions ct
          JOIN credit_customers linked_khata ON linked_khata.id = ct.credit_customer_id
          WHERE linked_khata.employee_id = r.employee_id
            AND COALESCE(ct.billing_month, TO_CHAR(ct.created_at, 'YYYY-MM')) < r.month
        ) as prev_month_remaining_khata,
        (
          SELECT COALESCE(JSON_AGG(JSON_BUILD_OBJECT(
            'created_at', ct.created_at,
            'billing_month', ct.billing_month,
            'type', ct.type,
            'amount', ct.amount,
            'payment_method', ct.payment_method,
            'classification', ct.classification
          ) ORDER BY ct.created_at), '[]'::json)
          FROM credit_transactions ct
          JOIN credit_customers linked_khata ON linked_khata.id = ct.credit_customer_id
          WHERE linked_khata.employee_id = r.employee_id
            AND COALESCE(ct.billing_month, TO_CHAR(ct.created_at, 'YYYY-MM')) = r.month
        ) as khata_transactions,
        (
          SELECT SUM(ABS(ct.amount))
          FROM credit_transactions ct
          JOIN credit_customers linked_khata ON linked_khata.id = ct.credit_customer_id
          WHERE linked_khata.employee_id = r.employee_id
            AND COALESCE(ct.billing_month, TO_CHAR(ct.created_at, 'YYYY-MM')) = r.month
            AND ct.type = 'PAYMENT'
            AND (ct.classification = 'Salary Deduction' OR ct.payment_method = 'Salary Deduction')
        ) as khata_transaction_deduction,
        (cc.id IS NOT NULL) as is_khata_registered,
        COALESCE(r.status, 'Paid') as payment_status
      FROM employee_payroll_records r
      LEFT JOIN employees e ON e.id = r.employee_id
      LEFT JOIN LATERAL (
        SELECT id, balance, name
        FROM credit_customers
        WHERE employee_id = r.employee_id
        ORDER BY id
        LIMIT 1
      ) cc ON TRUE
      WHERE ($1::text IS NULL OR r.month = $1)
        AND (r.status = 'Paid' OR COALESCE(r.paid_amount, 0) > 0)
      ORDER BY r.id DESC
    `;
    const fbRes = await pool.query(fbQuery, [month]);
    fbRes.rows.forEach(r => {
      if (!existingEmpIds.has(r.employee_id)) {
        if (!branch || branch === 'All' || matchB(r.employee_branch, branch)) {
          rows.push(r);
        }
      }
    });

    const history = rows.map(r => {
      const dt = new Date(r.created_at || Date.now());
      const paymentDate = dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Riyadh' });
      const paymentTime = dt.toLocaleTimeString('en-US', { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit', hour12: true });

      return {
        id: r.id,
        employee_id: r.employee_id,
        employee_name: r.employee_name || 'N/A',
        employee_code: r.employee_code || `EMP-${r.employee_id}`,
        branch: r.employee_branch || 'Branch 1',
        payment_date: paymentDate,
        payment_time: paymentTime,
        salary_amount: parseFloat(r.salary_amount || 0),
        overtime_amount: parseFloat(r.overtime_amount || 0),
        deduction_amount: parseFloat(r.deduction_amount || 0),
        carry_forward_amount: parseFloat(r.carry_forward_amount || 0),
        paid_by: r.paid_by || 'Salary Pay Operator',
        payment_status: r.payment_status || 'Paid',
        notes: r.notes || '',
        month: r.month,
        base_salary: parseFloat(r.base_salary || 0),
        payable_salary: parseFloat(r.payable_salary || 0),
        net_salary: parseFloat(r.net_salary || 0),
        paid_amount: parseFloat(r.paid_amount || r.salary_amount || 0),
        cash_paid: parseFloat(r.cash_paid || 0),
        bank_paid: parseFloat(r.bank_paid || 0),
        remaining_salary: Math.max(0, parseFloat(r.net_salary || 0) - parseFloat(r.paid_amount || r.salary_amount || 0)),
        advance_balance: parseFloat(r.advance_balance || 0),
        advance_deduction: parseFloat(r.advance_deduction || 0),
        bonus: parseFloat(r.bonus || 0),
        internet: parseFloat(r.internet || 0),
        kafalat: parseFloat(r.kafalat || 0),
        khata_deduction: parseFloat(r.khata_deduction || 0),
        other_adjustments: parseFloat(r.other_adjustments || 0),
        presents: parseInt(r.presents || 0),
        absents: parseInt(r.absents || 0),
        leaves: parseInt(r.leaves || 0),
        holidays: parseInt(r.holidays || 0),
        overtime_hours: parseFloat(r.overtime_hours || 0),
        overtime_pay: parseFloat(r.overtime_amount || 0),
        expected_hours: parseFloat(r.expected_hours || 0),
        actual_hours: parseFloat(r.actual_hours || 0),
        dynamic_adjustments: r.dynamic_adjustments || {},
        last_month_balance: parseFloat(r.last_month_balance || 0),
        absence_deductions: parseFloat(r.absence_deductions || 0),
        is_khata_registered: !!r.khata_customer_id,
        khata_customer_id: r.khata_customer_id || null,
        khata_account_name: r.khata_account_name || r.employee_name || null,
        khata_transaction_deduction: r.khata_transaction_deduction === null
          ? null
          : parseFloat(r.khata_transaction_deduction),
        khata_transactions: Array.isArray(r.khata_transactions) ? r.khata_transactions : [],
        this_month_khata: parseFloat(r.this_month_khata || 0),
        prev_month_remaining_khata: parseFloat(r.prev_month_remaining_khata || 0),
        khata_account_balance: parseFloat(r.khata_account_balance || 0)
      };
    });

    res.json(history);
  } catch (err) {
    console.error('Error fetching payment history:', err);
    res.status(500).json({ error: err.message });
  }
});

const syncSpreadsheetAdjustment = async (client, actor, employee_id, month, label, expectedTotal, isDeductionLabel) => {
  const [yyyy, mm] = month.split('-');
  const lastDay = new Date(yyyy, mm, 0).getDate();
  const monthStart = `${month}-01`;
  const monthEnd = `${month}-${String(lastDay).padStart(2, '0')}`;

  // Fetch One-Time
  const oneTimeRes = await client.query(
    `SELECT id, amount, action_type, custom_label, type, notes FROM employee_financial_adjustments
     WHERE employee_id = $1 AND custom_label ILIKE $2 AND date >= $3 AND date <= $4`,
    [employee_id, label, monthStart, monthEnd]
  );
  
  // Fetch Recurring
  const recurringRes = await client.query(
    `SELECT id, amount, action_type, custom_label, remaining_amount, notes FROM employee_recurring_adjustments
     WHERE employee_id = $1 AND custom_label ILIKE $2 AND start_date <= $3
       AND (end_date IS NULL OR end_date >= $4)`,
    [employee_id, label, monthEnd, monthStart]
  );
  
  const allAdjs = [
    ...oneTimeRes.rows.map(r => ({...r, type: 'One-Time'})),
    ...recurringRes.rows.map(r => ({...r, type: 'Repeated'}))
  ];
  
  let currentSum = 0;
  allAdjs.forEach(adj => {
    const val = parseFloat(adj.amount);
    if (isDeductionLabel) {
      currentSum += (adj.action_type === 'Deduct' ? val : -val);
    } else {
      currentSum += ((adj.action_type === 'Give' || adj.action_type === 'Add') ? val : -val);
    }
  });

  const diff = expectedTotal - currentSum;
  if (Math.abs(diff) < 0.01) return; // No change needed

  if (allAdjs.length === 1) {
    const adj = allAdjs[0];
    let currentVal = parseFloat(adj.amount);
    let newVal;
    if (isDeductionLabel) {
       newVal = (adj.action_type === 'Deduct' ? currentVal : -currentVal) + diff;
    } else {
       newVal = ((adj.action_type === 'Give' || adj.action_type === 'Add') ? currentVal : -currentVal) + diff;
    }
    
    let newAction = adj.action_type;
    if (newVal < 0) {
      newVal = Math.abs(newVal);
      if (isDeductionLabel) {
        newAction = (adj.action_type === 'Deduct') ? 'Give' : 'Deduct';
      } else {
        newAction = ((adj.action_type === 'Give' || adj.action_type === 'Add')) ? 'Deduct' : 'Give';
      }
    }
    
    const signed = (val, action) => (isDeductionLabel
      ? (action === 'Deduct' ? val : -val)
      : ((action === 'Give' || action === 'Add') ? val : -val));
    await recordSalaryAuditLog(client, {
      employee_id,
      month,
      action: 'ADJUSTMENT_EDITED',
      amount: newVal,
      previous_amount: signed(currentVal, adj.action_type),
      new_amount: signed(newVal, newAction),
      description: `${actor.performedBy} changed ${label} from the salary sheet: ${money(signed(currentVal, adj.action_type))} → ${money(signed(newVal, newAction))}.`,
      details: {
        kind: 'adjustment',
        source: 'Salary sheet',
        info: adjustmentInfo({ ...adj, custom_label: adj.custom_label || label, action_type: newAction }, adj.type !== 'One-Time'),
        changes: diffRows([
          ['Amount', currentVal, newVal],
          ['Direction', adj.action_type, newAction]
        ])
      },
      performed_by: actor.performedBy,
      performed_by_id: actor.performedById
    });

    if (adj.type === 'One-Time') {
      await client.query(`UPDATE employee_financial_adjustments SET amount = $1, action_type = $2 WHERE id = $3`, [newVal, newAction, adj.id]);
    } else {
      await ensureRecurringPrincipalColumn();
      await updateRecurringFromMonth(client, adj.id, month, {
        custom_label: adj.custom_label,
        amount: newVal,
        action_type: newAction,
        remaining_amount: adj.remaining_amount,
        notes: adj.notes
      });
    }
  } else {
    // If 0 or >1, just create a new one-time adjustment for the diff
    let newAction;
    let insertVal = diff;
    if (isDeductionLabel) {
       newAction = diff > 0 ? 'Deduct' : 'Give';
       insertVal = Math.abs(diff);
    } else {
       newAction = diff > 0 ? 'Give' : 'Deduct';
       insertVal = Math.abs(diff);
    }
    
    await client.query(
      `INSERT INTO employee_financial_adjustments (employee_id, type, action_type, amount, date, notes, custom_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [employee_id, label, newAction, insertVal, `${month}-15`, 'Added from spreadsheet', label] // Using middle of month
    );
    const added = { type: label, custom_label: label, action_type: newAction, amount: insertVal, notes: 'Added from spreadsheet' };
    await recordSalaryAuditLog(client, {
      employee_id,
      month,
      action: adjustmentAddAction(added, false),
      amount: insertVal,
      previous_amount: currentSum,
      new_amount: expectedTotal,
      description: `${actor.performedBy} set ${label} to ${money(expectedTotal)} from the salary sheet (was ${money(currentSum)}): added a ${newAction === 'Deduct' ? 'deduction' : 'addition'} of ${money(insertVal)}.`,
      details: {
        kind: 'adjustment',
        source: 'Salary sheet',
        info: adjustmentInfo(added, false),
        changes: diffRows([[`${label} total`, currentSum, expectedTotal]])
      },
      performed_by: actor.performedBy,
      performed_by_id: actor.performedById
    });
  }
};

router.post('/record', authenticateToken, isAdmin, async (req, res) => {
  const {
    employee_id,
    month,
    base_salary,
    payable_salary,
    last_month_balance,
    cash_paid,
    bank_paid,
    presents,
    absents,
    leaves,
    holidays,
    overtime_hours,
    overtime_pay,
    deductions,
    other_adjustments,
    advance_deduction,
    bonus,
    last_month_adjustment,
    internet,
    kafalat,
    calc_advance_deduction,
    calc_bonus,
    calc_last_month_adjustment,
    calc_internet,
    calc_kafalat,
    expected_hours,
    actual_hours,
    net_salary,
    paid_amount,
    status,
    notes,
    zero_out_advance,
    recurring_adjustments,
    dynamic_adjustments,
    khata_deduction
  } = req.body;

  if (!employee_id || !month) {
    return res.status(400).json({ error: 'Employee ID and month are required' });
  }
  if (rejectLockedSalaryMonth(res, month)) return;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Declared first: the Khata settlement below needs it (it used to be read before this line).
    const performedBy = actorOf(req);

    // Fetch old record (if it exists) to check if already Paid and for audit logging
    const oldRecRes = await client.query('SELECT status, net_salary, paid_amount, cash_paid, bank_paid, base_salary FROM employee_payroll_records WHERE employee_id = $1 AND month = $2', [employee_id, month]);
    const oldRow = oldRecRes.rows.length > 0 ? oldRecRes.rows[0] : null;
    const oldStatus = oldRow ? oldRow.status : null;
    const userRole = req.user?.role?.trim().toLowerCase();

    // If already marked as Paid, only a user with Developer or Admin role can edit or unlock it
    if (oldStatus === 'Paid' && userRole !== 'developer' && userRole !== 'admin') {
      await client.query('ROLLBACK');
      return res.status(403).json({
        error: 'This payroll record is marked as Paid and locked. Only an Admin or Developer can edit or unlock it.'
      });
    }

    await syncSpreadsheetAdjustment(client, { performedBy, performedById: req.user?.id }, employee_id, month, 'Advance Salary / Loan', parseFloat(advance_deduction || 0), true);
    await syncSpreadsheetAdjustment(client, { performedBy, performedById: req.user?.id }, employee_id, month, 'Bonus', parseFloat(bonus || 0), false);
    await syncSpreadsheetAdjustment(client, { performedBy, performedById: req.user?.id }, employee_id, month, 'Last Month Adjustment', parseFloat(last_month_adjustment || 0), false);
    await syncSpreadsheetAdjustment(client, { performedBy, performedById: req.user?.id }, employee_id, month, 'Internet', parseFloat(internet || 0), true);
    await syncSpreadsheetAdjustment(client, { performedBy, performedById: req.user?.id }, employee_id, month, 'Kafalat', parseFloat(kafalat || 0), true);

    const adjTypesRes = await client.query(`SELECT label, action FROM payroll_adjustment_types`);
    const dynamicAdjustmentsObj = dynamic_adjustments || {};
    
    for (const adjType of adjTypesRes.rows) {
      if (dynamicAdjustmentsObj[adjType.label] !== undefined) {
        const expectedTotal = parseFloat(dynamicAdjustmentsObj[adjType.label] || 0);
        const isDeduct = adjType.action === 'Deduct';
        await syncSpreadsheetAdjustment(client, { performedBy, performedById: req.user?.id }, employee_id, month, adjType.label, expectedTotal, isDeduct);
      }
    }

    const cashVal = parseFloat(cash_paid !== undefined ? cash_paid : (paid_amount || 0));
    const bankVal = parseFloat(bank_paid || 0);
    const totalPaidAmount = Math.round((cashVal + bankVal) * 100) / 100;

    const result = await client.query(
      `INSERT INTO employee_payroll_records (
        employee_id, month, base_salary, payable_salary, last_month_balance, presents, absents, leaves, holidays, overtime_hours, overtime_pay, deductions,
        other_adjustments, advance_deduction, recurring_adjustments, bonus, last_month_adjustment, internet, kafalat, expected_hours, actual_hours, dynamic_adjustments, net_salary, cash_paid, bank_paid, paid_amount, status, notes, khata_deduction, paid_date
      ) VALUES (
        $1, $2::text, $3, $4, $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
        $21, $22::jsonb, $23, $24, $25, $26, $27::text, $28::text, $29, CASE WHEN $27::text = 'Paid' THEN NOW() ELSE NULL END
      ) ON CONFLICT (employee_id, month) DO UPDATE SET
        base_salary = EXCLUDED.base_salary,
        payable_salary = EXCLUDED.payable_salary,
        last_month_balance = EXCLUDED.last_month_balance,
        presents = EXCLUDED.presents,
        absents = EXCLUDED.absents,
        leaves = EXCLUDED.leaves,
        holidays = EXCLUDED.holidays,
        overtime_hours = EXCLUDED.overtime_hours,
        overtime_pay = EXCLUDED.overtime_pay,
        deductions = EXCLUDED.deductions,
        other_adjustments = EXCLUDED.other_adjustments,
        advance_deduction = EXCLUDED.advance_deduction,
        recurring_adjustments = EXCLUDED.recurring_adjustments,
        bonus = EXCLUDED.bonus,
        last_month_adjustment = EXCLUDED.last_month_adjustment,
        internet = EXCLUDED.internet,
        kafalat = EXCLUDED.kafalat,
        expected_hours = EXCLUDED.expected_hours,
        actual_hours = EXCLUDED.actual_hours,
        dynamic_adjustments = EXCLUDED.dynamic_adjustments,
        net_salary = EXCLUDED.net_salary,
        cash_paid = EXCLUDED.cash_paid,
        bank_paid = EXCLUDED.bank_paid,
        paid_amount = EXCLUDED.paid_amount,
        status = EXCLUDED.status,
        notes = EXCLUDED.notes,
        khata_deduction = EXCLUDED.khata_deduction,
        paid_date = CASE WHEN EXCLUDED.status = 'Paid' AND employee_payroll_records.status != 'Paid' THEN NOW() ELSE employee_payroll_records.paid_date END
      RETURNING *`,
      [
        employee_id,
        month,
        parseFloat(base_salary || 0),
        parseFloat(payable_salary !== undefined ? payable_salary : (parseFloat(base_salary || 0) - parseFloat(deductions || 0))),
        parseFloat(last_month_balance || 0),
        parseInt(presents || 0),
        parseInt(absents || 0),
        parseInt(leaves || 0),
        parseInt(holidays || 0),
        parseFloat(overtime_hours || 0),
        parseFloat(overtime_pay || 0),
        parseFloat(deductions || 0),
        parseFloat(other_adjustments || 0),
        parseFloat(advance_deduction || 0),
        parseFloat(recurring_adjustments || 0),
        parseFloat(bonus || 0),
        parseFloat(last_month_adjustment || 0),
        parseFloat(internet || 0),
        parseFloat(kafalat || 0),
        parseFloat(expected_hours || 0),
        parseFloat(actual_hours || 0),
        JSON.stringify(dynamic_adjustments || {}),
        parseFloat(net_salary || 0),
        cashVal,
        bankVal,
        totalPaidAmount,
        status,
        notes,
        parseFloat(khata_deduction || 0)
      ]
    );

    // Update employee advance balance if advance is deducted or zeroed out
    if (status === 'Paid' && oldStatus !== 'Paid') {
      const advDeduct = parseFloat(advance_deduction || 0);
      
      if (zero_out_advance) {
        await client.query('UPDATE employees SET advance_balance = 0 WHERE id = $1', [employee_id]);
      } else if (advDeduct > 0) {
        await client.query('UPDATE employees SET advance_balance = GREATEST(0, advance_balance - $1) WHERE id = $2', [advDeduct, employee_id]);
      }

      // Deduct Khata balance and create settlement transaction if employee is registered in Khata
      await settleEmployeeKhataForPayroll(client, employee_id, month, parseFloat(khata_deduction || 0), performedBy, req.user?.id);
      
      // Also update remaining_amount in employee_recurring_adjustments
      // We will deduct the monthly amount for any active deductions
      // Only rows active in the month being paid: an ended or not-yet-started row recovered nothing.
      const recurringRes = await client.query(
        `SELECT * FROM employee_recurring_adjustments
         WHERE employee_id = $1 AND remaining_amount IS NOT NULL AND remaining_amount > 0 AND action_type = $2
           AND TO_CHAR(COALESCE(start_date, created_at::date), 'YYYY-MM') <= $3
           AND (end_date IS NULL OR TO_CHAR(end_date, 'YYYY-MM') >= $3)`,
        [employee_id, 'Deduct', month]
      );
      for (const adj of recurringRes.rows) {
        let adjValue = 0;
        if (adj.amount_type === 'Percentage') {
           adjValue = parseFloat(base_salary || 0) * (parseFloat(adj.amount) / 100);
        } else {
           adjValue = parseFloat(adj.amount);
        }
        const remaining = parseFloat(adj.remaining_amount);
        const toDeduct = Math.min(adjValue, remaining);
        if (toDeduct > 0) {
          await client.query('UPDATE employee_recurring_adjustments SET remaining_amount = GREATEST(0, remaining_amount - $1) WHERE id = $2', [toDeduct, adj.id]);
        }
      }
    } else if (status !== 'Paid' && oldStatus === 'Paid') {
      // Revert advance_balance deduction if status changes back from Paid
      const prevAdvDeduct = parseFloat(advance_deduction || 0);
      if (prevAdvDeduct > 0) {
        await client.query('UPDATE employees SET advance_balance = advance_balance + $1 WHERE id = $2', [prevAdvDeduct, employee_id]);
      }

      // Revert Khata settlement if status changes back from Paid
      await revertEmployeeKhataForPayroll(client, employee_id, month, performedBy, req.user?.id);
    }

    // Update employee master salary if base_salary is provided
    if (base_salary !== undefined && base_salary !== null && base_salary !== '') {
      await client.query('UPDATE employees SET salary = $1 WHERE id = $2', [parseFloat(base_salary), employee_id]);
      await client.query(
        `INSERT INTO employee_payroll_settings (employee_id, base_salary)
         VALUES ($1, $2)
         ON CONFLICT (employee_id) DO UPDATE SET base_salary = $2`,
        [employee_id, parseFloat(base_salary)]
      );
    }

    // Salary log: only money that actually changed. Payable and paid are separate entries.
    const oldNet = oldRow ? parseFloat(oldRow.net_salary || 0) : 0;
    const newNet = parseFloat(net_salary || 0);
    const oldPaid = oldRow ? parseFloat(oldRow.paid_amount || 0) : 0;
    const oldStatusLabel = oldRow ? (oldRow.status || 'Pending') : 'Pending';
    const r2 = (n) => Math.round(n * 100);
    const netChanged = oldRow && r2(oldNet) !== r2(newNet);
    const paidChanged = r2(oldPaid) !== r2(totalPaidAmount);
    const statusChanged = oldStatusLabel !== status;

    if (netChanged) {
      await recordSalaryAuditLog(client, {
        employee_id,
        month,
        action: 'SALARY_EDITED',
        amount: newNet,
        previous_amount: oldNet,
        new_amount: newNet,
        description: `${performedBy} edited the payable salary${oldPaid > 0 ? ' after payment' : ''}: ${money(oldNet)} → ${money(newNet)}. Remaining ${money(oldNet - oldPaid)} → ${money(newNet - totalPaidAmount)}.`,
        details: {
          kind: 'salary',
          after_payment: oldPaid > 0,
          changes: diffRows([
            ['Payable salary', oldNet, newNet],
            ['Paid amount', oldPaid, totalPaidAmount],
            ['Remaining', oldNet - oldPaid, newNet - totalPaidAmount],
            ['Status', oldStatusLabel, status]
          ])
        },
        performed_by: performedBy,
        performed_by_id: req.user?.id
      });
    }
    if (paidChanged) {
      await recordSalaryAuditLog(client, {
        employee_id,
        month,
        action: 'PAID_AMOUNT_CHANGED',
        amount: totalPaidAmount,
        previous_amount: oldPaid,
        new_amount: totalPaidAmount,
        description: `${performedBy} changed the paid amount: ${money(oldPaid)} → ${money(totalPaidAmount)} (Cash ${money(cashVal)}, Card/Bank ${money(bankVal)}).`,
        details: {
          kind: 'payment',
          info: [{ label: 'Total payable', value: newNet }],
          changes: diffRows([
            ['Cash paid', oldRow ? parseFloat(oldRow.cash_paid || 0) : 0, cashVal],
            ['Card / bank paid', oldRow ? parseFloat(oldRow.bank_paid || 0) : 0, bankVal],
            ['Paid amount', oldPaid, totalPaidAmount],
            ['Remaining', (oldRow ? oldNet : newNet) - oldPaid, newNet - totalPaidAmount]
          ])
        },
        performed_by: performedBy,
        performed_by_id: req.user?.id
      });
    }
    if (statusChanged && !netChanged && !paidChanged && oldRow) {
      await recordSalaryAuditLog(client, {
        employee_id,
        month,
        action: 'SALARY_UPDATED',
        amount: newNet,
        description: `${performedBy} changed the salary status: ${oldStatusLabel} → ${status}.`,
        details: {
          kind: 'salary',
          info: [{ label: 'Payable salary', value: newNet }, { label: 'Paid amount', value: totalPaidAmount }],
          changes: diffRows([['Status', oldStatusLabel, status]])
        },
        performed_by: performedBy,
        performed_by_id: req.user?.id
      });
    }

    await client.query('COMMIT');
    res.json(result.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST carry forward remaining unpaid salary to next month
// Carry Forward transactions: one row per transfer, kept forever. A delete
// reverses the transfer and marks the row 'Reversed'; it is never removed.
// At most one 'Completed' carry per employee and source month (unique index).
let carryForwardTablePromise = null;
function ensureCarryForwardTable() {
  if (!carryForwardTablePromise) {
    carryForwardTablePromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS employee_carry_forwards (
          id SERIAL PRIMARY KEY,
          employee_id INTEGER NOT NULL,
          from_month VARCHAR(7) NOT NULL,
          to_month VARCHAR(7) NOT NULL,
          amount NUMERIC(10, 2) NOT NULL,
          status VARCHAR(20) NOT NULL DEFAULT 'Completed',
          performed_by VARCHAR(255),
          performed_by_id INTEGER,
          created_at TIMESTAMP DEFAULT NOW(),
          previous_state JSONB,
          is_legacy BOOLEAN DEFAULT FALSE,
          reversed_at TIMESTAMP,
          reversed_by VARCHAR(255),
          reversed_by_id INTEGER
        )`);
      await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_carry_forward_active
        ON employee_carry_forwards (employee_id, from_month) WHERE status = 'Completed'`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_carry_forward_months
        ON employee_carry_forwards (from_month, to_month)`);
      // Carries made before this table existed: record them once, with the user
      // from their audit log entry when there is one.
      await pool.query(`
        INSERT INTO employee_carry_forwards
          (employee_id, from_month, to_month, amount, status, performed_by, performed_by_id, created_at, is_legacy)
        SELECT r.employee_id, r.month,
               TO_CHAR((r.month || '-01')::date + INTERVAL '1 month', 'YYYY-MM'),
               r.carried_forward_to_next, 'Completed',
               COALESCE(l.performed_by, 'SYSTEM'), l.performed_by_id,
               COALESCE(l.created_at, r.paid_date, NOW()), TRUE
        FROM employee_payroll_records r
        LEFT JOIN LATERAL (
          SELECT s.performed_by, s.performed_by_id, s.created_at
          FROM salary_audit_logs s
          WHERE s.employee_id = r.employee_id AND s.month = r.month AND s.action = 'CARRY_FORWARD'
          ORDER BY s.id DESC LIMIT 1
        ) l ON TRUE
        WHERE COALESCE(r.carried_forward_to_next, 0) <> 0
          AND r.month ~ '^[0-9]{4}-[0-9]{2}$'
          AND NOT EXISTS (
            SELECT 1 FROM employee_carry_forwards c
            WHERE c.employee_id = r.employee_id AND c.from_month = r.month
          )
        ON CONFLICT DO NOTHING`);
    })().catch(err => {
      carryForwardTablePromise = null;
      throw err;
    });
  }
  return carryForwardTablePromise;
}

function formatCarryForward(c, direction) {
  return {
    id: c.id,
    employee_id: c.employee_id,
    direction,
    type: 'Carry Forward',
    amount: round2(c.amount),
    from_month: c.from_month,
    to_month: c.to_month,
    performed_by: c.performed_by || 'SYSTEM',
    performed_by_id: c.performed_by_id,
    status: c.status,
    created_at: c.created_at,
    reversed_at: c.reversed_at,
    reversed_by: c.reversed_by,
    is_legacy: !!c.is_legacy
  };
}

function activeCarryOf(row) {
  return (row?.carry_forwards || []).find(c => c.direction === 'out' && c.status === 'Completed') || null;
}

// Next calendar month for a YYYY-MM string.
function nextMonthOf(month) {
  const [year, monthNum] = month.split('-').map(Number);
  return monthNum === 12 ? `${year + 1}-01` : `${year}-${String(monthNum + 1).padStart(2, '0')}`;
}

// The month's Final Remaining Amount, computed fresh from the live payroll
// calculation (salary, previous carry forward, every adjustment, Kafalat,
// Internet, loans/advances, Khata) minus the cash and card actually paid.
// The cash/card typed in the pay boxes are used only when the month has no
// recorded payments yet, the same way the Carry Forward button always did.
async function computeCarryForward(employeeId, month, enteredCash, enteredBank) {
  const rows = await computeMonthlyPayrollReport(month, null, { employeeId: Number(employeeId), skipSync: true });
  const row = rows.find(r => Number(r.id) === Number(employeeId));
  if (!row) return null;

  const hasPayments = Array.isArray(row.payments) && row.payments.length > 0;
  let cash = num(row.cash_paid);
  let bank = num(row.bank_paid);
  let paymentsSource = hasPayments ? 'recorded' : (row.status === 'Paid' ? 'saved' : 'none');
  if (!hasPayments && row.status !== 'Paid') {
    const c = parseFloat(enteredCash);
    const b = parseFloat(enteredBank);
    if (!isNaN(c) || !isNaN(b)) {
      cash = isNaN(c) ? 0 : c;
      bank = isNaN(b) ? 0 : b;
      paymentsSource = 'entered';
    }
  }

  const net = round2(row.net_salary);
  const paid = round2(cash + bank);
  return {
    row,
    next_month: nextMonthOf(month),
    payments_source: paymentsSource,
    breakdown: {
      payable_salary: round2(row.payable_salary),
      previous_carry_forward: round2(row.last_month_balance),
      other_adjustments_total: round2(num(row.total_adjustments) - num(row.last_month_balance)),
      total_adjustments: round2(row.total_adjustments),
      kafalat: round2(row.kafalat),
      internet: round2(row.internet),
      loan_advance_deduction: round2(row.advance_deduction),
      khata_deduction: round2(row.khata_deduction),
      net_payable: net,
      cash_paid: round2(cash),
      bank_paid: round2(bank),
      total_paid: paid,
      final_remaining: round2(net - paid)
    }
  };
}

// Preview: the exact amount the Carry Forward button would transfer right now.
router.get('/carry-forward/preview', authenticateToken, async (req, res) => {
  const { employee_id, month, cash_paid, bank_paid } = req.query;
  if (!employee_id || !isValidMonthStr(month)) {
    return res.status(400).json({ error: 'employee_id and a YYYY-MM month are required' });
  }
  try {
    const cf = await computeCarryForward(employee_id, month, cash_paid, bank_paid);
    if (!cf) return res.status(404).json({ error: 'Employee not found for this month' });
    const nextRec = (await pool.query(
      'SELECT last_month_balance, status FROM employee_payroll_records WHERE employee_id = $1 AND month = $2',
      [employee_id, cf.next_month]
    )).rows[0];
    const active = activeCarryOf(cf.row);
    res.json({
      employee_id: Number(employee_id),
      month,
      next_month: cf.next_month,
      amount: cf.breakdown.final_remaining,
      breakdown: cf.breakdown,
      payments_source: cf.payments_source,
      already_carried: active ? active.amount : 0,
      active_carry: active,
      next_month_current_balance: nextRec ? round2(nextRec.last_month_balance) : null,
      next_month_status: nextRec ? nextRec.status : null,
      locked: isSalaryMonthLocked(month),
      locked_message: isSalaryMonthLocked(month) ? salaryLockMessage(month) : null
    });
  } catch (err) {
    console.error('Carry forward preview failed:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/carry-forward', authenticateToken, async (req, res) => {
  const { employee_id, month, cash_paid, bank_paid, remaining_amount, notes } = req.body;
  if (!employee_id || !isValidMonthStr(month)) {
    return res.status(400).json({ error: 'employee_id and a YYYY-MM month are required' });
  }
  if (rejectLockedSalaryMonth(res, month)) return;

  const performedBy = actorOf(req);

  try {
    await pool.query('ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS total_adjustments NUMERIC(10, 2) DEFAULT 0');
    await pool.query('ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS carried_forward_to_next NUMERIC(10, 2) DEFAULT 0');
    await pool.query('ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS last_month_balance NUMERIC(10, 2) DEFAULT 0');
    await pool.query('ALTER TABLE employee_payroll_records ADD COLUMN IF NOT EXISTS payable_salary NUMERIC(10, 2) DEFAULT 0');
  } catch (schemaErr) {
    console.error('Schema check notice in carry-forward:', schemaErr.message);
  }

  // 1. Latest Final Remaining Amount, calculated now from the live records
  //    (never from the browser's copy or the possibly stale saved net_salary).
  let cf;
  try {
    cf = await computeCarryForward(employee_id, month, cash_paid, bank_paid);
  } catch (calcErr) {
    console.error('Carry forward calculation failed:', calcErr);
    return res.status(500).json({ error: 'Could not calculate the remaining amount: ' + calcErr.message });
  }
  if (!cf) return res.status(404).json({ error: 'Employee not found for this month' });

  const { row, breakdown: bd } = cf;
  const nextMonthStr = cf.next_month;
  const carryAmount = bd.final_remaining;
  const cashVal = bd.cash_paid;
  const bankVal = bd.bank_paid;
  const totalPaid = bd.total_paid;
  const curNet = bd.net_payable;

  // Only one active Carry Forward per month: to redo it, delete it first.
  const activeCarry = activeCarryOf(row);
  if (activeCarry) {
    if (Math.round(activeCarry.amount * 100) === Math.round(carryAmount * 100)) {
      return res.json({
        success: true,
        message: `${money(carryAmount)} is already carried forward to ${activeCarry.to_month}`,
        remaining: carryAmount,
        next_month: activeCarry.to_month,
        already_carried: true
      });
    }
    return res.status(409).json({
      error: `${money(activeCarry.amount)} is already carried forward from ${month}. Delete that Carry Forward in Transaction History first, then carry again.`,
      already_carried: activeCarry.amount,
      active_carry: activeCarry
    });
  }

  // The amount the user confirmed must still be the latest one; otherwise ask again.
  if (remaining_amount !== undefined && remaining_amount !== null && remaining_amount !== ''
      && Math.round(parseFloat(remaining_amount) * 100) !== Math.round(carryAmount * 100)) {
    return res.status(409).json({
      error: `The remaining amount changed to ${money(carryAmount)} (you confirmed ${money(parseFloat(remaining_amount))}). Please confirm again.`,
      amount: carryAmount,
      breakdown: bd,
      next_month: nextMonthStr
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const curRecordRes = await client.query(
      'SELECT * FROM employee_payroll_records WHERE employee_id = $1 AND month = $2 FOR UPDATE',
      [employee_id, month]
    );
    const curRec = curRecordRes.rows[0];
    const nextRecordRes = await client.query(
      'SELECT * FROM employee_payroll_records WHERE employee_id = $1 AND month = $2 FOR UPDATE',
      [employee_id, nextMonthStr]
    );
    const nextRec = nextRecordRes.rows[0];

    // 2. Someone carried this month meanwhile (double click / two users): change nothing.
    const prevCarried = curRec ? round2(curRec.carried_forward_to_next) : 0;
    const nextBalance = nextRec ? round2(nextRec.last_month_balance) : 0;
    const existing = (await client.query(
      `SELECT id, amount, to_month FROM employee_carry_forwards
       WHERE employee_id = $1 AND from_month = $2 AND status = 'Completed' FOR UPDATE`,
      [employee_id, month]
    )).rows[0];
    if (existing) {
      await client.query('ROLLBACK');
      return res.json({
        success: true,
        message: `${money(existing.amount)} is already carried forward to ${existing.to_month}`,
        remaining: round2(existing.amount),
        next_month: existing.to_month,
        already_carried: true
      });
    }
    // Values the Delete option needs to put both months back exactly.
    const previousState = {
      current: curRec ? {
        exists: true, status: curRec.status, cash_paid: num(curRec.cash_paid), bank_paid: num(curRec.bank_paid),
        paid_amount: num(curRec.paid_amount), paid_date: curRec.paid_date, carried_forward_to_next: num(curRec.carried_forward_to_next)
      } : { exists: false },
      next: nextRec ? {
        exists: true, last_month_balance: num(nextRec.last_month_balance),
        total_adjustments: num(nextRec.total_adjustments), net_salary: num(nextRec.net_salary)
      } : { exists: false, created: carryAmount !== 0 }
    };

    // 3. Save this month exactly as calculated (so the locked month matches the
    //    amount carried) and mark it Paid with the carried amount.
    const frozen = [
      round2(row.payable_salary), round2(row.deductions), round2(row.last_month_balance),
      round2(row.advance_deduction), round2(row.bonus), round2(row.last_month_adjustment),
      round2(row.internet), round2(row.kafalat), round2(row.other_adjustments), round2(row.recurring_adjustments),
      JSON.stringify(row.dynamic_adjustments || {}), round2(row.total_adjustments), curNet, round2(row.khata_deduction)
    ];
    if (curRec) {
      await client.query(
        `UPDATE employee_payroll_records SET
           payable_salary = $1, deductions = $2, last_month_balance = $3,
           advance_deduction = $4, bonus = $5, last_month_adjustment = $6,
           internet = $7, kafalat = $8, other_adjustments = $9, recurring_adjustments = $10,
           dynamic_adjustments = $11, total_adjustments = $12, net_salary = $13, khata_deduction = $14,
           cash_paid = $15, bank_paid = $16, paid_amount = $17,
           carried_forward_to_next = $18,
           status = 'Paid',
           paid_date = COALESCE(paid_date, NOW()),
           notes = COALESCE($19, notes)
         WHERE employee_id = $20 AND month = $21`,
        [...frozen, cashVal, bankVal, totalPaid, carryAmount, notes || null, employee_id, month]
      );
    } else {
      await client.query(
        `INSERT INTO employee_payroll_records (
           employee_id, month, base_salary,
           payable_salary, deductions, last_month_balance,
           advance_deduction, bonus, last_month_adjustment,
           internet, kafalat, other_adjustments, recurring_adjustments,
           dynamic_adjustments, total_adjustments, net_salary, khata_deduction,
           cash_paid, bank_paid, paid_amount, carried_forward_to_next, status, paid_date, notes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, 'Paid', NOW(), $22)`,
        [employee_id, month, round2(row.base_salary), ...frozen, cashVal, bankVal, totalPaid, carryAmount, notes || null]
      );
    }

    // Carry Forward marks the month Paid, so its Khata is settled now (same transaction).
    // The carried amount already has this Khata deducted, so nothing is counted twice.
    if (curRec?.status !== 'Paid') {
      await settleEmployeeKhataForPayroll(client, employee_id, month, round2(row.khata_deduction), performedBy, req.user?.id);
    }

    // 4. Next month's carry forward = exactly this month's Final Remaining Amount.
    //    It replaces (never adds to) any earlier carry, so repeating cannot double it.
    if (nextRec) {
      const diff = carryAmount - nextBalance;
      const newTotalAdj = round2(num(nextRec.total_adjustments) + diff);
      const newNet = round2(num(nextRec.net_salary) + diff);
      await client.query(
        `UPDATE employee_payroll_records SET
           last_month_balance = $1,
           total_adjustments = $2,
           net_salary = $3
         WHERE employee_id = $4 AND month = $5`,
        [carryAmount, newTotalAdj, newNet, employee_id, nextMonthStr]
      );
    } else if (carryAmount !== 0) {
      const empRes = await client.query('SELECT salary FROM employees WHERE id = $1', [employee_id]);
      const baseSalary = num(empRes.rows[0]?.salary);
      await client.query(
        `INSERT INTO employee_payroll_records (
           employee_id, month, base_salary, payable_salary, last_month_balance,
           net_salary, total_adjustments, status
         ) VALUES ($1, $2, $3, $3, $4, $5, $4, 'Pending')`,
        [employee_id, nextMonthStr, baseSalary, carryAmount, round2(baseSalary + carryAmount)]
      );
    }

    // 5. Transaction History row (same transaction: all or nothing).
    let carryRow;
    try {
      carryRow = (await client.query(
        `INSERT INTO employee_carry_forwards
           (employee_id, from_month, to_month, amount, status, performed_by, performed_by_id, previous_state)
         VALUES ($1, $2, $3, $4, 'Completed', $5, $6, $7)
         RETURNING *`,
        [employee_id, month, nextMonthStr, carryAmount, performedBy, req.user?.id || null, JSON.stringify(previousState)]
      )).rows[0];
    } catch (dupErr) {
      if (dupErr.code === '23505') {
        await client.query('ROLLBACK');
        return res.json({ success: true, message: `Already carried forward to ${nextMonthStr}`, next_month: nextMonthStr, already_carried: true });
      }
      throw dupErr;
    }

    // 6. Log
    const sign = carryAmount > 0 ? 'positive' : carryAmount < 0 ? 'negative' : 'zero';
    await recordSalaryAuditLog(client, {
      employee_id,
      month,
      action: 'CARRY_FORWARD',
      amount: carryAmount,
      previous_amount: nextRec ? nextBalance : 0,
      new_amount: carryAmount,
      description: `${performedBy} carried the final remaining amount of ${money(carryAmount)} (${sign}) from ${month} to ${nextMonthStr} (net payable ${money(curNet)}, paid ${money(totalPaid)}).`,
      details: {
        kind: 'carry',
        info: [
          { label: 'Net payable', value: curNet },
          { label: 'Cash paid', value: cashVal },
          { label: 'Card / bank paid', value: bankVal },
          { label: 'Final remaining', value: carryAmount },
          { label: 'Carried to', value: nextMonthStr }
        ],
        breakdown: bd,
        carry_forward_id: carryRow.id,
        changes: diffRows([
          [`Carry forward in ${nextMonthStr}`, nextRec ? nextBalance : 0, carryAmount],
          ['Remaining this month', carryAmount, 0],
          ['Carried forward (this month)', prevCarried, carryAmount],
          ['Status', curRec?.status || 'Pending', 'Paid']
        ])
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });

    await client.query('COMMIT');
    res.json({
      success: true,
      message: `Carried forward ${money(carryAmount)} to ${nextMonthStr}`,
      carry_forward: formatCarryForward(carryRow, 'out'),
      remaining: carryAmount,
      breakdown: bd,
      next_month: nextMonthStr
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// What deleting a Carry Forward would affect. `blocked` reasons stop the delete;
// `warnings` need an explicit confirmation.
async function checkCarryForwardDelete(db, carry) {
  const blocked = [];
  const warnings = [];
  if (!carry) return { blocked: ['Carry Forward not found.'], warnings, next: null };
  if (isSalaryMonthLocked(carry.from_month)) {
    blocked.push(salaryLockMessage(carry.from_month));
  }
  if (carry.status !== 'Completed') {
    blocked.push('This Carry Forward was already deleted (reversed).');
    return { blocked, warnings, next: null };
  }
  const next = (await db.query(
    'SELECT * FROM employee_payroll_records WHERE employee_id = $1 AND month = $2',
    [carry.employee_id, carry.to_month]
  )).rows[0] || null;
  const amount = round2(carry.amount);
  if (next) {
    if (next.status === 'Paid') {
      blocked.push(`${carry.to_month} is already marked Paid and locked. Unlock ${carry.to_month} first.`);
    }
    if (amount !== 0 && round2(next.last_month_balance) !== amount) {
      blocked.push(`${carry.to_month}'s carry forward was changed after this transfer (now ${money(next.last_month_balance)}, transferred ${money(amount)}). It cannot be reversed automatically.`);
    }
  }
  const onward = (await db.query(
    `SELECT amount, to_month FROM employee_carry_forwards
     WHERE employee_id = $1 AND from_month = $2 AND status = 'Completed'`,
    [carry.employee_id, carry.to_month]
  )).rows[0];
  if (onward) {
    blocked.push(`${carry.to_month} was itself carried forward to ${onward.to_month} (${money(onward.amount)}). Delete that Carry Forward first.`);
  }
  const pay = (await db.query(
    `SELECT COUNT(*)::int AS n, COALESCE(SUM(amount), 0) AS total
     FROM employee_payroll_payments WHERE employee_id = $1 AND month = $2`,
    [carry.employee_id, carry.to_month]
  )).rows[0];
  if (pay.n > 0) {
    warnings.push(`${carry.to_month} already has ${pay.n} payment(s) totalling ${money(pay.total)}. Those payments stay; only its remaining amount changes.`);
  }
  return { blocked, warnings, next };
}

function canDeleteSalaryTransactions(req) {
  const role = (req.user?.role || '').trim().toLowerCase();
  return !(role === 'salary pay operator' || role === 'salary operator' || role.includes('salary'));
}

router.get('/carry-forwards/:id/delete-check', authenticateToken, async (req, res) => {
  try {
    await ensureCarryForwardTable();
    const carry = (await pool.query('SELECT * FROM employee_carry_forwards WHERE id = $1', [req.params.id])).rows[0];
    const { blocked, warnings } = await checkCarryForwardDelete(pool, carry);
    res.json({
      carry_forward: carry ? formatCarryForward(carry, 'out') : null,
      allowed: canDeleteSalaryTransactions(req),
      blocked,
      warnings
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete = reverse a Carry Forward: take the amount back out of the next month,
// restore the source month's remaining, and mark the row Reversed (kept for audit).
// Cash/Card payment records are never touched.
router.delete('/carry-forwards/:id', authenticateToken, async (req, res) => {
  if (!canDeleteSalaryTransactions(req)) {
    return res.status(403).json({ error: 'You are not authorized to delete salary transactions.' });
  }
  const confirmed = req.query.confirm === 'true' || req.body?.confirm === true;
  const performedBy = actorOf(req);
  try {
    await ensureCarryForwardTable();
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const carry = (await client.query(
      'SELECT * FROM employee_carry_forwards WHERE id = $1 FOR UPDATE', [req.params.id]
    )).rows[0];
    if (!carry) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Carry Forward not found.' });
    }
    if (isSalaryMonthLocked(carry.from_month)) {
      await client.query('ROLLBACK');
      return res.status(423).json({ error: salaryLockMessage(carry.from_month), locked: true, month: carry.from_month });
    }
    // Lock both months before checking, so nothing changes in between.
    await client.query(
      'SELECT id FROM employee_payroll_records WHERE employee_id = $1 AND month IN ($2, $3) FOR UPDATE',
      [carry.employee_id, carry.from_month, carry.to_month]
    );
    const { blocked, warnings, next } = await checkCarryForwardDelete(client, carry);
    if (blocked.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: blocked.join(' '), blocked, warnings });
    }
    if (warnings.length && !confirmed) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Please confirm: ' + warnings.join(' '), needs_confirmation: true, blocked, warnings });
    }

    const amount = round2(carry.amount);
    const prev = carry.previous_state || {};
    const cur = (await client.query(
      'SELECT * FROM employee_payroll_records WHERE employee_id = $1 AND month = $2',
      [carry.employee_id, carry.from_month]
    )).rows[0];

    // 1. Source month: no longer carried; back to how it was before the carry.
    if (cur) {
      if (prev.current?.exists) {
        await client.query(
          `UPDATE employee_payroll_records SET
             carried_forward_to_next = 0, status = $1, cash_paid = $2, bank_paid = $3,
             paid_amount = $4, paid_date = $5
           WHERE employee_id = $6 AND month = $7`,
          [prev.current.status || 'Pending', num(prev.current.cash_paid), num(prev.current.bank_paid),
           num(prev.current.paid_amount), prev.current.paid_date || null, carry.employee_id, carry.from_month]
        );
      } else if (prev.current && prev.current.exists === false) {
        // The salary record was created by the carry itself: remove it so the month is
        // exactly as before. Payments live in employee_payroll_payments and are untouched.
        await client.query(
          'DELETE FROM employee_payroll_records WHERE employee_id = $1 AND month = $2',
          [carry.employee_id, carry.from_month]
        );
      } else {
        // Carry made before history was recorded: only remove the transfer.
        await client.query(
          'UPDATE employee_payroll_records SET carried_forward_to_next = 0 WHERE employee_id = $1 AND month = $2',
          [carry.employee_id, carry.from_month]
        );
      }
    }

    // The month is no longer Paid (or no longer exists): reopen its Khata.
    const restoredStatus = prev.current?.exists ? (prev.current.status || 'Pending') : (prev.current ? null : 'Paid');
    if (cur && cur.status === 'Paid' && restoredStatus !== 'Paid') {
      await revertEmployeeKhataForPayroll(client, carry.employee_id, carry.from_month, performedBy, req.user?.id);
    }

    // 2. Next month: take the transferred amount back out.
    let nextBefore = null;
    let nextAfter = null;
    const nextPayments = next ? (await client.query(
      'SELECT COUNT(*)::int AS n FROM employee_payroll_payments WHERE employee_id = $1 AND month = $2',
      [carry.employee_id, carry.to_month]
    )).rows[0].n : 0;
    if (next && prev.next?.created && next.status !== 'Paid' && nextPayments === 0) {
      // Next month's record only existed because of this carry: remove it.
      nextBefore = round2(next.last_month_balance);
      nextAfter = 0;
      await client.query(
        'DELETE FROM employee_payroll_records WHERE employee_id = $1 AND month = $2',
        [carry.employee_id, carry.to_month]
      );
    } else if (next) {
      nextBefore = round2(next.last_month_balance);
      nextAfter = prev.next?.exists ? round2(prev.next.last_month_balance) : 0;
      const diff = nextAfter - nextBefore;
      await client.query(
        `UPDATE employee_payroll_records SET
           last_month_balance = $1,
           total_adjustments = $2,
           net_salary = $3
         WHERE employee_id = $4 AND month = $5`,
        [nextAfter, round2(num(next.total_adjustments) + diff), round2(num(next.net_salary) + diff), carry.employee_id, carry.to_month]
      );
    }

    // 3. Keep the transaction, marked Reversed.
    const reversed = (await client.query(
      `UPDATE employee_carry_forwards
       SET status = 'Reversed', reversed_at = NOW(), reversed_by = $1, reversed_by_id = $2
       WHERE id = $3 AND status = 'Completed'
       RETURNING *`,
      [performedBy, req.user?.id || null, carry.id]
    )).rows[0];
    if (!reversed) throw new Error('Carry Forward was already reversed.');

    await recordSalaryAuditLog(client, {
      employee_id: carry.employee_id,
      month: carry.from_month,
      action: 'CARRY_FORWARD_DELETED',
      amount,
      previous_amount: amount,
      new_amount: 0,
      description: `${performedBy} deleted the Carry Forward of ${money(amount)} from ${carry.from_month} to ${carry.to_month} (made by ${carry.performed_by || 'SYSTEM'}). ${carry.to_month}'s carry forward went back to ${money(nextAfter ?? 0)}.`,
      details: {
        kind: 'carry',
        carry_forward_id: carry.id,
        info: [
          { label: 'Amount', value: amount },
          { label: 'From', value: carry.from_month },
          { label: 'To', value: carry.to_month },
          { label: 'Originally by', value: carry.performed_by || 'SYSTEM' }
        ],
        warnings,
        changes: diffRows([
          [`Carry forward in ${carry.to_month}`, nextBefore ?? 0, nextAfter ?? 0],
          [`Carried out of ${carry.from_month}`, amount, 0],
          ['Status', cur?.status || 'Pending', prev.current?.exists ? (prev.current.status || 'Pending') : (prev.current ? 'Pending' : cur?.status || 'Pending')]
        ])
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });

    await client.query('COMMIT');
    res.json({
      success: true,
      message: `Carry Forward of ${money(amount)} from ${carry.from_month} to ${carry.to_month} was deleted and reversed.`,
      carry_forward: formatCarryForward(reversed, 'out')
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST clear previous month carryover balance (Sets past balance to 0.00)
router.post('/clear-balance', authenticateToken, isAdmin, async (req, res) => {
  const { employee_id, month } = req.body;
  if (!employee_id || !month) {
    return res.status(400).json({ error: 'employee_id and month are required' });
  }
  if (rejectLockedSalaryMonth(res, month)) return;

  try { await ensureCarryForwardTable(); } catch (e) { return res.status(500).json({ error: e.message }); }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const [year, monthNum] = month.split('-').map(Number);
    let prevYear = year;
    let prevMonthNum = monthNum - 1;
    if (prevMonthNum === 0) {
      prevMonthNum = 12;
      prevYear = year - 1;
    }
    const prevMonthStr = `${prevYear}-${String(prevMonthNum).padStart(2, '0')}`;

    // Values before clearing, for the log
    const beforeEmp = (await client.query('SELECT COALESCE(advance_balance, 0) AS advance_balance FROM employees WHERE id = $1', [employee_id])).rows[0] || {};
    const beforeCur = (await client.query('SELECT last_month_balance, last_month_adjustment, advance_deduction FROM employee_payroll_records WHERE employee_id = $1 AND month = $2', [employee_id, month])).rows[0] || {};
    const beforePrev = (await client.query('SELECT net_salary, paid_amount FROM employee_payroll_records WHERE employee_id = $1 AND month = $2', [employee_id, prevMonthStr])).rows[0] || null;

    // 1. Settle previous month if record exists (so prevNet - prevPaid becomes 0)
    await client.query(`
      UPDATE employee_payroll_records 
      SET paid_amount = net_salary,
          cash_paid = net_salary,
          bank_paid = 0,
          status = 'Paid',
          carried_forward_to_next = 0
      WHERE employee_id = $1 AND month = $2
    `, [employee_id, prevMonthStr]);
    // The previous month's Carry Forward is settled too (kept in history as Cleared).
    await client.query(
      `UPDATE employee_carry_forwards SET status = 'Cleared', reversed_at = NOW(), reversed_by = $1, reversed_by_id = $2
       WHERE employee_id = $3 AND from_month = $4 AND status = 'Completed'`,
      [actorOf(req), req.user?.id || null, employee_id, prevMonthStr]
    );

    // 2. Set current month's last_month_balance, last_month_adjustment, and advance_deduction to 0
    await client.query(`
      UPDATE employee_payroll_records
      SET last_month_balance = 0,
          last_month_adjustment = 0,
          advance_deduction = 0
      WHERE employee_id = $1 AND month = $2
    `, [employee_id, month]);

    // 3. Clear Advance Balance (Loan) on employee master record to 0
    await client.query(`
      UPDATE employees 
      SET advance_balance = 0 
      WHERE id = $1
    `, [employee_id]);

    // 4. Also clear remaining loan / advance recurring adjustments
    await client.query(`
      UPDATE employee_recurring_adjustments
      SET remaining_amount = 0
      WHERE employee_id = $1 AND (
        type ILIKE '%advance%' OR type ILIKE '%loan%' OR 
        label ILIKE '%advance%' OR label ILIKE '%loan%' OR
        custom_label ILIKE '%advance%' OR custom_label ILIKE '%loan%'
      )
    `, [employee_id]);

    // 5. Audit log
    const performedBy = actorOf(req);
    const n = (v) => parseFloat(v || 0);
    const prevRemaining = beforePrev ? n(beforePrev.net_salary) - n(beforePrev.paid_amount) : 0;
    await recordSalaryAuditLog(client, {
      employee_id,
      month,
      action: 'BALANCE_CLEARED',
      amount: n(beforeCur.last_month_balance),
      previous_amount: n(beforeCur.last_month_balance),
      new_amount: 0,
      description: `${performedBy} cleared the previous month balance (${money(beforeCur.last_month_balance)}) and the loan balance (${money(beforeEmp.advance_balance)}).`,
      details: {
        kind: 'balance',
        changes: diffRows([
          ['Previous month remaining (this month)', n(beforeCur.last_month_balance), 0],
          ['Last month adjustment', n(beforeCur.last_month_adjustment), 0],
          ['Advance deduction', n(beforeCur.advance_deduction), 0],
          ['Loan / advance balance', n(beforeEmp.advance_balance), 0],
          ...(beforePrev ? [[`${prevMonthStr} remaining`, prevRemaining, 0]] : [])
        ])
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });

    await client.query('COMMIT');
    res.json({ success: true, message: 'Past balance and Advance Balance (Loan) cleared to 0.00' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ==================== PAYROLL PAYMENT LOGS (INSTALLMENTS) ====================

// GET payment logs for an employee and month
router.get('/payments/:employee_id/:month', authenticateToken, async (req, res) => {
  const { employee_id, month } = req.params;
  try {
    const result = await pool.query(
      'SELECT * FROM employee_payroll_payments WHERE employee_id = $1 AND month = $2 ORDER BY created_at ASC',
      [employee_id, month]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST record payment installment (Cash or Bank)
router.post('/payments', authenticateToken, async (req, res) => {
  const { employee_id, month, cash_amount, bank_amount, notes } = req.body;
  if (!employee_id || !month) {
    return res.status(400).json({ error: 'employee_id and month are required' });
  }
  if (rejectLockedSalaryMonth(res, month)) return;

  const isSalaryPayOp = isSalaryPayOperatorRole(req.user?.role);
  if (isSalaryPayOp) {
    const perms = await getSalaryPayOperatorPermissions(req.user.id);
    const payAllowed = perms.allowed_pay_months || [];
    if (perms.permission_type === 'view_only' && payAllowed.length === 0) {
      return res.status(403).json({ error: 'Permission denied: Salary Pay Operator is set to View Only and cannot process payments.' });
    }
    if (payAllowed.length > 0 && !payAllowed.includes(month)) {
      return res.status(403).json({ error: `Permission denied: You are not authorized to process payments for month ${month}.` });
    }
  }

  const cashVal = parseFloat(cash_amount || 0);
  const bankVal = parseFloat(bank_amount || 0);

  if (cashVal <= 0 && bankVal <= 0) {
    return res.status(400).json({ error: 'Please enter a valid Cash or Bank payment amount' });
  }

  const paidBy = actorOf(req);

  // The salary as the Payroll screen shows it now (Khata, adjustments and attendance
  // included). The saved record can be stale or missing (it used to be created with the
  // base salary), which left fully paid salaries Partial and their Khata never settled.
  let liveRow = null;
  try {
    const liveRows = await computeMonthlyPayrollReport(month, null, { employeeId: Number(employee_id), skipSync: true });
    liveRow = liveRows.find(r => Number(r.id) === Number(employee_id)) || null;
  } catch (liveErr) {
    console.error('Payment: live salary calculation failed, using the saved record:', liveErr.message);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Insert Cash payment log if > 0
    if (cashVal > 0) {
      await client.query(
        `INSERT INTO employee_payroll_payments (employee_id, month, payment_method, amount, paid_by, notes, created_at)
         VALUES ($1, $2, 'Cash', $3, $4, $5, NOW())`,
        [employee_id, month, cashVal, paidBy, notes || null]
      );
    }

    // 2. Insert Bank payment log if > 0
    if (bankVal > 0) {
      await client.query(
        `INSERT INTO employee_payroll_payments (employee_id, month, payment_method, amount, paid_by, notes, created_at)
         VALUES ($1, $2, 'Bank', $3, $4, $5, NOW())`,
        [employee_id, month, bankVal, paidBy, notes || null]
      );
    }

    // 3. Recalculate total cash & total bank from all payment logs for this employee & month
    const totalsRes = await client.query(
      `SELECT 
         COALESCE(SUM(CASE WHEN LOWER(payment_method) = 'cash' THEN amount ELSE 0 END), 0) as total_cash,
         COALESCE(SUM(CASE WHEN LOWER(payment_method) = 'bank' THEN amount ELSE 0 END), 0) as total_bank
       FROM employee_payroll_payments
       WHERE employee_id = $1 AND month = $2`,
      [employee_id, month]
    );

    const totalCash = parseFloat(totalsRes.rows[0].total_cash || 0);
    const totalBank = parseFloat(totalsRes.rows[0].total_bank || 0);
    const totalPaid = Math.round((totalCash + totalBank) * 100) / 100;

    // 4. Update or insert into employee_payroll_records
    const curRecordRes = await client.query(
      'SELECT * FROM employee_payroll_records WHERE employee_id = $1 AND month = $2',
      [employee_id, month]
    );

    let netSalary = 0;
    const savedRec = curRecordRes.rows[0];
    if (savedRec && savedRec.status === 'Paid') {
      netSalary = parseFloat(savedRec.net_salary || 0); // Paid salaries stay frozen
    } else if (liveRow) {
      netSalary = round2(liveRow.net_salary);
      if (savedRec) {
        await client.query(
          `UPDATE employee_payroll_records SET net_salary = $1, khata_deduction = $2, payable_salary = $3
           WHERE employee_id = $4 AND month = $5`,
          [netSalary, round2(liveRow.khata_deduction), round2(liveRow.payable_salary), employee_id, month]
        );
      }
    } else if (savedRec) {
      netSalary = parseFloat(savedRec.net_salary || 0);
    } else {
      const empRes = await client.query('SELECT salary FROM employees WHERE id = $1', [employee_id]);
      netSalary = parseFloat(empRes.rows[0]?.salary || 0);
    }

    const remainingBalance = Math.round((netSalary - totalPaid) * 100) / 100;
    const isOverpaid = totalPaid > netSalary;
    const overpaymentAmt = isOverpaid ? Math.round((totalPaid - netSalary) * 100) / 100 : 0;
    const isFull = totalPaid >= netSalary && netSalary > 0;
    const newStatus = isFull ? 'Paid' : (totalPaid > 0 ? 'Partial' : 'Pending');
    const paidDateExpr = (newStatus === 'Paid') ? 'COALESCE(paid_date, NOW())' : 'paid_date';
    const insertPaidDate = (newStatus === 'Paid') ? new Date() : null;

    if (curRecordRes.rows.length > 0) {
      await client.query(
        `UPDATE employee_payroll_records SET
           cash_paid = $1,
           bank_paid = $2,
           paid_amount = $3,
           status = $4,
           paid_date = ${paidDateExpr}
         WHERE employee_id = $5 AND month = $6`,
        [totalCash, totalBank, totalPaid, newStatus, employee_id, month]
      );
    } else {
      await client.query(
        `INSERT INTO employee_payroll_records (
           employee_id, month, base_salary, payable_salary, net_salary,
           cash_paid, bank_paid, paid_amount, status, paid_date, khata_deduction
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (employee_id, month) DO UPDATE SET
           cash_paid = EXCLUDED.cash_paid,
           bank_paid = EXCLUDED.bank_paid,
           paid_amount = EXCLUDED.paid_amount,
           status = EXCLUDED.status,
           paid_date = EXCLUDED.paid_date`,
        [
          employee_id, month,
          liveRow ? round2(liveRow.base_salary) : netSalary,
          liveRow ? round2(liveRow.payable_salary) : netSalary,
          netSalary,
          totalCash, totalBank, totalPaid, newStatus, insertPaidDate,
          liveRow ? round2(liveRow.khata_deduction) : 0
        ]
      );
    }

    // Auto-record Khata settlement if fully Paid and employee has Khata deduction
    if (newStatus === 'Paid' && curRecordRes.rows[0]?.status !== 'Paid') {
      await settleEmployeeKhataForPayroll(client, employee_id, month, parseFloat(curRecordRes.rows[0]?.khata_deduction || 0), paidBy, req.user?.id);
    }

    // 5. Write audit log entry: one SALARY_PAID entry per payment, whatever the methods
    const previousPaid = Math.round((totalPaid - cashVal - bankVal) * 100) / 100;
    const previousRemaining = Math.round((netSalary - previousPaid) * 100) / 100;
    const paidNow = Math.round((cashVal + bankVal) * 100) / 100;
    const methods = [cashVal > 0 ? `Cash ${money(cashVal)}` : null, bankVal > 0 ? `Card/Bank ${money(bankVal)}` : null].filter(Boolean).join(' + ');
    const statusBefore = curRecordRes.rows[0]?.status || 'Pending';
    await recordSalaryAuditLog(client, {
      employee_id,
      month,
      action: 'SALARY_PAID',
      amount: paidNow,
      previous_amount: previousRemaining,
      new_amount: remainingBalance,
      description: `${paidBy} paid ${money(paidNow)} (${methods}). Remaining ${money(previousRemaining)} → ${money(remainingBalance)}${isOverpaid ? ` (overpaid by ${money(overpaymentAmt)})` : ''}.`,
      details: {
        kind: 'payment',
        info: [
          { label: 'Total payable', value: netSalary },
          { label: 'Amount paid', value: paidNow },
          ...(cashVal > 0 ? [{ label: 'Paid by cash', value: cashVal }] : []),
          ...(bankVal > 0 ? [{ label: 'Paid by card / bank', value: bankVal }] : []),
          ...(isOverpaid ? [{ label: 'Overpaid', value: overpaymentAmt }] : [])
        ],
        changes: diffRows([
          ['Paid so far', previousPaid, totalPaid],
          ['Remaining', previousRemaining, remainingBalance],
          ['Status', statusBefore, newStatus]
        ])
      },
      performed_by: paidBy,
      performed_by_id: req.user?.id
    });

    // 6. Get all updated payment rows
    const allPaymentsRes = await client.query(
      'SELECT * FROM employee_payroll_payments WHERE employee_id = $1 AND month = $2 ORDER BY created_at ASC',
      [employee_id, month]
    );

    await client.query('COMMIT');
    res.json({
      success: true,
      message: isOverpaid
        ? `Payment of SAR ${Math.round((cashVal + bankVal) * 100) / 100} recorded with SAR ${overpaymentAmt.toFixed(2)} overpayment.`
        : `Payment of SAR ${Math.round((cashVal + bankVal) * 100) / 100} recorded by ${paidBy}`,
      current_cash_paid: cashVal,
      current_bank_paid: bankVal,
      current_paid_amount: Math.round((cashVal + bankVal) * 100) / 100,
      previous_paid_amount: Math.max(0, previousPaid),
      payments: allPaymentsRes.rows,
      cash_paid: totalCash,
      bank_paid: totalBank,
      paid_amount: totalPaid,
      remaining: remainingBalance,
      overpayment: overpaymentAmt,
      status: newStatus
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// DELETE a payment log entry
router.delete('/payments/:id', authenticateToken, async (req, res) => {
  const userRole = (req.user?.role || '').trim().toLowerCase();
  if (userRole === 'salary pay operator') {
    return res.status(403).json({ error: 'Salary Pay Operator is not authorized to delete payment records.' });
  }
  const { id } = req.params;
  const performedBy = actorOf(req);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const payRes = await client.query('SELECT * FROM employee_payroll_payments WHERE id = $1', [id]);
    if (payRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Payment record not found' });
    }

    const { employee_id, month, amount, payment_method } = payRes.rows[0];
    if (isSalaryMonthLocked(month)) {
      await client.query('ROLLBACK');
      return res.status(423).json({ error: salaryLockMessage(month), locked: true, month });
    }

    // Delete the entry
    await client.query('DELETE FROM employee_payroll_payments WHERE id = $1', [id]);

    // Recalculate totals
    const totalsRes = await client.query(
      `SELECT 
         COALESCE(SUM(CASE WHEN LOWER(payment_method) = 'cash' THEN amount ELSE 0 END), 0) as total_cash,
         COALESCE(SUM(CASE WHEN LOWER(payment_method) = 'bank' THEN amount ELSE 0 END), 0) as total_bank
       FROM employee_payroll_payments
       WHERE employee_id = $1 AND month = $2`,
      [employee_id, month]
    );

    const totalCash = parseFloat(totalsRes.rows[0].total_cash || 0);
    const totalBank = parseFloat(totalsRes.rows[0].total_bank || 0);
    const totalPaid = Math.round((totalCash + totalBank) * 100) / 100;

    const curRecRes = await client.query(
      'SELECT net_salary, status FROM employee_payroll_records WHERE employee_id = $1 AND month = $2 FOR UPDATE',
      [employee_id, month]
    );
    const netSalary = parseFloat(curRecRes.rows[0]?.net_salary || 0);
    const newStatus = (totalPaid >= netSalary && netSalary > 0) ? 'Paid' : (totalPaid > 0 ? 'Partial' : 'Pending');

    // Salary no longer fully paid: the Khata settled with it is reopened.
    if (curRecRes.rows[0]?.status === 'Paid' && newStatus !== 'Paid') {
      await revertEmployeeKhataForPayroll(client, employee_id, month, performedBy, req.user?.id);
    }

    await client.query(
      `UPDATE employee_payroll_records SET
         cash_paid = $1,
         bank_paid = $2,
         paid_amount = $3,
         status = $4
       WHERE employee_id = $5 AND month = $6`,
      [totalCash, totalBank, totalPaid, newStatus, employee_id, month]
    );

    // Record audit log entry (the deleted payment's details stay in the log)
    const deletedAmt = parseFloat(amount);
    const paidBefore = Math.round((totalPaid + deletedAmt) * 100) / 100;
    const remainingBefore = Math.round((netSalary - paidBefore) * 100) / 100;
    const remainingAfter = Math.round((netSalary - totalPaid) * 100) / 100;
    await recordSalaryAuditLog(client, {
      employee_id,
      month,
      action: 'PAYMENT_DELETED',
      amount: deletedAmt,
      previous_amount: remainingBefore,
      new_amount: remainingAfter,
      description: `${performedBy} deleted a ${payment_method} payment of ${money(deletedAmt)} (paid on ${new Date(payRes.rows[0].created_at).toISOString().slice(0, 10)} by ${payRes.rows[0].paid_by || 'unknown'}). Remaining ${money(remainingBefore)} → ${money(remainingAfter)}.`,
      details: {
        kind: 'payment',
        info: [
          { label: 'Deleted payment', value: deletedAmt },
          { label: 'Method', value: payment_method },
          { label: 'Originally paid by', value: payRes.rows[0].paid_by || '—' },
          { label: 'Total payable', value: netSalary }
        ],
        changes: diffRows([
          ['Paid so far', paidBefore, totalPaid],
          ['Remaining', remainingBefore, remainingAfter],
          ['Status', curRecRes.rows[0] ? (paidBefore >= netSalary && netSalary > 0 ? 'Paid' : (paidBefore > 0 ? 'Partial' : 'Pending')) : 'Pending', newStatus]
        ])
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });

    const allPaymentsRes = await client.query(
      'SELECT * FROM employee_payroll_payments WHERE employee_id = $1 AND month = $2 ORDER BY created_at ASC',
      [employee_id, month]
    );

    await client.query('COMMIT');
    res.json({
      success: true,
      message: 'Payment log deleted successfully',
      payments: allPaymentsRes.rows,
      cash_paid: totalCash,
      bank_paid: totalBank,
      paid_amount: totalPaid,
      status: newStatus
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST /api/payroll/records/clear - Bulk clear/delete salary records
router.post('/records/clear', authenticateToken, async (req, res) => {
  const role = req.user?.role?.trim().toLowerCase();
  const allowedRoles = ['admin', 'developer', 'management', 'hr manager'];
  if (!allowedRoles.includes(role)) {
    return res.status(403).json({ error: 'Unauthorized: Admin or Management access required' });
  }

  const { scope, month } = req.body;
  if (!scope || !['current_month', 'previous_months', 'all'].includes(scope)) {
    return res.status(400).json({ error: 'Invalid scope. Must be "current_month", "previous_months", or "all".' });
  }

  if ((scope === 'current_month' || scope === 'previous_months') && !month) {
    return res.status(400).json({ error: 'Month parameter is required for the chosen scope.' });
  }
  if ((scope === 'current_month' || scope === 'previous_months') && rejectLockedSalaryMonth(res, month)) return;
  // Bulk clearing only reaches months inside the editing window; locked months stay as they are.
  const lockFloor = editableWindow().earliest;

  const performedBy = actorOf(req);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    let deletedPaymentsCount = 0;
    let deletedRecordsCount = 0;
    let message = '';

    if (scope === 'current_month') {
      // 1. Calculate next month to reset any carry forward balance that was pushed
      const [year, monthNum] = month.split('-').map(Number);
      let nextYear = year;
      let nextMonthNum = monthNum + 1;
      if (nextMonthNum > 12) {
        nextMonthNum = 1;
        nextYear = year + 1;
      }
      const nextMonthStr = `${nextYear}-${String(nextMonthNum).padStart(2, '0')}`;

      // Reset next month's last_month_balance
      await client.query(`
        UPDATE employee_payroll_records
        SET last_month_balance = 0
        WHERE month = $1
      `, [nextMonthStr]);

      // 2. Delete all payments for this month
      const payDel = await client.query('DELETE FROM employee_payroll_payments WHERE month = $1', [month]);
      deletedPaymentsCount = payDel.rowCount || 0;

      // 3. Delete saved payroll records for this month (GET /calculate will compute fresh live data)
      const recDel = await client.query('DELETE FROM employee_payroll_records WHERE month = $1', [month]);
      deletedRecordsCount = recDel.rowCount || 0;

      // 4. Record audit log entry
      await recordSalaryAuditLog(client, {
        month,
        action: 'MONTH_RECORDS_CLEARED',
        description: `${performedBy} cleared all salary records (${deletedRecordsCount} records, ${deletedPaymentsCount} payments) for month ${month}`,
        performed_by: performedBy
      });

      message = `Successfully cleared ${deletedRecordsCount} salary records and ${deletedPaymentsCount} payments for ${month}. Calculations reset cleanly.`;
    } else if (scope === 'previous_months') {
      // Delete all payments prior to this month
      const payDel = await client.query('DELETE FROM employee_payroll_payments WHERE month < $1 AND month >= $2', [month, lockFloor]);
      deletedPaymentsCount = payDel.rowCount || 0;

      // Delete all records prior to this month (locked months are kept)
      const recDel = await client.query('DELETE FROM employee_payroll_records WHERE month < $1 AND month >= $2', [month, lockFloor]);
      deletedRecordsCount = recDel.rowCount || 0;

      // Reset current month's last_month_balance to 0 so past balances do not carry over
      await client.query(`
        UPDATE employee_payroll_records
        SET last_month_balance = 0
        WHERE month = $1
      `, [month]);

      // Record audit log entry
      await recordSalaryAuditLog(client, {
        month,
        action: 'PREVIOUS_RECORDS_DELETED',
        description: `${performedBy} deleted salary records (${deletedRecordsCount} records, ${deletedPaymentsCount} payments) from ${lockFloor} up to (not including) ${month}; months before ${lockFloor} are locked and were kept`,
        performed_by: performedBy
      });

      message = `Successfully deleted ${deletedRecordsCount} previous records and ${deletedPaymentsCount} previous payments prior to ${month}. Months before ${lockFloor} are permanently locked and were not changed.`;
    } else if (scope === 'all') {
      // Delete all payments across all months
      const payDel = await client.query('DELETE FROM employee_payroll_payments WHERE month >= $1', [lockFloor]);
      deletedPaymentsCount = payDel.rowCount || 0;

      // Delete records in every editable month (locked months are kept)
      const recDel = await client.query('DELETE FROM employee_payroll_records WHERE month >= $1', [lockFloor]);
      deletedRecordsCount = recDel.rowCount || 0;

      // Record audit log entry
      await recordSalaryAuditLog(client, {
        action: 'ALL_SALARY_RECORDS_WIPED',
        description: `${performedBy} wiped salary records (${deletedRecordsCount} records, ${deletedPaymentsCount} payments) from ${lockFloor} onward; months before ${lockFloor} are locked and were kept`,
        performed_by: performedBy
      });

      message = `Successfully deleted ${deletedRecordsCount} salary records and ${deletedPaymentsCount} payments from ${lockFloor} onward. Months before ${lockFloor} are permanently locked and were not changed.`;
    }

    await client.query('COMMIT');
    res.json({
      success: true,
      message,
      scope,
      month,
      deleted_payments: deletedPaymentsCount,
      deleted_records: deletedRecordsCount
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST batch update employee base salaries
router.post('/salaries/batch', authenticateToken, isAdmin, async (req, res) => {
  const { salaries, month } = req.body;
  if (!Array.isArray(salaries)) {
    return res.status(400).json({ error: 'Salaries array is required' });
  }

  const performedBy = actorOf(req);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const item of salaries) {
      if (item.employee_id && item.base_salary !== undefined && item.base_salary !== '') {
        const val = parseFloat(item.base_salary);
        const curEmp = await client.query('SELECT name, employee_id, salary FROM employees WHERE id = $1', [item.employee_id]);
        const oldSal = curEmp.rows.length > 0 ? parseFloat(curEmp.rows[0].salary || 0) : 0;
        await client.query('UPDATE employees SET salary = $1 WHERE id = $2', [val, item.employee_id]);
        await client.query(
          `INSERT INTO employee_payroll_settings (employee_id, base_salary)
           VALUES ($1, $2)
           ON CONFLICT (employee_id) DO UPDATE SET base_salary = $2`,
          [item.employee_id, val]
        );
        if (Math.round(oldSal * 100) !== Math.round(val * 100)) {
          await recordSalaryAuditLog(client, {
            employee_id: item.employee_id,
            employee_name: curEmp.rows[0]?.name,
            employee_code: curEmp.rows[0]?.employee_id,
            month: isValidMonthStr(month) ? month : getKsaCurrentMonthStr(),
            action: 'SALARY_UPDATED',
            amount: val,
            previous_amount: oldSal,
            new_amount: val,
            description: `${performedBy} changed the base salary ${money(oldSal)} → ${money(val)} (bulk update).`,
            details: { kind: 'salary', source: 'Bulk salary update', changes: diffRows([['Base salary (monthly)', oldSal, val]]) },
            performed_by: performedBy,
            performed_by_id: req.user?.id
          });
        }
      }
    }
    await client.query('COMMIT');
    res.json({ message: 'Salaries updated successfully' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// GET all payroll adjustment types
router.get('/adjustment-types', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM payroll_adjustment_types ORDER BY created_at ASC');
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST new payroll adjustment type
router.post('/adjustment-types', authenticateToken, isAdmin, async (req, res) => {
  const { label, type, action } = req.body;
  if (!label || !type || !action) {
    return res.status(400).json({ error: 'Label, type, and action are required' });
  }
  try {
    const result = await pool.query(
      'INSERT INTO payroll_adjustment_types (label, type, action) VALUES ($1, $2, $3) RETURNING *',
      [label, type, action]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'An adjustment type with this label already exists' });
    }
    res.status(500).json({ error: err.message });
  }
});

// PUT edit payroll adjustment type
router.put('/adjustment-types/:id', authenticateToken, isAdmin, async (req, res) => {
  const { label } = req.body;
  if (!label) return res.status(400).json({ error: 'Label is required' });
  try {
    const result = await pool.query(
      'UPDATE payroll_adjustment_types SET label = $1 WHERE id = $2 RETURNING *',
      [label, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Adjustment type not found' });
    res.json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'An adjustment type with this label already exists' });
    }
    res.status(500).json({ error: err.message });
  }
});

// DELETE payroll adjustment type
router.delete('/adjustment-types/:id', authenticateToken, isAdmin, async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM payroll_adjustment_types WHERE id = $1 RETURNING *', [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Adjustment type not found' });
    res.json({ message: 'Deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST add advance to employee
router.post('/advance/:employee_id', authenticateToken, isAdmin, async (req, res) => {
  const { amount, monthly_deduction } = req.body;
  if (!amount || isNaN(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Valid amount is required' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      'UPDATE employees SET advance_balance = COALESCE(advance_balance, 0) + $1 WHERE id = $2 RETURNING advance_balance',
      [parseFloat(amount), req.params.employee_id]
    );
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Employee not found' });
    }

    if (monthly_deduction && parseFloat(monthly_deduction) > 0) {
      const today = new Date().toISOString().split('T')[0];
      await client.query(
        `INSERT INTO employee_recurring_adjustments 
         (employee_id, type, custom_label, amount, action_type, remaining_amount, principal_amount, start_date) 
         VALUES ($1, 'Advance Recovery', 'Monthly Cut', $2, 'Deduct', $3, $3, $4)`,
        [req.params.employee_id, parseFloat(monthly_deduction), parseFloat(amount), today]
      );
    }

    const performedBy = actorOf(req);
    const advMonth = getKsaCurrentMonthStr();
    await recordSalaryAuditLog(client, {
      employee_id: req.params.employee_id,
      month: advMonth,
      action: 'LOAN_GIVEN',
      amount: parseFloat(amount),
      previous_amount: parseFloat(result.rows[0].advance_balance) - parseFloat(amount),
      new_amount: parseFloat(result.rows[0].advance_balance),
      description: `${performedBy} gave a loan of ${money(amount)}${monthly_deduction ? `, recovered ${money(monthly_deduction)} per month` : ''}.`,
      details: {
        kind: 'adjustment',
        info: [
          { label: 'Loan amount given', value: parseFloat(amount) },
          ...(monthly_deduction ? [{ label: 'Monthly recovery', value: parseFloat(monthly_deduction) }] : [])
        ],
        changes: diffRows([['Loan / advance balance', parseFloat(result.rows[0].advance_balance) - parseFloat(amount), parseFloat(result.rows[0].advance_balance)]])
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });

    await client.query('COMMIT');
    res.json({ advance_balance: result.rows[0].advance_balance });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// GET recurring adjustments for an employee
router.get('/recurring-adjustments/:employee_id', authenticateToken, async (req, res) => {
  try {
    const { month } = req.query;
    let query = 'SELECT * FROM employee_recurring_adjustments WHERE employee_id = $1';
    const params = [req.params.employee_id];

    if (month) {
      params.push(month);
      query += ` AND TO_CHAR(COALESCE(start_date, created_at::date), 'YYYY-MM') <= $2 
                 AND (end_date IS NULL OR TO_CHAR(end_date, 'YYYY-MM') >= $2)`;
    }

    query += ' ORDER BY created_at DESC';

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST new recurring adjustment
router.post('/recurring-adjustments', authenticateToken, isAdmin, async (req, res) => {
  const { employee_id, type, custom_label, amount, amount_type, action_type, remaining_amount, start_date, notes } = req.body;
  if (!employee_id || !type || !amount || !action_type) {
    return res.status(400).json({ error: 'Missing required fields' });
  }
  const startDate = start_date || new Date().toISOString().split('T')[0];
  const logMonth = String(startDate).substring(0, 7);
  if (rejectLockedSalaryMonth(res, logMonth)) return;
  const before = await getSalarySnapshot(employee_id, logMonth);
  const client = await pool.connect();
  try {
    await pool.query('ALTER TABLE employee_recurring_adjustments ADD COLUMN IF NOT EXISTS notes TEXT');
    await ensureRecurringPrincipalColumn();
    await client.query('BEGIN');
    // The total limit entered when the adjustment is created is the amount handed over (for loans).
    const result = await client.query(
      `INSERT INTO employee_recurring_adjustments 
       (employee_id, type, custom_label, amount, amount_type, action_type, remaining_amount, principal_amount, start_date, notes) 
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9) RETURNING *`,
      [employee_id, type, custom_label, parseFloat(amount), amount_type || 'Fixed', action_type, remaining_amount ? parseFloat(remaining_amount) : null, startDate, notes || '']
    );
    const created = result.rows[0];
    const performedBy = actorOf(req);
    const action = adjustmentAddAction(created, true);
    const loanAmount = action === 'LOAN_GIVEN' ? parseFloat(created.remaining_amount) : null;
    const logId = await recordSalaryAuditLog(client, {
      employee_id,
      month: logMonth,
      action,
      amount: loanAmount !== null ? loanAmount : parseFloat(amount),
      previous_amount: 0,
      new_amount: parseFloat(amount),
      description: action === 'LOAN_GIVEN'
        ? `${performedBy} gave a loan of ${money(loanAmount)}, recovered ${money(amount)} per month from ${logMonth}.`
        : `${performedBy} added monthly ${adjustmentName(created)} (${action_type === 'Deduct' ? 'deduction' : 'addition'}) of ${money(amount)} from ${logMonth}${notes ? ` — ${notes}` : ''}.`,
      details: {
        kind: 'adjustment',
        info: [
          ...(loanAmount !== null ? [{ label: 'Loan amount given', value: loanAmount }] : []),
          ...adjustmentInfo(created, true),
          { label: 'Starts', value: logMonth }
        ],
        changes: diffRows([['Monthly amount', 0, parseFloat(amount)]]),
        salary_before: before
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });
    await client.query('COMMIT');
    res.status(201).json(created);
    attachSalaryAfter(logId, employee_id, logMonth);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// DELETE recurring adjustment
router.delete('/recurring-adjustments/:id', authenticateToken, isAdmin, async (req, res) => {
  if (rejectLockedSalaryMonth(res, isValidMonthStr(req.query.month) ? req.query.month : null)) return;
  let before = null;
  let pre = null;
  try {
    pre = (await pool.query(
      `SELECT employee_id, TO_CHAR(COALESCE(start_date, created_at::date), 'YYYY-MM') AS start_month
       FROM employee_recurring_adjustments WHERE id = $1`, [req.params.id])).rows[0] || null;
    if (pre) before = await getSalarySnapshot(pre.employee_id, isValidMonthStr(req.query.month) ? req.query.month : pre.start_month);
  } catch (preErr) {
    console.error('Salary snapshot before delete failed:', preErr.message);
  }
  const client = await pool.connect();
  try {
    await ensureRecurringPrincipalColumn();
    await client.query('BEGIN');
    const result = await removeRecurringFromMonth(client, req.params.id, req.query.month);
    if (!result) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Not found' });
    }
    const logMonth = isValidMonthStr(req.query.month) ? req.query.month : result.start_month;
    const performedBy = actorOf(req);
    const amt = parseFloat(result.amount);
    const logId = await recordSalaryAuditLog(client, {
      employee_id: result.employee_id,
      month: logMonth,
      action: 'ADJUSTMENT_DELETED',
      amount: amt,
      previous_amount: amt,
      new_amount: 0,
      description: result.removed
        ? `${performedBy} deleted monthly ${adjustmentName(result)} of ${money(amt)}.`
        : `${performedBy} stopped monthly ${adjustmentName(result)} of ${money(amt)} from ${logMonth}; earlier months keep it.`,
      details: {
        kind: 'adjustment',
        info: [
          ...adjustmentInfo(result, true),
          { label: 'Applied since', value: result.start_month },
          { label: 'Effect', value: result.removed ? 'Deleted' : `Stopped from ${logMonth}` }
        ],
        changes: diffRows([['Monthly amount', amt, 0]]),
        deleted_record: { ...result, removed: undefined },
        salary_before: before
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });
    await client.query('COMMIT');
    res.json({
      message: result.removed ? 'Deleted successfully' : `Stopped from ${req.query.month}; earlier months are unchanged`
    });
    attachSalaryAfter(logId, result.employee_id, logMonth);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT (Edit) recurring adjustment
router.put('/recurring-adjustments/:id', authenticateToken, isAdmin, async (req, res) => {
  const { custom_label, amount, action_type, remaining_amount, notes, month } = req.body;
  if (rejectLockedSalaryMonth(res, isValidMonthStr(month) ? month : null)) return;
  let before = null;
  try {
    const pre = (await pool.query(
      `SELECT employee_id, TO_CHAR(COALESCE(start_date, created_at::date), 'YYYY-MM') AS start_month
       FROM employee_recurring_adjustments WHERE id = $1`, [req.params.id])).rows[0];
    if (pre) before = await getSalarySnapshot(pre.employee_id, isValidMonthStr(month) ? month : pre.start_month);
  } catch (preErr) {
    console.error('Salary snapshot before edit failed:', preErr.message);
  }
  const client = await pool.connect();
  try {
    await ensureRecurringPrincipalColumn();
    await client.query('BEGIN');
    const old = await loadRecurringForChange(client, req.params.id);
    if (!old) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Not found' });
    }
    const row = await updateRecurringFromMonth(client, req.params.id, month, {
      custom_label,
      amount: parseFloat(amount),
      action_type,
      remaining_amount: remaining_amount ? parseFloat(remaining_amount) : null,
      notes: notes || ''
    });
    const logMonth = isValidMonthStr(month) ? month : old.start_month;
    const performedBy = actorOf(req);
    const oldAmt = parseFloat(old.amount);
    const newAmt = parseFloat(row.amount);
    const logId = await recordSalaryAuditLog(client, {
      employee_id: old.employee_id,
      month: logMonth,
      action: 'ADJUSTMENT_EDITED',
      amount: newAmt,
      previous_amount: oldAmt,
      new_amount: newAmt,
      description: `${performedBy} edited monthly ${adjustmentName(row)}: ${money(oldAmt)} → ${money(newAmt)} (${newAmt - oldAmt >= 0 ? '+' : '-'}${money(Math.abs(newAmt - oldAmt))}) from ${logMonth}.`,
      details: {
        kind: 'adjustment',
        info: [
          ...adjustmentInfo(row, true),
          { label: 'Applies from', value: logMonth },
          ...(row.id !== old.id ? [{ label: 'Earlier months', value: `Unchanged at ${money(oldAmt)}` }] : [])
        ],
        changes: diffRows([
          ['Adjustment', adjustmentName(old), adjustmentName(row)],
          ['Direction', old.action_type, row.action_type],
          ['Monthly amount', oldAmt, newAmt],
          ['Total limit / remaining', old.remaining_amount === null ? '—' : parseFloat(old.remaining_amount), row.remaining_amount === null ? '—' : parseFloat(row.remaining_amount)],
          ['Note', old.notes || '', row.notes || '']
        ]),
        salary_before: before
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });
    await client.query('COMMIT');
    res.json(row);
    attachSalaryAfter(logId, old.employee_id, logMonth);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Shared handler for POST financial adjustments
const handlePostFinancialAdjustment = async (req, res) => {
  const { employee_id, type, custom_label, amount, action_type, date, notes } = req.body;
  if (!employee_id || !type || !amount || !action_type) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const logMonth = String(date || new Date().toISOString().split('T')[0]).substring(0, 7);
  if (rejectLockedSalaryMonth(res, logMonth)) return;
  const before = await getSalarySnapshot(employee_id, logMonth);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const result = await client.query(
      `INSERT INTO employee_financial_adjustments (employee_id, type, custom_label, amount, action_type, date, notes) 
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [employee_id, type, custom_label, parseFloat(amount), action_type, date || new Date().toISOString().split('T')[0], notes || '']
    );

    const isLoanOrAdv = type === 'Advance Salary / Loan' || custom_label === 'Advance Salary / Loan' || custom_label === 'This M. Adv' || custom_label === 'Advance';
    if (isLoanOrAdv) {
      if (action_type === 'Give' || action_type === 'Add') {
        await client.query(
          'UPDATE employees SET advance_balance = COALESCE(advance_balance, 0) + $1 WHERE id = $2',
          [parseFloat(amount), employee_id]
        );
      } else if (action_type === 'Deduct') {
        await client.query(
          'UPDATE employees SET advance_balance = GREATEST(COALESCE(advance_balance, 0) - $1, 0) WHERE id = $2',
          [parseFloat(amount), employee_id]
        );
      }
    }

    const performedBy = actorOf(req);
    const created = result.rows[0];
    const logId = await recordSalaryAuditLog(client, {
      employee_id,
      month: logMonth,
      action: adjustmentAddAction(created, false),
      amount: parseFloat(amount),
      previous_amount: 0,
      new_amount: parseFloat(amount),
      description: `${performedBy} added ${adjustmentName(created)} (${action_type === 'Deduct' ? 'deduction' : 'addition'}) of ${money(amount)} for ${logMonth}${notes ? ` — ${notes}` : ''}.`,
      details: {
        kind: 'adjustment',
        info: adjustmentInfo(created, false),
        changes: diffRows([['Amount', 0, parseFloat(amount)]]),
        salary_before: before
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });

    await client.query('COMMIT');
    res.status(201).json(result.rows[0]);
    attachSalaryAfter(logId, employee_id, logMonth);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
};

// Shared handler for DELETE financial adjustments
const handleDeleteFinancialAdjustment = async (req, res) => {
  try {
    const pre = await pool.query('SELECT employee_id, date FROM employee_financial_adjustments WHERE id = $1', [req.params.id]);
    if (pre.rows[0]) {
      const d = pre.rows[0].date;
      const m = d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : String(d || '').substring(0, 7);
      if (rejectLockedSalaryMonth(res, m)) return;
      req._salaryBefore = await getSalarySnapshot(pre.rows[0].employee_id, m);
    }
  } catch (preErr) {
    console.error('Salary snapshot before delete failed:', preErr.message);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const check = await client.query('SELECT * FROM employee_financial_adjustments WHERE id = $1', [req.params.id]);
    if (check.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Adjustment not found' });
    }

    const adj = check.rows[0];

    const isLoanOrAdv = adj.type === 'Advance Salary / Loan' || adj.custom_label === 'Advance Salary / Loan' || adj.custom_label === 'This M. Adv' || adj.custom_label === 'Advance';
    if (isLoanOrAdv) {
      if (adj.action_type === 'Give' || adj.action_type === 'Add') {
        await client.query(
          'UPDATE employees SET advance_balance = GREATEST(COALESCE(advance_balance, 0) - $1, 0) WHERE id = $2',
          [adj.amount, adj.employee_id]
        );
      } else if (adj.action_type === 'Deduct') {
        await client.query(
          'UPDATE employees SET advance_balance = COALESCE(advance_balance, 0) + $1 WHERE id = $2',
          [adj.amount, adj.employee_id]
        );
      }
    }

    // Logged before the row is deleted, so the deleted adjustment stays in the log.
    const performedBy = actorOf(req);
    const delMonth = (adj.date ? (adj.date instanceof Date ? `${adj.date.getFullYear()}-${String(adj.date.getMonth() + 1).padStart(2, '0')}` : String(adj.date).substring(0, 7)) : new Date().toISOString().substring(0, 7));
    const logId = await recordSalaryAuditLog(client, {
      employee_id: adj.employee_id,
      month: delMonth,
      action: 'ADJUSTMENT_DELETED',
      amount: parseFloat(adj.amount),
      previous_amount: parseFloat(adj.amount),
      new_amount: 0,
      description: `${performedBy} deleted ${adjustmentName(adj)} (${adj.action_type === 'Deduct' ? 'deduction' : 'addition'}) of ${money(adj.amount)}${adj.notes ? ` — ${adj.notes}` : ''}.`,
      details: {
        kind: 'adjustment',
        info: adjustmentInfo(adj, false),
        changes: diffRows([['Amount', parseFloat(adj.amount), 0]]),
        deleted_record: adj,
        salary_before: req._salaryBefore || null
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });

    await client.query('DELETE FROM employee_financial_adjustments WHERE id = $1', [req.params.id]);

    await client.query('COMMIT');
    res.json({ message: 'Deleted successfully' });
    attachSalaryAfter(logId, adj.employee_id, delMonth);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
};

// Shared handler for PUT financial adjustments
const handlePutFinancialAdjustment = async (req, res) => {
  const { type, custom_label, action_type, amount, date, notes } = req.body;
  let before = null;
  if (date && rejectLockedSalaryMonth(res, monthOfDate(date))) return;
  try {
    const pre = await pool.query('SELECT employee_id, date FROM employee_financial_adjustments WHERE id = $1', [req.params.id]);
    if (pre.rows[0]) {
      const d = pre.rows[0].date;
      const m = d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : String(d || '').substring(0, 7);
      if (rejectLockedSalaryMonth(res, m)) return;
      before = await getSalarySnapshot(pre.rows[0].employee_id, m);
    }
  } catch (preErr) {
    console.error('Salary snapshot before edit failed:', preErr.message);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const check = await client.query('SELECT * FROM employee_financial_adjustments WHERE id = $1', [req.params.id]);
    if (check.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Adjustment not found' });
    }
    const oldAdj = check.rows[0];
    const employee_id = oldAdj.employee_id;

    const oldIsLoanOrAdv = oldAdj.type === 'Advance Salary / Loan' || oldAdj.custom_label === 'Advance Salary / Loan' || oldAdj.custom_label === 'This M. Adv' || oldAdj.custom_label === 'Advance';
    if (oldIsLoanOrAdv) {
      if (oldAdj.action_type === 'Give' || oldAdj.action_type === 'Add') {
        await client.query('UPDATE employees SET advance_balance = GREATEST(COALESCE(advance_balance, 0) - $1, 0) WHERE id = $2', [oldAdj.amount, employee_id]);
      } else if (oldAdj.action_type === 'Deduct') {
        await client.query('UPDATE employees SET advance_balance = COALESCE(advance_balance, 0) + $1 WHERE id = $2', [oldAdj.amount, employee_id]);
      }
    }

    const updatedType = type || oldAdj.type;
    const updatedCustomLabel = custom_label !== undefined ? custom_label : oldAdj.custom_label;
    const updatedActionType = action_type || oldAdj.action_type;
    const updatedAmount = amount !== undefined ? parseFloat(amount) : oldAdj.amount;
    const updatedDate = date || oldAdj.date;
    const updatedNotes = notes !== undefined ? notes : oldAdj.notes;

    const result = await client.query(
      'UPDATE employee_financial_adjustments SET type=$1, custom_label=$2, action_type=$3, amount=$4, date=$5, notes=$6 WHERE id=$7 RETURNING *',
      [updatedType, updatedCustomLabel || null, updatedActionType, updatedAmount, updatedDate, updatedNotes || null, req.params.id]
    );

    const newIsLoanOrAdv = updatedType === 'Advance Salary / Loan' || updatedCustomLabel === 'Advance Salary / Loan' || updatedCustomLabel === 'This M. Adv' || updatedCustomLabel === 'Advance';
    if (newIsLoanOrAdv) {
      if (updatedActionType === 'Give' || updatedActionType === 'Add') {
        await client.query('UPDATE employees SET advance_balance = COALESCE(advance_balance, 0) + $1 WHERE id = $2', [updatedAmount, employee_id]);
      } else if (updatedActionType === 'Deduct') {
        await client.query('UPDATE employees SET advance_balance = GREATEST(COALESCE(advance_balance, 0) - $1, 0) WHERE id = $2', [updatedAmount, employee_id]);
      }
    }

    const performedBy = actorOf(req);
    const updated = result.rows[0];
    const ud = updated.date;
    const editMonth = ud instanceof Date ? `${ud.getFullYear()}-${String(ud.getMonth() + 1).padStart(2, '0')}` : String(ud || '').substring(0, 7);
    const oldAmt = parseFloat(oldAdj.amount);
    const logId = await recordSalaryAuditLog(client, {
      employee_id,
      month: editMonth,
      action: 'ADJUSTMENT_EDITED',
      amount: parseFloat(updatedAmount),
      previous_amount: oldAmt,
      new_amount: parseFloat(updatedAmount),
      description: `${performedBy} edited ${adjustmentName(updated)}: ${money(oldAmt)} → ${money(updatedAmount)} (${parseFloat(updatedAmount) - oldAmt >= 0 ? '+' : '-'}${money(Math.abs(parseFloat(updatedAmount) - oldAmt))}).`,
      details: {
        kind: 'adjustment',
        info: adjustmentInfo(updated, false),
        changes: diffRows([
          ['Adjustment', adjustmentName(oldAdj), adjustmentName(updated)],
          ['Direction', oldAdj.action_type, updatedActionType],
          ['Amount', oldAmt, parseFloat(updatedAmount)],
          ['Note', oldAdj.notes || '', updatedNotes || '']
        ]),
        salary_before: before
      },
      performed_by: performedBy,
      performed_by_id: req.user?.id
    });

    await client.query('COMMIT');
    res.json(result.rows[0]);
    attachSalaryAfter(logId, employee_id, editMonth);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
};

// POST financial adjustments (supports both /financial-adjustments and /adjustments)
router.post('/financial-adjustments', authenticateToken, isAdmin, handlePostFinancialAdjustment);
router.post('/adjustments', authenticateToken, isAdmin, handlePostFinancialAdjustment);

// DELETE financial adjustments
router.delete('/financial-adjustments/:id', authenticateToken, isAdmin, handleDeleteFinancialAdjustment);
router.delete('/adjustments/:id', authenticateToken, isAdmin, handleDeleteFinancialAdjustment);

// PUT financial adjustments
router.put('/financial-adjustments/:id', authenticateToken, isAdmin, handlePutFinancialAdjustment);
router.put('/adjustments/:id', authenticateToken, isAdmin, handlePutFinancialAdjustment);

// GET financial adjustments for an employee
router.get('/adjustments/:employee_id', authenticateToken, async (req, res) => {
  try {
    const { month } = req.query;
    let query = 'SELECT * FROM employee_financial_adjustments WHERE employee_id = $1';
    const params = [req.params.employee_id];

    if (month) {
      params.push(month);
      query += ` AND TO_CHAR(COALESCE(date, created_at::date), 'YYYY-MM') = $2`;
    }

    query += ' ORDER BY date DESC, created_at DESC';

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Alias for financial adjustments
router.get('/financial-adjustments/:employee_id', authenticateToken, async (req, res) => {
  try {
    const { month } = req.query;
    let query = 'SELECT * FROM employee_financial_adjustments WHERE employee_id = $1';
    const params = [req.params.employee_id];

    if (month) {
      params.push(month);
      query += ` AND TO_CHAR(COALESCE(date, created_at::date), 'YYYY-MM') = $2`;
    }

    query += ' ORDER BY date DESC, created_at DESC';

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET recurring adjustments for an employee
router.get('/recurring/:employee_id', authenticateToken, async (req, res) => {
  try {
    const { month } = req.query;
    let query = 'SELECT * FROM employee_recurring_adjustments WHERE employee_id = $1';
    const params = [req.params.employee_id];

    if (month) {
      params.push(month);
      query += ` AND TO_CHAR(COALESCE(start_date, created_at::date), 'YYYY-MM') <= $2 
                 AND (end_date IS NULL OR TO_CHAR(end_date, 'YYYY-MM') >= $2)`;
    }

    query += ' ORDER BY created_at DESC';

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST recurring adjustment
router.post('/recurring', authenticateToken, isAdmin, async (req, res) => {
  const { employee_id, type, label, action_type, amount_type, amount, total_amount } = req.body;
  try {
    const tAmount = total_amount ? parseFloat(total_amount) : null;
    const result = await pool.query(
      'INSERT INTO employee_recurring_adjustments (employee_id, type, label, action_type, amount_type, amount, total_amount, remaining_amount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *',
      [employee_id, type, label || null, action_type, amount_type, parseFloat(amount), tAmount, tAmount]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT recurring adjustment
router.put('/recurring/:id', authenticateToken, isAdmin, async (req, res) => {
  const { type, label, action_type, amount_type, amount, total_amount, remaining_amount } = req.body;
  try {
    const tAmount = total_amount !== undefined ? (total_amount ? parseFloat(total_amount) : null) : undefined;
    const rAmount = remaining_amount !== undefined ? (remaining_amount ? parseFloat(remaining_amount) : null) : undefined;
    
    let query = 'UPDATE employee_recurring_adjustments SET type=$1, label=$2, action_type=$3, amount_type=$4, amount=$5';
    let params = [type, label || null, action_type, amount_type, parseFloat(amount)];
    
    if (tAmount !== undefined) {
      params.push(tAmount);
      query += `, total_amount=$${params.length}`;
    }
    if (rAmount !== undefined) {
      params.push(rAmount);
      query += `, remaining_amount=$${params.length}`;
    }
    
    params.push(req.params.id);
    query += ` WHERE id=$${params.length} RETURNING *`;
    
    const result = await pool.query(query, params);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE recurring adjustment
router.delete('/recurring/:id', authenticateToken, isAdmin, async (req, res) => {
  try {
    await pool.query('DELETE FROM employee_recurring_adjustments WHERE id = $1', [req.params.id]);
    res.json({ message: 'Deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET all payment records across employees (for Spreadsheet / Audit)
router.get('/payments-all', authenticateToken, async (req, res) => {
  const { month, employee_id } = req.query;
  try {
    let query = `
      SELECT p.*, e.name as employee_name, e.employee_id as employee_code, e.branch, e.role
      FROM employee_payroll_payments p
      JOIN employees e ON p.employee_id = e.id
      WHERE 1=1
    `;
    const params = [];
    if (month) {
      params.push(month);
      query += ' AND p.month = $' + params.length;
    }
    if (employee_id) {
      params.push(employee_id);
      query += ' AND p.employee_id = $' + params.length;
    }
    query += ' ORDER BY p.created_at DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error in /payments-all:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET salary register: the saved salary record of every employee and month (read-only).
// One row per employee per month, straight from employee_payroll_records, so it shows
// exactly what was saved. Remaining = net - paid - carried forward (same rule as Payroll).
router.get('/records-register', authenticateToken, async (req, res) => {
  const { month, employee_id } = req.query;
  try {
    const hasCarryTable = (await pool.query("SELECT to_regclass('employee_carry_forwards') AS t")).rows[0].t !== null;
    const carriedExpr = hasCarryTable
      ? `COALESCE((SELECT SUM(cf.amount) FROM employee_carry_forwards cf
           WHERE cf.employee_id = r.employee_id AND cf.from_month = r.month AND cf.status = 'Completed'), 0)`
      : '0';
    const params = [];
    let where = 'WHERE 1=1';
    if (month && month !== 'All') {
      params.push(month);
      where += ' AND r.month = $' + params.length;
    }
    if (employee_id) {
      params.push(employee_id);
      where += ' AND r.employee_id = $' + params.length;
    }
    const result = await pool.query(
      `SELECT r.id, r.employee_id, r.month, e.name AS employee_name, e.employee_id AS employee_code, e.branch,
              COALESCE(r.base_salary, 0) AS base_salary,
              COALESCE(r.payable_salary, 0) AS payable_salary,
              COALESCE(r.total_adjustments, 0) AS total_adjustments,
              COALESCE(r.khata_deduction, 0) AS khata_deduction,
              COALESCE(r.net_salary, 0) AS net_salary,
              COALESCE(r.cash_paid, 0) AS cash_paid,
              COALESCE(r.bank_paid, 0) AS bank_paid,
              COALESCE(r.paid_amount, 0) AS paid_amount,
              ${carriedExpr} AS carried_out,
              COALESCE(r.status, 'Pending') AS status,
              r.paid_date
       FROM employee_payroll_records r
       LEFT JOIN employees e ON e.id = r.employee_id
       ${where}
       ORDER BY r.month DESC, e.name ASC`,
      params
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Error in /records-register:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET salary audit logs
// Salary financial activity log, newest first. Filters: month ('YYYY-MM'), employee_id,
// action (exact), search (employee, user or description). Legacy entries are returned as stored.
router.get('/audit-logs', authenticateToken, async (req, res) => {
  const { employee_id, month, action, search, limit = 300 } = req.query;
  try {
    await ensureSalaryLogColumns().catch(() => {});
    let query = 'SELECT * FROM salary_audit_logs WHERE 1=1';
    const params = [];
    if (employee_id) {
      params.push(employee_id);
      query += ' AND employee_id = $' + params.length;
    }
    if (month && month !== 'All') {
      params.push(month);
      query += ' AND month = $' + params.length;
    }
    if (action && action !== 'All') {
      params.push(String(action).split(','));
      query += ' AND action = ANY($' + params.length + ')';
    }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim().toLowerCase()}%`);
      const i = params.length;
      query += ` AND (LOWER(COALESCE(employee_name, '')) LIKE $${i} OR LOWER(COALESCE(employee_code, '')) LIKE $${i}
                  OR LOWER(COALESCE(performed_by, '')) LIKE $${i} OR LOWER(COALESCE(description, '')) LIKE $${i})`;
    }
    params.push(Math.min(parseInt(limit, 10) || 300, 1000));
    query += ' ORDER BY created_at DESC, id DESC LIMIT $' + params.length;

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('Error in /audit-logs:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ================= SALARY SLIP THERMAL ESC/POS BUILDER =================
function buildSalarySlipEscPos(emp, currentUser) {
  const ESC = '\x1B';
  const GS = '\x1D';
  const INIT = ESC + '@';
  const SELECT_FONT_A = ESC + 'M' + '\x00';
  const SET_LINE_SPACING = ESC + '3' + '\x26'; // 38 dots line spacing (~4.75mm)
  const BOLD_ON = ESC + 'E' + '\x01';
  const BOLD_OFF = ESC + 'E' + '\x00';
  const CENTER = ESC + 'a' + '\x01';
  const LEFT = ESC + 'a' + '\x00';
  const TEXT_NORMAL = GS + '!' + '\x00';
  const TEXT_DOUBLE = GS + '!' + '\x11'; // Double-width + Double-height
  const CUT = GS + 'V' + '\x41' + '\x03';
  const LF = '\n';
  const LINE_WIDTH = 38;

  const rightAlign = (leftStr, rightStr, width = LINE_WIDTH) => {
    const left = String(leftStr || '');
    const right = String(rightStr || '');
    const space = Math.max(1, width - (left.length + right.length));
    return left + ' '.repeat(space) + right;
  };

  const sanitizeStr = (s, fallback = '') => {
    if (!s || s === 'undefined' || s === 'null') return fallback;
    const clean = String(s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
    return (clean === 'undefined' || clean === 'null' || !clean) ? fallback : clean;
  };

  const baseSal = parseFloat(emp.base_salary || 0);
  const deductions = parseFloat(emp.deductions || 0);
  const transactionKhataDeduction = Math.abs(parseFloat(emp.khata_transaction_deduction || 0));
  const payrollKhataDeduction = Math.max(0, parseFloat(emp.khata_deduction || 0));
  // Negative khata_deduction = Khata credit added to the salary
  const khataCredit = Math.max(0, -(parseFloat(emp.khata_deduction || 0) || 0));
  const khataDeduction = khataCredit > 0
    ? -khataCredit
    : (transactionKhataDeduction > 0 ? transactionKhataDeduction : payrollKhataDeduction);
  const hasKhataRegistrationFlag = emp.is_khata_registered !== undefined && emp.is_khata_registered !== null;
  const isKhataRegistered = emp.is_khata_registered === true ||
    emp.is_khata_registered === 'true' ||
    emp.is_khata_registered === 1;
  const hasKhataCustomer = emp.khata_customer_id !== undefined &&
    emp.khata_customer_id !== null &&
    String(emp.khata_customer_id) !== '0';
  const hasKhataTransactions = Array.isArray(emp.khata_transactions) && emp.khata_transactions.length > 0;
  const isKhataLinked = isKhataRegistered ||
    hasKhataCustomer ||
    hasKhataTransactions ||
    transactionKhataDeduction > 0 ||
    (!hasKhataRegistrationFlag && payrollKhataDeduction > 0);
  const payableSal = (emp.payable_salary !== undefined && emp.payable_salary !== null && emp.payable_salary !== '')
    ? parseFloat(emp.payable_salary)
    : Math.max(0, baseSal - deductions);

  const cashPaid = parseFloat(emp.cash_paid || 0);
  const bankPaid = parseFloat(emp.bank_paid || 0);
  const totalPaid = (emp.paid_amount !== undefined && emp.paid_amount !== null && parseFloat(emp.paid_amount) > 0)
    ? parseFloat(emp.paid_amount)
    : Math.round((cashPaid + bankPaid) * 100) / 100;

  const netSalary = (emp.net_salary !== undefined && emp.net_salary !== null && emp.net_salary !== '')
    ? parseFloat(emp.net_salary)
    : Math.max(0, payableSal - parseFloat(emp.this_month_adv || emp.advance_deduction || 0));

  const remaining = Math.round((netSalary - totalPaid) * 100) / 100;

  const targetMonth = sanitizeStr(emp?.month || emp?.pay_period, '');
  let monthFormatted = targetMonth;
  if (/^\d{4}-\d{2}$/.test(targetMonth)) {
    const [y, m] = targetMonth.split('-');
    const dateObj = new Date(parseInt(y), parseInt(m) - 1, 15, 12, 0, 0);
    monthFormatted = dateObj.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  } else if (!monthFormatted) {
    monthFormatted = 'Current Month';
  }

  const printTimeStr = new Date().toLocaleString('en-US', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });

  let t = INIT + SELECT_FONT_A + SET_LINE_SPACING;

  // Header
  t += CENTER + BOLD_ON + TEXT_DOUBLE + 'EMPLOYEE SALARY SLIP' + TEXT_NORMAL + BOLD_OFF + LF;
  t += CENTER + `Printed: ${printTimeStr}` + LF;
  t += '='.repeat(LINE_WIDTH) + LF;

  // Employee details
  t += LEFT;
  const empName = sanitizeStr(emp.name || emp.employee_name, 'Staff');
  const empIdStr = sanitizeStr(emp.employee_id || emp.employee_code || emp.id, 'N/A');
  t += rightAlign('Employee:', empName) + LF;
  t += rightAlign('Employee ID:', empIdStr) + LF;
  
  let rawBranch = sanitizeStr(emp.branch || emp.employee_branch, 'Restaurant 1');
  let branchName = 'B1';
  if (rawBranch.toLowerCase().includes('3') || rawBranch.toUpperCase() === 'B3' || rawBranch.toUpperCase() === 'R3') branchName = 'B3';
  else if (rawBranch.toLowerCase().includes('2') || rawBranch.toUpperCase() === 'B2' || rawBranch.toUpperCase() === 'R2') branchName = 'B2';
  else branchName = 'B1';
  t += rightAlign('Branch:', branchName) + LF;
  t += rightAlign('Pay Period:', monthFormatted) + LF;
  t += '-'.repeat(LINE_WIDTH) + LF;

  // Attendance summary
  const p = emp.present_days !== undefined ? emp.present_days : (emp.attendance?.present_days ?? 0);
  const a = emp.absent_days !== undefined ? emp.absent_days : (emp.attendance?.absent_days ?? 0);
  const l = emp.leave_days !== undefined ? emp.leave_days : (emp.attendance?.leave_days ?? 0);
  const h = emp.holiday_days !== undefined ? emp.holiday_days : (emp.attendance?.holiday_days ?? 0);
  const oot = emp.only_overtime_days !== undefined ? emp.only_overtime_days : 0;
  const lateMin = emp.late_minutes !== undefined ? emp.late_minutes : (emp.attendance?.late_minutes ?? 0);
  const lateStr = lateMin > 0 ? `${lateMin}m` : '0m';

  t += BOLD_ON + 'ATTENDANCE SUMMARY' + BOLD_OFF + LF;
  t += `Present: ${p}  Absent: ${a}` + LF;
  t += `Leave: ${l}  Holiday: ${h}` + LF;
  t += `Overtime: ${oot}  Late: ${lateStr}` + LF;

  const reqH = emp.expected_hours !== undefined ? `${emp.expected_hours}h 00m` : '360h 00m';
  const workH = emp.total_working_hours !== undefined 
    ? `${emp.total_working_hours}h ${String(emp.total_working_minutes || '00').padStart(2, '0')}m` 
    : (emp.total_hours_formatted || `${emp.worked_hours || 0}h 00m`);
  t += rightAlign('Required Duty:', reqH) + LF;
  t += rightAlign('Worked Duty:', workH) + LF;
  t += '-'.repeat(LINE_WIDTH) + LF;

  // Earnings
  t += BOLD_ON + 'EARNINGS / ADDITIONS (+)' + BOLD_OFF + LF;
  t += rightAlign('Payable (Worked Duty):', `SAR ${payableSal.toFixed(2)}`) + LF;
  const otPay = parseFloat(emp.overtime_pay || 0);
  if (otPay > 0) {
    t += rightAlign('Overtime Pay:', `SAR ${otPay.toFixed(2)}`) + LF;
  }
  const bonus = parseFloat(emp.bonus || 0);
  if (bonus > 0) {
    t += rightAlign('Bonus:', `SAR ${bonus.toFixed(2)}`) + LF;
  }
  t += '-'.repeat(LINE_WIDTH) + LF;

  // Deductions
  t += BOLD_ON + 'DEDUCTIONS / CUTS (-)' + BOLD_OFF + LF;
  t += rightAlign('Basic Base Salary:', `SAR ${baseSal.toFixed(2)}`) + LF;
  if (deductions > 0) {
    t += rightAlign('Short / Absence Cuts:', `SAR ${deductions.toFixed(2)}`) + LF;
  }
  const advDeduct = parseFloat(emp.this_month_adv || emp.advance_deduction || 0);
  if (advDeduct > 0) {
    t += rightAlign('Advance Deduction:', `SAR ${advDeduct.toFixed(2)}`) + LF;
  }
  const kafalat = parseFloat(emp.kafalat || 0);
  if (kafalat > 0) {
    t += rightAlign('Kafalat:', `SAR ${kafalat.toFixed(2)}`) + LF;
  }
  if (isKhataLinked) {
    t += BOLD_ON + 'KHATA ACCOUNT DETAILS' + BOLD_OFF + LF;
    t += khataDeduction < 0
      ? rightAlign('Khata Credit (added):', `+SAR ${(-khataDeduction).toFixed(2)}`) + LF
      : rightAlign('Total Khata Deduction:', `-SAR ${khataDeduction.toFixed(2)}`) + LF;
  }
  const internet = parseFloat(emp.internet || 0);
  if (internet > 0) {
    t += rightAlign('Internet:', `SAR ${internet.toFixed(2)}`) + LF;
  }
  t += '-'.repeat(LINE_WIDTH) + LF;

  // Net Payable
  t += BOLD_ON + rightAlign('NET PAYABLE SALARY:', `SAR ${netSalary.toFixed(2)}`) + BOLD_OFF + LF;
  t += '='.repeat(LINE_WIDTH) + LF;

  // Check if printing a specific current transaction
  const curTransPaid = parseFloat(emp.current_paid_amount || 0);
  const curTransCash = parseFloat(emp.current_cash_paid || 0);
  const curTransBank = parseFloat(emp.current_bank_paid || 0);
  const prevPaid = emp.previous_paid_amount !== undefined 
    ? parseFloat(emp.previous_paid_amount) 
    : Math.max(0, totalPaid - curTransPaid);

  if (curTransPaid > 0) {
    // 1. Current Transaction Payment Section
    t += BOLD_ON + 'CURRENT PAYMENT TRANSACTION' + BOLD_OFF + LF;
    if (curTransCash > 0) t += rightAlign('  Cash Paid:', `SAR ${curTransCash.toFixed(2)}`) + LF;
    if (curTransBank > 0) t += rightAlign('  Card/Bank Paid:', `SAR ${curTransBank.toFixed(2)}`) + LF;
    t += BOLD_ON + rightAlign('Current Disbursed:', `SAR ${curTransPaid.toFixed(2)}`) + BOLD_OFF + LF;
    t += '-'.repeat(LINE_WIDTH) + LF;

    // 2. Cumulative Salary Summary Section
    t += BOLD_ON + 'CUMULATIVE SALARY SUMMARY' + BOLD_OFF + LF;
    t += rightAlign('Previous Paid:', `SAR ${prevPaid.toFixed(2)}`) + LF;
    t += rightAlign('Total Paid to Date:', `SAR ${totalPaid.toFixed(2)}`) + LF;
    t += rightAlign('Remaining Salary:', `SAR ${Math.max(0, remaining).toFixed(2)}`) + LF;
    const statusStr = totalPaid >= netSalary && netSalary > 0 ? 'PAID' : (totalPaid > 0 ? 'PARTIAL' : 'PENDING');
    t += rightAlign('Payment Status:', statusStr) + LF;
  } else {
    // Standard Payment Distribution (History Reprint)
    t += BOLD_ON + 'PAYMENT DISTRIBUTION' + BOLD_OFF + LF;
    t += rightAlign('Total Disbursed:', `SAR ${totalPaid.toFixed(2)}`) + LF;
    const statusStr = totalPaid >= netSalary && netSalary > 0 ? 'PAID' : (totalPaid > 0 ? 'PARTIAL' : 'PENDING');
    t += rightAlign('Payment Status:', statusStr) + LF;
    if (totalPaid > 0) {
      if (cashPaid > 0) t += rightAlign('  - Cash Paid:', `SAR ${cashPaid.toFixed(2)}`) + LF;
      if (bankPaid > 0) t += rightAlign('  - Bank Paid:', `SAR ${bankPaid.toFixed(2)}`) + LF;
    }
    t += rightAlign('Remaining Balance:', `SAR ${Math.max(0, remaining).toFixed(2)}`) + LF;
  }

  const rawDate = sanitizeStr(emp.payment_date, '');
  const rawTime = sanitizeStr(emp.payment_time, '');
  const payDateStr = rawDate 
    ? `${rawDate}${rawTime ? ' ' + rawTime : ''}`
    : printTimeStr;
  t += rightAlign('Payment Date:', payDateStr) + LF;
  const paidBy = sanitizeStr(emp.paid_by || currentUser?.username, 'Salary Pay Operator');
  t += rightAlign('Disbursed By:', paidBy) + LF;
  t += '-'.repeat(LINE_WIDTH) + LF;

  // Signatures
  t += LF;
  t += 'Employee Signature    Manager Signature' + LF;
  t += '__________________    __________________' + LF;
  t += LF;
  t += CENTER + 'Thank You' + LF;
  t += LF + LF + LF + LF + CUT;

  return t;
}

// POST /api/payroll/cloud-print-slip - Send employee salary slip to Cloud Thermal Printer
router.post('/cloud-print-slip', authenticateToken, async (req, res) => {
  try {
    const { emp, printerIp: reqIp, printerPort: reqPort, branchId: reqBranch } = req.body;
    if (!emp) {
      return res.status(400).json({ error: 'Employee data is required for printing' });
    }

    // 1. Resolve settings and printer IP/Port
    const settingsRes = await pool.query('SELECT auto_print_enabled, printer_ip FROM settings ORDER BY id ASC LIMIT 1');
    const dbPrinterIp = settingsRes.rows.length > 0 && settingsRes.rows[0].printer_ip ? settingsRes.rows[0].printer_ip : '127.0.0.1';
    const printerIp = reqIp || dbPrinterIp;
    const printerPort = parseInt(reqPort || 9100);

    // 2. Resolve Branch number
    const effectiveBranch = emp.branch || reqBranch || req.user?.branch || '1';
    const branchNumber = String(effectiveBranch).replace(/\D/g, '') || '1';
    const channelName = `branch-${branchNumber}-orders`;

    // 3. Generate ESC/POS ticket string
    const ticketText = buildSalarySlipEscPos(emp, req.user);
    const rawBuffer = Buffer.from(ticketText, 'latin1');
    const base64EscPos = rawBuffer.toString('base64');

    const payload = {
      ticketType: 'salary-slip',
      employeeName: emp.name || emp.employee_name || 'Staff',
      employeeId: emp.employee_id || emp.id || 'N/A',
      branchId: parseInt(branchNumber),
      printerIp: printerIp,
      printerPort: printerPort,
      rawEscPos: base64EscPos,
      printedAt: new Date().toISOString()
    };

    let dispatchedPusher = false;
    let pusherError = null;

    if (pusher) {
      try {
        await pusher.trigger(channelName, 'print-salary-slip', payload);
        dispatchedPusher = true;
      } catch (pErr) {
        pusherError = pErr.message;
        console.error('[PUSHER ERROR] Failed to send salary slip:', pErr);
      }
    }

    // 4. Also attempt direct TCP print to printerIp:printerPort if reachable
    let tcpSuccess = false;
    try {
      await new Promise((resolve) => {
        const socket = new net.Socket();
        socket.setTimeout(2500);
        socket.connect(printerPort, printerIp, () => {
          socket.write(rawBuffer, (wErr) => {
            if (!wErr) tcpSuccess = true;
            socket.end();
            resolve();
          });
        });
        socket.on('error', () => {
          socket.destroy();
          resolve();
        });
        socket.on('timeout', () => {
          socket.destroy();
          resolve();
        });
      });
    } catch (tcpErr) {
      // non-fatal, pusher handles it if TCP fails
    }

    if (!dispatchedPusher && !tcpSuccess) {
      return res.status(500).json({ 
        error: pusherError || 'Unable to reach printer or cloud print agent. Ensure printer IP is correct and print agent is running.' 
      });
    }

    return res.json({ 
      success: true, 
      message: 'Salary slip sent to cloud printer successfully',
      target: `${printerIp}:${printerPort}`,
      channel: channelName,
      tcpDirect: tcpSuccess,
      pusherDispatched: dispatchedPusher
    });
  } catch (err) {
    console.error('Error in /cloud-print-slip:', err);
    res.status(500).json({ error: err.message || 'Failed to print salary slip' });
  }
});

// POST /api/payroll/test-cloud-slip - Send test salary slip to verify thermal printer connectivity
router.post('/test-cloud-slip', authenticateToken, async (req, res) => {
  try {
    const { printerIp: reqIp, printerPort: reqPort, branchId: reqBranch } = req.body;
    const testEmp = {
      name: 'TEST EMPLOYEE',
      employee_id: 'EMP-9999',
      branch: reqBranch ? `Restaurant ${reqBranch}` : 'Restaurant 1',
      month: getKsaCurrentMonthStr(),
      base_salary: 3000,
      payable_salary: 3000,
      deductions: 0,
      this_month_adv: 200,
      overtime_pay: 150,
      bonus: 100,
      net_salary: 3050,
      cash_paid: 2000,
      bank_paid: 1050,
      paid_amount: 3050,
      present_days: 30,
      absent_days: 0,
      leave_days: 0,
      holiday_days: 0,
      only_overtime_days: 0,
      late_minutes: 0,
      expected_hours: 360,
      total_working_hours: 360,
      total_working_minutes: 0,
      payment_date: new Date().toISOString().slice(0, 10),
      payment_time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
      paid_by: req.user?.username || 'Admin Tester'
    };

    // Forward through the same cloud-print-slip logic
    const settingsRes = await pool.query('SELECT auto_print_enabled, printer_ip FROM settings ORDER BY id ASC LIMIT 1');
    const dbPrinterIp = settingsRes.rows.length > 0 && settingsRes.rows[0].printer_ip ? settingsRes.rows[0].printer_ip : '127.0.0.1';
    const printerIp = reqIp || dbPrinterIp;
    const printerPort = parseInt(reqPort || 9100);
    const branchNumber = String(reqBranch || req.user?.branch || '1').replace(/\D/g, '') || '1';
    const channelName = `branch-${branchNumber}-orders`;

    const ticketText = buildSalarySlipEscPos(testEmp, req.user);
    const rawBuffer = Buffer.from(ticketText, 'latin1');
    const base64EscPos = rawBuffer.toString('base64');

    const payload = {
      ticketType: 'salary-slip',
      employeeName: testEmp.name,
      employeeId: testEmp.employee_id,
      branchId: parseInt(branchNumber),
      printerIp: printerIp,
      printerPort: printerPort,
      rawEscPos: base64EscPos,
      isTest: true,
      printedAt: new Date().toISOString()
    };

    let dispatchedPusher = false;
    let pusherError = null;

    if (pusher) {
      try {
        await pusher.trigger(channelName, 'print-salary-slip', payload);
        dispatchedPusher = true;
      } catch (pErr) {
        pusherError = pErr.message;
      }
    }

    let tcpSuccess = false;
    try {
      await new Promise((resolve) => {
        const socket = new net.Socket();
        socket.setTimeout(2500);
        socket.connect(printerPort, printerIp, () => {
          socket.write(rawBuffer, (wErr) => {
            if (!wErr) tcpSuccess = true;
            socket.end();
            resolve();
          });
        });
        socket.on('error', () => { socket.destroy(); resolve(); });
        socket.on('timeout', () => { socket.destroy(); resolve(); });
      });
    } catch (e) {}

    if (!dispatchedPusher && !tcpSuccess) {
      return res.status(500).json({ 
        error: pusherError || 'Could not reach printer at ' + printerIp + ':' + printerPort + '. Please check if print agent or printer is running.' 
      });
    }

    return res.json({
      success: true,
      message: 'Test salary slip sent to printer successfully!',
      target: `${printerIp}:${printerPort}`,
      channel: channelName,
      tcpDirect: tcpSuccess,
      pusherDispatched: dispatchedPusher
    });
  } catch (err) {
    console.error('Error in /test-cloud-slip:', err);
    res.status(500).json({ error: err.message || 'Failed to send test salary slip' });
  }
});

// The same calculation for My Portal (routes/employeePortal.js)
router.computeMonthlyPayrollReport = computeMonthlyPayrollReport;
module.exports = router;
