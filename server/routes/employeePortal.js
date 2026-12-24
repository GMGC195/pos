const express = require('express');
const router = express.Router();
const pool = require('../db');
const { authenticateToken } = require('../middleware/auth');
const { resolveEmployeeId } = require('../utils/employeeIdentity');
const { clampBreakLogsToDutyWindow } = require('../utils/attendanceHelper');
const payrollRouter = require('./payroll');
const creditRouter = require('./credit');

router.use(express.json());
router.use(authenticateToken);

// My Portal shows the signed-in employee the same records the Admin sees for that employee:
// attendance from employee_attendance, salary from the Payroll calculation
// (computeMonthlyPayrollReport) and Khata from the Khata ledger. Nothing is calculated
// separately here, and the employee always comes from the signed-in account, never from
// an id in the request.

const TZ = 'Asia/Riyadh';
const ksaParts = (d = new Date()) => Object.fromEntries(
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).filter(p => p.type !== 'literal').map(p => [p.type, p.value])
);
const ksaToday = () => { const p = ksaParts(); return `${p.year}-${p.month}-${p.day}`; };
const getKsaCurrentMonthStr = () => ksaToday().slice(0, 7);
const ksaTime = (t) => t ? new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(t)) : null;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthOf = (q, fallback) => (typeof q === 'string' && MONTH_RE.test(q.trim()) ? q.trim() : fallback);

async function getAuthEmployee(user) {
  const empId = await resolveEmployeeId(pool, user);
  if (!empId) return null;
  const empRes = await pool.query('SELECT * FROM employees WHERE id = $1', [empId]);
  return empRes.rows[0] || null;
}

const NOT_LINKED = { error: 'This account is not linked to an employee yet. Ask the Admin to link it under Users.', code: 'NOT_LINKED' };

// The Payroll row of this employee and month, exactly as the Payroll page calculates it
// (read only: skipSync leaves the saved records alone).
async function payrollRowOf(empId, month) {
  const rows = await payrollRouter.computeMonthlyPayrollReport(month, null, { employeeId: Number(empId), skipSync: true });
  return rows.find(r => Number(r.id) === Number(empId)) || null;
}

async function khataAccountOf(empId) {
  const res = await pool.query('SELECT * FROM credit_customers WHERE employee_id = $1 ORDER BY id LIMIT 1', [empId]);
  return res.rows[0] || null;
}

// --------------------------------------------------------------------------
// GET /api/employee-portal/me - Profile
// --------------------------------------------------------------------------
router.get('/me', async (req, res) => {
  try {
    const emp = await getAuthEmployee(req.user);
    if (!emp) return res.status(404).json(NOT_LINKED);
    const khataCust = await khataAccountOf(emp.id);
    res.json({
      id: emp.id,
      employee_id: emp.employee_id || `EMP-${String(emp.id).padStart(4, '0')}`,
      name: emp.name,
      role: emp.role,
      department: emp.department,
      branch: emp.branch,
      salary: parseFloat(emp.salary || 0),
      shift: emp.shift || emp.working_hours || 'R1',
      shift_hours: parseFloat(emp.shift_hours || 12.0),
      phone: emp.phone,
      email: emp.email,
      created_at: emp.created_at,
      is_khata_registered: !!khataCust,
      khata_balance: khataCust ? parseFloat(khataCust.balance || 0) : 0,
      user: { username: req.user.username, role: req.user.role }
    });
  } catch (err) {
    console.error('Error in employee-portal/me:', err);
    res.status(500).json({ error: 'Failed to load employee profile' });
  }
});

