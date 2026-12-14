import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { CURRENCY } from '../config';

// Salary financial activity log: who did what to which employee's money, with old and new values.
// Accepts rows from GET /api/payroll/audit-logs, or Salary rows from GET /api/logs.

// Current action names plus the names older entries were stored with.
export const SALARY_ACTIONS = {
  SALARY_PAID: { label: 'SALARY PAID', bg: '#dcfce7', fg: '#166534' },
  PAYMENT_RECORDED: { label: 'SALARY PAID', bg: '#dcfce7', fg: '#166534' },
  OVERPAYMENT_RECORDED: { label: 'SALARY PAID', bg: '#dcfce7', fg: '#166534' },
  'Salary Payment': { label: 'SALARY PAID', bg: '#dcfce7', fg: '#166534' },
  PAYMENT_DELETED: { label: 'PAYMENT DELETED', bg: '#fee2e2', fg: '#991b1b' },
  PAID_AMOUNT_CHANGED: { label: 'PAID AMOUNT CHANGED', bg: '#ffedd5', fg: '#9a3412' },
  SALARY_EDITED: { label: 'SALARY EDITED', bg: '#ffedd5', fg: '#9a3412' },
  RECORD_UPDATE: { label: 'SALARY EDITED', bg: '#ffedd5', fg: '#9a3412' },
  SALARY_UPDATED: { label: 'SALARY UPDATED', bg: '#e0f2fe', fg: '#075985' },
  BASE_SALARY_UPDATE: { label: 'SALARY UPDATED', bg: '#e0f2fe', fg: '#075985' },
  RECORD_CREATED: { label: 'SALARY UPDATED', bg: '#e0f2fe', fg: '#075985' },
  ADJUSTMENT_ADDED: { label: 'ADJUSTMENT ADDED', bg: '#dbeafe', fg: '#1e40af' },
  ADDITION_CREATE: { label: 'ADJUSTMENT ADDED', bg: '#dbeafe', fg: '#1e40af' },
  DEDUCTION_CREATE: { label: 'ADJUSTMENT ADDED', bg: '#dbeafe', fg: '#1e40af' },
  ADJUSTMENT_EDITED: { label: 'ADJUSTMENT EDITED', bg: '#fef3c7', fg: '#92400e' },
  ADDITION_UPDATE: { label: 'ADJUSTMENT EDITED', bg: '#fef3c7', fg: '#92400e' },
  DEDUCTION_UPDATE: { label: 'ADJUSTMENT EDITED', bg: '#fef3c7', fg: '#92400e' },
  ADJUSTMENT_DELETED: { label: 'ADJUSTMENT DELETED', bg: '#fee2e2', fg: '#991b1b' },
  ADDITION_DELETE: { label: 'ADJUSTMENT DELETED', bg: '#fee2e2', fg: '#991b1b' },
  DEDUCTION_DELETE: { label: 'ADJUSTMENT DELETED', bg: '#fee2e2', fg: '#991b1b' },
  LOAN_GIVEN: { label: 'LOAN GIVEN', bg: '#ede9fe', fg: '#5b21b6' },
  ADVANCE_GIVEN: { label: 'ADVANCE GIVEN', bg: '#ede9fe', fg: '#5b21b6' },
  KHAATA_DEDUCTED: { label: 'KHAATA DEDUCTED', bg: '#ffe4e6', fg: '#9f1239' },
  KHATA_SETTLED: { label: 'KHAATA DEDUCTED', bg: '#ffe4e6', fg: '#9f1239' },
  KHAATA_REVERTED: { label: 'KHAATA REVERTED', bg: '#ffe4e6', fg: '#9f1239' },
  KHATA_TRANSFERRED_OUT: { label: 'KHAATA MOVED TO NEXT MONTH', bg: '#ffedd5', fg: '#9a3412' },
  KHATA_TRANSFERRED_IN: { label: 'PREVIOUS MONTH KHAATA RECEIVED', bg: '#ffedd5', fg: '#9a3412' },
  CARRY_FORWARD: { label: 'REMAINING CARRIED FORWARD', bg: '#ccfbf1', fg: '#115e59' },
  CARRY_FORWARD_DELETED: { label: 'CARRY FORWARD DELETED', bg: '#fee2e2', fg: '#991b1b' },
  BALANCE_CLEARED: { label: 'BALANCE CLEARED', bg: '#fee2e2', fg: '#7f1d1d' },
  PAST_BALANCE_AND_LOAN_CLEARED: { label: 'BALANCE CLEARED', bg: '#fee2e2', fg: '#7f1d1d' },
  MONTH_RECORDS_CLEARED: { label: 'RECORDS CLEARED', bg: '#fee2e2', fg: '#7f1d1d' },
  PREVIOUS_RECORDS_DELETED: { label: 'RECORDS CLEARED', bg: '#fee2e2', fg: '#7f1d1d' },
  ALL_SALARY_RECORDS_WIPED: { label: 'RECORDS CLEARED', bg: '#fee2e2', fg: '#7f1d1d' }
};

