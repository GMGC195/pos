import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from '../api';
import toast from 'react-hot-toast';
import { Calendar, Search, RefreshCw, Building2, X, FileSpreadsheet, History, CreditCard, BookOpenCheck } from 'lucide-react';
import { CURRENCY } from '../config';
import { useAuth } from '../contexts/AuthContext';
import SalaryActivityLog from '../components/SalaryActivityLog';
import { SalaryExpensesTable, SalaryPaymentsTable, SalaryRegisterTable } from '../components/SalaryLogTables';
import { getSaudiCurrentMonthStr, getSaudiPreviousMonthStr } from '../utils/timezone';

// Salary Spreadsheet: four switchable tabs that share one set of filters.
// Same APIs and components as the Logs and Payroll pages, so nothing is calculated twice.

const STATE_KEY = 'salary_spreadsheet_state';

const TABS = [
  { key: 'spreadsheet', label: 'Monthly Salary Spreadsheet', icon: FileSpreadsheet, color: '#166534' },
  { key: 'register', label: 'Salary Logs', icon: BookOpenCheck, color: '#7c3aed' },
  { key: 'activity', label: 'Salary Activity Logs', icon: History, color: '#1d4ed8' },
  { key: 'payments', label: 'Payment Records', icon: CreditCard, color: '#0369a1' }
];

const readSavedState = () => {
  try { return JSON.parse(sessionStorage.getItem(STATE_KEY) || 'null') || {}; } catch { return {}; }
};

const matchesBranch = (value, filter) => {
  if (filter === 'All') return true;
  const v = String(value || '').toLowerCase();
  if (!v || v === 'all') return true;
  const digit = filter.replace(/\D/g, '');
  return v.includes(filter.toLowerCase()) || (digit && v.includes(digit));
};

