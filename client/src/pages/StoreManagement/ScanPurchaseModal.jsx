import React, { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { RefreshCw, ScanLine, UserPlus, X } from 'lucide-react';
import axios from '../../api';
import { BRAND_CURRENCY } from '../../branding';
import { getSaudiTodayDate } from '../../utils/timezone';
import InvoiceFiles from './InvoiceFiles';
import ItemFormModal from './ItemFormModal';
import ScanRow from './ScanRow';
import SupplierFormModal from './SupplierFormModal';
import { errorText } from './scan';
import { lineOfScan, lineState, linesForPurchase, titleOf, withItem } from './scanLines';
import { branchesOf, findUnit, formatBranchLabel } from './storeUtils';
import { fmtMoney, num, r2 } from './stockMath';
import useItemLists from './useItemLists';
import useScan from './useScan';

/**
 * "Add Stock Using OCR": reads the invoice, matches its supplier and items, and hands the checked
 * lines to the purchase form (onApply). Nothing is saved here; the purchase is saved there, with
 * Confirm Purchase. canAllow = Admin / Developer.
 */
export default function ScanPurchaseModal({
  branch, vendors, vendorId, items, canAllow, savedFiles, pendingFiles, invoice, onClose, onApply, onVendorCreated, reloadItems
}) {
  const { status, progress, error, scan, stop } = useScan();
  const { lists, reload: reloadLists } = useItemLists(canAllow);
  const [files, setFiles] = useState(pendingFiles);
  const [doc, setDoc] = useState(null); // what the server read: { invoice, unused }
  const [rows, setRows] = useState([]);
  const [vendor, setVendor] = useState('');
  const [allowedOf, setAllowedOf] = useState(null); // { vendor, ids } of the supplier's items
  const [number, setNumber] = useState('');
  const [date, setDate] = useState('');
  const [addingId, setAddingId] = useState(null);
  const [addSupplier, setAddSupplier] = useState(false);
  const savedRef = useRef(new Map()); // files of the draft, fetched once

  const allowed = allowedOf?.vendor === vendor ? allowedOf.ids : null; // null = not loaded
  useEffect(() => {
    if (!vendor) return undefined;
    let gone = false;
    axios.get(`/api/store/vendors/${vendor}/items`, { params: { branch } })
      .then(r => { if (!gone) setAllowedOf({ vendor, ids: new Set((r.data || []).map(i => i.item_id)) }); })
      .catch(err => { if (!gone) toast.error(errorText(err, 'The items of this supplier could not be loaded')); });
    return () => { gone = true; };
  }, [vendor, branch, items]);

  const choices = useMemo(() => {
    const here = items.filter(i => branchesOf(i).includes(branch));
    const own = here.filter(i => allowed?.has(i.id));
    return {
      byId: new Map(items.map(i => [i.id, i])), allowed: own, others: here.filter(i => !allowed?.has(i.id)),
      usable: new Set((canAllow ? here : own).map(i => i.id))
    };
  }, [items, branch, allowed, canAllow]);

  const itemOf = (row) => choices.byId.get(row.item_id);
  const states = new Map(rows.map(r => [r.id, lineState(r, { item: itemOf(r), branch, allowed, canAllow })]));
  const inState = (...list) => rows.filter(r => list.includes(states.get(r.id)));
  const ready = inState('ready');
  const open = inState('missing', 'elsewhere', 'ask', 'incomplete', 'check'); // rows that need a decision
  const skipped = inState('skipped', 'refused');
  const missing = inState('missing');
  const total = r2(ready.reduce((s, r) => s + num(r.total_price), 0));
  const change = (next) => setRows(prev => prev.map(r => (r.id === next.id ? next : r)));

  const draftFiles = () => Promise.all(savedFiles.map(async (f) => {
    if (!savedRef.current.has(f.id)) {
      const { data } = await axios.get(`/api/store/purchases/attachments/${f.id}`, { responseType: 'blob' });
      savedRef.current.set(f.id, new File([data], f.file_name, { type: f.mime_type, lastModified: f.id }));
    }
    return savedRef.current.get(f.id);
  }));
  const read = async () => {
    if (doc && !window.confirm('Read the invoice again? Your corrections in the list below are lost.')) return;
    let all;
    try {
      all = [...await draftFiles(), ...files];
    } catch {
      toast.error('The invoice files of the draft could not be loaded');
      return;
    }
    const result = await scan('invoice', all);
    if (!result) return;
    if (result.rows.length === 0) { toast.error('No items with a quantity or price were found. Try a sharper picture.'); return; }
    const found = result.invoice;
    setDoc(result);
    setRows(result.rows.map((r, i) => lineOfScan(r, i + 1, items)));
    // A supplier that does not serve this branch is not replaced by another one without asking
    const here = vendors.some(v => v.id === found.vendor_id);
    if (here) setVendor(String(found.vendor_id)); else setVendor(found.vendor_id ? '' : String(vendorId || ''));
    setNumber(found.number || invoice.number);
    setDate(found.date || invoice.date);
  };

  const detected = doc && vendors.find(v => v.id === doc.invoice.vendor_id);
  const vendorText = () => {
    if (detected) return String(detected.id) === vendor ? `${detected.name} was recognised on the invoice.` : `The invoice seems to be from ${detected.name}.`;
    if (doc.invoice.vendor_id) return `${doc.invoice.vendor_name} is registered, but does not serve ${formatBranchLabel(branch)}.`;
    return `No registered vendor was recognised on the invoice. ${vendor ? 'Check that this one is right.' : `Choose it, or ${canAllow ? 'add it if it is new' : 'ask an Admin to add it'}.`}`;
  };

  const adding = addingId && rows.find(r => r.id === addingId);
  const prefillOf = (row) => ({
    item_code: row.code, name: row.name, urdu_name: row.urdu_name, arabic_name: row.arabic_name, primary_unit: findUnit(lists.units, row.unit_code)?.short_code || '',
    category_id: lists.categories.find(c => c.name === row.category_suggestion)?.id || '',
    ...(vendor ? { default_vendor_id: vendor, vendor_ids: [Number(vendor)] } : {})
  });
  const itemSaved = async (saved, next) => {
    const i = missing.findIndex(r => r.id === addingId);
    const following = [...missing.slice(i + 1), ...missing.slice(0, Math.max(0, i))];
    const done = addingId;
    setAddingId(next && following.length > 0 ? following[0].id : null);
    await reloadItems();
    setRows(prev => prev.map(r => (r.id === done ? withItem(r, saved) : r)));
  };
  const vendorSaved = (v) => {
    setAddSupplier(false);
    onVendorCreated(v);
    reloadLists();
    if (branchesOf(v).includes(branch)) setVendor(String(v.id));
  };

  const close = () => {
    if (rows.length > 0 && !window.confirm('Close the scan? The rows that were read are lost.')) return;
    stop();
    onClose();
  };
  const apply = () => onApply({
    vendorId: vendor, files, number: number.trim(), date, lines: linesForPurchase(ready, itemOf),
    approved: [...new Set(ready.filter(r => !allowed.has(r.item_id)).map(r => itemOf(r).name))], skipped: skipped.map(titleOf)
  });

  const reading = !!progress;
  const printed = doc?.invoice.printed_total ?? null;
  return (
    <div className="store-modal-overlay">
      <div className="store-modal-dialog store-modal-dialog-lg imp-dialog" role="dialog" aria-modal="true" aria-label="Add Stock Using OCR">
        <div className="store-modal-header">
          <h3 className="store-modal-title"><ScanLine size={20} /> Add Stock Using OCR — {formatBranchLabel(branch)}</h3>
          <button type="button" className="store-modal-close" onClick={close} title="Close"><X size={18} /></button>
        </div>
        <div className="store-modal-body">
          {status && !status.ready && <p className="imp-warning">Scanning is not set up yet: GOOGLE_VISION_API_KEY is missing on the server. The invoice can still be attached and typed by hand.</p>}
          <InvoiceFiles
            saved={savedFiles} pending={files} busy={reading}
            onAdd={added => setFiles(prev => [...prev, ...added])} onRemovePending={f => setFiles(prev => prev.filter(x => x !== f))}
          />
          <div className="imp-actions">
            <button type="button" className={`store-btn ${doc ? 'store-btn-outline' : 'store-btn-primary'}`} disabled={!status?.ready || reading || files.length + savedFiles.length === 0} onClick={read}>
              <ScanLine size={15} /> {doc ? 'Read Again' : 'Read Invoice'}
            </button>
            {status?.ready && <span className="imp-note">{status.used} of {status.limit} pages scanned this month.</span>}
          </div>
          {reading && <div className="imp-progress" role="status"><RefreshCw size={16} className="spin" /> <span>{progress}</span><button type="button" className="se-link" onClick={stop}>Cancel</button></div>}
          {error && <div className="imp-warning" role="alert">{error}</div>}

          {doc && (
            <>
              <div className="scan-head">
                <label className={vendor ? undefined : 'is-wrong'}>
                  <span>Vendor *</span>
                  <select
                    className="store-form-select" aria-label="Vendor of the invoice" value={vendor}
                    onChange={e => { setVendor(e.target.value); setRows(prev => prev.map(r => ({ ...r, allow: false }))); }}
                  >
                    <option value="">Choose the vendor…</option>
                    {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </select>
                </label>
                <label><span>Invoice Number</span><input className="store-form-input" aria-label="Scanned invoice number" value={number} onChange={e => setNumber(e.target.value)} /></label>
                <label><span>Invoice Date</span><input type="date" className="store-form-input" aria-label="Scanned invoice date" max={getSaudiTodayDate()} value={date} onChange={e => setDate(e.target.value)} /></label>
              </div>
              <p className="imp-note">
                {vendorText()}
                {!detected && doc.invoice.heading.length > 0 && <> At the top of the invoice: <bdi>“{doc.invoice.heading.join(' — ')}”</bdi></>}
                {!detected && canAllow && <> <button type="button" className="se-link" onClick={() => setAddSupplier(true)}><UserPlus size={13} /> Add Supplier</button></>}
              </p>

              <ul className="imp-list">
                {rows.map(row => (
                  <ScanRow
                    key={row.id} row={row} state={states.get(row.id)} item={itemOf(row)} choices={choices} canAllow={canAllow} onChange={change}
                    onAdd={() => { if (lists.ready) setAddingId(row.id); else toast.error('The item form is still loading. Try again in a moment.'); }}
                  />
                ))}
              </ul>
              {doc.unused.length > 0 && (
                <details className="imp-unused"><summary>Text that was not used ({doc.unused.length})</summary><ul>{doc.unused.map((t, i) => <li key={i}><bdi>{t}</bdi></li>)}</ul></details>
              )}
              <div className="scan-total">
                <span>Ready: <strong>{ready.length}</strong>{skipped.length > 0 && <> • Skipped: <strong>{skipped.length}</strong></>}{open.length > 0 && <> • Open: <strong>{open.length}</strong></>}</span>
                <span>Total: <strong>{BRAND_CURRENCY} {fmtMoney(total)}</strong></span>
                {printed !== null && Math.abs(printed - total) > 0.05 && (
                  <small>The invoice says {BRAND_CURRENCY} {fmtMoney(printed)}{Math.abs(printed - total * 1.15) <= 0.1 ? ', which is this total with 15% VAT' : ''}.</small>
                )}
              </div>
            </>
          )}
        </div>
        <div className="store-modal-footer">
          <button type="button" className="store-btn store-btn-secondary" onClick={close}>Cancel</button>
          {doc && (
            <button type="button" className="store-btn store-btn-primary" disabled={!vendor || !allowed || open.length > 0 || ready.length === 0 || reading} onClick={apply}>
              {open.length > 0 ? `${open.length} ${open.length === 1 ? 'Row Needs' : 'Rows Need'} a Decision` : 'Continue to Purchase'}
            </button>
          )}
        </div>
      </div>
      {addSupplier && <SupplierFormModal onClose={() => setAddSupplier(false)} onSaved={vendorSaved} />}
      {adding && (
        <ItemFormModal key={adding.id} lists={lists} prefill={prefillOf(adding)} title={`Add Menu Item (${missing.length} missing)`} onClose={() => setAddingId(null)} onSaved={itemSaved} />
      )}
    </div>
  );
}
