// Total Expense: the real money the business spent on one employee in one month.
//
// It is a cash-basis figure, kept separate from Gross, Payable, Net and Remaining salary:
//
//   salary actually paid (every payment method)
// + money withheld from salary but spent on the employee's behalf
//   (Kafalat, Khata consumption, other salary deductions)
// + loans and advances newly handed to the employee this month
//
// Amounts that would count the same money twice are reported but never added:
//   - bonuses/additions: they raise net salary, so the cash/card payment already contains them
//   - installments of loans given in an earlier month: that loan was counted when it was given
//   - previous month remaining / carry forward: counted only when it is actually paid
//
// Internet deducted from salary is NOT an expense by default: it is reported under not_added only.
//
// Expense rules decide which components are counted. The defaults reproduce the rules above
// (everything counted except Internet). Rules only choose what is added to the total: the
// salary, Khata, adjustment and Internet records themselves are never changed.

const EXPENSE_COMPONENTS = [
  { key: 'salary', label: 'Salary Paid' },
  { key: 'khata', label: 'Khata' },
  { key: 'kafalat', label: 'Kafalat' },
  { key: 'adjustments', label: 'Adjustments (deductions)' },
  { key: 'loans', label: 'Loans Given' },
  { key: 'advances', label: 'Advances Given' },
  { key: 'internet', label: 'Internet' }
];

const DEFAULT_EXPENSE_RULES = Object.freeze({
  salary: true,
  khata: true,
  kafalat: true,
  adjustments: true,
  loans: true,
  advances: true,
  internet: false
});

// Fills any missing key from the defaults, so a rule set saved before a component existed
// keeps working. Accepts an object or its JSON text.
function normalizeExpenseRules(rules) {
  let src = rules;
  if (typeof src === 'string') {
    try { src = JSON.parse(src); } catch (e) { src = null; }
  }
  const out = { ...DEFAULT_EXPENSE_RULES };
  if (src && typeof src === 'object') {
    EXPENSE_COMPONENTS.forEach(({ key }) => {
      if (typeof src[key] === 'boolean') out[key] = src[key];
    });
  }
  return out;
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

const labelOf = (adj) => String(adj.custom_label || adj.type || '').toLowerCase().trim();

const isGive = (adj) => adj.action_type === 'Give' || adj.action_type === 'Add';
const isDeduct = (adj) => adj.action_type === 'Deduct';

// Mirrors the label routing in computeMonthlyPayrollReport.processAdjustment, plus the
// 'Advance Recovery' type that POST /advance creates with the label 'Monthly Cut'.
function isAdvanceOrLoan(adj) {
  const label = labelOf(adj);
  const type = String(adj.type || '').toLowerCase();
  return label.includes('advance') || label.includes('loan') || label === 'this m. adv' || label === 'adv'
    || type.includes('advance') || type.includes('loan');
}
const isLastMonthCarry = (label) => label.includes('last month') || label === 'last month bal';
const isInternet = (label) => label.includes('internet') || label === 'net' || label.includes('wifi');
const isKafalat = (label) => label.includes('kafalat');
const isBonus = (label) => label.includes('bonus');

function adjustmentValue(adj, baseSalary, isRecurring) {
  let value = adj.amount_type === 'Percentage'
    ? num(baseSalary) * (num(adj.amount) / 100)
    : num(adj.amount);
  if (isRecurring && adj.remaining_amount !== null && adj.remaining_amount !== undefined && isDeduct(adj)) {
    value = Math.min(value, num(adj.remaining_amount));
  }
  return Math.max(0, value);
}

const monthOf = (value) => {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }
  return String(value).substring(0, 7);
};

