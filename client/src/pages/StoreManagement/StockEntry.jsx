import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from '../../api';
import toast from 'react-hot-toast';
import { ArrowRight, Building2, Check, CheckCircle2, Lock, Plus, RefreshCw, RotateCcw, Save, Search, Trash2 } from 'lucide-react';
import { getSaudiTodayDate } from '../../utils/timezone';
import AddNewItemRequestModal from './AddNewItemRequestModal';
import { useStore } from '../../contexts/StoreContext';
import CountRow from './CountRow';
import PriceConfirmDialog from './PriceConfirmDialog';
import RowMenu from './RowMenu';
import StockAddEntries, { AddStockModal } from './StockAddEntries';
import { ReopenShiftDialog, SubmitShiftDialog } from './StockEntryDialogs';
import StockPeriodSummary from './StockPeriodSummary';
import useCountDraft, { draftsSettled } from './useCountDraft';
import usePhone from './usePhone';
import useStockPeriod from './useStockPeriod';
import useStockSync from './useStockSync';
import { dateText } from './stockPeriodText';
import {
  FIELDS, addedOf, categoryOf, categoryProgress, editRow, inVendor, isDone, isFilled, nextPending, payloadOf, problemOf, resetRow, restoreRow, snapshotOf, toRow
} from './countRows';
import { fmtQty, num, r3 } from './stockMath';

const ALL = 'All';

function isTodayOrYesterdaySaudi(dateStr) {
  const today = getSaudiTodayDate();
  const yesterday = new Date(new Date(`${today}T00:00:00Z`).getTime() - 864e5).toISOString().slice(0, 10);
  return dateStr === today || dateStr === yesterday;
}
const matchesSearch = (it, search) => {
  const q = search.trim().toLowerCase();
  return !q || [it.item_name, it.item_code, it.arabic_name].some(v => v && v.toLowerCase().includes(q));
};

// Every delivery of the branch, with add / edit / delete
function EntriesView({ branch, refreshKey, onChanged }) {
  const stock = useStockPeriod({ url: '/api/store/inventory/summary', params: { branch }, refreshKey });
  const [search, setSearch] = useState('');
  return (
    <>
      <StockPeriodSummary stock={stock} cards={false} />
      <div className="se-search">
        <Search size={16} aria-hidden="true" />
        <input type="text" className="store-form-input" placeholder="Search item name or code…" aria-label="Search" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      <StockAddEntries
        branch={branch}
        from={stock.isTotal ? null : stock.current?.from}
        to={stock.isTotal ? null : stock.current?.to}
        ready={stock.isTotal || !!stock.current}
        matches={it => matchesSearch(it, search)}
        refreshKey={refreshKey}
        onChanged={onChanged}
      />
    </>
  );
}