export default function SalaryLogs() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = useMemo(() => {
    const r = (user?.role || '').toLowerCase();
    return r === 'admin' || r === 'developer' || r === 'management' || r === 'hr manager';
  }, [user]);

  const saved = useRef(readSavedState()).current;
  const [activeTab, setActiveTab] = useState(TABS.some(t => t.key === saved.tab) ? saved.tab : 'spreadsheet');
  const [selectedMonth, setSelectedMonth] = useState(saved.month || getSaudiCurrentMonthStr());
  const [branchFilter, setBranchFilter] = useState(saved.branch || 'All');
  const [searchQuery, setSearchQuery] = useState(saved.search || '');
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 768);

  const [expenses, setExpenses] = useState([]);
  const [register, setRegister] = useState([]);
  const [logs, setLogs] = useState([]);
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [deletingPaymentId, setDeletingPaymentId] = useState(null);
  const restoredScroll = useRef(false);
  const tabBarRef = useRef(null);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // The spreadsheet needs a real month; "All" shows the current month's sheet
  // with all-time salary logs, activity and payments.
  const expenseMonth = selectedMonth === 'All' ? getSaudiCurrentMonthStr() : selectedMonth;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const logParams = { limit: 500, category: 'Salary' };
      if (selectedMonth !== 'All') logParams.month = selectedMonth;
      const monthParams = selectedMonth !== 'All' ? { month: selectedMonth } : {};
      const [payrollRes, registerRes, logsRes, paymentsRes] = await Promise.all([
        axios.get('/api/payroll/calculate', { params: { month: expenseMonth } }),
        axios.get('/api/payroll/records-register', { params: monthParams }),
        axios.get('/api/logs', { params: logParams }),
        axios.get('/api/payroll/payments-all', { params: monthParams })
      ]);
      setExpenses(Array.isArray(payrollRes.data) ? payrollRes.data : []);
      setRegister(Array.isArray(registerRes.data) ? registerRes.data : []);
      setLogs(Array.isArray(logsRes.data) ? logsRes.data : []);
      setPayments(Array.isArray(paymentsRes.data) ? paymentsRes.data : []);
    } catch (err) {
      console.error('Error loading salary spreadsheet:', err);
      toast.error(err?.response?.data?.error || 'Failed to load salary spreadsheet');
    } finally {
      setLoading(false);
    }
  }, [selectedMonth, expenseMonth]);

  useEffect(() => { load(); }, [load]);

  // Remember tab and filters so Back from an employee's page returns to the same view
  useEffect(() => {
    try {
      const prev = readSavedState();
      sessionStorage.setItem(STATE_KEY, JSON.stringify({ ...prev, tab: activeTab, month: selectedMonth, branch: branchFilter, search: searchQuery }));
    } catch { /* storage unavailable */ }
  }, [activeTab, selectedMonth, branchFilter, searchQuery]);

  // Return to the previous scroll position once the data is on screen
  useEffect(() => {
    if (loading || restoredScroll.current) return;
    restoredScroll.current = true;
    if (typeof saved.scrollY === 'number' && saved.scrollY > 0) {
      requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo({ top: saved.scrollY, behavior: 'auto' })));
    }
  }, [loading, saved.scrollY]);

  // Keep the selected tab visible in the scrollable tab bar (small screens)
  useEffect(() => {
    tabBarRef.current?.querySelector(`[data-tab="${activeTab}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [activeTab]);

  const q = searchQuery.trim().toLowerCase();
  const filteredExpenses = useMemo(() => expenses.filter(e =>
    matchesBranch(e.branch, branchFilter) &&
    (!q || String(e.name || '').toLowerCase().includes(q) || String(e.employee_id || e.employee_code || '').toLowerCase().includes(q))
  ), [expenses, branchFilter, q]);

  const filteredRegister = useMemo(() => register.filter(r =>
    matchesBranch(r.branch, branchFilter) &&
    (!q || [r.employee_name, r.employee_code, r.status, r.month].some(v => String(v || '').toLowerCase().includes(q)))
  ), [register, branchFilter, q]);

  const filteredLogs = useMemo(() => logs.filter(l =>
    matchesBranch(l.branch, branchFilter) &&
    (!q || [l.entity_name, l.description, l.performed_by, l.action, l.entity_id].some(v => String(v || '').toLowerCase().includes(q)))
  ), [logs, branchFilter, q]);

  const filteredPayments = useMemo(() => payments.filter(p =>
    matchesBranch(p.branch, branchFilter) &&
    (!q || [p.employee_name, p.employee_code, p.paid_by, p.notes].some(v => String(v || '').toLowerCase().includes(q)))
  ), [payments, branchFilter, q]);

  const counts = {
    spreadsheet: filteredExpenses.length,
    register: filteredRegister.length,
    activity: filteredLogs.length,
    payments: filteredPayments.length
  };

  const openEmployee = (emp) => {
    try {
      sessionStorage.setItem(STATE_KEY, JSON.stringify({
        tab: activeTab, month: selectedMonth, branch: branchFilter, search: searchQuery, scrollY: window.scrollY
      }));
    } catch { /* storage unavailable */ }
    navigate('/payroll', { state: { month: emp.month || expenseMonth, employeeId: emp.id, from: 'salary-spreadsheet' } });
  };

  const handleDeletePayment = async (payment) => {
    const amt = `${CURRENCY} ${parseFloat(payment.amount || 0).toFixed(2)}`;
    if (!window.confirm(`Are you sure you want to delete this payment of ${amt} for ${payment.employee_name || 'Staff'}?`)) return;
    setDeletingPaymentId(payment.id);
    try {
      await axios.delete(`/api/payroll/payments/${payment.id}`);
      toast.success('Payment transaction deleted successfully');
      await load();
    } catch (err) {
      console.error(err);
      toast.error(err?.response?.data?.error || 'Failed to delete payment');
    } finally {
      setDeletingPaymentId(null);
    }
  };

  const monthOptions = useMemo(() => {
    const list = [getSaudiCurrentMonthStr()];
    let m = getSaudiCurrentMonthStr();
    for (let i = 0; i < 11; i++) { m = getSaudiPreviousMonthStr(m); list.push(m); }
    return list;
  }, []);

  const pill = { display: 'flex', alignItems: 'center', gap: 6, background: 'var(--surface-2)', border: '1px solid var(--surface-3)', borderRadius: 8, padding: '5px 10px' };
  const select = { border: 'none', background: 'transparent', fontSize: 12, fontWeight: 700, color: 'var(--text)', outline: 'none', cursor: 'pointer' };
  const hint = (text) => <div style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '0 2px 8px' }}>{text}</div>;

  return (
    <div style={{ padding: isMobile ? 10 : 20, maxWidth: 1400, margin: '0 auto' }}>
      <style>{`
        @keyframes salaryTabIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
        .salary-tabbar::-webkit-scrollbar { height: 0; }
      `}</style>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: isMobile ? 18 : 22, fontWeight: 800, color: 'var(--text)' }}>Salary Spreadsheet</h2>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
            Monthly salary spreadsheet, salary logs, activity and payment records
          </div>
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="btn btn-secondary"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700 }}
        >
          <RefreshCw size={14} className={loading ? 'spin' : ''} /> Refresh
        </button>
      </div>

      {/* Sticky header: tabs + filters (the filters apply to every tab) */}
      <div style={{
        position: 'sticky', top: 0, zIndex: 5,
        background: 'var(--surface)', border: '1px solid var(--surface-3)', borderRadius: 12,
        padding: '8px 10px 10px', marginBottom: 12
      }}>
        {/* Tabs: one row; scrolls sideways when they don't fit */}
        <div
          ref={tabBarRef}
          className="salary-tabbar"
          role="tablist"
          aria-label="Salary Spreadsheet sections"
          style={{ display: 'flex', flexWrap: 'nowrap', gap: 6, overflowX: 'auto', WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none', paddingBottom: 8, marginBottom: 8, borderBottom: '1px solid var(--surface-3)' }}
        >
          {TABS.map(({ key, label, icon, color }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                data-tab={key}
                aria-selected={active}
                onClick={() => setActiveTab(key)}
                style={{
                  flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 6,
                  padding: isMobile ? '7px 11px' : '8px 14px', borderRadius: 8, cursor: 'pointer', whiteSpace: 'nowrap',
                  fontSize: isMobile ? 12 : 12.5, fontWeight: active ? 800 : 600,
                  border: `1.5px solid ${active ? color : 'var(--surface-3)'}`,
                  background: active ? color : 'var(--surface-2)',
                  color: active ? '#fff' : 'var(--text-secondary)',
                  boxShadow: active ? '0 2px 6px rgba(0,0,0,0.12)' : 'none',
                  transition: 'background 0.15s ease, color 0.15s ease, border-color 0.15s ease'
                }}
              >
                {React.createElement(icon, { size: 14 })}
                {label}
                {!loading && (
                  <span style={{ fontSize: 10.5, fontWeight: 800, padding: '1px 6px', borderRadius: 10, background: active ? 'rgba(255,255,255,0.25)' : 'var(--surface-3)', color: active ? '#fff' : 'var(--text-secondary)' }}>
                    {counts[key]}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={pill}>
            <Calendar size={14} style={{ color: 'var(--primary)' }} />
            <select value={selectedMonth} onChange={e => setSelectedMonth(e.target.value)} style={select} aria-label="Month">
              {monthOptions.map((m, i) => <option key={m} value={m}>{m}{i === 0 ? ' (Current)' : ''}</option>)}
              <option value="All">All Months</option>
            </select>
          </div>
          <div style={pill}>
            <Building2 size={14} style={{ color: 'var(--primary)' }} />
            <select value={branchFilter} onChange={e => setBranchFilter(e.target.value)} style={select} aria-label="Branch">
              <option value="All">All Branches</option>
              <option value="Branch 1">Branch 1</option>
              <option value="Branch 2">Branch 2</option>
              <option value="Branch 3">Branch 3</option>
            </select>
          </div>
          <div style={{ position: 'relative', flex: '1 1 200px', minWidth: 180 }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              type="text"
              placeholder="Search employee, user, note..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              style={{ width: '100%', padding: '7px 28px 7px 30px', borderRadius: 8, border: '1px solid var(--surface-3)', background: 'var(--surface-2)', fontSize: 12.5, color: 'var(--text)', outline: 'none', boxSizing: 'border-box' }}
            />
            {searchQuery && (
              <button type="button" onClick={() => setSearchQuery('')} title="Clear search"
                style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', padding: 2 }}>
                <X size={14} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Only the selected tab's content is rendered */}
      <div key={activeTab} role="tabpanel" style={{ animation: 'salaryTabIn 0.18s ease-out', marginBottom: 30 }}>
        {activeTab === 'spreadsheet' && (
          <>
            {hint(selectedMonth === 'All'
              ? `Showing ${expenseMonth}. Click an employee's name to open their salary details.`
              : "Click an employee's name to open their salary details.")}
            <SalaryExpensesTable
              title="Monthly Salary Spreadsheet"
              rows={filteredExpenses}
              month={expenseMonth}
              onEmployeeClick={openEmployee}
              loading={loading}
            />
          </>
        )}

        {activeTab === 'register' && (
          <>
            {hint('Saved salary record of every employee and month. Click a name to open that month in Payroll.')}
            <SalaryRegisterTable rows={filteredRegister} month={selectedMonth} onEmployeeClick={openEmployee} loading={loading} />
          </>
        )}

        {activeTab === 'activity' && (
          <SalaryActivityLog
            logs={filteredLogs}
            loading={loading}
            showFilters={false}
            emptyText={`No salary activity for ${selectedMonth === 'All' ? 'any month' : selectedMonth}.`}
          />
        )}

        {activeTab === 'payments' && (
          <SalaryPaymentsTable
            payments={filteredPayments}
            month={selectedMonth}
            isAdmin={isAdmin}
            onDelete={handleDeletePayment}
            deletingId={deletingPaymentId}
            loading={loading}
          />
        )}
      </div>
    </div>
  );
}
