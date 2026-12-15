import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from '../../api';
import toast from 'react-hot-toast';
import { AlertTriangle, History, Package, RefreshCw, Search } from 'lucide-react';
import { formatBranchLabel } from './storeUtils';
import { fmtQty as fmt } from './stockMath';
import ItemStatementModal from './ItemStatementModal';
import useStockSync from './useStockSync';

// Stock History → Item Stock: one row per item and branch with the purchased total,
// what is left, the minimum level and a low-stock status (GET /api/store/inventory).
export default function ItemStockList({ branches, defaultBranch }) {
  const [rows, setRows] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [loading, setLoading] = useState(false);
  const [branchFilter, setBranchFilter] = useState(defaultBranch && branches.includes(defaultBranch) ? defaultBranch : 'All');
  const [vendorFilter, setVendorFilter] = useState('All');
  const [lowOnly, setLowOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [statementItem, setStatementItem] = useState(null);

  useEffect(() => {
    if (defaultBranch && branches.includes(defaultBranch)) setBranchFilter(defaultBranch);
  }, [defaultBranch, branches]);

  useEffect(() => {
    const params = { status: 'Active' };
    if (branchFilter !== 'All') params.branch = branchFilter;
    axios.get('/api/store/vendors', { params })
      .then(r => setVendors(r.data || []))
      .catch(() => setVendors([]));
  }, [branchFilter]);

  const loadedRef = useRef('');
  const fetchRows = useCallback(async () => {
    // Background refreshes keep the list on screen
    const key = `${branchFilter}|${vendorFilter}|${lowOnly}`;
    if (loadedRef.current !== key) setLoading(true);
    try {
      const params = {};
      if (branchFilter !== 'All') params.branch = branchFilter;
      if (vendorFilter !== 'All') params.vendor_id = vendorFilter;
      if (lowOnly) params.low_stock_only = 'true';
      const res = await axios.get('/api/store/inventory', { params });
      setRows(res.data || []);
      loadedRef.current = key;
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load item stock');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [branchFilter, vendorFilter, lowOnly]);

  useEffect(() => { fetchRows(); }, [fetchRows]);
  useStockSync(fetchRows);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(r => [r.item_name, r.item_code, r.arabic_name, r.urdu_name, r.category_name]
      .some(v => v && String(v).toLowerCase().includes(q)));
  }, [rows, search]);

  const lowCount = visible.filter(r => r.is_low_stock).length;

  const vendorLabel = (r) => {
    const names = Array.isArray(r.vendor_names) ? r.vendor_names.filter(Boolean) : [];
    if (r.default_vendor_name && !names.includes(r.default_vendor_name)) names.unshift(r.default_vendor_name);
    if (names.length === 0) return '—';
    return names.join(', ');
  };

  return (
    <div className="store-card" style={{ padding: 0, overflow: 'hidden' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', padding: '14px 16px', borderBottom: '1px solid var(--surface-2)' }}>
        <div style={{ flex: '1 1 200px' }}>
          <label className="store-filter-label">Search</label>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 11, color: 'var(--text-muted)' }} />
            <input className="store-form-input" style={{ paddingLeft: 30 }} value={search}
              onChange={e => setSearch(e.target.value)} placeholder="Item name, code, category…" />
          </div>
        </div>
        <div style={{ flex: '0 1 170px' }}>
          <label className="store-filter-label">Branch</label>
          <select className="store-form-select" value={branchFilter} onChange={e => { setBranchFilter(e.target.value); setVendorFilter('All'); }}>
            {branches.length > 1 && <option value="All">All Branches</option>}
            {branches.map(b => <option key={b} value={b}>{formatBranchLabel(b)}</option>)}
          </select>
        </div>
        <div style={{ flex: '0 1 200px' }}>
          <label className="store-filter-label">Vendor</label>
          <select className="store-form-select" value={vendorFilter} onChange={e => setVendorFilter(e.target.value)}>
            <option value="All">All Vendors</option>
            {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, padding: '8px 4px', cursor: 'pointer' }}>
          <input type="checkbox" checked={lowOnly} onChange={e => setLowOnly(e.target.checked)} />
          Low stock only
        </label>
        <button type="button" className="store-btn-icon" onClick={fetchRows} disabled={loading} title="Refresh">
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
        </button>
      </div>

      <div style={{ padding: '8px 16px', fontSize: 12, color: 'var(--text-secondary)', display: 'flex', gap: 14, flexWrap: 'wrap' }}>
        <span><Package size={12} /> {visible.length} item row(s)</span>
        {lowCount > 0 && (
          <span style={{ color: '#b91c1c', fontWeight: 800 }}>
            <AlertTriangle size={12} /> {lowCount} at or below minimum
          </span>
        )}
        {vendorFilter !== 'All' && <span>Purchased = quantity bought from the selected vendor</span>}
      </div>

      <div className="table-container isl-table-wrap" style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 820 }}>
          <thead>
            <tr style={{ background: 'var(--surface)', color: 'var(--text-secondary)', textAlign: 'left' }}>
              <th style={{ padding: '10px 14px' }}>Item</th>
              <th style={{ padding: '10px 10px' }}>Category</th>
              <th style={{ padding: '10px 10px' }}>Branch</th>
              <th style={{ padding: '10px 10px' }}>Vendor</th>
              <th style={{ padding: '10px 10px', textAlign: 'right' }}>Total Purchased</th>
              <th style={{ padding: '10px 10px', textAlign: 'right' }}>Total Consumed</th>
              <th style={{ padding: '10px 10px', textAlign: 'right' }}>Remaining</th>
              <th style={{ padding: '10px 10px', textAlign: 'right' }}>Minimum</th>
              <th style={{ padding: '10px 14px', textAlign: 'center' }}>Status</th>
              <th style={{ padding: '10px 10px' }} aria-label="History"></th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={10} style={{ padding: 32, textAlign: 'center', color: 'var(--text-muted)' }}>Loading…</td></tr>
            ) : visible.length === 0 ? (
              <tr><td colSpan={10} style={{ padding: 32, textAlign: 'center', color: 'var(--text-muted)' }}>No items found.</td></tr>
            ) : visible.map(r => {
              const low = !!r.is_low_stock;
              const out = (Number(r.current_stock) || 0) <= 0;
              const purchased = vendorFilter !== 'All' ? r.vendor_purchased : r.total_purchased;
              return (
                <tr key={`${r.store_id}-${r.item_id}`} style={{
                  borderBottom: '1px solid var(--surface-2)',
                  background: low ? '#fef2f2' : 'var(--white)'
                }}>
                  <td style={{ padding: '10px 14px' }}>
                    <div style={{ fontWeight: 700 }}>{r.item_name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {r.item_code}{r.urdu_name ? ` • ${r.urdu_name}` : ''}{r.arabic_name ? ` • ${r.arabic_name}` : ''}
                    </div>
                  </td>
                  <td style={{ padding: '10px 10px' }}>{r.category_name || '—'}</td>
                  <td style={{ padding: '10px 10px', whiteSpace: 'nowrap' }}>{formatBranchLabel(r.store_branch)}</td>
                  <td style={{ padding: '10px 10px', maxWidth: 220 }}>{vendorLabel(r)}</td>
                  <td style={{ padding: '10px 10px', textAlign: 'right' }}>{fmt(purchased)} {r.primary_unit}</td>
                  <td style={{ padding: '10px 10px', textAlign: 'right' }}>{fmt(r.total_consumed)} {r.primary_unit}</td>
                  <td style={{ padding: '10px 10px', textAlign: 'right', fontWeight: 800, color: low ? '#b91c1c' : 'var(--text-primary)' }}>
                    {fmt(r.current_stock)} {r.primary_unit}
                  </td>
                  <td style={{ padding: '10px 10px', textAlign: 'right' }}>{fmt(r.min_stock_level)} {r.primary_unit}</td>
                  <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                    <span style={{
                      display: 'inline-block', padding: '3px 9px', borderRadius: 10, fontSize: 11, fontWeight: 800,
                      background: out ? '#fee2e2' : (low ? '#fef3c7' : '#dcfce7'),
                      color: out ? '#991b1b' : (low ? '#92400e' : '#166534')
                    }}>
                      {out ? 'Out of Stock' : (low ? 'Low Stock' : 'In Stock')}
                    </span>
                  </td>
                  <td style={{ padding: '10px 10px', textAlign: 'right' }}>
                    <button type="button" className="store-btn store-btn-outline" style={{ height: 28, padding: '0 10px', fontSize: 11 }} onClick={() => setStatementItem(r)}>
                      <History size={12} /> <span>History</span>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Phone cards */}
      <div className="isl-cards">
        {loading && <div className="monthly-empty">Loading…</div>}
        {!loading && visible.length === 0 && <div className="monthly-empty">No items found.</div>}
        {!loading && visible.map(r => {
          const low = !!r.is_low_stock;
          const out = (Number(r.current_stock) || 0) <= 0;
          const purchased = vendorFilter !== 'All' ? r.vendor_purchased : r.total_purchased;
          return (
            <div key={`c-${r.store_id}-${r.item_id}`} className={`monthly-card${low ? ' is-low' : ''}`}>
              <div className="monthly-card-head">
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 800 }}>{r.item_name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {r.category_name || '—'} • {formatBranchLabel(r.store_branch)} • {vendorLabel(r)}
                  </div>
                </div>
                <span style={{
                  alignSelf: 'flex-start', padding: '2px 8px', borderRadius: 10, fontSize: 10.5, fontWeight: 800, whiteSpace: 'nowrap',
                  background: out ? '#fee2e2' : (low ? '#fef3c7' : '#dcfce7'),
                  color: out ? '#991b1b' : (low ? '#92400e' : '#166534')
                }}>
                  {out ? 'Out of Stock' : (low ? 'Low Stock' : 'In Stock')}
                </span>
              </div>
              <div className="monthly-card-grid">
                <div><span>Purchased</span><strong>{fmt(purchased)}</strong></div>
                <div><span>Consumed</span><strong>{fmt(r.total_consumed)}</strong></div>
                <div><span>Remaining</span><strong style={{ color: low ? '#b91c1c' : undefined }}>{fmt(r.current_stock)} {r.primary_unit}</strong></div>
                <div><span>Minimum</span><strong>{fmt(r.min_stock_level)}</strong></div>
              </div>
              <button type="button" className="store-btn store-btn-outline" style={{ height: 34, justifyContent: 'center', fontSize: 12 }} onClick={() => setStatementItem(r)}>
                <History size={13} /> <span>History</span>
              </button>
            </div>
          );
        })}
      </div>
      {statementItem && <ItemStatementModal item={statementItem} onClose={() => setStatementItem(null)} />}
    </div>
  );
}
