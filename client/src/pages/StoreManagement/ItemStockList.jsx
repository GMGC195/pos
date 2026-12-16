import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, RefreshCw, Search } from 'lucide-react';
import axios from '../../api';
import toast from 'react-hot-toast';
import { BRAND_CURRENCY } from '../../branding';
import { formatBranchLabel } from './storeUtils';
import { fmtMoney, num } from './stockMath';
import ItemStatementModal from './ItemStatementModal';
import useStockSync from './useStockSync';

// The stock state in words only; the quantity is in the item's own history. Below zero blinks.
const stateOf = (r) => {
  const stock = num(r.current_stock);
  if (stock < 0) return { tone: 'below', text: 'Below zero' };
  if (stock === 0) return { tone: 'out', text: 'Out of stock' };
  return r.is_low_stock ? { tone: 'low', text: 'Low stock' } : { tone: 'ok', text: 'In stock' };
};

const costText = (r) => (num(r.last_purchase_price) > 0 ? `${BRAND_CURRENCY}${fmtMoney(r.last_purchase_price, 4)}` : 'N/A');
const suppliersOf = (r) => {
  const names = (Array.isArray(r.vendor_names) ? r.vendor_names : []).filter(Boolean);
  if (r.default_vendor_name && !names.includes(r.default_vendor_name)) names.unshift(r.default_vendor_name);
  return names.join(', ') || '—';
};

// In Stock: every store item of the branch with its cost price. A row opens its history.
export default function ItemStockList({ branches, defaultBranch }) {
  const [rows, setRows] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [branchFilter, setBranchFilter] = useState(() => {
    if (defaultBranch && branches.includes(defaultBranch)) return defaultBranch;
    return branches.length === 1 ? branches[0] : 'All';
  });
  const [vendorFilter, setVendorFilter] = useState('All');
  const [category, setCategory] = useState('All');
  const [state, setState] = useState('All');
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
      && (state === 'All' || stateOf(r).tone === state)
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
          <>
            <div className="monthly-table-wrap">
              <table className="monthly-table isl-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Item Name</th>
                    <th style={{ textAlign: 'left' }}>Category</th>
                    <th style={{ textAlign: 'left' }}>Supplier</th>
                    {showBranch && <th style={{ textAlign: 'left' }}>Branch</th>}
                    <th>Cost Price</th>
                    <th style={{ textAlign: 'left' }}>Stock</th>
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
                      <td style={{ whiteSpace: 'nowrap' }}><strong>{costText(r)}</strong> <span className="pit-sub">/ {r.primary_unit}</span></td>
                      <td style={{ textAlign: 'left' }}>{badge(r)}</td>
                      <td><ChevronRight size={16} aria-hidden="true" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="monthly-cards">
              {visible.map(r => (
                <button type="button" key={`${r.store_id}-${r.item_id}`} className="monthly-card pit-card ih-card" onClick={() => setOpenItem(r)}>
                  <span className="ih-card-main">
                    <strong>{r.item_name}</strong>
                    <span className="pit-sub">{[r.category_name, showBranch && formatBranchLabel(r.store_branch)].filter(Boolean).join(' • ') || r.item_code}</span>
                    {badge(r)}
                  </span>
                  <span className="ih-card-qty">
                    <strong>{costText(r)}</strong>
                    <span className="pit-sub">per {r.primary_unit}</span>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              ))}
            </div>
          </>
        )}
      {openItem && <ItemStatementModal item={openItem} onClose={() => setOpenItem(null)} />}
    </div>
  );
}