// --------------------------------------------------------------------------
// GET /api/employee-portal/version?month= - changes whenever any record of this employee
// changes, so the portal reloads only then (attendance, payroll, payments, adjustments,
// carry forwards, Khata).
// --------------------------------------------------------------------------
const FINGERPRINTS = [
  ['employees', 'SELECT md5(t::text) FROM employees t WHERE id = $1'],
  ['employee_attendance', "SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t.id), '')) FROM employee_attendance t WHERE employee_id = $1"],
  ['employee_payroll_records', "SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t.id), '')) FROM employee_payroll_records t WHERE employee_id = $1"],
  ['employee_payroll_payments', "SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t.id), '')) FROM employee_payroll_payments t WHERE employee_id = $1"],
  ['employee_financial_adjustments', "SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t.id), '')) FROM employee_financial_adjustments t WHERE employee_id = $1"],
  ['employee_recurring_adjustments', "SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t.id), '')) FROM employee_recurring_adjustments t WHERE employee_id = $1"],
  ['employee_carry_forwards', "SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t.id), '')) FROM employee_carry_forwards t WHERE employee_id = $1"],
  ['employee_payroll_settings', "SELECT md5(COALESCE(string_agg(t::text, '|'), '')) FROM employee_payroll_settings t WHERE employee_id = $1"],
  ['attendance_edit_requests', "SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t.id), '')) FROM attendance_edit_requests t WHERE employee_id = $1"],
  ['credit_customers', "SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t.id), '')) FROM credit_customers t WHERE employee_id = $1"],
  ['credit_transactions', "SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t.id), '')) FROM credit_transactions t WHERE credit_customer_id IN (SELECT id FROM credit_customers WHERE employee_id = $1)"],
  ['payroll_settings', "SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t.key), '')) FROM payroll_settings t WHERE $1::int IS NOT NULL"],
];
router.get('/version', async (req, res) => {
  try {
    const empId = await resolveEmployeeId(pool, req.user);
    if (!empId) return res.json({ version: 'not-linked' });
    const present = await pool.query('SELECT relname FROM pg_class WHERE relkind = \'r\' AND relname = ANY($1)', [FINGERPRINTS.map(f => f[0])]);
    const have = new Set(present.rows.map(r => r.relname));
    const parts = [String(empId), ksaToday()];
    for (const [table, sql] of FINGERPRINTS) {
      if (!have.has(table)) continue;
      // One table that is older than expected must not stop the others
      const r = await pool.query(sql, [empId]).catch(() => null);
      parts.push(r ? Object.values(r.rows[0] || {})[0] || '' : 'x');
    }
    res.json({ version: parts.join('.') });
  } catch (err) {
    console.error('Error in employee-portal/version:', err);
    res.status(500).json({ error: 'Failed to check for changes' });
  }
});

// --------------------------------------------------------------------------
// GET /api/employee-portal/attendance?month= - My Attendance
// --------------------------------------------------------------------------
function sessionOf(s) {
  const shiftHours = parseFloat(s.shift_hours || s.emp_shift_hours || 12);
  let hours = 0;
  let breakSecs = parseInt(s.total_break_duration_seconds, 10) || 0;
  if (s.status !== 'Holiday' && s.status !== 'Leave' && s.check_in) {
    const logs = Array.isArray(s.break_logs) ? s.break_logs : (typeof s.break_logs === 'string' ? JSON.parse(s.break_logs || '[]') : []);
    const inMs = new Date(s.check_in).getTime();
    const outMs = s.check_out ? new Date(s.check_out).getTime() : Date.now();
    // Same break rule as the Attendance reports
    if (logs.length > 0 && s.check_out) breakSecs = clampBreakLogsToDutyWindow(logs, s.check_in, s.check_out).totalBreakSecs;
    else breakSecs = Math.min(breakSecs, Math.max(0, Math.floor((outMs - inMs) / 1000)));
    hours = Math.max(0, (outMs - inMs - breakSecs * 1000) / 3600000);
  }
  return {
    id: s.id,
    date: s.date,
    status: s.status || 'Present',
    check_in: s.check_in,
    check_out: s.check_out,
    check_in_time_formatted: s.status === 'Leave' || s.status === 'Holiday' ? '--:--' : ksaTime(s.check_in),
    check_out_time_formatted: s.status === 'Leave' || s.status === 'Holiday' ? '--:--' : (s.check_out ? ksaTime(s.check_out) : null),
    on_break: s.on_break,
    total_break_duration_seconds: breakSecs,
    shift_name: s.shift_name,
    shift_hours: shiftHours,
    working_hours: round2(hours),
    overtime_hours: round2(Math.max(0, hours - shiftHours)),
    remarks: s.remarks,
    branch: s.branch
  };
}

function todayStatusOf(todaySessions) {
  if (todaySessions.length === 0) return 'Not Marked';
  const statuses = todaySessions.map(s => s.status);
  if (statuses.includes('Leave')) return 'Leave';
  if (statuses.includes('Holiday')) return 'Holiday';
  const open = todaySessions.some(s => s.check_in && !s.check_out);
  const late = statuses.includes('Late');
  if (open) return late ? 'On Duty (Late)' : 'On Duty';
  return late ? 'Late' : 'Present';
}