export const actionMeta = (action) =>
  SALARY_ACTIONS[action] || { label: String(action || 'ACTIVITY').replace(/_/g, ' '), bg: '#f1f5f9', fg: '#334155' };

const toNum = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

// One shape for both sources.
export function normalizeSalaryLog(log) {
  if (log && log.log_id !== undefined) {
    const nd = log.new_data || {};
    return {
      id: log.log_id,
      action: log.action,
      employee_name: log.entity_name,
      employee_code: null,
      month: log.month,
      performed_by: log.performed_by,
      created_at: log.created_at,
      description: log.description,
      amount: toNum(nd.amount),
      previous_amount: toNum(nd.previous_amount),
      new_amount: toNum(nd.new_amount),
      difference: toNum(nd.difference),
      previous_value: log.old_data?.value ?? null,
      new_value: nd.value ?? null,
      details: {
        info: nd.info, changes: nd.changes, salary_before: nd.salary_before, salary_after: nd.salary_after,
        after_payment: nd.after_payment, source: nd.source
      }
    };
  }
  const details = typeof log.details === 'string' ? safeJson(log.details) : (log.details || {});
  return {
    ...log,
    amount: toNum(log.amount),
    previous_amount: toNum(log.previous_amount),
    new_amount: toNum(log.new_amount),
    difference: toNum(log.difference),
    details
  };
}

function safeJson(s) {
  try { return JSON.parse(s); } catch { return {}; }
}

const fmtMoney = (n) => `${CURRENCY} ${Math.abs(n).toFixed(2)}`;
const signedMoney = (n) => (n === 0 ? `${CURRENCY} 0.00` : `${n > 0 ? '+' : '-'}${fmtMoney(n)}`);
const plainValue = (v) => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') return `${v < 0 ? '-' : ''}${fmtMoney(v)}`;
  return String(v);
};

