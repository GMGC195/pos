import React from 'react';
import { Trash2 } from 'lucide-react';
import { CURRENCY } from '../config';

// Shared by the Logs page (Salary tab) and the Salary Spreadsheet page, so both show
// the same salary spreadsheet, salary register and payment records from the same data.

const cell = { padding: '10px 14px' };
const money = (v) => (parseFloat(v || 0) || 0).toFixed(2);

export const formatPaymentTimestamp = (ts) => {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleString('en-US', {
      month: 'short', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  } catch {
    return String(ts);
  }
};

// Remaining = net − paid − carried forward (same rule as the Payroll detail page)
export const expenseRowRemaining = (emp) => {
  const paid = (parseFloat(emp.cash_paid || 0) || 0) + (parseFloat(emp.bank_paid || 0) || 0);
  const net = parseFloat(emp.net_salary || 0) || 0;
  const carried = parseFloat(emp.carried_out || 0) || 0;
  return { paid, net, carried, rem: Math.round((net - paid - carried) * 100) / 100 };
};

function Card({ title, count, children }) {
  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--surface-3)', borderRadius: 12, overflow: 'hidden' }}>
      <div style={{ padding: '12px 16px', background: 'var(--surface-2)', borderBottom: '1px solid var(--surface-3)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--text)' }}>{title}</span>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{count}</span>
      </div>
      <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>{children}</div>
    </div>
  );
}