// Stock Entry: the physical count of a branch, category by category. Saved rows are in the stock
// at once; everything else typed here is kept as a draft (useCountDraft) and continued later.
export default function StockEntry({ selectedBranch, user }) {
  const [entryDate, setEntryDate] = useState(() => getSaudiTodayDate());
  const [shift, setShift] = useState('Day');
  const [loading, setLoading] = useState(true);
  const [sheet, setSheet] = useState(null); // { key, store, entry, is_submitted, vendors, unfinished }
  const [rows, setRows] = useState([]);
  const [vendor, setVendor] = useState(ALL);
  const [category, setCategory] = useState(ALL);
  const [search, setSearch] = useState('');
  const [showProblems, setShowProblems] = useState(false);
  const [savingScope, setSavingScope] = useState(null);
  const [view, setView] = useState('count'); // 'count' | 'entries'
  const [dialog, setDialog] = useState(null); // 'submit' | 'reopen' | 'newItem' | 'addStock'
  const [pricing, setPricing] = useState(null); // the price window: { items, cancel, confirm }
  const [entriesKey, setEntriesKey] = useState(0);
  const loadIdRef = useRef(0);
  const firstLoadRef = useRef(true);
  const listRef = useRef(null);
  const catsRef = useRef(null);
  const hasDraftRef = useRef(false); // the server has a draft of this sheet
  const draftSentRef = useRef(null);
  const phone = usePhone();
  const { status: draftStatus, keep: keepDraft, flush: flushDraft, cancel: cancelDraft } = useCountDraft();
  const { registerUnsavedGuard, requestLeave } = useStore();

  const role = (user?.role || '').trim().toLowerCase();
  const isAdminOrDev = ['admin', 'developer'].includes(role);
  const canEditDate = isAdminOrDev || (['store man', 'data entry'].includes(role) && isTodayOrYesterdaySaudi(entryDate));
  const isSubmitted = !!sheet?.is_submitted;
  const isLocked = isSubmitted || !canEditDate;
  const isValidBranch = !!selectedBranch && selectedBranch !== ALL && selectedBranch !== 'undefined';
  const sheetKey = `${selectedBranch}|${entryDate}|${shift}`;
  const busy = !!savingScope;

  const stateRef = useRef({});
  stateRef.current = { rows, vendor, category, savingScope };

  // keepEdits: refresh the figures in the background; rows being edited stay as typed
  const loadSheet = useCallback(async ({ keepEdits = false } = {}) => {
    if (!isValidBranch) return;
    const loadId = ++loadIdRef.current;
    if (!keepEdits) setLoading(true);
    try {
      if (!keepEdits) await draftsSettled();
      const { data } = await axios.get('/api/store/entries/sheet-data', { params: { branch: selectedBranch, entry_date: entryDate, shift } });
      if (loadId !== loadIdRef.current) return;

      // Opening the page: go on with today's other shift when that one is unfinished
      const isFirst = firstLoadRef.current;
      firstLoadRef.current = false;
      const otherShift = (data.unfinished || []).find(u => u.entry_date === entryDate);
      if (isFirst && !data.entry && !data.draft && otherShift) { setShift(otherShift.shift); return; }

      const fresh = (data.items || []).map(toRow);
      setSheet({ key: `${selectedBranch}|${entryDate}|${shift}`, store: data.store, entry: data.entry, is_submitted: data.is_submitted, vendors: data.vendors || [], unfinished: data.unfinished || [] });
      setEntriesKey(k => k + 1);
      if (keepEdits) {
        setRows(prev => {
          const edited = new Map(prev.filter(r => r.edited).map(r => [r.item_id, snapshotOf(r)]));
          return fresh.map(r => (edited.has(r.item_id) ? restoreRow(r, edited.get(r.item_id), { force: true }).row : r));
        });
        return;
      }

      // Continue where this user stopped
      const draft = data.is_submitted || !canEditDate ? null : data.draft;
      hasDraftRef.current = !!draft;
      const snaps = new Map((draft?.rows || []).map(s => [s.item_id, s]));
      const dropped = [];
      const restored = fresh.map(r => {
        if (!snaps.has(r.item_id)) return r;
        const result = restoreRow(r, snaps.get(r.item_id));
        if (result.dropped) dropped.push(r.item_name);
        return result.row;
      });
      if (dropped.length > 0) {
        toast(`Saved by someone else in the meantime, so the saved quantities are shown: ${dropped.slice(0, 4).join(', ')}${dropped.length > 4 ? '…' : ''}`, { duration: 7000 });
      }
      const wanted = draft?.vendor ?? stateRef.current.vendor;
      const nextVendor = (data.vendors || []).some(v => String(v.id) === String(wanted)) ? String(wanted) : ALL;
      const progress = categoryProgress(restored.filter(inVendor(nextVendor)));
      const stored = progress.find(c => c.name === draft?.category);
      draftSentRef.current = null;
      setRows(restored);
      setVendor(nextVendor);
      setCategory(data.is_submitted ? ALL : (stored && !stored.complete ? stored.name : (nextPending(progress, null) || ALL)));
      setShowProblems(false);
    } catch (err) {
      if (loadId !== loadIdRef.current) return;
      console.error('Error fetching sheet data:', err);
      if (!keepEdits) {
        setSheet(null);
        setRows([]);
        toast.error(`Failed to load the counting sheet: ${err.response?.data?.error || err.message}`);
      }
    } finally {
      if (loadId === loadIdRef.current) setLoading(false);
    }
  }, [selectedBranch, isValidBranch, entryDate, shift, canEditDate]);

  useEffect(() => {
    loadSheet();
    return () => { flushDraft(); };
  }, [loadSheet, flushDraft]);
  useStockSync(() => { if (!stateRef.current.savingScope) loadSheet({ keepEdits: true }); });

  const ready = sheet?.key === sheetKey && !loading;
  const scoped = useMemo(() => rows.filter(inVendor(vendor)), [rows, vendor]);
  const progress = useMemo(() => categoryProgress(scoped), [scoped]);
  const doneCount = progress.filter(c => c.complete).length;
  const doneItems = progress.reduce((sum, c) => sum + c.done, 0);
  const editedRows = useMemo(() => rows.filter(r => r.edited), [rows]);
  const allDone = progress.length > 0 && doneCount === progress.length;
  // A search looks through every category of the vendor
  const searching = search.trim() !== '';
  const listAll = searching || category === ALL;
  const visible = useMemo(
    () => scoped.filter(r => (searching ? matchesSearch(r, search) : category === ALL || categoryOf(r) === category)),
    [scoped, searching, search, category]
  );
  const current = progress.find(c => c.name === category) || null;

  // The chosen category stays visible in its row
  useEffect(() => {
    const box = catsRef.current;
    const el = box?.querySelector('[aria-pressed="true"]');
    if (el && (el.offsetLeft < box.scrollLeft || el.offsetLeft + el.offsetWidth > box.scrollLeft + box.clientWidth)) {
      box.scrollLeft = Math.max(0, el.offsetLeft - 16);
    }
  }, [category, ready, searching]);

  // Keep the unsaved rows, the vendor and the category on the server
  useEffect(() => {
    if (!ready || isLocked) return;
    const data = { rows: editedRows.map(snapshotOf), vendor, category };
    const unfinished = editedRows.length > 0 || (doneItems > 0 && !allDone);
    const body = { branch: selectedBranch, entry_date: entryDate, shift, data, unfinished };
    const json = JSON.stringify(body);
    if (draftSentRef.current === json) return;
    const isFirst = draftSentRef.current === null; // just loaded: the server has this already
    draftSentRef.current = json;
    if (isFirst || (editedRows.length === 0 && !hasDraftRef.current && !rows.some(r => r.is_saved))) return;
    hasDraftRef.current = true;
    keepDraft(body);
  }, [ready, isLocked, editedRows, vendor, category, doneItems, allDone, rows, selectedBranch, entryDate, shift, keepDraft]);

  // Leaving only asks when the draft could not be stored
  const guardRef = useRef({});
  guardRef.current = { failed: draftStatus === 'error' && !isLocked && editedRows.length > 0 };
  useEffect(() => registerUnsavedGuard({
    label: 'Stock Entry',
    hasChanges: () => guardRef.current.failed,
    saveDraft: async () => {
      const ok = await flushDraft();
      if (!ok) toast.error('The draft could not be saved. Check the connection and try again.');
      return ok;
    },
    discard: cancelDraft
  }), [registerUnsavedGuard, flushDraft, cancelDraft]);

  const onEdit = useCallback((itemId, field, value) => {
    if (value !== '' && !(parseFloat(value) >= 0)) return;
    setRows(prev => prev.map(r => (r.item_id === itemId ? editRow(r, field, value) : r)));
  }, []);
  const onReset = useCallback((row) => setRows(prev => prev.map(r => (r.item_id === row.item_id ? resetRow(r) : r))), []);

  const toTop = () => {
    const top = listRef.current?.getBoundingClientRect().top;
    if (top !== undefined && top < 0) listRef.current.scrollIntoView({ block: 'start' });
  };
  const openCategory = (name) => {
    setCategory(name);
    setSearch('');
    setShowProblems(false);
    requestAnimationFrame(toTop);
  };
  const changeVendor = (id) => {
    const next = categoryProgress(rows.filter(inVendor(id)));
    const same = next.find(c => c.name === category);
    setVendor(id);
    openCategory(same && !same.complete ? same.name : (nextPending(next, null) || ALL));
  };

  // Show what is missing and go to the first of it
  const stopAtProblems = (bad) => {
    setShowProblems(true);
    toast.error(`Previous and In Hand are required. Missing for ${bad.length} item${bad.length === 1 ? '' : 's'}: ${bad.slice(0, 3).map(r => r.item_name).join(', ')}${bad.length > 3 ? '…' : ''}`);
    requestAnimationFrame(() => {
      const el = listRef.current?.querySelector(`[data-count-item="${bad[0].item_id}"]`);
      el?.scrollIntoView({ block: 'center' });
      el?.querySelector('input.is-missing')?.focus({ preventScroll: true });
    });
  };

  // Save rows; a row that did not change is never sent again. Returns false when nothing was saved.
  // Received items first get their purchase prices in one window: only "Confirm & Save" there
  // saves anything, and the window stays open when saving fails.
  const saveRows = async (list, scope, action = 'DRAFT') => {
    if (isLocked || pricing || stateRef.current.savingScope) return false;
    const received = list.filter(r => addedOf(r) > 0);
    if (received.length === 0) return sendRows(list, new Map(), scope, action);
    return new Promise(resolve => {
      setPricing({
        items: received.map(r => ({ item_id: r.item_id, item_name: r.item_name, unit: r.unit, quantity: addedOf(r), last_price: r.last_price })),
        cancel: () => { setPricing(null); resolve(false); },
        confirm: async (lines) => {
          if (!await sendRows(list, new Map(lines.map(l => [l.item_id, l])), scope, action)) return;
          setPricing(null);
          resolve(true);
        }
      });
    });
  };
  const sendRows = async (typed, prices, scope, action) => {
    const submitting = action === 'SUBMIT';
    // The received quantity may have been corrected in the price window
    const list = typed.map(r => {
      const price = prices.get(r.item_id);
      return price && price.quantity !== addedOf(r) ? { ...r, receive: String(r3(num(r.orig.receive) + price.quantity)) } : r;
    });
    const payload = {
      branch: selectedBranch, entry_date: entryDate, shift, action, partial: !submitting,
      items: list.map(r => {
        const price = prices.get(r.item_id);
        return price ? {
          ...payloadOf(r),
          receive_price: { quantity: price.quantity, total_price: price.total_price, unit_price: price.unit_price, price_source: price.price_source }
        } : payloadOf(r);
      })
    };
    setSavingScope(scope);
    try {
      if (submitting) await flushDraft();
      let res;
      try {
        res = await axios.post('/api/store/entries/save', payload);
      } catch (err) {
        if (err.response?.data?.code !== 'SURPLUS_CONFIRM') throw err;
        const lines = err.response.data.items.map(i => `• ${i.item_name}: +${fmtQty(i.surplus)}`).join('\n');
        if (!window.confirm(`In Hand is more than Previous + Receive:\n\n${lines}\n\nOK = the count is right, record a stock increase.\nCancel = go back and correct it.`)) return false;
        res = await axios.post('/api/store/entries/save', { ...payload, accept_surplus: true });
      }
      // A row typed into while it was being saved stays unsaved
      const before = new Map(typed.map(r => [r.item_id, r]));
      const sent = new Map(list.map(r => [r.item_id, r]));
      setRows(prev => prev.map(r => {
        const s = before.get(r.item_id);
        if (!s || FIELDS.some(f => s[f.key] !== r[f.key])) return r;
        const values = { previous: r.previous, receive: sent.get(r.item_id).receive, in_hand: r.in_hand };
        return { ...r, ...values, orig: values, is_saved: true, stock_applied: true, edited: false, included_new: false, saved_received: r3(Math.min(num(r.previous), r.recorded) + num(values.receive)) };
      }));
      toast.success(res.data.message);
      await loadSheet({ keepEdits: true });
      if (submitting) cancelDraft();
      return true;
    } catch (err) {
      console.error('Error saving stock entry:', err);
      toast.error(err.response?.data?.error || 'Failed to save. Check the connection and save again.');
      return false;
    } finally {
      setSavingScope(null);
    }
  };

  const saveRowRef = useRef(null);
  saveRowRef.current = (row) => {
    if (problemOf(row)) stopAtProblems([row]);
    else saveRows([row], `item:${row.item_id}`);
  };
  const onSave = useCallback((row) => saveRowRef.current(row), []);

  const saveAndNext = async () => {
    const todo = scoped.filter(r => categoryOf(r) === category && !isDone(r));
    const bad = todo.filter(problemOf);
    if (bad.length > 0) { stopAtProblems(bad); return; }
    if (todo.length > 0 && !await saveRows(todo, 'category')) return;
    const next = nextPending(progress.map(c => (c.name === category ? { ...c, complete: true } : c)), category);
    if (!next) toast.success('All categories are completed.');
    openCategory(next || ALL);
  };
  const saveEntered = async () => {
    const todo = visible.filter(r => r.edited);
    if (todo.length === 0) { toast('Nothing new to save.'); return; }
    const bad = todo.filter(problemOf);
    if (bad.length > 0) { stopAtProblems(bad); return; }
    await saveRows(todo, 'category');
  };
  const askSubmit = () => {
    const bad = editedRows.filter(problemOf);
    if (bad.length > 0) {
      if (!visible.includes(bad[0])) { setVendor(ALL); openCategory(categoryOf(bad[0])); }
      stopAtProblems(bad);
      return;
    }
    setDialog('submit');
  };
  const submit = async () => { if (await saveRows(editedRows, 'submit', 'SUBMIT')) setDialog(null); };

  // Nothing expected and nothing found: one tap for the whole list
  const emptyRows = isLocked ? [] : visible.filter(r => !isDone(r) && !isFilled(r.in_hand) && isFilled(r.previous) && r3(num(r.previous) + num(r.receive)) === 0);
  const fillZero = () => {
    const ids = new Set(emptyRows.map(r => r.item_id));
    setRows(prev => prev.map(r => (ids.has(r.item_id) ? editRow(r, 'in_hand', '0') : r)));
  };

  const deleteRef = useRef(null);
  deleteRef.current = async (row) => {
    const what = row ? `the saved count of ${row.item_name}` : `the whole ${shift} stock entry of ${entryDate}`;
    // Deliveries typed in Receive are part of the count and go with it
    const typed = (row ? [row] : rows).flatMap(x => (x.receipts || []).map(r => `${fmtQty(r.quantity)} ${x.unit} ${x.item_name}`));
    const lost = typed.length > 0 ? `\n\nDeliveries typed in this count are deleted with it: ${typed.slice(0, 5).join(', ')}${typed.length > 5 ? '…' : ''}.` : '';
    if (!window.confirm(`Delete ${what}?\n\nStock is recalculated without it. Stock Add Entries and Purchases stay.${lost}`)) return;
    setSavingScope('delete');
    try {
      if (!row) { cancelDraft(); await draftsSettled(); }
      const res = await axios.delete(`/api/store/entries/${sheet.entry.id}${row ? `/items/${row.item_id}` : ''}`);
      toast.success(res.data.message);
      if (row) setRows(prev => prev.map(r => (r.item_id === row.item_id ? resetRow({ ...r, base: { ...r.base, stock_applied: true } }) : r)));
      await loadSheet({ keepEdits: !!row });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete');
    } finally {
      setSavingScope(null);
    }
  };
  const onDelete = useCallback((row) => deleteRef.current(row), []);

  const reopen = async (reason) => {
    setSavingScope('reopen');
    try {
      const res = await axios.post(`/api/store/entries/${sheet.entry.id}/reopen`, { reason });
      toast.success(res.data.message);
      setDialog(null);
      await loadSheet();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to reopen the shift');
    } finally {
      setSavingScope(null);
    }
  };

  // Enter goes to the next quantity, so a whole category can be typed without the mouse
  const onListKey = (e) => {
    if (e.key !== 'Enter' || !e.target.matches('input.se-qty')) return;
    e.preventDefault();
    const inputs = Array.from(listRef.current.querySelectorAll('input.se-qty'));
    inputs[inputs.indexOf(e.target) + 1]?.focus();
  };

  if (!isValidBranch) {
    return (
      <div className="store-card" style={{ padding: '48px 24px', textAlign: 'center', margin: '20px auto', maxWidth: 600 }}>
        <div className="store-header-icon" style={{ width: 56, height: 56, margin: '0 auto 16px', borderRadius: 14 }}><Building2 size={28} /></div>
        <h3 style={{ fontSize: 18, fontWeight: 800, margin: '0 0 8px', color: 'var(--text-primary, #111827)' }}>Select a Branch</h3>
        <p style={{ color: 'var(--text-secondary, #6b7280)', fontSize: 13, margin: 0, lineHeight: 1.5 }}>
          Stock is counted per branch. Select <strong>B1</strong>, <strong>B2</strong> or <strong>B3</strong> from the top bar.
        </p>
      </div>
    );
  }

  const canManage = isAdminOrDev || ['store man', 'data entry'].includes(role);
  const menu = [
    canManage && { label: 'Add New Item', icon: <Plus size={15} />, onClick: () => setDialog('newItem') },
    { label: 'Reload Sheet', icon: <RefreshCw size={15} />, onClick: () => requestLeave(() => { flushDraft(); loadSheet(); }) },
    isSubmitted && canEditDate && { label: 'Reopen for Correction', icon: <RotateCcw size={15} />, onClick: () => setDialog('reopen') },
    sheet?.entry && (isAdminOrDev || !isLocked) && { label: 'Delete Stock Entry', icon: <Trash2 size={15} />, danger: true, onClick: () => onDelete(null) }
  ].filter(Boolean);
  const unfinishedOther = (sheet?.unfinished || [])[0];
  const goTo = (u) => { setEntryDate(u.entry_date); setShift(u.shift); };
  let statusText = sheet?.entry ? 'In progress' : 'Not started';
  if (isSubmitted) statusText = 'Submitted';
  else if (isLocked) statusText = 'Read-only';
  const draftText = { saving: 'Saving draft…', saved: 'Draft saved', error: 'Draft not saved, retrying…' }[draftStatus] || '';

  const rowProps = {
    phone, locked: isLocked, busy, showProblem: showProblems, canDelete: !!sheet?.entry, onEdit, onSave, onReset, onDelete
  };
  const empty = loading ? 'Loading counting sheet…' : (scoped.length === 0 ? 'No items here.' : 'No items match.');
  const list = ready ? visible : [];

  return (
    <div className="se-page">
      <div className="store-card se-top">
        <div className="se-toprow">
          <div className="sps-periods se-views" role="group" aria-label="Show">
            {[['count', 'Count'], ['entries', 'Stock Add Entries']].map(([id, label]) => (
              <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>
            ))}
          </div>
          {view === 'entries' && canManage && (
            <button type="button" className="store-btn store-btn-primary se-addstock" onClick={() => setDialog('addStock')}><Plus size={16} /> Add Stock</button>
          )}
          {view === 'count' && (
            <>
              <select className="store-form-select se-vendor" aria-label="Vendor" value={vendor} disabled={!ready} onChange={e => changeVendor(e.target.value)}>
                <option value={ALL}>All Vendors</option>
                {(sheet?.vendors || []).map(v => <option key={v.id} value={String(v.id)}>{v.name}</option>)}
              </select>
              <input
                type="date" className="store-form-input se-date" aria-label="Entry date" value={entryDate} max={getSaudiTodayDate()} disabled={busy}
                onChange={e => { const v = e.target.value; if (v) requestLeave(() => setEntryDate(v)); }}
              />
              <div className="sps-periods se-shift" role="group" aria-label="Shift">
                {[['Day', '☀️ Day'], ['Night', '🌙 Night']].map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={shift === id} disabled={busy} onClick={() => shift !== id && requestLeave(() => setShift(id))}>{label}</button>
                ))}
              </div>
              <span className={`se-status${isSubmitted ? ' is-ok' : ''}${isLocked ? '' : ' is-open'}`}>{isLocked && <Lock size={12} />}{statusText}</span>
              <RowMenu label="More actions" disabled={busy} items={menu} />
            </>
          )}
        </div>

        {view === 'count' && ready && unfinishedOther && (
          <div className="se-resume">
            <span>Unfinished count: <strong>{dateText(unfinishedOther.entry_date)}, {unfinishedOther.shift} shift</strong></span>
            <button type="button" onClick={() => requestLeave(() => goTo(unfinishedOther))}>Continue</button>
          </div>
        )}

        {view === 'count' && ready && progress.length > 0 && (
          <>
            <div className="se-cats" ref={catsRef} role="group" aria-label="Categories">
              {progress.map(c => (
                <button
                  key={c.name} type="button" aria-pressed={!searching && category === c.name}
                  className={`se-cat${c.complete ? ' is-complete' : ''}`}
                  onClick={() => openCategory(c.name)}
                  aria-label={`${c.name}: ${c.complete ? 'completed' : `${c.done} of ${c.total} saved`}${c.edited ? `, ${c.edited} not saved` : ''}`}
                >
                  <span className="se-box" aria-hidden="true">{c.complete && <Check size={12} strokeWidth={4} />}</span>
                  {c.name}
                  {!c.complete && <small>{c.done}/{c.total}</small>}
                  {c.edited > 0 && <i className="se-dot" title={`${c.edited} not saved`} />}
                </button>
              ))}
              <button type="button" className="se-cat" aria-pressed={!searching && category === ALL} onClick={() => openCategory(ALL)}>All Items <small>{scoped.length}</small></button>
            </div>
            <div className="se-search">
              <Search size={16} aria-hidden="true" />
              <input type="text" className="store-form-input" placeholder="Search item name or code…" aria-label="Search" value={search} onChange={e => setSearch(e.target.value)} />
              {emptyRows.length > 1 && (
                <button type="button" className="se-zero" onClick={fillZero} title="Items with no stock and nothing received">Fill 0 for {emptyRows.length} items with no stock</button>
              )}
            </div>
          </>
        )}
      </div>

      {view === 'entries' && <EntriesView branch={selectedBranch} refreshKey={entriesKey} onChanged={() => loadSheet({ keepEdits: true })} />}

      {view === 'count' && (
        <div ref={listRef} className="se-list" onKeyDown={onListKey}>
          {list.length === 0 ? <div className="store-card monthly-empty">{empty}</div> : phone ? (
            <div className="se-cards">
              {list.map(r => <CountRow key={r.item_id} row={r} saving={savingScope === `item:${r.item_id}`} {...rowProps} />)}
            </div>
          ) : (
            <div className="store-card se-tablewrap">
              <table className="monthly-table se-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Item</th>
                    {FIELDS.map(f => <th key={f.key}>{f.label}{f.key !== 'receive' && !isLocked && <i aria-hidden="true"> *</i>}</th>)}
                    <th>Consumption</th>
                    {!isLocked && <th aria-label="Actions"></th>}
                  </tr>
                </thead>
                <tbody>{list.map(r => <CountRow key={r.item_id} row={r} saving={savingScope === `item:${r.item_id}`} {...rowProps} />)}</tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {view === 'count' && ready && !isLocked && scoped.length > 0 && (
        <div className="se-bar">
          <div className="se-bar-info">
            <strong>{doneCount}/{progress.length} {phone ? 'done' : 'categories completed'}</strong>
            <span className={draftStatus === 'error' ? 'is-error' : ''} role="status">{draftText || `${doneItems}/${scoped.length} items`}</span>
          </div>
          {!allDone && <button type="button" className="se-btn-secondary" disabled={busy} onClick={askSubmit}><CheckCircle2 size={16} /> Submit</button>}
          {allDone ? (
            <button type="button" className="se-btn-primary" disabled={busy} onClick={askSubmit}><CheckCircle2 size={17} /> Submit Shift</button>
          ) : listAll ? (
            <button type="button" className="se-btn-primary" disabled={busy} onClick={saveEntered}><Save size={17} /> {savingScope === 'category' ? 'Saving…' : 'Save All Entered'}</button>
          ) : (
            <button type="button" className="se-btn-primary" disabled={busy} onClick={saveAndNext}>
              {savingScope === 'category' ? 'Saving…' : (current?.complete ? 'Next Category' : 'Save & Next Category')} <ArrowRight size={17} />
            </button>
          )}
        </div>
      )}

      {dialog === 'submit' && !pricing && (
        <SubmitShiftDialog
          rows={rows} progress={categoryProgress(rows)} branchName={sheet?.store?.name || selectedBranch} shift={shift} date={dateText(entryDate)}
          busy={busy} onClose={() => setDialog(null)} onSubmit={submit}
        />
      )}
      {pricing && <PriceConfirmDialog items={pricing.items} busy={busy} onCancel={pricing.cancel} onConfirm={pricing.confirm} />}
      {dialog === 'reopen' && <ReopenShiftDialog busy={busy} onClose={() => setDialog(null)} onReopen={reopen} />}
      {dialog === 'addStock' && (
        <AddStockModal
          branch={selectedBranch} items={rows} canBackdate={isAdminOrDev}
          onClose={() => setDialog(null)} onSaved={() => loadSheet({ keepEdits: true })}
        />
      )}
      {/* A request from a count has no vendor attached */}
      <AddNewItemRequestModal isOpen={dialog === 'newItem'} onClose={() => setDialog(null)} defaultBranch={selectedBranch} source="Stock Entry" attachedVendor={null} />
    </div>
  );
}