router.get('/attendance', async (req, res) => {
  try {
    const emp = await getAuthEmployee(req.user);
    if (!emp) return res.status(404).json(NOT_LINKED);
    const month = monthOf(req.query.month, getKsaCurrentMonthStr());

    const sessionsRes = await pool.query(
      `SELECT ea.id, ea.check_in, ea.check_out, ea.status, ea.on_break, ea.total_break_duration_seconds, ea.break_logs,
              ea.remarks, TO_CHAR(ea.date, 'YYYY-MM-DD') AS date, ea.shift_name, ea.shift_hours, e.shift_hours AS emp_shift_hours,
              COALESCE(ea.branch, e.branch, 'Branch 1') AS branch
       FROM employee_attendance ea
       JOIN employees e ON ea.employee_id = e.id
       WHERE ea.employee_id = $1 AND TO_CHAR(ea.date, 'YYYY-MM') = $2
       ORDER BY ea.date ASC, ea.check_in ASC`,
      [emp.id, month]
    );
    const sessions = sessionsRes.rows.map(sessionOf);
    const today = ksaToday();

    // The monthly totals are the ones the Payroll page uses for this employee
    const row = await payrollRowOf(emp.id, month);
    const totalHours = round2(sessions.reduce((s, x) => s + x.working_hours, 0));
    const stats = row ? {
      present_days: row.presents,
      absent_days: row.absents,
      leaves: row.leaves,
      paid_leaves: row.paid_leaves,
      unpaid_leaves: row.unpaid_leaves,
      holidays: row.holidays,
      late_days: row.late_days,
      only_overtime_days: row.only_overtime_days,
      total_hours: row.actual_hours,
      overtime_hours: row.net_overtime_hours,
      expected_hours: row.expected_hours,
      source: 'payroll'
    } : {
      // Not in this month's payroll (inactive for payroll and nothing saved): count the days only
      present_days: new Set(sessions.filter(s => !['Leave', 'Holiday'].includes(s.status)).map(s => s.date)).size,
      absent_days: null,
      leaves: new Set(sessions.filter(s => s.status === 'Leave').map(s => s.date)).size,
      holidays: new Set(sessions.filter(s => s.status === 'Holiday').map(s => s.date)).size,
      late_days: new Set(sessions.filter(s => s.status === 'Late').map(s => s.date)).size,
      total_hours: totalHours,
      overtime_hours: round2(sessions.reduce((s, x) => s + x.overtime_hours, 0)),
      source: 'attendance'
    };

    res.json({
      month,
      employee_id: emp.id,
      employee_name: emp.name,
      today: month === today.slice(0, 7) ? { date: today, status: todayStatusOf(sessions.filter(s => s.date === today)) } : null,
      stats,
      metrics: stats,
      sessions,
      leave_records: sessions.filter(s => s.status === 'Leave').map(s => ({ date: s.date, remarks: s.remarks }))
    });
  } catch (err) {
    console.error('Error in employee-portal/attendance:', err);
    res.status(500).json({ error: 'Failed to load attendance records' });
  }
});

