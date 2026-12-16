import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import axios from '../../api';
import { getSaudiTodayDate } from '../../utils/timezone';
import { formatBranchLabel } from './storeUtils';
import { dateText, dateTimeText } from './stockPeriodText';
import { changeTone as tone, isBackdated as backdated, recordTitle as typeText, signedQty as signed } from './stockRecordText';
import { fmtQty } from './stockMath';
import StockRecordModal from './StockRecordModal';
import useStockSync from './useStockSync';

const GROUPS = [
  ['all', 'All types'], ['receiving', 'New receiving'], ['consumption', 'Consumption'],
  ['adjustment', 'In-Hand adjustment'], ['edited', 'Edited'], ['deleted', 'Deleted']
];
const monthAgo = () => {
  const d = new Date(`${getSaudiTodayDate()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 30);
  return d.toISOString().slice(0, 10);
};

// In Stock → All Transactions: every stock movement as it was recorded, newest first.
// Edits and deletions are rows of their own; nothing is ever removed from this list.
export default function StockTransactions({ branches, defaultBranch }) {
  const [branch, setBranch] = useState(defaultBranch && branches.includes(defaultBranch) ? defaultBranch : 'All');
  const [type, setType] = useState('all');
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(() => getSaudiTodayDate());
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [record, setRecord] = useState(null);
  const loadIdRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(async (before) => {
    const loadId = ++loadIdRef.current;
    setLoading(true);
    try {
      const res = await axios.get('/api/store/inventory/transactions', {
        params: { branch, type, from: from || undefined, to: to || undefined, search: query || undefined, before }
      });
      if (loadId !== loadIdRef.current) return;
      setRows(prev => (before ? [...(prev || []), ...res.data.rows] : res.data.rows));
      setHasMore(res.data.has_more);
      setError('');
    } catch (err) {
      if (loadId !== loadIdRef.current) return;
      setError(err.response?.data?.error || 'Failed to load stock transactions');
    } finally {
      if (loadId === loadIdRef.current) setLoading(false);
    }
  }, [branch, type, from, to, query]);
  useEffect(() => { load(); }, [load]);
  useStockSync(() => load());

  const showBranch = branch === 'All' && branches.length > 1;
  const badge = (r) => <span className={`stx-type is-${r.type_group}`}>{typeText(r)}</span>;
  const details = (r) => (
    <>
      {[showBranch && formatBranchLabel(r.branch), r.reference_id, backdated(r) && `for ${dateText(r.stock_date)}`].filter(Boolean).join(' • ')}
      {r.reason && <div>{r.reason}</div>}
    </>
  );

  let body;
  if (error) body = <div className="monthly-empty">{error}</div>;
  else if (!rows) body = <div className="monthly-empty">Loading transactions…</div>;
  else if (rows.length === 0) body = <div className="monthly-empty">No stock transactions match these filters.</div>;
  else {
    body = (
      <>
        <div className="monthly-table-wrap">
          <table className="monthly-table stx-table">
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>Date &amp; Time</th>
                <th style={{ textAlign: 'left' }}>Item</th>
                <th style={{ textAlign: 'left' }}>Transaction</th>
                <th>Previous</th>
                <th>Added / Removed</th>
                <th>Available</th>
                <th style={{ textAlign: 'left' }}>User</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} className="pit-row" onClick={() => setRecord(r)}>
                  <td style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>{dateTimeText(r.created_at)}</td>
                  <td style={{ textAlign: 'left' }}><button type="button" className="pit-name" onClick={(e) => { e.stopPropagation(); setRecord(r); }}>{r.item_name}</button><div className="pit-sub">{r.item_code} • {r.unit}</div></td>
                  <td style={{ textAlign: 'left' }}>{badge(r)}<div className="pit-sub">{details(r)}</div></td>
                  <td>{fmtQty(r.stock_before)}</td>
                  <td className={tone(r.change)}><strong>{signed(r.change)}</strong></td>
                  <td><strong>{fmtQty(r.stock_after)}</strong></td>
                  <td style={{ textAlign: 'left' }}>{r.performed_by_name || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="monthly-cards">
          {rows.map(r => (
            <button type="button" key={r.id} className="monthly-card pit-card" onClick={() => setRecord(r)}>
              <div className="monthly-card-head">
                <div style={{ fontWeight: 800, minWidth: 0 }}>{r.item_name} <small className="pit-sub">{r.unit}</small></div>
                {badge(r)}
              </div>
              <div className="monthly-card-grid stx-card-grid">
                <div><span>Previous</span><strong>{fmtQty(r.stock_before)}</strong></div>
                <div><span>Change</span><strong className={tone(r.change)}>{signed(r.change)}</strong></div>
                <div><span>Available</span><strong>{fmtQty(r.stock_after)}</strong></div>
              </div>
              <div className="pit-sub">{dateTimeText(r.created_at)} • {r.performed_by_name || '—'}<br />{details(r)}</div>
            </button>
          ))}
        </div>
        {hasMore && (
          <div className="sae-more">
            <button type="button" className="store-btn store-btn-outline" disabled={loading} onClick={() => load(rows.at(-1).id)}>{loading ? 'Loading…' : 'Show older transactions'}</button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="store-card pit">
      <div className="monthly-filters stx-filters">
        <label className="monthly-filter monthly-filter-search">
          <span className="store-filter-label">Search</span>
          <span style={{ position: 'relative', display: 'block' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 13, color: 'var(--text-muted)' }} />
            <input className="store-form-input" style={{ paddingLeft: 30 }} value={search} onChange={e => setSearch(e.target.value)} placeholder="Item, reference or user…" />
          </span>
        </label>
        <label className="monthly-filter">
          <span className="store-filter-label">Type</span>
          <select className="store-form-select" value={type} onChange={e => setType(e.target.value)}>
            {GROUPS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="monthly-filter">
          <span className="store-filter-label">Branch</span>
          <select className="store-form-select" value={branch} onChange={e => setBranch(e.target.value)}>
            {branches.length > 1 && <option value="All">All Branches</option>}
            {branches.map(b => <option key={b} value={b}>{formatBranchLabel(b)}</option>)}
          </select>
        </label>
        <label className="monthly-filter">
          <span className="store-filter-label">From</span>
          <input type="date" className="store-form-input" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} />
        </label>
        <label className="monthly-filter">
          <span className="store-filter-label">To</span>
          <input type="date" className="store-form-input" value={to} max={getSaudiTodayDate()} onChange={e => setTo(e.target.value)} />
        </label>
        <button type="button" className="store-btn-icon" onClick={() => load()} disabled={loading} title="Refresh" style={{ alignSelf: 'flex-end' }}>
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
        </button>
      </div>
      {body}
      {record && <StockRecordModal record={record} onClose={() => setRecord(null)} />}
    </div>
  );
}
