import React, { useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Download, FileSpreadsheet, RefreshCw, ScanLine, X } from 'lucide-react';
import ImportRow from './ImportRow';
import ItemFormModal from './ItemFormModal';
import Pager from './Pager';
import ScanButtons from './ScanButtons';
import { downloadTemplate, readSheet } from './itemSheet';
import { FIELD_NAMES } from './scan';
import useItemImport, { stateOf } from './useItemImport';
import useScan from './useScan';
import { findUnit } from './storeUtils';

const PER_PAGE = 25;
const TABS = [['all', 'All'], ['ready', 'Ready'], ['check', 'To Check'], ['invalid', 'Needs Correction'], ['skipped', 'Skipped']];
const textOf = (n) => (n === null || n === undefined ? '' : String(n));

// A row that the scan has read. Quantity and prices are only shown: they belong to a purchase.
function rowOfScan(r, i) {
  const doubts = (r.unclear || []).filter(f => ['name', 'min', 'max', 'ratio'].includes(f))
    .map(f => (f === 'name' ? 'The name was hard to read. Compare it with the document.' : `The ${FIELD_NAMES[f]} could not be read and was left empty.`));
  if (r.category_suggestion) doubts.push(`The category ${r.category_suggestion} is a suggestion from a similar item.`);
  return {
    row_no: i + 1, source: 'Item', item_code: r.code, name: r.name, urdu_name: r.urdu_name, arabic_name: r.arabic_name,
    category: r.category || r.category_suggestion, primary_unit: r.unit_code || r.unit, secondary_unit: r.secondary_code || r.secondary_unit,
    conversion_ratio: textOf(r.ratio), min_stock: textOf(r.min), max_stock: textOf(r.max), branches: r.branches, status: r.status, doubts,
    purchase: { quantity: r.quantity, unit_price: r.unit_price, total_price: r.total_price }
  };
}

// The same row in the normal item form
function prefillOf(row, lists) {
  const { values, branches, status } = row.result;
  const secondary = findUnit(lists.units, values.secondary_unit)?.short_code;
  return {
    item_code: values.item_code, name: values.name, urdu_name: values.urdu_name, arabic_name: values.arabic_name,
    category_id: lists.categories.find(c => c.name === values.category)?.id || '', primary_unit: findUnit(lists.units, values.primary_unit)?.short_code || '',
    ...(secondary ? { convert_purchases: true, secondary_unit: secondary, unit_conversion_ratio: values.conversion_ratio } : {}),
    branches, status: status === 'Disabled' ? 'Inactive' : 'Active',
    branch_levels: Object.fromEntries(branches.map(b => [b, { min: values.min_stock, max: values.max_stock }]))
  };
}

