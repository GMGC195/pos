import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from '../../api';
import toast from 'react-hot-toast';
import { CalendarDays, RefreshCw, Search } from 'lucide-react';
import { formatBranchLabel } from './storeUtils';
import { consumedText, fmtQty as fmt } from './stockMath';
import useStockSync from './useStockSync';

const monthLabel = (m) => {
  if (!m) return '';
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};

// Stock History → Monthly Stock: per item and month,
// Opening (= previous month's Remaining) + Received = Available; Available − Consumed = Remaining.
// The Remaining of a month is carried forward as the next month's Opening.
export default function MonthlyStock({ branches, defaultBranch }) {
  const [month, setMonth] = useState('');
  const [months, setMonths] = useState([]);
  const [branchFilter, setBranchFilter] = useState(defaultBranch && branches.includes(defaultBranch) ? defaultBranch : (branches[0] || 'All'));
  const [vendorFilter, setVendorFilter] = useState('All');
  const [vendors, setVendors] = useState([]);
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (defaultBranch && branches.includes(defaultBranch)) setBranchFilter(defaultBranch);
  }, [defaultBranch, branches]);

  useEffect(() => {
    const params = { status: 'Active' };
    if (branchFilter !== 'All') params.branch = branchFilter;
    axios.get('/api/store/vendors', { params }).then(r => setVendors(r.data || [])).catch(() => setVendors([]));
  }, [branchFilter]);

  const fetchRows = useCallback(async () => {
    setLoading(true);
    try {
      const params = {};
      if (month) params.month = month;
      if (branchFilter !== 'All') params.branch = branchFilter;
      if (vendorFilter !== 'All') params.vendor_id = vendorFilter;
      const res = await axios.get('/api/store/inventory/monthly', { params });
      setRows(res.data.rows || []);
      setMonths(res.data.months || []);
      if (!month) setMonth(res.data.month);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load monthly stock');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [month, branchFilter, vendorFilter]);

  useEffect(() => { fetchRows(); }, [fetchRows]);
  useStockSync(fetchRows);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(r => [r.item_name, r.item_code, r.arabic_name, r.urdu_name, r.category_name]
      .some(v => v && String(v).toLowerCase().includes(q)));
  }, [rows, search]);

  const showAdjustment = visible.some(r => Math.abs(Number(r.adjustment) || 0) > 0.0005);
  const totals = useMemo(() => visible.reduce((t, r) => ({
    consumedValue: t.consumedValue + (Number(r.consumed_value) || 0),
    low: t.low + (r.is_low_stock ? 1 : 0)
  }), { consumedValue: 0, low: 0 }), [visible]);

  return (
    <div className="store-card" style={{ padding: 0, overflow: 'hidden' }}>
      <div className="monthly-filters">
        <div className="monthly-filter monthly-filter-month">
          <label className="store-filter-label">Month</label>
          <select className="store-form-select" value={month} onChange={e => setMonth(e.target.value)}>
            {(months.length ? months : (month ? [month] : [])).map(m => (
              <option key={m} value={m}>{monthLabel(m)}</option>
            ))}
          </select>
        </div>
        <div className="monthly-filter">
          <label className="store-filter-label">Branch</label>
          <select className="store-form-select" value={branchFilter} onChange={e => { setBranchFilter(e.target.value); setVendorFilter('All'); }}>
            {branches.length > 1 && <option value="All">All Branches</option>}
            {branches.map(b => <option key={b} value={b}>{formatBranchLabel(b)}</option>)}
          </select>
        </div>
        <div className="monthly-filter">
          <label className="store-filter-label">Vendor</label>
          <select className="store-form-select" value={vendorFilter} onChange={e => setVendorFilter(e.target.value)}>
            <option value="All">All Vendors</option>
            {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </div>
        <div className="monthly-filter monthly-filter-search">
          <label className="store-filter-label">Search</label>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 13, color: 'var(--text-muted)' }} />
            <input className="store-form-input" style={{ paddingLeft: 30 }} value={search}
              onChange={e => setSearch(e.target.value)} placeholder="Item, code, category…" />
          </div>
        </div>
        <button type="button" className="store-btn-icon" onClick={fetchRows} disabled={loading} title="Refresh" style={{ alignSelf: 'flex-end' }}>
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
        </button>
      </div>

      <div style={{ padding: '8px 14px', fontSize: 12, color: 'var(--text-secondary)', display: 'flex', flexWrap: 'wrap', gap: 12, borderTop: '1px solid var(--surface-2)' }}>
        <span><CalendarDays size={12} /> <strong>{monthLabel(month)}</strong> — Opening is last month's Remaining, carried forward.</span>
        <span>Consumed value: <strong>{totals.consumedValue.toFixed(2)}</strong></span>
        {totals.low > 0 && <span style={{ color: '#b91c1c', fontWeight: 800 }}>{totals.low} low at month end</span>}
      </div>

      {/* Desktop / tablet table */}
      <div className="monthly-table-wrap">
        <table className="monthly-table">
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Item</th>
              {branchFilter === 'All' && <th style={{ textAlign: 'left' }}>Branch</th>}
              <th title="Remaining of the previous month, carried forward">Opening<br />(Prev. Month Remaining)</th>
              <th>Received</th>
              <th>Available</th>
              <th>Consumed</th>
              {showAdjustment && <th title="Surplus counted, corrections of Previous and manual adjustments">Adjustment</th>}
              <th>Remaining</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={8} className="monthly-empty">Loading…</td></tr>
            ) : visible.length === 0 ? (
              <tr><td colSpan={8} className="monthly-empty">No items for this month.</td></tr>
            ) : visible.map(r => (
              <tr key={`${r.store_id}-${r.item_id}`} className={r.is_low_stock ? 'is-low' : ''}>
                <td style={{ textAlign: 'left' }}>
                  <div style={{ fontWeight: 700 }}>{r.item_name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{r.item_code} • {r.category_name || '—'} • {r.primary_unit}</div>
                </td>
                {branchFilter === 'All' && <td style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>{formatBranchLabel(r.store_branch)}</td>}
                <td>{fmt(r.opening_stock)}</td>
                <td className="is-in">{Number(r.purchased) > 0 ? `+${fmt(r.purchased)}` : '0'}</td>
                <td><strong>{fmt(r.available)}</strong></td>
                <td className="is-out">{Number(r.consumed) > 0 ? `−${fmt(r.consumed)}` : '0'}{consumedText(r.consumed, r) && <div style={{ fontSize: 11 }}>{consumedText(r.consumed, r)}</div>}</td>
                {showAdjustment && <td>{Number(r.adjustment) > 0 ? '+' : ''}{fmt(r.adjustment)}</td>}
                <td><strong>{fmt(r.remaining)}</strong> <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{r.primary_unit}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Phone cards */}
      <div className="monthly-cards">
        {loading && <div className="monthly-empty">Loading…</div>}
        {!loading && visible.map(r => (
          <div key={`m-${r.store_id}-${r.item_id}`} className={`monthly-card${r.is_low_stock ? ' is-low' : ''}`}>
            <div className="monthly-card-head">
              <div>
                <div style={{ fontWeight: 800 }}>{r.item_name}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {r.category_name || '—'} • {r.primary_unit}{branchFilter === 'All' ? ` • ${formatBranchLabel(r.store_branch)}` : ''}
                </div>
              </div>
              <div className="monthly-card-remaining">
                <span>Remaining</span>
                <strong>{fmt(r.remaining)}</strong>
              </div>
            </div>
            <div className="monthly-card-grid">
              <div><span>Opening</span><strong>{fmt(r.opening_stock)}</strong></div>
              <div><span>Received</span><strong className="is-in">+{fmt(r.purchased)}</strong></div>
              <div><span>Available</span><strong>{fmt(r.available)}</strong></div>
              <div><span>Consumed</span><strong className="is-out">−{fmt(r.consumed)} <small>{consumedText(r.consumed, r)}</small></strong></div>
            </div>
            {Math.abs(Number(r.adjustment) || 0) > 0.0005 && (
              <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                Adjustment (count difference / manual): {Number(r.adjustment) > 0 ? '+' : ''}{fmt(r.adjustment)}
              </div>
            )}
          </div>
        ))}
        {!loading && visible.length === 0 && <div className="monthly-empty">No items for this month.</div>}
      </div>
    </div>
  );
}