// --------------------------------------------------------------------------
// GET /api/employee-portal/payroll?month= - My Salary (the Payroll page's figures)
// --------------------------------------------------------------------------
router.get('/payroll', async (req, res) => {
  try {
    const emp = await getAuthEmployee(req.user);
    if (!emp) return res.status(404).json(NOT_LINKED);
    const month = monthOf(req.query.month, getKsaCurrentMonthStr());
    const row = await payrollRowOf(emp.id, month);

    // Earlier months as saved by Payroll (newest first)
    const historyRes = await pool.query(
      `SELECT month, base_salary, payable_salary, net_salary, paid_amount, status, khata_deduction,
              COALESCE(carried_forward_to_next, 0) AS carried_forward_to_next
       FROM employee_payroll_records WHERE employee_id = $1 ORDER BY month DESC LIMIT 24`,
      [emp.id]
    ).catch(() => pool.query(
      `SELECT month, base_salary, payable_salary, net_salary, paid_amount, status, khata_deduction, 0 AS carried_forward_to_next
       FROM employee_payroll_records WHERE employee_id = $1 ORDER BY month DESC LIMIT 24`, [emp.id]));
    const history = historyRes.rows.map(h => {
      const net = round2(h.net_salary);
      const paid = round2(h.paid_amount);
      const carried = round2(h.carried_forward_to_next);
      return { month: h.month, base_salary: round2(h.base_salary), payable_salary: round2(h.payable_salary), net_salary: net, paid_amount: paid,
        khata_deduction: round2(h.khata_deduction), carried_forward: carried, remaining: round2(net - paid - carried), status: h.status || 'Pending' };
    });

    if (!row) {
      return res.json({ month, employee_id: emp.id, employee_name: emp.name, in_payroll: false, payroll: null, lines: [], payments: [], history });
    }

    // The salary lines of Payroll's net salary: Payable + adjustments - Khata
    const known = row.last_month_balance + row.bonus + row.last_month_adjustment - row.advance_deduction - row.internet - row.kafalat;
    // The selected month as Payroll shows it now (a saved copy can be older)
    const live = { month, base_salary: row.base_salary, payable_salary: row.payable_salary, net_salary: row.net_salary, paid_amount: row.paid_amount,
      khata_deduction: row.khata_deduction, carried_forward: row.carried_out, remaining: row.remaining_amount, status: row.status };
    const at = history.findIndex(h => h.month === month);
    if (at >= 0) history[at] = live;
    else if (row.paid_amount > 0 || history.length > 0) { history.push(live); history.sort((x, y) => y.month.localeCompare(x.month)); }

    const lines = [
      { key: 'payable_salary', label: 'Payable Salary (by attendance)', amount: row.payable_salary },
      { key: 'last_month_balance', label: 'Previous Month Balance / Carry Forward', amount: row.last_month_balance },
      { key: 'bonus', label: 'Bonus', amount: row.bonus },
      { key: 'last_month_adjustment', label: 'Last Month Adjustment', amount: row.last_month_adjustment },
      { key: 'other', label: 'Other Allowances / Deductions', amount: round2(row.total_adjustments - known) },
      { key: 'advance_deduction', label: 'Loan / Advance Deduction', amount: -row.advance_deduction },
      { key: 'kafalat', label: 'Kafalat', amount: -row.kafalat },
      { key: 'internet', label: 'Internet', amount: -row.internet },
      { key: 'khata_deduction', label: 'Khata Deduction', amount: -row.khata_deduction },
    ].map(l => ({ ...l, amount: round2(l.amount) })).filter(l => l.key === 'payable_salary' || l.amount !== 0);
    const additions = round2(lines.filter(l => l.key !== 'payable_salary' && l.amount > 0).reduce((s, l) => s + l.amount, 0));
    const lineDeductions = round2(-lines.filter(l => l.amount < 0).reduce((s, l) => s + l.amount, 0));

    const payments = (row.payments || []).map(p => ({
      id: p.id,
      date: p.created_at ? new Date(p.created_at).toLocaleDateString('en-CA', { timeZone: TZ }) : null,
      created_at: p.created_at,
      payment_method: p.payment_method,
      amount: round2(p.amount),
      paid_by: p.paid_by,
      notes: p.notes,
      status: 'Paid'
    }));

    res.json({
      month,
      employee_id: emp.id,
      employee_name: emp.name,
      in_payroll: true,
      payroll: {
        base_salary: row.base_salary,
        payable_salary: row.payable_salary,
        attendance_deductions: row.deductions,
        overtime_pay: row.overtime_pay,
        overtime_amount: row.overtime_pay,
        total_additions: additions,
        total_deductions: lineDeductions,
        total_adjustments: row.total_adjustments,
        khata_deduction: row.khata_deduction,
        advance_deduction: row.advance_deduction,
        advance_balance: row.advance_balance,
        net_salary: row.net_salary,
        paid_amount: row.paid_amount,
        cash_paid: row.cash_paid,
        bank_paid: row.bank_paid,
        carried_forward: row.carried_out,
        remaining_salary: row.remaining_amount,
        status: row.status
      },
      lines,
      overtime_breakdown: {
        overtime_days: row.only_overtime_days,
        total_overtime_hours: row.net_overtime_hours,
        hourly_rate: row.per_hour_rate,
        total_overtime_pay: row.overtime_pay
      },
      carry_forwards: row.carry_forwards || [],
      payments,
      history
    });
  } catch (err) {
    console.error('Error in employee-portal/payroll:', err);
    res.status(500).json({ error: 'Failed to load payroll details' });
  }
});

