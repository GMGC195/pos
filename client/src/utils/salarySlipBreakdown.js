/**
 * Shared Khata / Carry Forward breakdown for the Employee Salary Slip.
 *
 * Every salary-slip surface (Payroll 80mm print, Payroll A4 statement, Salary Pay
 * preview + print, RawBT ESC/POS) derives these values here, from the real
 * salary / Khata / carry-forward records, so no renderer invents its own values
 * and the preview always matches the printed slip.
 *
 *  - khataDeduction      : actual salary-period Khata transaction, falling back to payroll record
 *                          (negative = Khata credit added to the salary)
 *  - previousCarryForward: previous month's remaining balance brought into this period
 *  - remainingPayable    : net_salary - total paid (still owed to the employee)
 *  - currentCarryForward : carried_forward_to_next / carry_forward_amount (signed)
 */

const num = (value) => {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (value) => Math.round(num(value) * 100) / 100;

const isBlank = (value) => value === undefined || value === null || value === '';
const PRINT_PAGE_WIDTH_MM = 80;
const PRINT_PAGE_MARGIN_MM = 2;

export const SALARY_SLIP_LAYOUT_CSS = `
  @page {
    margin: ${PRINT_PAGE_MARGIN_MM}mm 0;
  }
  .salary-slip {
    width: ${PRINT_PAGE_WIDTH_MM}mm;
    max-width: ${PRINT_PAGE_WIDTH_MM}mm;
    margin: 0;
    font-size: 13px;
    line-height: 1.3;
  }
  html, body {
    width: ${PRINT_PAGE_WIDTH_MM}mm !important;
    max-width: ${PRINT_PAGE_WIDTH_MM}mm !important;
    margin: 0 !important;
    padding: 0 !important;
  }
  .salary-slip {
    width: ${PRINT_PAGE_WIDTH_MM}mm !important;
    max-width: ${PRINT_PAGE_WIDTH_MM}mm !important;
    margin: 0 !important;
    font-size: 13px !important;
  }
  .salary-slip [style*="font-size"] {
    font-size: 12px !important;
  }
  .salary-slip .slip-title {
    font-size: 16px !important;
  }
  .salary-slip .row {
    font-size: 13px !important;
    line-height: 1.3 !important;
    gap: 4px;
  }
  .salary-slip .row.bold {
    font-size: 14px !important;
  }
  .salary-slip .row-title {
    font-size: 13px !important;
  }
  .salary-slip .attendance-summary {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 2px 4px;
    padding: 2px 0;
    font-size: 12px;
    line-height: 1.3;
  }
  .salary-slip .attendance-summary-item {
    min-width: 0;
    white-space: nowrap;
  }
  .salary-slip .row > span:first-child {
    flex: 1 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .salary-slip .row .right {
    flex: 0 1 auto;
    max-width: 55%;
    white-space: normal;
    overflow-wrap: anywhere;
    margin-right: 0 !important;
    padding-right: 0 !important;
  }
  @media print {
    html, body {
      background: #fff !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    .salary-slip .row,
    .salary-slip .row-title,
    .salary-slip .divider-solid,
    .salary-slip .divider-double,
    .salary-slip .divider-dashed,
    .salary-slip div[style*="border-bottom"] {
      page-break-inside: avoid;
      break-inside: avoid-page;
    }
    .salary-slip .row-title {
      page-break-after: avoid;
      break-after: avoid-page;
    }
    .salary-slip .attendance-summary {
      page-break-inside: avoid;
      break-inside: avoid-page;
    }
  }
`;

/** Pick the first defined, non-empty value. */
const pick = (...values) => {
  for (const value of values) {
    if (!isBlank(value)) return value;
  }
  return undefined;
};

export const formatSar = (amount, currency = 'SAR') => {
  const value = round2(amount);
  return `${value < 0 ? '-' : ''}${currency} ${Math.abs(value).toFixed(2)}`;
};

export function buildAttendanceSummaryHtml({
  presents = 0,
  absents = 0,
  leaves = 0,
  holidays = 0,
  overtime = 0,
  late = 0
} = {}) {
  const items = [
    ['Present', presents],
    ['Absent', absents],
    ['Leave', leaves],
    ['Holiday', holidays],
    ['Only OT Days', overtime], // days worked under 6h: all hours count as overtime
    ['Late', late]
  ];
  return `<div class="attendance-summary">${items.map(([label, count]) =>
    `<span class="attendance-summary-item">${label}: ${count ?? 0}</span>`
  ).join('')}</div>`;
}

/**
 * @param {object} options
 * @param {object} options.slip       Raw payroll row or payment-history row.
 * @param {number} options.netSalary  Net payable salary already computed by the caller.
 * @param {number} options.totalPaid  Total amount already disbursed for this period.
 */
export function getSalarySlipExtras({ slip = {}, netSalary = 0, totalPaid = 0 }) {
  const transactionKhataDeduction = round2(Math.abs(num(slip.khata_transaction_deduction)));
  const payrollKhataDeduction = round2(Math.max(0, num(slip.khata_deduction)));
  // A negative khata_deduction is Khata credit (the employee paid more than they took)
  // that was added to the salary. It is returned as a negative khataDeduction.
  const khataCredit = round2(Math.max(0, -num(slip.khata_deduction)));
  const khataDeduction = khataCredit > 0
    ? -khataCredit
    : (transactionKhataDeduction > 0 ? transactionKhataDeduction : payrollKhataDeduction);
  const khataCustomerId = pick(slip.khata_customer_id);
  const hasKhataCustomer = !isBlank(khataCustomerId) && String(khataCustomerId) !== '0';
  const hasKhataTransactions = Array.isArray(slip.khata_transactions) && slip.khata_transactions.length > 0;
  const hasRegistrationFlag = slip.is_khata_registered !== undefined && slip.is_khata_registered !== null;
  const isRegistered = slip.is_khata_registered === true ||
    slip.is_khata_registered === 'true' ||
    slip.is_khata_registered === 1;

  // Khata details are only meaningful for an employee linked to a Khata account.
  const isKhataLinked =
    isRegistered ||
    hasKhataCustomer ||
    hasKhataTransactions ||
    transactionKhataDeduction > 0 ||
    (!hasRegistrationFlag && (payrollKhataDeduction > 0 || khataCredit > 0));

  // Previous month's remaining balance carried into this period.
  const previousCarryForward = round2(num(slip.last_month_balance));

  // Amount carried out of this period into the next month (actual saved record).
  const currentCarryForward = round2(
    num(pick(slip.carried_forward_to_next, slip.carry_forward_amount, 0))
  );

  // Outstanding amount still owed to the employee for this period. An amount
  // carried forward has moved to next month, so it is no longer remaining here.
  const remainingPayable = round2(num(netSalary) - num(totalPaid) - currentCarryForward);

  return {
    isKhataLinked,
    khataDeduction,
    previousCarryForward,
    currentCarryForward,
    remainingPayable,
    remainingPayableDisplay: Math.max(0, remainingPayable)
  };
}

const htmlRow = (label, value, valueStyle = '') =>
  `<div class="row" style="font-size: 10.5px; padding: 1px 0;">
     <span>${label}</span>
     <span class="right" style="${valueStyle}">${value}</span>
   </div>`;

/**
 * Khata account details - only shown when the employee is linked to Khata.
 */
export function buildKhataDetailsHtml(extras, currency = 'SAR') {
  if (!extras || !extras.isKhataLinked) return '';
  return `
    <div class="row-title">KHATA ACCOUNT DETAILS</div>
    ${extras.khataDeduction < 0
      ? htmlRow('Khata Credit (added to salary):', `+${formatSar(-extras.khataDeduction, currency)}`)
      : htmlRow('Total Khata Deduction:', `-${formatSar(extras.khataDeduction, currency)}`)}
  `;
}

/**
 * CARRY FORWARD SUMMARY block.
 *
 * The previous month's carry forward already appears on its own labelled line in
 * the earnings section (it is part of the net salary arithmetic), so it is not
 * repeated here. This block adds the two figures that were missing from the slip:
 * the amount still owed to the employee, and the amount carried to next month.
 */
export function buildCarryForwardSummaryHtml(extras, currency = 'SAR') {
  if (!extras) return '';
  const { remainingPayableDisplay, currentCarryForward } = extras;
  const rows = [
    htmlRow('Remaining Payable:', formatSar(remainingPayableDisplay, currency), 'font-weight: 700;'),
    htmlRow(
      'Carried Forward to Next Month:',
      formatSar(currentCarryForward, currency),
      'font-weight: 700;'
    )
  ];
  return `
    <div class="divider-dashed"></div>
    <div class="row-title" style="font-size: 10.5px;">CARRY FORWARD SUMMARY</div>
    ${rows.join('')}
  `;
}