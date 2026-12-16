import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, RefreshCw, Search } from 'lucide-react';
import axios from '../../api';
import toast from 'react-hot-toast';
import { BRAND_CURRENCY } from '../../branding';
import { formatBranchLabel } from './storeUtils';
import { dateText } from './stockPeriodText';
import { fmtMoney, fmtQty, num } from './stockMath';
import ItemStatementModal from './ItemStatementModal';
import useStockSync from './useStockSync';

// The stock state in words. Below zero blinks.
const stateOf = (r) => {
  const stock = num(r.current_stock);
  if (stock < 0) return { tone: 'below', text: 'Below zero' };
  if (stock === 0) return { tone: 'out', text: 'Out of stock' };
  return r.is_low_stock ? { tone: 'low', text: 'Low stock' } : { tone: 'ok', text: 'In stock' };
};

const hasPrice = (r) => num(r.purchase_price) > 0;
const money = (v, digits) => `${BRAND_CURRENCY}${fmtMoney(v, digits)}`;
// Everything from the recorded stock movements of the branch (GET /inventory)
const figuresOf = (r) => [
  { key: 'previous', label: 'Previous Stock', value: fmtQty(r.previous_stock), unit: r.primary_unit, note: r.last_movement_date ? `before ${dateText(r.last_movement_date)}` : '' },
  { key: 'received', label: 'Total Received Quantity', value: fmtQty(num(r.total_purchased) + num(r.total_added)), unit: r.primary_unit, tone: 'is-in' },
  { key: 'consumed', label: 'Total Consumed Quantity', value: fmtQty(r.total_consumed), unit: r.primary_unit, tone: 'is-out' },
  { key: 'in_hand', label: 'Current In-Hand Stock', value: fmtQty(r.current_stock), unit: r.primary_unit, strong: true },
  { key: 'price', label: 'Purchase Price Per Unit', value: hasPrice(r) ? money(r.purchase_price, 4) : 'N/A', unit: hasPrice(r) ? `/ ${r.primary_unit}` : '' },
  { key: 'value', label: 'Total Stock Value', value: hasPrice(r) ? money(r.stock_value) : 'N/A', strong: true }
];
const suppliersOf = (r) => {
  const names = (Array.isArray(r.vendor_names) ? r.vendor_names : []).filter(Boolean);
  if (r.default_vendor_name && !names.includes(r.default_vendor_name)) names.unshift(r.default_vendor_name);
  return names.join(', ') || '—';
};

