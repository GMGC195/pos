import React, { useMemo, useState } from 'react';
import PeriodItemsTable from './PeriodItemsTable';
import StockPeriodSummary from './StockPeriodSummary';
import useStockPeriod from './useStockPeriod';
import useStockSync from './useStockSync';
import { formatBranchLabel } from './storeUtils';

// Opening / Received / Consumed / Available of a whole branch in any period
export default function PeriodStock({ branches, defaultBranch }) {
  const [branch, setBranch] = useState(() => (branches.includes(defaultBranch) ? defaultBranch : branches[0] || ''));
  const [category, setCategory] = useState('All');
  const [search, setSearch] = useState('');
  const stock = useStockPeriod({ url: '/api/store/inventory/summary', params: branch ? { branch } : null });
  useStockSync(stock.reload);

  const rows = stock.current?.rows;
  const categories = useMemo(() => Array.from(new Set((rows || []).map(r => r.category_name).filter(Boolean))), [rows]);
  const q = search.trim().toLowerCase();
  const matches = (r) => (category === 'All' || r.category_name === category)
    && (!q || [r.item_name, r.item_code, r.arabic_name].some(v => v && v.toLowerCase().includes(q)));

  return (
    <>
      <StockPeriodSummary stock={stock} />
      <div className="store-card pit">
        <div className="monthly-filters">
          <label className="monthly-filter monthly-filter-search">
            <span className="store-filter-label">Search</span>
            <input className="store-form-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Item name or code…" />
          </label>
          <label className="monthly-filter">
            <span className="store-filter-label">Category</span>
            <select className="store-form-select" value={category} onChange={e => setCategory(e.target.value)}>
              <option value="All">All Categories</option>
              {categories.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          {branches.length > 1 && (
            <label className="monthly-filter">
              <span className="store-filter-label">Branch</span>
              <select className="store-form-select" value={branch} onChange={e => setBranch(e.target.value)}>
                {branches.map(b => <option key={b} value={b}>{formatBranchLabel(b)}</option>)}
              </select>
            </label>
          )}
        </div>
      </div>
      <PeriodItemsTable stock={stock} matches={matches} />
    </>
  );
}
