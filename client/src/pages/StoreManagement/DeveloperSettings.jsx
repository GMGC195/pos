import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from '../../api';
import toast from 'react-hot-toast';
import { AlertTriangle, Database, Eraser, Package, RotateCcw, Truck, X } from 'lucide-react';
import { BRAND_CURRENCY } from '../../branding';
import { fmtMoney } from './stockMath';

const n = (value, word) => `${Number(value || 0).toLocaleString('en-US')} ${word}${Number(value) === 1 ? '' : 's'}`;

// What each control deletes and keeps. The server holds the confirmation phrases and the rules.
const OPERATIONS = [
  {
    id: 'reset-all',
    title: 'Reset All Store Management Records',
    icon: RotateCcw,
    summary: 'Deletes everything in Store Management and starts completely fresh.',
    deletes: (c) => [
      `${n(c.items, 'item')} and their menu item links`,
      `${n(c.suppliers, 'supplier')} with all bills and payments`,
      `${c.categories} categories and ${n(c.units, 'unit')}`,
      `${n(c.purchases, 'purchase')} (drafts included)`,
      `${c.stock_entries} stock entries and all stock history`,
      n(c.requests, 'item request')
    ],
    keeps: 'Users and logins, POS menu items, orders, payroll and every other module.',
    note: 'Categories and units will be empty: add them again before adding items.'
  },
  {
    id: 'delete-items',
    title: 'Delete All Items',
    icon: Package,
    summary: 'Deletes every store item together with its stock.',
    deletes: (c) => [
      `${n(c.items, 'item')} and their menu item links`,
      'The stock quantity of every item',
      `${c.stock_entries} stock entries and all stock history`,
      'Item lines of draft purchases'
    ],
    keeps: 'Received purchases (with the item names on them), categories, units, suppliers, POS menu items and users.'
  },
  {
    id: 'delete-suppliers',
    title: 'Delete All Suppliers',
    icon: Truck,
    summary: 'Deletes every supplier. Old purchases keep the supplier’s name.',
    deletes: (c) => [
      n(c.suppliers, 'supplier'),
      `Outstanding supplier balances (${BRAND_CURRENCY}${fmtMoney(c.supplier_balance)})`,
      'The links between suppliers and items'
    ],
    keeps: 'Purchases, stock, items, categories, units and users.',
    note: 'Items will have no supplier: choose one again when you edit an item.'
  },
  {
    id: 'clear-data',
    title: 'Clear All Store Data',
    icon: Eraser,
    summary: 'Clears purchases and stock, and sets every quantity to zero.',
    deletes: (c) => [
      `${n(c.purchases, 'purchase')} (drafts included)`,
      `${c.stock_entries} stock entries and all stock history`,
      'All supplier bills and payments; supplier balances become 0',
      `All stock quantities become 0 (${c.stocked} now in stock)`
    ],
    keeps: 'Items, categories, units, suppliers, item requests and users.'
  }
];

export default function DeveloperSettings({ onChanged }) {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [active, setActive] = useState(null);
  const [typed, setTyped] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const runningRef = useRef(false); // a second click is ignored even before the button is disabled

  const load = useCallback(async () => {
    try {
      const res = await axios.get('/api/store/developer');
      setData(res.data);
      setLoadError('');
    } catch (err) {
      setLoadError(err.response?.data?.error || 'Failed to load Developer Settings');
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const open = (op) => { setActive(op); setTyped(''); setError(''); load(); };
  const close = () => { if (!runningRef.current) setActive(null); };

  const phrase = active ? data?.phrases?.[active.id] : '';
  const confirmed = !!phrase && typed.trim() === phrase;

  const run = async (e) => {
    e.preventDefault();
    if (!confirmed || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setError('');
    try {
      const res = await axios.post(`/api/store/developer/${active.id}`, { confirm: typed.trim() });
      toast.success(res.data.message);
      setActive(null);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err.response?.data?.error
        || 'No answer from the server. Refresh and check the log below before trying again.');
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  };

  return (
    <div className="store-card">
      <div className="store-header-info" style={{ marginBottom: 12 }}>
        <h3 style={{ fontSize: 14, fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Database size={15} /> Store Management Data Controls
        </h3>
        <p className="store-header-desc">
          Admin and Developer only. These actions cover all branches and cannot be undone. Take a database backup first.
        </p>
      </div>

      {loadError && <div className="store-dev-error" role="alert">{loadError}</div>}

      <div className="store-dev-grid">
        {OPERATIONS.map(op => {
          const Icon = op.icon;
          return (
            <div key={op.id} className="store-dev-card">
              <p>{op.summary}</p>
              <button type="button" className="store-btn store-btn-danger" disabled={!data || running} onClick={() => open(op)}>
                <Icon size={15} />
                <span>{op.title}</span>
              </button>
            </div>
          );
        })}
      </div>

      {data?.log?.length > 0 && (
        <div className="store-dev-log">
          <h4>Last operations</h4>
          <ul>
            {data.log.map(l => (
              <li key={l.id}>
                <strong>{l.operation}</strong>
                <span>
                  {l.performed_by}{l.role ? ` (${l.role})` : ''} • {new Date(l.created_at).toLocaleString('en-GB', {
                    timeZone: 'Asia/Riyadh', dateStyle: 'medium', timeStyle: 'short'
                  })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {active && data && (
        <div className="store-modal-overlay" onClick={close}>
          <div className="store-modal-dialog" role="dialog" aria-modal="true" aria-label={active.title} onClick={e => e.stopPropagation()}>
            <div className="store-modal-header">
              <h3 className="store-modal-title"><AlertTriangle size={18} color="#b91c1c" /> {active.title}</h3>
              <button type="button" className="store-modal-close" title="Close" disabled={running} onClick={close}><X size={18} /></button>
            </div>
            <form onSubmit={run}>
              <div className="store-modal-body store-dev-confirm">
                <strong>This will permanently delete, for all branches:</strong>
                <ul>{active.deletes(data.counts).map(t => <li key={t}>{t}</li>)}</ul>
                <p><strong>Not affected:</strong> {active.keeps}</p>
                {active.note && <p>{active.note}</p>}
                <div className="store-form-group">
                  <label className="store-form-label" htmlFor="store-dev-phrase">
                    <span>Type <code>{phrase}</code> to confirm</span>
                  </label>
                  <input
                    id="store-dev-phrase"
                    className="store-form-input"
                    value={typed}
                    onChange={e => setTyped(e.target.value)}
                    autoComplete="off"
                    autoFocus
                    disabled={running}
                  />
                </div>
                {error && <div className="store-dev-error" role="alert">{error}</div>}
              </div>
              <div className="store-modal-footer">
                <button type="button" className="store-btn store-btn-secondary" disabled={running} onClick={close}>Cancel</button>
                <button type="submit" className="store-btn store-btn-danger" disabled={!confirmed || running}>
                  {running ? 'Working…' : active.title}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