const formatTime = (ts) => {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleString('en-US', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
};

const monthLabel = (m) => {
  if (!m || !/^\d{4}-\d{2}$/.test(m)) return m || '—';
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
};

const SNAPSHOT_FIELDS = [
  ['net_payable', 'Payable salary'],
  ['paid', 'Paid'],
  ['remaining', 'Remaining'],
  ['total_adjustments', 'Total adjustments'],
  ['khata_deduction', 'Khaata deduction'],
  ['total_expense', 'Total expense'],
  ['status', 'Status']
];

function ValueCell({ v, emphasis }) {
  return <span style={{ fontWeight: emphasis ? 800 : 600 }}>{plainValue(v)}</span>;
}

function LogDetails({ log }) {
  const d = log.details || {};
  const info = Array.isArray(d.info) ? d.info : [];
  const changes = Array.isArray(d.changes) ? d.changes : [];
  const before = d.salary_before || null;
  const after = d.salary_after || null;
  const snapRows = (before || after)
    ? SNAPSHOT_FIELDS
      .map(([k, label]) => [label, before ? before[k] : undefined, after ? after[k] : undefined, k])
      .filter(([, b, a]) => (b !== undefined && b !== null) || (a !== undefined && a !== null))
    : [];
  const cell = { padding: '4px 8px', borderBottom: '1px solid #eef2f7', fontSize: '11.5px' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px', background: '#f8fafc', borderTop: '1px dashed #e2e8f0' }}>
      <div style={{ fontSize: '12px', color: '#1e293b' }}>{log.description || '—'}</div>

      {info.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
          {info.map((i, idx) => (
            <span key={idx} style={{ fontSize: '11px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '2px 8px', color: '#334155' }}>
              <span style={{ color: '#64748b' }}>{i.label}:</span> <strong>{plainValue(i.value)}</strong>
            </span>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
        {changes.length > 0 && (
          <table style={{ borderCollapse: 'collapse', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '6px', minWidth: '260px' }}>
            <thead>
              <tr style={{ background: '#f1f5f9' }}>
                <th style={{ ...cell, textAlign: 'left' }}>Changed</th>
                <th style={{ ...cell, textAlign: 'right', color: '#b91c1c' }}>Old value</th>
                <th style={{ ...cell, textAlign: 'right', color: '#15803d' }}>New value</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((c, idx) => (
                <tr key={idx}>
                  <td style={{ ...cell, fontWeight: 600 }}>{c.label}</td>
                  <td style={{ ...cell, textAlign: 'right' }}>{plainValue(c.old)}</td>
                  <td style={{ ...cell, textAlign: 'right', fontWeight: 700 }}>{plainValue(c.new)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {snapRows.length > 0 && (
          <table style={{ borderCollapse: 'collapse', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '6px', minWidth: '300px' }}>
            <thead>
              <tr style={{ background: '#f1f5f9' }}>
                <th style={{ ...cell, textAlign: 'left' }}>{monthLabel(log.month)} salary</th>
                <th style={{ ...cell, textAlign: 'right' }}>Before</th>
                <th style={{ ...cell, textAlign: 'right' }}>After</th>
              </tr>
            </thead>
            <tbody>
              {snapRows.map(([label, b, a, k]) => {
                const changed = k === 'status' ? b !== a : (toNum(b) !== toNum(a));
                return (
                  <tr key={k} style={{ background: changed && after ? '#fffbeb' : 'transparent' }}>
                    <td style={{ ...cell, fontWeight: 600 }}>{label}</td>
                    <td style={{ ...cell, textAlign: 'right' }}>{k === 'status' ? (b || '—') : <ValueCell v={toNum(b)} />}</td>
                    <td style={{ ...cell, textAlign: 'right' }}>{after ? (k === 'status' ? (a || '—') : <ValueCell v={toNum(a)} emphasis={changed} />) : '…'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {changes.length === 0 && snapRows.length === 0 && (log.previous_value || log.new_value) && (
        <div style={{ fontSize: '11.5px', color: '#475569' }}>
          {log.previous_value && <>Old: <strong>{log.previous_value}</strong>&nbsp;&nbsp;</>}
          {log.new_value && <>New: <strong>{log.new_value}</strong></>}
        </div>
      )}
    </div>
  );
}

/**
 * @param {Array}   logs      raw rows (either source)
 * @param {boolean} loading
 * @param {boolean} compact   hide Employee and Month columns (single-employee views)
 * @param {boolean} showFilters  action + search filters above the table
 */
export default function SalaryActivityLog({ logs = [], loading = false, compact = false, showFilters = true, emptyText }) {
  const [openId, setOpenId] = useState(null);
  const [actionFilter, setActionFilter] = useState('All');
  const [search, setSearch] = useState('');

  const rows = useMemo(() => logs.map(normalizeSalaryLog), [logs]);
  const actionLabels = useMemo(
    () => Array.from(new Set(rows.map(r => actionMeta(r.action).label))).sort(),
    [rows]
  );
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(r => {
      if (actionFilter !== 'All' && actionMeta(r.action).label !== actionFilter) return false;
      if (!q) return true;
      return [r.employee_name, r.employee_code, r.performed_by, r.description]
        .some(v => String(v || '').toLowerCase().includes(q));
    });
  }, [rows, actionFilter, search]);

  const th = { padding: '9px 10px', fontSize: '11px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', textAlign: 'left', whiteSpace: 'nowrap', borderBottom: '2px solid #e2e8f0', background: '#f8fafc' };
  const td = { padding: '9px 10px', fontSize: '12.5px', verticalAlign: 'top', borderBottom: '1px solid #f1f5f9' };
  const colCount = compact ? 7 : 9;

  return (
    <div>
      {showFilters && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
          <select
            value={actionFilter}
            onChange={e => setActionFilter(e.target.value)}
            style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px', fontWeight: 600, background: '#fff' }}
          >
            <option value="All">All actions</option>
            {actionLabels.map(l => <option key={l} value={l}>{l}</option>)}
          </select>
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={compact ? 'Search user or details…' : 'Search employee, user or details…'}
            style={{ flex: '1 1 220px', padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px' }}
          />
          <span style={{ alignSelf: 'center', fontSize: '12px', color: '#64748b' }}>{visible.length} of {rows.length} entries</span>
        </div>
      )}

      <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '10px', background: '#fff' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ ...th, width: '28px' }} />
              <th style={th}>Date &amp; time</th>
              <th style={th}>Action</th>
              {!compact && <th style={th}>Employee</th>}
              {!compact && <th style={th}>Month</th>}
              <th style={th}>Performed by</th>
              <th style={{ ...th, textAlign: 'right' }}>Previous</th>
              <th style={{ ...th, textAlign: 'right' }}>New</th>
              <th style={{ ...th, textAlign: 'right' }}>Difference</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={colCount} style={{ ...td, textAlign: 'center', color: '#64748b', padding: '28px' }}>Loading salary activity…</td></tr>
            ) : visible.length === 0 ? (
              <tr><td colSpan={colCount} style={{ ...td, textAlign: 'center', color: '#64748b', padding: '28px' }}>{emptyText || 'No salary activity for this month.'}</td></tr>
            ) : visible.map(r => {
              const meta = actionMeta(r.action);
              const open = openId === r.id;
              const hasAmounts = r.previous_amount !== null || r.new_amount !== null;
              const diff = r.difference !== null ? r.difference : (hasAmounts ? (r.new_amount || 0) - (r.previous_amount || 0) : null);
              const isPayment = meta.label === 'SALARY PAID' || meta.label === 'PAYMENT DELETED';
              const afterPayment = r.details?.after_payment;
              return (
                <React.Fragment key={r.id}>
                  <tr onClick={() => setOpenId(open ? null : r.id)} style={{ cursor: 'pointer', background: open ? '#f8fafc' : 'transparent' }}>
                    <td style={{ ...td, color: '#94a3b8' }}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap', color: '#334155' }}>{formatTime(r.created_at)}</td>
                    <td style={td}>
                      <span style={{ display: 'inline-block', padding: '3px 8px', borderRadius: '6px', fontSize: '10.5px', fontWeight: 800, background: meta.bg, color: meta.fg, whiteSpace: 'nowrap' }}>
                        {meta.label}
                      </span>
                      {afterPayment && (
                        <span style={{ marginLeft: '4px', padding: '2px 6px', borderRadius: '6px', fontSize: '9.5px', fontWeight: 800, background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', whiteSpace: 'nowrap' }}>
                          AFTER PAYMENT
                        </span>
                      )}
                      {isPayment && r.amount !== null && (
                        <div style={{ fontSize: '11px', color: meta.fg, fontWeight: 700, marginTop: '3px' }}>{fmtMoney(r.amount)}</div>
                      )}
                    </td>
                    {!compact && (
                      <td style={{ ...td, fontWeight: 700, color: '#0f172a' }}>
                        {r.employee_name || '—'}
                        {r.employee_code && <div style={{ fontSize: '10.5px', color: '#64748b', fontWeight: 500 }}>{r.employee_code}</div>}
                      </td>
                    )}
                    {!compact && <td style={{ ...td, whiteSpace: 'nowrap', color: '#475569' }}>{monthLabel(r.month)}</td>}
                    <td style={{ ...td, fontWeight: 700, color: r.performed_by === 'SYSTEM' ? '#64748b' : '#6d28d9' }}>{r.performed_by || 'SYSTEM'}</td>
                    <td style={{ ...td, textAlign: 'right', color: '#b91c1c', whiteSpace: 'nowrap' }}>
                      {r.previous_amount !== null ? plainValue(r.previous_amount) : (r.previous_value || '—')}
                    </td>
                    <td style={{ ...td, textAlign: 'right', color: '#15803d', fontWeight: 700, whiteSpace: 'nowrap' }}>
                      {r.new_amount !== null ? plainValue(r.new_amount) : (r.new_value || (r.amount !== null ? plainValue(r.amount) : '—'))}
                    </td>
                    <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800, color: diff > 0 ? '#15803d' : diff < 0 ? '#b91c1c' : '#64748b' }}>
                      {diff === null ? '—' : signedMoney(diff)}
                    </td>
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={colCount} style={{ padding: 0 }}><LogDetails log={r} /></td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '6px' }}>
        Click an entry to see every old and new value. For payments, Previous / New are the remaining balance before and after.
      </div>
    </div>
  );
}