export function SalaryExpensesTable({ rows, month, onEmployeeClick, loading, title = 'Monthly Salary Expenses Sheet' }) {
  const totals = rows.reduce((t, emp) => {
    const { paid, net, rem } = expenseRowRemaining(emp);
    t.net += net; t.paid += paid; t.rem += rem;
    return t;
  }, { net: 0, paid: 0, rem: 0 });

  return (
    <Card title={`${title} (${month})`} count={`${rows.length} Employees`}>
      <table style={{ width: '100%', minWidth: 760, borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr style={{ background: 'var(--surface-2)', borderBottom: '2px solid var(--surface-3)', color: 'var(--text-secondary)', textAlign: 'left' }}>
            <th style={cell}>#</th>
            <th style={cell}>Employee</th>
            <th style={cell}>Branch</th>
            <th style={{ ...cell, textAlign: 'right' }}>Base (SAR)</th>
            <th style={{ ...cell, textAlign: 'right' }}>Base Earned</th>
            <th style={{ ...cell, textAlign: 'right' }}>Net Payable</th>
            <th style={{ ...cell, textAlign: 'right' }}>Paid</th>
            <th style={{ ...cell, textAlign: 'right' }}>Remaining</th>
            <th style={{ ...cell, textAlign: 'center' }}>Status</th>
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr><td colSpan={9} style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>Loading...</td></tr>
          ) : rows.length === 0 ? (
            <tr>
              <td colSpan={9} style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>
                No payroll calculations found for {month}.
              </td>
            </tr>
          ) : (
            rows.map((emp, idx) => {
              const { paid, net, carried, rem } = expenseRowRemaining(emp);
              const settled = rem <= 0 && (paid > 0 || carried !== 0 || net <= 0);
              return (
                <tr key={emp.id} style={{ borderBottom: '1px solid var(--surface-2)' }}>
                  <td style={{ ...cell, textAlign: 'center', color: 'var(--text-muted)' }}>{idx + 1}</td>
                  <td style={{ ...cell, fontWeight: 700, color: 'var(--text)' }}>
                    {onEmployeeClick ? (
                      <button
                        type="button"
                        onClick={() => onEmployeeClick(emp)}
                        title={`Open ${emp.name}'s salary details`}
                        style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', fontWeight: 700, color: '#1d4ed8', textDecoration: 'underline', textUnderlineOffset: 2, cursor: 'pointer', textAlign: 'left' }}
                      >
                        {emp.name}
                      </button>
                    ) : emp.name}
                  </td>
                  <td style={{ ...cell, color: 'var(--text-secondary)' }}>{emp.branch || 'Branch 1'}</td>
                  <td style={{ ...cell, textAlign: 'right' }}>{money(emp.base_salary)}</td>
                  <td style={{ ...cell, textAlign: 'right' }}>{money(emp.payable_salary || emp.base_salary)}</td>
                  <td style={{ ...cell, textAlign: 'right', fontWeight: 800, color: '#166534' }}>{net.toFixed(2)}</td>
                  <td style={{ ...cell, textAlign: 'right', fontWeight: 800, color: '#0369a1' }}>{paid.toFixed(2)}</td>
                  <td style={{ ...cell, textAlign: 'right', fontWeight: 800, color: rem > 0 ? '#b91c1c' : '#15803d' }}>
                    {rem.toFixed(2)}
                    {carried !== 0 && <div style={{ fontSize: 10, fontWeight: 600, color: '#c2410c' }}>Carried {carried.toFixed(2)}</div>}
                  </td>
                  <td style={{ ...cell, textAlign: 'center' }}>
                    <span style={{
                      padding: '3px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700,
                      background: settled ? '#dcfce7' : (paid > 0 ? '#fef3c7' : '#fee2e2'),
                      color: settled ? '#15803d' : (paid > 0 ? '#b45309' : '#b91c1c')
                    }}>
                      {settled ? 'Paid' : (paid > 0 ? 'Partial' : 'Pending')}
                    </span>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
        {!loading && rows.length > 0 && (
          <tfoot>
            <tr style={{ background: 'var(--surface-2)', borderTop: '2px solid var(--surface-3)', fontWeight: 800 }}>
              <td colSpan={5} style={{ ...cell, textAlign: 'right' }}>Total</td>
              <td style={{ ...cell, textAlign: 'right', color: '#166534' }}>{totals.net.toFixed(2)}</td>
              <td style={{ ...cell, textAlign: 'right', color: '#0369a1' }}>{totals.paid.toFixed(2)}</td>
              <td style={{ ...cell, textAlign: 'right' }}>{totals.rem.toFixed(2)}</td>
              <td />
            </tr>
          </tfoot>
        )}
      </table>
    </Card>
  );
}

export function SalaryPaymentsTable({ payments, month, isAdmin, onDelete, deletingId, loading }) {
  const total = payments.reduce((s, p) => s + (parseFloat(p.amount || 0) || 0), 0);
  const cols = isAdmin && onDelete ? 8 : 7;
  return (
    <Card title={`Salary Paid Transaction Records (${month})`} count={`${payments.length} Payments · ${CURRENCY} ${total.toFixed(2)}`}>
      <table style={{ width: '100%', minWidth: 720, borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr style={{ background: 'var(--surface-2)', borderBottom: '2px solid var(--surface-3)', color: 'var(--text-secondary)', textAlign: 'left' }}>
            <th style={cell}>#</th>
            <th style={cell}>Payment Date</th>
            <th style={cell}>Employee</th>
            <th style={cell}>Method</th>
            <th style={{ ...cell, textAlign: 'right' }}>Amount (SAR)</th>
            <th style={cell}>Reference</th>
            <th style={cell}>Paid By</th>
            {cols === 8 && <th style={{ ...cell, textAlign: 'center' }}>Action</th>}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr><td colSpan={cols} style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>Loading...</td></tr>
          ) : payments.length === 0 ? (
            <tr>
              <td colSpan={cols} style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>
                No payment transactions found for {month}.
              </td>
            </tr>
          ) : (
            payments.map((p, idx) => (
              <tr key={p.id} style={{ borderBottom: '1px solid var(--surface-2)' }}>
                <td style={{ ...cell, textAlign: 'center', color: 'var(--text-muted)' }}>{idx + 1}</td>
                <td style={{ ...cell, whiteSpace: 'nowrap' }}>{formatPaymentTimestamp(p.payment_date || p.created_at)}</td>
                <td style={{ ...cell, fontWeight: 700, color: 'var(--text)' }}>
                  {p.employee_name || '-'}
                  {month === 'All' && p.month && <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)' }}>Salary month {p.month}</div>}
                </td>
                <td style={cell}>
                  <span style={{ fontWeight: 700, color: (p.payment_method || '').toLowerCase() === 'bank' ? '#0284c7' : '#16a34a' }}>
                    {(p.payment_method || '').toLowerCase() === 'bank' ? 'Card / Bank' : (p.payment_method || 'Cash')}
                  </span>
                </td>
                <td style={{ ...cell, textAlign: 'right', fontWeight: 800, color: '#166534', whiteSpace: 'nowrap' }}>
                  {CURRENCY} {money(p.amount)}
                </td>
                <td style={{ ...cell, color: 'var(--text-secondary)' }}>{p.reference || p.notes || '-'}</td>
                <td style={{ ...cell, color: 'var(--text-secondary)' }}>{p.paid_by || 'Admin'}</td>
                {cols === 8 && (
                  <td style={{ ...cell, textAlign: 'center' }}>
                    <button
                      type="button"
                      onClick={() => onDelete(p)}
                      disabled={deletingId === p.id}
                      style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: deletingId === p.id ? 'not-allowed' : 'pointer', padding: 4 }}
                      title="Delete Payment Record"
                    >
                      <Trash2 size={15} />
                    </button>
                  </td>
                )}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </Card>
  );
}

const STATUS_STYLE = {
  Paid: { background: '#dcfce7', color: '#15803d' },
  Partial: { background: '#fef3c7', color: '#b45309' },
  Pending: { background: '#fee2e2', color: '#b91c1c' }
};

// Salary register: every saved salary record (one row per employee per month), as stored.
export function SalaryRegisterTable({ rows, month, onEmployeeClick, loading }) {
  const sum = (k) => rows.reduce((t, r) => t + (parseFloat(r[k] || 0) || 0), 0);
  const remainingOf = (r) => Math.round(((parseFloat(r.net_salary) || 0) - (parseFloat(r.paid_amount) || 0) - (parseFloat(r.carried_out) || 0)) * 100) / 100;
  const totalRemaining = rows.reduce((t, r) => t + remainingOf(r), 0);
  const right = { ...cell, textAlign: 'right', whiteSpace: 'nowrap' };
  return (
    <Card title={`Salary Register (${month === 'All' ? 'All Months' : month})`} count={`${rows.length} Salary Records`}>
      <table style={{ width: '100%', minWidth: 1180, borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr style={{ background: 'var(--surface-2)', borderBottom: '2px solid var(--surface-3)', color: 'var(--text-secondary)', textAlign: 'left' }}>
            <th style={cell}>#</th>
            <th style={cell}>Month</th>
            <th style={cell}>Employee</th>
            <th style={cell}>Branch</th>
            <th style={{ ...cell, textAlign: 'right' }}>Payable</th>
            <th style={{ ...cell, textAlign: 'right' }}>Adjustments</th>
            <th style={{ ...cell, textAlign: 'right' }}>Khata</th>
            <th style={{ ...cell, textAlign: 'right' }}>Net Salary</th>
            <th style={{ ...cell, textAlign: 'right' }}>Cash</th>
            <th style={{ ...cell, textAlign: 'right' }}>Card / Bank</th>
            <th style={{ ...cell, textAlign: 'right' }}>Total Paid</th>
            <th style={{ ...cell, textAlign: 'right' }}>Carried</th>
            <th style={{ ...cell, textAlign: 'right' }}>Remaining</th>
            <th style={{ ...cell, textAlign: 'center' }}>Status</th>
            <th style={cell}>Paid Date</th>
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr><td colSpan={15} style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>Loading...</td></tr>
          ) : rows.length === 0 ? (
            <tr>
              <td colSpan={15} style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>
                No saved salary records for {month === 'All' ? 'any month' : month}.
              </td>
            </tr>
          ) : (
            rows.map((r, idx) => {
              const rem = remainingOf(r);
              const carried = parseFloat(r.carried_out || 0) || 0;
              const adj = parseFloat(r.total_adjustments || 0) || 0;
              const st = STATUS_STYLE[r.status] || STATUS_STYLE.Pending;
              return (
                <tr key={r.id} style={{ borderBottom: '1px solid var(--surface-2)' }}>
                  <td style={{ ...cell, textAlign: 'center', color: 'var(--text-muted)' }}>{idx + 1}</td>
                  <td style={{ ...cell, whiteSpace: 'nowrap', fontWeight: 600 }}>{r.month}</td>
                  <td style={{ ...cell, fontWeight: 700, color: 'var(--text)' }}>
                    {onEmployeeClick ? (
                      <button
                        type="button"
                        onClick={() => onEmployeeClick({ id: r.employee_id, name: r.employee_name, month: r.month })}
                        title={`Open ${r.employee_name || 'employee'}'s salary for ${r.month}`}
                        style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', fontWeight: 700, color: '#1d4ed8', textDecoration: 'underline', textUnderlineOffset: 2, cursor: 'pointer', textAlign: 'left' }}
                      >
                        {r.employee_name || `#${r.employee_id}`}
                      </button>
                    ) : (r.employee_name || `#${r.employee_id}`)}
                    {r.employee_code && <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)' }}>{r.employee_code}</div>}
                  </td>
                  <td style={{ ...cell, color: 'var(--text-secondary)' }}>{r.branch || '-'}</td>
                  <td style={right}>{money(r.payable_salary)}</td>
                  <td style={{ ...right, color: adj < 0 ? '#b91c1c' : adj > 0 ? '#15803d' : 'inherit' }}>{adj > 0 ? '+' : ''}{adj.toFixed(2)}</td>
                  <td style={{ ...right, color: parseFloat(r.khata_deduction) > 0 ? '#c2410c' : parseFloat(r.khata_deduction) < 0 ? '#15803d' : 'inherit' }}>{parseFloat(r.khata_deduction) > 0 ? `−${money(r.khata_deduction)}` : parseFloat(r.khata_deduction) < 0 ? `+${money(-parseFloat(r.khata_deduction))}` : '0.00'}</td>
                  <td style={{ ...right, fontWeight: 800, color: '#166534' }}>{money(r.net_salary)}</td>
                  <td style={right}>{money(r.cash_paid)}</td>
                  <td style={right}>{money(r.bank_paid)}</td>
                  <td style={{ ...right, fontWeight: 800, color: '#0369a1' }}>{money(r.paid_amount)}</td>
                  <td style={{ ...right, color: carried !== 0 ? '#c2410c' : 'var(--text-muted)' }}>{carried.toFixed(2)}</td>
                  <td style={{ ...right, fontWeight: 800, color: rem > 0 ? '#b91c1c' : '#15803d' }}>{rem.toFixed(2)}</td>
                  <td style={{ ...cell, textAlign: 'center' }}>
                    <span style={{ padding: '3px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700, ...st }}>{r.status || 'Pending'}</span>
                  </td>
                  <td style={{ ...cell, whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>{r.paid_date ? formatPaymentTimestamp(r.paid_date) : '-'}</td>
                </tr>
              );
            })
          )}
        </tbody>
        {!loading && rows.length > 0 && (
          <tfoot>
            <tr style={{ background: 'var(--surface-2)', borderTop: '2px solid var(--surface-3)', fontWeight: 800 }}>
              <td colSpan={4} style={{ ...cell, textAlign: 'right' }}>Total</td>
              <td style={right}>{sum('payable_salary').toFixed(2)}</td>
              <td style={right}>{sum('total_adjustments').toFixed(2)}</td>
              <td style={right}>{sum('khata_deduction').toFixed(2)}</td>
              <td style={{ ...right, color: '#166534' }}>{sum('net_salary').toFixed(2)}</td>
              <td style={right}>{sum('cash_paid').toFixed(2)}</td>
              <td style={right}>{sum('bank_paid').toFixed(2)}</td>
              <td style={{ ...right, color: '#0369a1' }}>{sum('paid_amount').toFixed(2)}</td>
              <td style={right}>{sum('carried_out').toFixed(2)}</td>
              <td style={right}>{totalRemaining.toFixed(2)}</td>
              <td colSpan={2} />
            </tr>
          </tfoot>
        )}
      </table>
    </Card>
  );
}
