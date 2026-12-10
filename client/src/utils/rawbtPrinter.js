import { getSalarySlipExtras } from './salarySlipBreakdown';

function sanitizeThermalText(str) {
  if (!str) return '';
  return String(str)
    .replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\s*-\s*$/, '')
    .replace(/^\s*-\s*/, '')
    .replace(/\s*-\s*-+/g, '-')
    .replace(/\(\s*\)/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim() || 'Item';
}

export const printViaRawBT = (orderData) => {
  let receiptText = "";
  const esc = '\x1B';
  const gs = '\x1D';
  const crlf = '\r\n';
  const cmds = esc + "@" + esc + "2"; // Initialize + standard line spacing

  // Header
  receiptText += cmds;
  receiptText += esc + 'a' + '\x01'; // Center align
  receiptText += esc + '!' + '\x18'; // Double height/width
  receiptText += "PIZZA SHOP" + crlf;
  receiptText += esc + '!' + '\x00'; // Normal text
  receiptText += "Kitchen Slip" + crlf;
  receiptText += "--------------------------------" + crlf;
  
  receiptText += esc + 'a' + '\x00'; // Left align
  receiptText += `Order #: ${orderData.order_id || orderData.id || 'NEW'}` + crlf;
  if (orderData.order_type) {
    receiptText += `Type: ${sanitizeThermalText(orderData.order_type)}` + crlf;
  }
  if (orderData.customer_name) {
    receiptText += `Customer: ${sanitizeThermalText(orderData.customer_name)}` + crlf;
  }
  if (orderData.table_no) {
    receiptText += `Table: ${sanitizeThermalText(orderData.table_no)}` + crlf;
  }
  receiptText += `Date: ${new Date().toLocaleString()}` + crlf;
  receiptText += "--------------------------------" + crlf;

  // Items
  if (orderData.items && Array.isArray(orderData.items)) {
    orderData.items.forEach((item, idx) => {
      const cleanName = sanitizeThermalText(item.name || item.item_name || '');
      const qty = item.qty || 1;
      const unitPrice = parseFloat(item.price || item.unit_price || 0);
      const lineTotal = item.total_price || (unitPrice * qty);
      
      receiptText += `${idx + 1}. ${cleanName}` + crlf;
      receiptText += `   ${qty} x SAR ${unitPrice.toFixed(2)} = SAR ${Number(lineTotal).toFixed(2)}` + crlf;
      if (item.selected_variations && item.selected_variations.length > 0) {
        receiptText += `   + ${item.selected_variations.map(v => sanitizeThermalText(v.name)).join(', ')}` + crlf;
      }
    });
  }
  receiptText += "--------------------------------" + crlf;

  // Totals
  receiptText += esc + 'a' + '\x02'; // Right align
  receiptText += `Subtotal: SAR ${orderData.subtotal}` + crlf;
  if (orderData.tax_amount > 0) {
    receiptText += `Tax: SAR ${orderData.tax_amount}` + crlf;
  }
  if (orderData.discount > 0) {
    receiptText += `Discount: -SAR ${orderData.discount}` + crlf;
  }
  receiptText += esc + '!' + '\x10'; // Double height for Total
  receiptText += `TOTAL: SAR ${orderData.total_amount}` + crlf;
  receiptText += esc + '!' + '\x00'; // Normal text

  // Footer
  receiptText += esc + 'a' + '\x01'; // Center align
  receiptText += crlf + "Thank you for your order!" + crlf;

  // Feed and cut
  receiptText += crlf + crlf + crlf + crlf;
  receiptText += esc + "i"; // partial cut

  const encodedText = btoa(unescape(encodeURIComponent(receiptText)));
  const rawbtUrl = `intent:${encodedText}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
  window.location.href = rawbtUrl;
};

export const printSalarySlipViaRawBT = (emp) => {
  if (!emp) return;
  let receiptText = "";
  const esc = '\x1B';
  const crlf = '\r\n';
  const cmds = esc + "@" + esc + "2";
  const LINE_WIDTH = 32;

  const rightAlign = (leftStr, rightStr, width = LINE_WIDTH) => {
    const left = String(leftStr || '');
    const right = String(rightStr || '');
    const space = Math.max(1, width - (left.length + right.length));
    return left + ' '.repeat(space) + right;
  };

  const baseSal = parseFloat(emp.base_salary || 0);
  const deductions = parseFloat(emp.deductions || 0);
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
  const cleanStr = (s, fallback = '') => (!s || s === 'undefined' || s === 'null') ? fallback : String(s).trim();

  // Khata / carry-forward figures - same source as the HTML slip so every
  // printer surface shows identical numbers.
  const slipExtras = getSalarySlipExtras({ slip: emp, netSalary, totalPaid });
  const targetMonth = cleanStr(emp?.month || emp?.pay_period, 'Current');

  let rawBranch = cleanStr(emp.branch || emp.employee_branch, 'B1');
  let branchName = 'B1';
  if (rawBranch.toLowerCase().includes('3') || rawBranch.toUpperCase() === 'B3' || rawBranch.toUpperCase() === 'R3') branchName = 'B3';
  else if (rawBranch.toLowerCase().includes('2') || rawBranch.toUpperCase() === 'B2' || rawBranch.toUpperCase() === 'R2') branchName = 'B2';
  else branchName = 'B1';

  receiptText += cmds;
  receiptText += esc + 'a' + '\x01';
  receiptText += esc + '!' + '\x18';
  receiptText += "SALARY SLIP" + crlf;
  receiptText += esc + '!' + '\x00';
  receiptText += new Date().toLocaleString() + crlf;
  receiptText += "================================" + crlf;

  receiptText += esc + 'a' + '\x00';
  receiptText += rightAlign("Employee:", sanitizeThermalText(cleanStr(emp.name || emp.employee_name, 'Staff'))) + crlf;
  receiptText += rightAlign("ID:", sanitizeThermalText(cleanStr(emp.employee_id || emp.employee_code || emp.id, 'N/A'))) + crlf;
  receiptText += rightAlign("Branch:", branchName) + crlf;
  receiptText += rightAlign("Period:", targetMonth) + crlf;
  receiptText += "--------------------------------" + crlf;

  receiptText += rightAlign("Base Salary:", `SAR ${baseSal.toFixed(2)}`) + crlf;
  receiptText += rightAlign("Worked Duty:", `SAR ${payableSal.toFixed(2)}`) + crlf;
  const otPay = parseFloat(emp.overtime_pay || 0);
  if (otPay > 0) {
    receiptText += rightAlign("Overtime:", `SAR ${otPay.toFixed(2)}`) + crlf;
  }
  const bonus = parseFloat(emp.bonus || 0);
  if (bonus > 0) {
    receiptText += rightAlign("Bonus:", `SAR ${bonus.toFixed(2)}`) + crlf;
  }

  if (deductions > 0) {
    receiptText += rightAlign("Cuts/Absence:", `SAR ${deductions.toFixed(2)}`) + crlf;
  }
  const advDeduct = parseFloat(emp.this_month_adv || emp.advance_deduction || 0);
  if (advDeduct > 0) {
    receiptText += rightAlign("Advance Deduct:", `SAR ${advDeduct.toFixed(2)}`) + crlf;
  }

  if (slipExtras.isKhataLinked) {
    receiptText += "KHATA ACCOUNT DETAILS" + crlf;
    receiptText += rightAlign("Total Khata Deduction:", `-SAR ${slipExtras.khataDeduction.toFixed(2)}`) + crlf;
  }

  receiptText += "--------------------------------" + crlf;
  receiptText += esc + '!' + '\x10';
  receiptText += rightAlign("NET PAYABLE:", `SAR ${netSalary.toFixed(2)}`) + crlf;
  receiptText += esc + '!' + '\x00';
  receiptText += "================================" + crlf;

  const curTransPaid = parseFloat(emp.current_paid_amount || 0);
  const curTransCash = parseFloat(emp.current_cash_paid || 0);
  const curTransBank = parseFloat(emp.current_bank_paid || 0);
  const prevPaid = emp.previous_paid_amount !== undefined 
    ? parseFloat(emp.previous_paid_amount) 
    : Math.max(0, totalPaid - curTransPaid);

  if (curTransPaid > 0) {
    receiptText += "CURRENT PAYMENT TRANSACTION" + crlf;
    if (curTransCash > 0) receiptText += rightAlign("Current Cash:", `SAR ${curTransCash.toFixed(2)}`) + crlf;
    if (curTransBank > 0) receiptText += rightAlign("Current Card/Bank:", `SAR ${curTransBank.toFixed(2)}`) + crlf;
    receiptText += esc + '!' + '\x10';
    receiptText += rightAlign("Current Disbursed:", `SAR ${curTransPaid.toFixed(2)}`) + crlf;
    receiptText += esc + '!' + '\x00';
    receiptText += "--------------------------------" + crlf;

    receiptText += "CUMULATIVE SALARY SUMMARY" + crlf;
    receiptText += rightAlign("Previous Paid:", `SAR ${prevPaid.toFixed(2)}`) + crlf;
    receiptText += rightAlign("Total Paid to Date:", `SAR ${totalPaid.toFixed(2)}`) + crlf;
    receiptText += rightAlign("Remaining Payable:", `SAR ${slipExtras.remainingPayableDisplay.toFixed(2)}`) + crlf;
    receiptText += rightAlign("Status:", totalPaid >= netSalary ? "PAID" : "PARTIAL") + crlf;
  } else {
    receiptText += rightAlign("Total Paid:", `SAR ${totalPaid.toFixed(2)}`) + crlf;
    if (cashPaid > 0) receiptText += rightAlign("Cash Paid:", `SAR ${cashPaid.toFixed(2)}`) + crlf;
    if (bankPaid > 0) receiptText += rightAlign("Bank Paid:", `SAR ${bankPaid.toFixed(2)}`) + crlf;
    receiptText += rightAlign("Remaining Payable:", `SAR ${slipExtras.remainingPayableDisplay.toFixed(2)}`) + crlf;
    receiptText += rightAlign("Status:", totalPaid >= netSalary ? "PAID" : "PARTIAL") + crlf;
  }
  receiptText += "--------------------------------" + crlf;

  // Carry forward summary - each amount on its own labelled line
  receiptText += "CARRY FORWARD SUMMARY" + crlf;
  receiptText += rightAlign("Prev Month CF:", `SAR ${slipExtras.previousCarryForward.toFixed(2)}`) + crlf;
  receiptText += rightAlign("Remaining Payable:", `SAR ${slipExtras.remainingPayableDisplay.toFixed(2)}`) + crlf;
  receiptText += rightAlign("Carried to Next:", `SAR ${slipExtras.currentCarryForward.toFixed(2)}`) + crlf;
  receiptText += "--------------------------------" + crlf;

  receiptText += crlf + "Sign: __________________________" + crlf;
  receiptText += esc + 'a' + '\x01';
  receiptText += crlf + "Thank You" + crlf;
  receiptText += crlf + crlf + crlf;
  receiptText += esc + "i";

  const encodedText = btoa(unescape(encodeURIComponent(receiptText)));
  const rawbtUrl = `intent:${encodedText}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
  window.location.href = rawbtUrl;
};