// --------------------------------------------------------------------------
// GET /api/employee-portal/khata?month= - My Khata (the Khata ledger of the linked account)
// --------------------------------------------------------------------------
router.get('/khata', async (req, res) => {
  try {
    const emp = await getAuthEmployee(req.user);
    if (!emp) return res.status(404).json(NOT_LINKED);
    const month = req.query.month === 'All' ? 'All' : monthOf(req.query.month, getKsaCurrentMonthStr());

    // Only the account the Admin linked to this employee; nothing is matched by name or created
    const customer = await khataAccountOf(emp.id);
    if (!customer) {
      return res.json({ is_registered: false, month, transactions: [], current_outstanding_balance: 0, this_month_khata: 0,
        prev_month_remaining_khata: 0, opening_balance: 0, closing_balance: 0, total_purchases: 0, total_payments: 0 });
    }

    const ledger = await creditRouter.khataLedger(customer.id, { month });
    const fresh = (await pool.query('SELECT balance FROM credit_customers WHERE id = $1', [customer.id])).rows[0];
    // This month / earlier months exactly as Payroll counts them for the salary
    const row = month !== 'All' ? await payrollRowOf(emp.id, month) : null;

    res.json({
      is_registered: true,
      month,
      customer_id: customer.id,
      name: customer.name,
      current_outstanding_balance: round2(fresh?.balance),
      opening_balance: round2(ledger.opening_balance),
      closing_balance: round2(ledger.closing_balance),
      this_month_khata: round2(row ? row.this_month_khata : ledger.period_debit - ledger.period_credit),
      prev_month_remaining_khata: round2(row ? row.prev_month_remaining_khata : 0),
      khata_deduction: row ? round2(row.khata_deduction) : null,
      total_purchases: round2(ledger.period_debit),
      total_payments: round2(ledger.period_credit),
      transactions: ledger.transactions.map(t => ({
        id: t.id,
        order_id: t.order_id,
        slip_number: t.slip_number,
        type: t.type,
        amount: round2(t.amount),
        running_balance: round2(t.running_balance),
        billing_month: t.effective_billing_month,
        classification: t.classification,
        payment_method: t.payment_method,
        comments: t.comments,
        branch: t.branch,
        created_at: t.created_at,
        date: t.created_at ? new Date(t.created_at).toLocaleDateString('en-CA', { timeZone: TZ }) : null,
        order_items: t.order_items || []
      }))
    });
  } catch (err) {
    console.error('Error in employee-portal/khata:', err);
    res.status(500).json({ error: 'Failed to load employee Khata records' });
  }
});

router.get('/orders', async (req, res) => {
  try {
    const emp = await getAuthEmployee(req.user);
    if (!emp) {
      return res.status(404).json({ error: 'No employee record linked to this user account.' });
    }

    const month = (req.query.month && req.query.month.trim()) ? req.query.month.trim() : getKsaCurrentMonthStr();

    // Find credit customer id if exists
    const custRes = await pool.query('SELECT id FROM credit_customers WHERE employee_id = $1', [emp.id]);
    const custId = custRes.rows[0]?.id || null;

    let query = `
      SELECT 
        o.id,
        o.slip_number,
        o.created_at,
        o.subtotal,
        o.tax,
        o.grand_total,
        o.discount,
        o.status,
        o.order_type,
        o.table_number,
        o.order_taker,
        o.branch,
        o.completed_by,
        o.completed_at,
        o.comments,
        o.payment_method,
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', oi.id,
              'item_id', oi.item_id,
              'item_name', oi.item_name,
              'qty', oi.qty,
              'unit_price', oi.unit_price,
              'notes', oi.notes
            )
          )
          FROM order_items oi
          WHERE oi.order_id = o.id
        ) AS items
      FROM orders o
      WHERE (
        (o.created_at AT TIME ZONE 'Asia/Riyadh')::date >= ($1 || '-01')::date
        AND (o.created_at AT TIME ZONE 'Asia/Riyadh')::date <= (($1 || '-01')::date + INTERVAL '1 month - 1 day')::date
      )
      AND (
        ($2::int IS NOT NULL AND o.credit_customer_id = $2::int)
        OR LOWER(COALESCE(o.order_taker, '')) = LOWER($3)
        OR LOWER(COALESCE(o.completed_by, '')) = LOWER($3)
        OR LOWER(COALESCE(o.order_taker, '')) = LOWER($4)
        OR LOWER(COALESCE(o.completed_by, '')) = LOWER($4)
      )
      ORDER BY o.created_at DESC
    `;

    const result = await pool.query(query, [
      month,
      custId,
      emp.name || '',
      req.user.username || ''
    ]);

    const orders = result.rows.map(o => ({
      ...o,
      subtotal: parseFloat(o.subtotal || 0),
      tax: parseFloat(o.tax || 0),
      grand_total: parseFloat(o.grand_total || 0),
      discount: parseFloat(o.discount || 0),
      items: o.items || []
    }));

    res.json({
      month,
      employee_id: emp.id,
      count: orders.length,
      orders
    });
  } catch (err) {
    console.error('Error in employee-portal/orders:', err);
    res.status(500).json({ error: 'Failed to load employee orders' });
  }
});

module.exports = router;