/** Import store items from Excel, CSV, pictures or PDF: read, check, correct, then save. */
export default function ItemImportModal({ lists, onClose, onImported }) {
  const items = useItemImport({ onImported });
  const { status, progress, error, scan, stop } = useScan();
  const { rows, busy, note, saved } = items;
  const [tab, setTab] = useState('all');
  const [page, setPage] = useState(1);
  const [unused, setUnused] = useState([]);
  const [info, setInfo] = useState('');
  const [formId, setFormId] = useState(null); // the row that is open in the normal item form
  const [lastFiles, setLastFiles] = useState([]);
  const sheetRef = useRef(null);
  const bodyRef = useRef(null);

  const groups = useMemo(() => {
    const out = { all: rows, ready: [], check: [], invalid: [], skipped: [] };
    rows.forEach(r => { out[stateOf(r)].push(r); });
    return out;
  }, [rows]);
  const shown = groups[tab].length > 0 || tab === 'all' ? tab : 'all';
  const list = groups[shown];
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  const at = Math.min(page, pages);
  const toPage = (p) => { setPage(p); bodyRef.current?.scrollTo({ top: 0 }); };

  const reading = !!progress;
  const started = rows.length > 0 || saved > 0;

  const chooseSheet = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const { rows: read, ignored } = await readSheet(file);
      setUnused([]);
      setInfo(ignored.length > 0 ? `Columns that are not imported: ${ignored.join(', ')}.` : '');
      setTab('all');
      await items.start(read);
    } catch (err) {
      console.error('Error reading the import file:', err);
      toast.error(err.message || 'The file could not be read', { duration: 6000 });
    }
  };

  const readFiles = async (files) => {
    setLastFiles(files);
    const result = await scan('items', files);
    if (!result) return;
    setUnused(result.unused);
    setInfo('');
    if (result.rows.length === 0) { toast.error('No items were found in these files. Try a sharper picture.'); return; }
    setTab('all');
    await items.start(result.rows.map(rowOfScan));
  };

  const close = () => {
    if (rows.some(r => !r.skip) && !window.confirm('Close the import? The rows that are not saved yet are lost.')) return;
    stop();
    items.clear();
    onClose();
  };

  // "Add One by One": every row that is not skipped and not in the catalog already
  const exists = (r) => r.result?.errors.some(e => /already (exists|used)/.test(e.message));
  const missing = rows.filter(r => !r.skip && r.result && !exists(r));
  const formRow = formId && rows.find(r => r.id === formId);
  const formSaved = (_, next) => {
    const i = missing.findIndex(r => r.id === formId);
    const following = [...missing.slice(i + 1), ...missing.slice(0, Math.max(0, i))];
    setFormId(next && following.length > 0 ? following[0].id : null);
    items.savedOutside(formId);
  };

  return (
    <div className="store-modal-overlay">
      <div className="store-modal-dialog store-modal-dialog-lg imp-dialog" role="dialog" aria-modal="true" aria-label="Import store items">
        <div className="store-modal-header">
          <h3 className="store-modal-title"><FileSpreadsheet size={20} /> Import Store Items</h3>
          <button type="button" onClick={close} className="store-modal-close" title="Close"><X size={18} /></button>
        </div>

        <div className="store-modal-body" ref={bodyRef}>
          {!started && (
            <div className="imp-sources">
              <section>
                <h4><FileSpreadsheet size={16} /> Excel or CSV</h4>
                <p>Fill in the template, then choose it here. You see every row before anything is saved.</p>
                <div className="imp-actions">
                  <button type="button" className="store-btn store-btn-outline" onClick={() => downloadTemplate(lists)}><Download size={15} /> Download Template</button>
                  <button type="button" className="store-btn store-btn-primary" disabled={!!busy || reading} onClick={() => sheetRef.current.click()}>Choose File</button>
                </div>
                <input ref={sheetRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={chooseSheet} data-testid="import-sheet" />
              </section>
              <section>
                <h4><ScanLine size={16} /> Picture or PDF (scan)</h4>
                <p>Take or choose pictures of an item list or invoice, or a PDF with one or more pages.</p>
                {status && !status.ready && <p className="imp-warning">Scanning is not set up yet: GOOGLE_VISION_API_KEY is missing on the server.</p>}
                <ScanButtons testId="scan" disabled={!status?.ready || reading || !!busy} onFiles={readFiles} />
                {status?.ready && <p className="imp-note">{status.used} of {status.limit} pages scanned this month.</p>}
              </section>
            </div>
          )}

          {(reading || busy) && (
            <div className="imp-progress" role="status">
              <RefreshCw size={16} className="spin" /> <span>{progress || busy}</span>
              {(reading || /^Translating/.test(busy)) && <button type="button" className="se-link" onClick={reading ? stop : items.stop}>{reading ? 'Cancel' : 'Continue Without'}</button>}
            </div>
          )}
          {error && (
            <div className="imp-warning" role="alert">
              {error} {lastFiles.length > 0 && !reading && <button type="button" className="se-link" onClick={() => readFiles(lastFiles)}>Try Again</button>}
            </div>
          )}
          {note && <p className="imp-warning">{note}</p>}
          {info && <p className="imp-note">{info}</p>}

          {started && rows.length === 0 && !busy && <div className="sd-empty">{saved} {saved === 1 ? 'item is' : 'items are'} saved. Nothing is left to import.</div>}
          {rows.length > 0 && (
            <>
              <div className="imp-tabs" role="group" aria-label="Rows">
                {TABS.filter(([id]) => id === 'all' || groups[id].length > 0).map(([id, label]) => (
                  <button key={id} type="button" className={`is-${id}`} aria-pressed={shown === id} onClick={() => { setTab(id); setPage(1); }}>{label} <strong>{groups[id].length}</strong></button>
                ))}
              </div>
              <p className="imp-note">
                Total rows: {rows.length} • Valid: {groups.ready.length + groups.check.length} • Invalid: {groups.invalid.length}{saved > 0 ? ` • Saved: ${saved}` : ''}.
                {' '}Required: one name in any language, the category and the primary unit.
              </p>
              <ul className="imp-list">
                {list.slice((at - 1) * PER_PAGE, at * PER_PAGE).map(r => <ImportRow key={r.id} row={r} lists={lists} busy={!!busy} actions={items} />)}
              </ul>
              {pages > 1 && <Pager list={{ page: at, pages, total: list.length, limit: PER_PAGE }} noun="rows" onPage={toPage} />}
              {unused.length > 0 && (
                <details className="imp-unused"><summary>Text that was not used ({unused.length})</summary><ul>{unused.map((t, i) => <li key={i}><bdi>{t}</bdi></li>)}</ul></details>
              )}
            </>
          )}
        </div>

        <div className="store-modal-footer">
          <button type="button" onClick={close} className="store-btn store-btn-secondary">Close</button>
          {missing.length > 0 && <button type="button" className="store-btn store-btn-outline" disabled={!!busy} onClick={() => setFormId(missing[0].id)}>Add One by One</button>}
          {rows.length > 0 && (
            <button type="button" className="store-btn store-btn-primary" disabled={!!busy || groups.ready.length === 0} onClick={() => items.save(groups.ready)}>
              Save All Ready ({groups.ready.length})
            </button>
          )}
        </div>
      </div>
      {formRow && (
        <ItemFormModal
          key={formRow.id} lists={lists} prefill={prefillOf(formRow, lists)} title={`Add Missing Item (${missing.length} left)`}
          onClose={() => setFormId(null)} onSaved={formSaved}
        />
      )}
    </div>
  );
}