// In Stock: every store item of the branch with its quantities, price and value. A row opens its
// history. defaultState = the stock filter to start with.
export default function ItemStockList({ branches, defaultBranch, defaultState }) {
  const [rows, setRows] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [branchFilter, setBranchFilter] = useState(() => {
    if (defaultBranch && branches.includes(defaultBranch)) return defaultBranch;
    return branches.length === 1 ? branches[0] : 'All';
  });
  const [vendorFilter, setVendorFilter] = useState('All');
  const [category, setCategory] = useState('All');
  const [state, setState] = useState(defaultState || 'All');
  const [search, setSearch] = useState('');
  const [openItem, setOpenItem] = useState(null);

  useEffect(() => {
    if (defaultBranch && branches.includes(defaultBranch)) setBranchFilter(defaultBranch);
  }, [defaultBranch, branches]);

  useEffect(() => {
    const params = { status: 'Active' };
    if (branchFilter !== 'All') params.branch = branchFilter;
    axios.get('/api/store/vendors', { params }).then(r => setVendors(r.data || [])).catch(() => setVendors([]));
  }, [branchFilter]);

  const loadedRef = useRef('');
  const fetchRows = useCallback(async () => {
    // Background refreshes keep the list on screen
    const key = `${branchFilter}|${vendorFilter}`;
    if (loadedRef.current !== key) setLoading(true);
    try {
      const params = {};
      if (branchFilter !== 'All') params.branch = branchFilter;
      if (vendorFilter !== 'All') params.vendor_id = vendorFilter;
      const res = await axios.get('/api/store/inventory', { params });
      setRows(res.data || []);
      loadedRef.current = key;
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load the items');
    } finally {
      setLoading(false);
    }
  }, [branchFilter, vendorFilter]);
  useEffect(() => { fetchRows(); }, [fetchRows]);
  useStockSync(fetchRows);

  const categories = useMemo(() => Array.from(new Set(rows.map(r => r.category_name).filter(Boolean))).sort(), [rows]);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(r => (category === 'All' || r.category_name === category)
      && (state === 'All' || (state === 'reorder' ? r.is_low_stock : stateOf(r).tone === state))
      && (!q || [r.item_name, r.item_code, r.arabic_name, r.urdu_name, r.category_name].some(v => v && String(v).toLowerCase().includes(q))));
  }, [rows, search, category, state]);

  const showBranch = branchFilter === 'All' && branches.length > 1;
  const badge = (r) => {
    const s = stateOf(r);
    return <span className={`stock-state is-${s.tone}`}><i aria-hidden="true" />{s.text}</span>;
  };
  const names = (r) => [r.item_code, r.urdu_name, r.arabic_name].filter(Boolean).join(' • ');

  return (
    <div className="store-card pit">
      <div className="monthly-filters">
        <label className="monthly-filter monthly-filter-search">
          <span className="store-filter-label">Search</span>
          <span style={{ position: 'relative', display: 'block' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 13, color: 'var(--text-muted)' }} />
            <input className="store-form-input" style={{ paddingLeft: 30 }} value={search} onChange={e => setSearch(e.target.value)} placeholder="Item name, code or category…" />
          </span>
        </label>
        <label className="monthly-filter">
          <span className="store-filter-label">Category</span>
          <select className="store-form-select" value={category} onChange={e => setCategory(e.target.value)}>
            <option value="All">All Categories</option>
            {categories.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="monthly-filter">
          <span className="store-filter-label">Stock</span>
          <select className="store-form-select" value={state} onChange={e => setState(e.target.value)}>
            <option value="All">All</option>
            <option value="ok">In stock</option>
            <option value="reorder">To reorder (low or out)</option>
            <option value="low">Low stock</option>
            <option value="out">Out of stock</option>
            <option value="below">Below zero</option>
          </select>
        </label>
        <label className="monthly-filter">
          <span className="store-filter-label">Supplier</span>
          <select className="store-form-select" value={vendorFilter} onChange={e => setVendorFilter(e.target.value)}>
            <option value="All">All Suppliers</option>
            {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label>
        {branches.length > 1 && (
          <label className="monthly-filter">
            <span className="store-filter-label">Branch</span>
            <select className="store-form-select" value={branchFilter} onChange={e => { setBranchFilter(e.target.value); setVendorFilter('All'); }}>
              <option value="All">All Branches</option>
              {branches.map(b => <option key={b} value={b}>{formatBranchLabel(b)}</option>)}
            </select>
          </label>
        )}
        <button type="button" className="store-btn-icon isl-refresh" onClick={fetchRows} disabled={loading} title="Refresh">
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
        </button>
      </div>

      {loading ? <div className="monthly-empty">Loading items…</div>
        : visible.length === 0 ? <div className="monthly-empty">No items found.</div> : (
          <div className="isl-box">
            <div className="isl-wide">
              <table className="monthly-table isl-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Item Name</th>
                    <th style={{ textAlign: 'left' }}>Category</th>
                    <th style={{ textAlign: 'left' }}>Supplier</th>
                    {showBranch && <th style={{ textAlign: 'left' }}>Branch</th>}
                    {figuresOf(visible[0]).map(f => <th key={f.key}>{f.label}</th>)}
                    <th aria-label="Open"></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(r => (
                    <tr key={`${r.store_id}-${r.item_id}`} className="pit-row" onClick={() => setOpenItem(r)}>
                      <td style={{ textAlign: 'left' }}>
                        <button type="button" className="pit-name" onClick={(e) => { e.stopPropagation(); setOpenItem(r); }}>{r.item_name}</button>
                        <div className="pit-sub">{names(r)}</div>
                      </td>
                      <td style={{ textAlign: 'left' }}>{r.category_name || '—'}</td>
                      <td style={{ textAlign: 'left' }}>{suppliersOf(r)}</td>
                      {showBranch && <td style={{ textAlign: 'left' }}>{formatBranchLabel(r.store_branch)}</td>}
                      {figuresOf(r).map(f => (
                        <td key={f.key} className={f.tone}>
                          {f.strong ? <strong>{f.value}</strong> : f.value} <span className="pit-sub">{f.unit}</span>
                          {f.note && <div className="pit-sub">{f.note}</div>}
                          {f.key === 'in_hand' && <div>{badge(r)}</div>}
                        </td>
                      ))}
                      <td><ChevronRight size={16} aria-hidden="true" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="isl-grid">
              {visible.map(r => (
                <button type="button" key={`${r.store_id}-${r.item_id}`} className="monthly-card pit-card isl-item" onClick={() => setOpenItem(r)}>
                  <span className="isl-item-head">
                    <span className="ih-card-main">
                      <strong>{r.item_name}</strong>
                      <span className="pit-sub">{[r.category_name, suppliersOf(r) !== '—' && suppliersOf(r), showBranch && formatBranchLabel(r.store_branch)].filter(Boolean).join(' • ') || r.item_code}</span>
                    </span>
                    {badge(r)}
                    <ChevronRight size={16} aria-hidden="true" />
                  </span>
                  <span className="isl-facts">
                    {figuresOf(r).map(f => (
                      <span key={f.key} className={f.strong ? 'is-strong' : ''}>
                        <small>{f.label}</small>
                        <span className={f.tone}>{f.value} <em>{f.unit}</em></span>
                        {f.note && <small>{f.note}</small>}
                      </span>
                    ))}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      {openItem && <ItemStatementModal item={openItem} onClose={() => setOpenItem(null)} />}
    </div>
  );
}
