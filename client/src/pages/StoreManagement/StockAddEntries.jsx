import React, { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Edit2, Trash2, X } from 'lucide-react';
import axios from '../../api';
import { BRAND_CURRENCY } from '../../branding';
import { getSaudiTodayDate } from '../../utils/timezone';
import RowMenu from './RowMenu';
import { dateText, dateTimeText } from './stockPeriodText';
import PriceStatus, { priceStatus } from './PriceStatus';
import { editPriceLine, fmtMoney, fmtQty, num, r2, r3 } from './stockMath';

const SOURCE_LABEL = { PURCHASE: 'Purchase', STOCK_ADD: 'Stock added', STOCK_ENTRY: 'Typed in a stock count' };

function Dialog({ title, onClose, onSubmit, saving, action, danger, children }) {
  return (
    <div className="store-modal-overlay" onClick={saving ? undefined : onClose}>
      <div className="store-modal-dialog sae-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
        <div className="store-modal-header">
          <h3 className="store-modal-title">{title}</h3>
          <button type="button" className="store-modal-close" onClick={onClose} disabled={saving} title="Close"><X size={18} /></button>
        </div>
        <form onSubmit={e => { e.preventDefault(); onSubmit(); }}>
          <div className="store-modal-body">{children}</div>
          <div className="store-modal-footer">
            <button type="button" className="store-btn store-btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
            <button type="submit" className={`store-btn store-btn-primary${danger ? ' sae-danger' : ''}`} disabled={saving}>{saving ? 'Saving…' : action}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Record a new delivery. It is saved as a stock transaction at once; no count is needed.
export function AddStockModal({ branch, items, canBackdate, onClose, onSaved }) {
  const today = getSaudiTodayDate();
  const [form, setForm] = useState({ item_id: '', quantity: '', total_price: '', unit_price: '', price_source: 'total', date: today, note: '' });
  const [saving, setSaving] = useState(false);
  const set = (field) => (e) => setForm(f => ({ ...f, [field]: e.target.value }));
  // Total and price per unit fill each other in
  const setPrice = (field) => (e) => { const { value } = e.target; setForm(f => editPriceLine(f, field, value)); };
  const item = items.find(it => String(it.item_id) === String(form.item_id));
  const yesterday = new Date(new Date(`${today}T00:00:00Z`).getTime() - 864e5).toISOString().slice(0, 10);

  const save = async (another) => {
    if (!item) { toast.error('Choose an item'); return; }
    if (!(num(form.quantity) > 0)) { toast.error('Enter a quantity above 0'); return; }
    if (!(num(form.total_price) > 0) || !(num(form.unit_price) > 0)) { toast.error('Enter the purchase price (above 0)'); return; }
    setSaving(true);
    try {
      const res = await axios.post('/api/store/receipts', { branch, ...form });
      toast.success(res.data.message);
      onSaved();
      if (another) setForm(f => ({ ...f, item_id: '', quantity: '', total_price: '', unit_price: '', price_source: 'total', note: '' }));
      else onClose();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to add stock');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog title="Add Stock" action="Save" saving={saving} onClose={onClose} onSubmit={() => save(false)}>
      <div className="sae-form">
        <label className="is-wide">
          <span>Item</span>
          <select className="store-form-select" value={form.item_id} onChange={set('item_id')} autoFocus>
            <option value="">Choose an item…</option>
            {items.map(it => <option key={it.item_id} value={it.item_id}>{it.item_name} ({it.unit})</option>)}
          </select>
        </label>
        <label>
          <span>Quantity received{item ? ` (${item.unit})` : ''}</span>
          <input className="store-form-input" type="number" inputMode="decimal" step="any" min="0" value={form.quantity} onChange={setPrice('quantity')} placeholder="0" />
        </label>
        <label>
          <span>Date received</span>
          <input className="store-form-input" type="date" value={form.date} max={today} min={canBackdate ? undefined : yesterday} onChange={set('date')} />
        </label>
        <label>
          <span>Total price ({BRAND_CURRENCY.trim()})</span>
          <input className="store-form-input" type="number" inputMode="decimal" step="any" min="0" value={form.total_price} onChange={setPrice('total_price')} placeholder="0.00" />
        </label>
        <label>
          <span>Price per {item?.unit || 'unit'} ({BRAND_CURRENCY.trim()})</span>
          <input className="store-form-input" type="number" inputMode="decimal" step="any" min="0" value={form.unit_price} onChange={setPrice('unit_price')} placeholder="0.00" />
          {num(item?.last_price) > 0 && <small>Last: {fmtMoney(item.last_price, 4)} <PriceStatus status={priceStatus(item.last_price, form.unit_price)} /></small>}
        </label>
        <label className="is-wide">
          <span>Note (optional)</span>
          <input className="store-form-input" type="text" maxLength={500} value={form.note} onChange={set('note')} />
        </label>
      </div>
      {item && (
        <p className="sae-effect">
          Available now: <strong>{fmtQty(item.current_stock)} {item.unit}</strong>
          {num(form.quantity) > 0 && <> → <strong>{fmtQty(r3(num(item.current_stock) + num(form.quantity)))} {item.unit}</strong></>}
        </p>
      )}
      <button type="button" className="se-link sae-another" disabled={saving} onClick={() => save(true)}>Save and add another</button>
    </Dialog>
  );
}

function EditReceiptModal({ row, onClose, onSaved }) {
  const isPurchase = row.source === 'PURCHASE';
  const inCartons = isPurchase && num(row.purchase_factor) > 0 && num(row.purchase_quantity) > 0;
  const unit = inCartons ? row.purchase_unit : row.unit;
  const before = inCartons ? num(row.purchase_quantity) : num(row.quantity);
  const [quantity, setQuantity] = useState(String(before));
  const hasPrice = row.total_price !== null && num(row.total_price) > 0; // older deliveries have none
  const [total, setTotal] = useState(isPurchase || hasPrice ? String(num(row.total_price)) : '');
  const [totalTyped, setTotalTyped] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  // The price per unit stays the same until a total is typed
  const changeQuantity = (v) => {
    setQuantity(v);
    if ((isPurchase || hasPrice) && !totalTyped && before > 0) setTotal(String(r2(num(v) * num(row.total_price) / before)));
  };
  const save = async () => {
    if (!(num(quantity) > 0)) { toast.error('Enter a quantity above 0. To remove the entry, delete it.'); return; }
    setSaving(true);
    try {
      const res = await axios.put(`/api/store/receipts/${row.id}`, {
        [inCartons ? 'purchase_quantity' : 'quantity']: quantity, expected_quantity: row.quantity, reason,
        ...(isPurchase || total !== '' ? { total_price: total } : {})
      });
      toast.success(res.data.message);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update the entry');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog title={`Edit ${row.item_name}`} action="Save changes" saving={saving} onClose={onClose} onSubmit={save}>
      <p className="sae-about">{row.reference} • {dateText(row.date)}{row.vendor_name ? ` • ${row.vendor_name}` : ''}</p>
      <div className="sae-form">
        <label>
          <span>Quantity received ({unit})</span>
          <input className="store-form-input" type="number" inputMode="decimal" step="any" min="0" value={quantity} onChange={e => changeQuantity(e.target.value)} autoFocus />
          {inCartons && <small>= {fmtQty(num(quantity) * num(row.purchase_factor))} {row.unit}</small>}
        </label>
        <label>
          <span>Total price ({BRAND_CURRENCY.trim()})</span>
          <input className="store-form-input" type="number" inputMode="decimal" step="any" min="0" value={total} onChange={e => { setTotal(e.target.value); setTotalTyped(true); }} />
          <small>{num(quantity) > 0 && total !== '' ? `${fmtMoney(num(total) / num(quantity), 4)} per ${unit}` : ''}{!isPurchase && !hasPrice && total === '' ? 'No price was recorded' : ''}</small>
        </label>
        <label className="is-wide">
          <span>Reason (optional)</span>
          <input className="store-form-input" type="text" maxLength={300} value={reason} onChange={e => setReason(e.target.value)} />
        </label>
      </div>
      {isPurchase && <p className="sae-effect">The bill of {row.reference} and the supplier balance are corrected too.</p>}
    </Dialog>
  );
}

function DeleteReceiptModal({ row, onClose, onSaved }) {
  const [saving, setSaving] = useState(false);
  const remove = async () => {
    setSaving(true);
    try {
      const res = await axios.delete(`/api/store/receipts/${row.id}`);
      toast.success(res.data.message);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete the entry');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog title="Delete this entry?" action="Delete" danger saving={saving} onClose={onClose} onSubmit={remove}>
      <p className="sae-question">
        <strong>{fmtQty(row.quantity)} {row.unit}</strong> of <strong>{row.item_name}</strong>, received on {dateText(row.date)} ({row.reference}).
      </p>
      <ul className="sae-effects">
        <li>Its {fmtQty(row.quantity)} {row.unit} are taken out of the stock.</li>
        <li>If In-Hand was counted after this delivery, the counted stock stays and consumption is recalculated instead.</li>
        {row.source === 'PURCHASE' && <li>It is removed from the purchase bill, and the supplier balance is corrected.</li>}
        <li>The deletion stays visible in Stock History.</li>
      </ul>
    </Dialog>
  );
}

// Stock Add Entries: every delivery of the chosen period, newest first, with Edit / Delete in a
// three-dot menu. from / to = null for all records.
export default function StockAddEntries({ branch, from, to, ready, matches, refreshKey, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null); // { type: 'edit' | 'delete', row }
  const loadIdRef = useRef(0);

  const load = useCallback(async () => {
    const loadId = ++loadIdRef.current;
    try {
      const res = await axios.get('/api/store/receipts', { params: { branch, ...(from ? { from, to } : {}) } });
      if (loadId !== loadIdRef.current) return;
      setData(res.data);
      setError('');
    } catch (err) {
      if (loadId !== loadIdRef.current) return;
      setError(err.response?.data?.error || 'Failed to load stock add entries');
    }
  }, [branch, from, to]);
  useEffect(() => { if (ready) load(); }, [ready, load, refreshKey]);

  const rows = (data?.rows || []).filter(matches);
  const menu = (row) => (row.can_edit ? (
    <RowMenu
      label={`Actions for ${row.item_name}, ${fmtQty(row.quantity)} ${row.unit}`}
      items={[
        { label: 'Edit', icon: <Edit2 size={15} />, onClick: () => setDialog({ type: 'edit', row }) },
        { label: 'Delete', icon: <Trash2 size={15} />, danger: true, onClick: () => setDialog({ type: 'delete', row }) }
      ]}
    />
  ) : null);
  const from_ = (row) => [SOURCE_LABEL[row.source], row.vendor_name, row.invoice_number && `Inv ${row.invoice_number}`].filter(Boolean).join(' • ');
  const bought = (row) => (row.purchase_quantity ? `${fmtQty(row.purchase_quantity)} ${row.purchase_unit} × ${fmtQty(row.purchase_factor)}` : '');
  const note = (row) => (row.source === 'STOCK_ADD' ? row.note : '');
  const edited = (row) => (row.edited ? <span className="sae-edited">Edited</span> : null);

  let body;
  if (error) body = <div className="monthly-empty">{error}</div>;
  else if (!data || !ready) body = <div className="monthly-empty">Loading entries…</div>;
  else if (rows.length === 0) body = <div className="monthly-empty">No stock was added in this period.</div>;
  else {
    body = (
      <>
        <div className="monthly-table-wrap">
          <table className="monthly-table sae-table">
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>Date</th>
                <th style={{ textAlign: 'left' }}>Item</th>
                <th>Quantity</th>
                <th style={{ textAlign: 'left' }}>Received from</th>
                <th>Total Price</th>
                <th style={{ textAlign: 'left' }}>Added by</th>
                <th aria-label="Actions"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id}>
                  <td style={{ textAlign: 'left', whiteSpace: 'nowrap' }}>{dateText(row.date)}</td>
                  <td style={{ textAlign: 'left' }}>
                    <div style={{ fontWeight: 700 }}>{row.item_name} {edited(row)}</div>
                    <div className="pit-sub">{row.reference}</div>
                  </td>
                  <td className="is-in" style={{ whiteSpace: 'nowrap' }}>
                    <strong>+{fmtQty(row.quantity)} {row.unit}</strong>
                    {bought(row) && <div className="pit-sub">{bought(row)}</div>}
                  </td>
                  <td style={{ textAlign: 'left' }}>{from_(row)}{note(row) && <div className="pit-sub">{note(row)}</div>}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{row.total_price === null ? '—' : `${BRAND_CURRENCY}${fmtMoney(row.total_price)}`}</td>
                  <td style={{ textAlign: 'left' }}>{row.user}<div className="pit-sub">{dateTimeText(row.at)}</div></td>
                  <td>{menu(row)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="monthly-cards">
          {rows.map(row => (
            <div key={row.id} className="monthly-card sae-card">
              <div className="monthly-card-head">
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 800 }}>{row.item_name} {edited(row)}</div>
                  <div className="pit-sub">{dateText(row.date)} • {row.reference}</div>
                </div>
                <div className="sae-card-qty"><strong className="is-in">+{fmtQty(row.quantity)} {row.unit}</strong>{menu(row)}</div>
              </div>
              <div className="sae-card-info">
                {from_(row)}{bought(row) && ` • ${bought(row)}`}
                {row.total_price !== null && ` • ${BRAND_CURRENCY}${fmtMoney(row.total_price)}`}
                {note(row) && <div>{note(row)}</div>}
                <div>By {row.user}, {dateTimeText(row.at)}</div>
              </div>
            </div>
          ))}
        </div>
        {data.total > data.rows.length && <div className="sae-more">Showing the newest {data.rows.length} of {data.total} entries. Choose a shorter period to see older ones.</div>}
      </>
    );
  }
  const close = () => setDialog(null);
  const saved = () => { load(); onChanged(); };
  return (
    <div className="store-card pit">
      {body}
      {dialog?.type === 'edit' && <EditReceiptModal row={dialog.row} onClose={close} onSaved={saved} />}
      {dialog?.type === 'delete' && <DeleteReceiptModal row={dialog.row} onClose={close} onSaved={saved} />}
    </div>
  );
}