/**
 * @param {object} p
 * @param {string} p.month                     'YYYY-MM'
 * @param {number} p.baseSalary                for percentage adjustments
 * @param {Array}  p.payments                  employee_payroll_payments rows for the month
 * @param {number} [p.fallbackCashPaid]        used only when there are no payment rows (legacy Paid records)
 * @param {number} [p.fallbackBankPaid]
 * @param {number} p.kafalat                   effective Kafalat deduction for the month (frozen once Paid)
 * @param {number} p.internet                  effective Internet deduction for the month (frozen once Paid)
 * @param {number} p.khataDeduction            Khata deducted from this month's salary (negative = credit added)
 * @param {object} p.dynamicAdjustments        { [columnLabel]: value } effective spreadsheet columns
 * @param {Array}  p.adjustmentTypes           payroll_adjustment_types rows ({ label, action })
 * @param {Array}  p.recurringAdjustments      recurring adjustments active in this month
 * @param {Array}  p.financialAdjustments      one-time adjustments dated in this month
 * @param {object} [p.rules]                   expense rules ({ salary, khata, ... }); defaults if omitted
 */
function computeTotalExpense(p) {
  const month = p.month;
  const rules = normalizeExpenseRules(p.rules);
  // Line items behind each component, for the breakdown view.
  const items = { adjustments: [], loans: [], advances: [], additions: [], recoveries: [] };
  const addItem = (bucket, label, amount, extra) => {
    items[bucket].push({ label: String(label || 'Adjustment'), amount: round2(amount), ...(extra || {}) });
  };
  const baseSalary = num(p.baseSalary);

  // A. Salary actually paid, by method.
  let cashPaid = 0;
  let bankPaid = 0;
  let otherPaid = 0;
  const payments = Array.isArray(p.payments) ? p.payments : [];
  if (payments.length > 0) {
    payments.forEach(pay => {
      const method = String(pay.payment_method || '').toLowerCase();
      const amount = num(pay.amount);
      if (method === 'cash') cashPaid += amount;
      else if (method === 'bank' || method === 'card') bankPaid += amount;
      else otherPaid += amount;
    });
  } else {
    cashPaid = num(p.fallbackCashPaid);
    bankPaid = num(p.fallbackBankPaid);
  }
  const salaryPaid = cashPaid + bankPaid + otherPaid;

  // B/C/G. Withheld from salary but spent on the employee.
  const kafalat = Math.max(0, num(p.kafalat));
  const internet = Math.max(0, num(p.internet));
  // Khata is signed: a deduction (food taken on Khata) is a cost on top of the salary paid;
  // a negative value is Khata credit (extra cash the employee had paid in) returned through
  // the salary, so it is already inside salaryPaid and must be taken back out.
  const khata = num(p.khataDeduction);

  let otherDeductions = 0;
  let additionsInSalary = 0;
  let newLoans = 0;
  let newAdvances = 0;
  let loanRecoveries = 0;
  let untrackedLoans = 0;

  // Spreadsheet (dynamic) columns: Deduct columns are salary deductions, Add columns are additions.
  const adjustmentTypes = Array.isArray(p.adjustmentTypes) ? p.adjustmentTypes : [];
  const dynamic = p.dynamicAdjustments || {};
  adjustmentTypes.forEach(col => {
    const label = String(col.label || '').toLowerCase();
    if (isLastMonthCarry(label) || isInternet(label) || isKafalat(label)) return;
    if (isAdvanceOrLoan({ custom_label: col.label })) return;
    const value = num(dynamic[col.label]);
    if (value === 0) return;
    if (col.action === 'Deduct') {
      if (value > 0) { otherDeductions += value; addItem('adjustments', col.label, value); }
    } else if (value > 0) {
      additionsInSalary += value;
      addItem('additions', col.label, value);
    } else {
      otherDeductions += -value; // a 'Both' column entered as a negative is a deduction
      addItem('adjustments', col.label, -value);
    }
  });
  const dynamicLabels = new Set(adjustmentTypes.map(c => String(c.label || '').toLowerCase()));

  const classify = (adj, isRecurring) => {
    const label = labelOf(adj);
    const value = adjustmentValue(adj, baseSalary, isRecurring);
    if (value === 0) return;

    if (isAdvanceOrLoan(adj)) {
      if (isGive(adj)) {
        // An advance added to salary is paid out through the salary payment itself.
        additionsInSalary += value;
        addItem('additions', adj.custom_label || adj.type || 'Advance', value);
        return;
      }
      if (!isDeduct(adj)) return;
      if (!isRecurring) {
        // One-time "This M. Adv": advance handed over this month, recovered from this month's salary.
        newAdvances += value;
        addItem('advances', adj.custom_label || adj.type || 'Advance', value);
        return;
      }
      const startMonth = monthOf(adj.start_date) || monthOf(adj.created_at);
      // A continuation row is the same loan carried on after an edit in a later month.
      const isContinuation = adj.continued_from !== null && adj.continued_from !== undefined;
      if (startMonth === month && !isContinuation) {
        // Loan disbursed this month; its installments are recoveries, never new expense.
        if (adj.principal_amount !== null && adj.principal_amount !== undefined) {
          newLoans += Math.max(0, num(adj.principal_amount));
          addItem('loans', adj.custom_label || adj.type || 'Loan', Math.max(0, num(adj.principal_amount)));
        } else {
          untrackedLoans += 1; // no total limit recorded: the loan amount is unknown
          addItem('loans', adj.custom_label || adj.type || 'Loan', 0, { untracked: true });
        }
      } else {
        loanRecoveries += value;
        addItem('recoveries', adj.custom_label || adj.type || 'Loan installment', value);
      }
      return;
    }

    if (isLastMonthCarry(label)) return;            // carry-forward, not a new expense
    if (isInternet(label) || isKafalat(label)) return; // already taken from the effective totals
    if (dynamicLabels.has(label)) return;            // already taken from the dynamic columns

    const name = adj.custom_label || adj.type || 'Adjustment';
    if (isBonus(label)) {
      // a deducted bonus only trims an addition
      if (isGive(adj)) { additionsInSalary += value; addItem('additions', name, value); }
      return;
    }
    if (isDeduct(adj)) {
      otherDeductions += value;
      addItem('adjustments', name, value, { recurring: !!isRecurring });
    } else if (isGive(adj)) {
      additionsInSalary += value;
      addItem('additions', name, value);
    }
  };

  (p.recurringAdjustments || []).forEach(adj => classify(adj, true));
  (p.financialAdjustments || []).forEach(adj => classify(adj, false));

  const amounts = {
    salary: salaryPaid,
    khata,
    kafalat,
    adjustments: otherDeductions,
    loans: newLoans,
    advances: newAdvances,
    internet
  };
  // Only components switched on by the rules are added. By default Internet stays deducted
  // from salary but is not a business expense.
  const total = EXPENSE_COMPONENTS.reduce((sum, { key }) => sum + (rules[key] ? amounts[key] : 0), 0);

  const components = {};
  const notAdded = {};
  const put = (included, key, value) => { (included ? components : notAdded)[key] = round2(value); };
  put(rules.salary, 'salary_paid', salaryPaid);
  put(rules.salary, 'cash_paid', cashPaid);
  put(rules.salary, 'bank_paid', bankPaid);
  put(rules.salary, 'other_paid', otherPaid);
  put(rules.kafalat, 'kafalat', kafalat);
  put(rules.khata, 'khata', khata);
  put(rules.adjustments, 'other_deductions', otherDeductions);
  put(rules.loans, 'new_loans', newLoans);
  put(rules.advances, 'new_advances', newAdvances);
  put(rules.internet, 'internet', internet);
  // Never added: they are already inside the salary paid or were counted when the loan was given.
  notAdded.additions_in_salary = round2(additionsInSalary);
  notAdded.loan_recoveries = round2(loanRecoveries);

  const parts = EXPENSE_COMPONENTS.map(({ key, label }) => ({
    key,
    label,
    amount: round2(amounts[key]),
    included: !!rules[key],
    items: key === 'salary'
      ? [
          { label: 'Cash', amount: round2(cashPaid) },
          { label: 'Bank / Card', amount: round2(bankPaid) },
          ...(otherPaid ? [{ label: 'Other', amount: round2(otherPaid) }] : [])
        ]
      : (items[key] || [])
  }));

  return {
    total: round2(total),
    rules,
    parts,
    components,
    not_added: notAdded,
    info: {
      additions_in_salary: items.additions,
      loan_recoveries: items.recoveries
    },
    untracked_loans: untrackedLoans
  };
}

module.exports = {
  computeTotalExpense,
  isAdvanceOrLoan,
  EXPENSE_COMPONENTS,
  DEFAULT_EXPENSE_RULES,
  normalizeExpenseRules
};
