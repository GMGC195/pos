import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import axios from '../../api';
import toast from 'react-hot-toast';
import {
  Clock,
  Save,
  CheckCircle2,
  RotateCcw,
  Search,
  Lock,
  Info,
  Calendar,
  Building2,
  RefreshCw,
  Trash2
} from 'lucide-react';
import { BRAND_CURRENCY } from '../../branding';
import { getSaudiTodayDate } from '../../utils/timezone';
import AddNewItemRequestModal from './AddNewItemRequestModal';
import { useStore } from '../../contexts/StoreContext';
import EntryItemsTable from './EntryItemsTable';
import useStockSync from './useStockSync';
import { fmtQty, num, r3, stockMath } from './stockMath';

const isFilled = (v) => v !== '' && v !== null && v !== undefined;

// Consumed = Previous + Received − In-Hand. An empty In-Hand means "not counted": nothing is
// consumed and the item is not saved.
function rowMath(it) {
  const entered = isFilled(it.in_hand_count);
  const available = r3(num(it.previous_stock) + num(it.received_stock));
  return {
    entered,
    ...stockMath({ previous: it.previous_stock, received: it.received_stock, inHand: entered ? it.in_hand_count : available })
  };
}

// The three quantities of a stock entry, all editable
const FIELDS = [
  { key: 'previous_stock', label: 'Previous', math: 'previous' },
  { key: 'received_stock', label: 'Received', math: 'received' },
  { key: 'in_hand_count', label: 'In-Hand', math: 'inHand' }
];

function isTodayOrYesterdaySaudi(dateStr) {
  if (!dateStr) return false;
  const today = getSaudiTodayDate();
  const [y, m, d] = today.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  const yesterday = dt.toISOString().slice(0, 10);
  return dateStr === today || dateStr === yesterday;
}

export default function StockEntry({ 
  selectedBranch, 
  user 
}) {
  const [entryDate, setEntryDate] = useState(() => getSaudiTodayDate());
  const [shift, setShift] = useState('Day'); // 'Day' | 'Night'
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');

  // Sheet Data
  const [storeDetails, setStoreDetails] = useState(null);
  const [existingEntry, setExistingEntry] = useState(null);
  const [items, setItems] = useState([]);
  const [isSubmitted, setIsSubmitted] = useState(false);

  // Modals
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showReopenModal, setShowReopenModal] = useState(false);
  const [showNewItemReqModal, setShowNewItemReqModal] = useState(false);
  const [reopenReason, setReopenReason] = useState('');
  const [reopening, setReopening] = useState(false);
  const [savingScope, setSavingScope] = useState(null);
  const [breakdown, setBreakdown] = useState([]); // newly received items of the saved entry
  const [showAllItems, setShowAllItems] = useState(false);
  const loadIdRef = useRef(0);
  const { registerUnsavedGuard, requestLeave } = useStore();

  const userRole = (user?.role || '').trim().toLowerCase();
  const isAdminOrDev = ['admin', 'developer'].includes(userRole);
  const isOperationalRole = ['store man', 'data entry'].includes(userRole);
  const isReadOnlyRole = ['management', 'management store'].includes(userRole);
  const isDateEditable = isAdminOrDev || (isOperationalRole && isTodayOrYesterdaySaudi(entryDate));
  const canReopenEntry = isAdminOrDev || (isOperationalRole && isTodayOrYesterdaySaudi(entryDate));
  const isSheetLocked = isSubmitted || isReadOnlyRole || !isDateEditable;

  // Load sheet data whenever branch, date or shift changes
  const isValidBranch = selectedBranch && selectedBranch !== 'All' && selectedBranch !== 'undefined';

  // keepEdits: refresh the figures in the background; rows being edited stay as typed
  const fetchSheetData = useCallback(async ({ keepEdits = false } = {}) => {
    const loadId = ++loadIdRef.current;
    if (!isValidBranch) {
      setItems([]);
      setStoreDetails(null);
      setExistingEntry(null);
      setBreakdown([]);
      setLoading(false);
      return;
    }
    if (!keepEdits) setLoading(true);
    try {
      const res = await axios.get('/api/store/entries/sheet-data', {
        params: {
          branch: selectedBranch,
          entry_date: entryDate,
          shift
        }
      });
      if (loadId !== loadIdRef.current) return; // a newer date / shift / refresh was requested
      setStoreDetails(res.data.store);
      setExistingEntry(res.data.entry);
      setIsSubmitted(res.data.is_submitted);
      setBreakdown(res.data.received_breakdown || []);
      const loaded = res.data.items || [];
      if (keepEdits) {
        setItems(prev => {
          const edited = new Map(prev.filter(it => it.is_edited).map(it => [it.item_id, it]));
          return loaded.map(it => (edited.has(it.item_id)
            ? { ...edited.get(it.item_id), current_stock: it.current_stock }
            : it));
        });
      } else {
        setItems(loaded);
      }
    } catch (err) {
      if (loadId !== loadIdRef.current) return;
      console.error('Error fetching sheet data:', err);
      if (!keepEdits) toast.error('Failed to load counting sheet: ' + (err.response?.data?.error || err.message));
    } finally {
      if (loadId === loadIdRef.current) setLoading(false);
    }
  }, [selectedBranch, isValidBranch, entryDate, shift]);

  useStockSync(() => { if (!savingScope) fetchSheetData({ keepEdits: true }); });

  useEffect(() => {
    fetchSheetData();
  }, [fetchSheetData]);

  // Rows edited since the last save (Save Item / Save Category / Save All)
  const dirtyIds = useMemo(() => new Set(items.filter(it => it.is_edited).map(it => it.item_id)), [items]);

  const editRow = (itemId, field, val) => {
    if (isSheetLocked) return;
    if (val !== '' && (Number.isNaN(parseFloat(val)) || parseFloat(val) < 0)) return;
    setItems(prev => prev.map(it => {
      if (it.item_id !== itemId) return it;
      const next = { ...it, [field]: val, is_edited: true };
      if (field === 'previous_stock') next.previous_manual = true;
      if (field === 'received_stock') next.received_typed = true;
      if (field === 'in_hand_count') {
        // Counting again includes whatever was purchased since the last save of this row
        next.recounted = true;
        if (num(it.new_received) > 0) {
          if (!it.received_typed) next.received_stock = r3(num(it.received_stock) + num(it.new_received));
          next.new_received = 0;
        }
      }
      return next;
    }));
  };

  // Available items: in stock, on this sheet, or being entered. The rest (nothing in stock)
  // is shown on request, e.g. to enter stock that was never purchased in the system.
  const listedItems = useMemo(() => (showAllItems ? items : items.filter(it =>
    it.is_saved || it.is_edited || num(it.current_stock) > 0 || num(it.base_available) > 0)), [items, showAllItems]);
  const hiddenCount = items.length - listedItems.length;

  // Extract categories for tabs
  const categoriesList = useMemo(() => {
    const cats = new Set(listedItems.map(it => it.category_name).filter(Boolean));
    return ['All', ...Array.from(cats)];
  }, [listedItems]);

  // Filter items
  const filteredItems = useMemo(() => {
    return listedItems.filter(it => {
      const matchCat = selectedCategory === 'All' || it.category_name === selectedCategory;
      const matchSearch = !search || 
        it.item_name.toLowerCase().includes(search.toLowerCase()) ||
        it.item_code.toLowerCase().includes(search.toLowerCase()) ||
        (it.arabic_name && it.arabic_name.toLowerCase().includes(search.toLowerCase()));
      return matchCat && matchSearch;
    });
  }, [listedItems, selectedCategory, search]);

  // Totals summary
  const summaryTotals = useMemo(() => {
    const totalItemsCount = listedItems.length;
    let countedItems = 0;
    let itemsWithConsumption = 0;
    let totalConsumptionVal = 0;

    items.forEach(it => {
      const m = rowMath(it);
      if (!m.entered) return;
      countedItems++;
      if (m.consumed > 0) itemsWithConsumption++;
      totalConsumptionVal += m.consumed * num(it.unit_cost);
    });

    return {
      totalItemsCount,
      countedItems,
      itemsWithConsumption,
      totalConsumptionVal: Math.round(totalConsumptionVal * 100) / 100
    };
  }, [items, listedItems]);

  const buildPayloadRow = (it) => {
    const m = rowMath(it);
    return {
      item_id: it.item_id,
      item_name: it.item_name,
      unit: it.unit,
      previous_stock: m.previous,
      previous_manual: !!it.previous_manual,
      received_stock: m.received,
      in_hand_count: m.inHand,
      // What the sheet showed when In-Hand was counted: a purchase recorded after that is
      // kept on top of the count instead of being lost
      ledger_seq: it.recounted || !it.is_saved ? it.ledger_seq : undefined,
      unit_cost: num(it.unit_cost),
      notes: it.notes || ''
    };
  };

  // Save rows. Only counted rows that changed are sent, so an item that was not counted never
  // moves the stock. Returns false when nothing was saved.
  const saveRows = async (rows, scope, action = 'DRAFT') => {
    if (isSheetLocked) return false;
    const missing = rows.filter(it => it.is_edited && !isFilled(it.in_hand_count));
    if (missing.length > 0) {
      toast.error(`Enter the In-Hand quantity for: ${missing.slice(0, 3).map(it => it.item_name).join(', ')}${missing.length > 3 ? '…' : ''}`);
      return false;
    }
    const toSave = rows.filter(it => isFilled(it.in_hand_count) && (it.is_edited || !it.stock_applied));
    const submitting = action === 'SUBMIT';
    if (toSave.length === 0 && !submitting) {
      toast('Nothing new to save. Enter an In-Hand quantity first.');
      return true;
    }
    setSavingScope(scope);
    try {
      const payload = {
        branch: selectedBranch, entry_date: entryDate, shift, action,
        partial: !submitting, items: toSave.map(buildPayloadRow)
      };
      let res;
      try {
        res = await axios.post('/api/store/entries/save', payload);
      } catch (err) {
        if (err.response?.data?.code !== 'SURPLUS_CONFIRM') throw err;
        const list = err.response.data.items.map(i => `• ${i.item_name}: +${fmtQty(i.surplus)}`).join('\n');
        const accepted = window.confirm(
          `In-Hand is more than Previous + Received:\n\n${list}\n\nOK = the count is right, record the extra as a stock adjustment.\nCancel = go back and correct it.`
        );
        if (!accepted) return false;
        res = await axios.post('/api/store/entries/save', { ...payload, accept_surplus: true });
      }
      // A row typed into while it was being saved stays unsaved
      const sent = new Set(toSave);
      setItems(prev => prev.map(it => (sent.has(it) ? { ...it, is_saved: true, stock_applied: true, is_edited: false } : it)));
      setBreakdown(res.data.received_breakdown || []);
      toast.success(res.data.message || 'Saved');
      await fetchSheetData({ keepEdits: true });
      return true;
    } catch (err) {
      console.error('Error saving stock entry:', err);
      toast.error(err.response?.data?.error || 'Failed to save');
      return false;
    } finally {
      setSavingScope(null);
    }
  };

  const saveItem = (it) => {
    if (!isFilled(it.in_hand_count)) {
      toast.error(`Enter the In-Hand quantity for ${it.item_name}`);
      return;
    }
    saveRows([it], `item:${it.item_id}`);
  };
  const saveCategory = (cat) => saveRows(
    items.filter(it => (cat === 'All' || it.category_name === cat)),
    `cat:${cat}`
  );

  // Save All (draft) or Submit Shift
  const handleSaveOrSubmit = async (actionType) => {
    setSaving(true);
    try {
      const done = await saveRows(items, actionType === 'SUBMIT' ? 'submit' : 'all', actionType);
      if (done) setShowConfirmModal(false);
    } finally {
      setSaving(false);
    }
  };

  const deleteSaved = async (it) => {
    const what = it ? `the saved count of ${it.item_name}` : `the whole ${shift} stock entry of ${entryDate}`;
    if (!window.confirm(`Delete ${what}?\n\nStock and history are recalculated as if it was never entered.`)) return;
    setSavingScope('delete');
    try {
      const res = await axios.delete(`/api/store/entries/${existingEntry.id}${it ? `/items/${it.item_id}` : ''}`);
      toast.success(res.data.message);
      if (it) setItems(prev => prev.map(x => (x.item_id === it.item_id ? { ...x, is_edited: false } : x)));
      await fetchSheetData({ keepEdits: !!it });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete');
    } finally {
      setSavingScope(null);
    }
  };

  // Unsaved-changes guard: leaving (tab, branch, sidebar, date, shift) asks
  // "Save as Draft" (saves the edited rows) or "Discard Changes" (reloads the sheet).
  const guardStateRef = useRef({});
  guardStateRef.current = { dirtyIds, items, isSheetLocked, saveRows, fetchSheetData };
  useEffect(() => registerUnsavedGuard({
    label: 'Stock Entry',
    hasChanges: () => !guardStateRef.current.isSheetLocked && guardStateRef.current.dirtyIds.size > 0,
    saveDraft: () => {
      const g = guardStateRef.current;
      return g.saveRows(g.items.filter(it => g.dirtyIds.has(it.item_id)), 'leave');
    },
    discard: () => {
      setItems(prev => prev.map(it => ({ ...it, is_edited: false })));
      guardStateRef.current.fetchSheetData();
    }
  }), [registerUnsavedGuard]);

  const dirtyByCategory = useMemo(() => {
    const map = {};
    items.forEach(it => {
      if (dirtyIds.has(it.item_id)) {
        const c = it.category_name || 'General';
        map[c] = (map[c] || 0) + 1;
        map.All = (map.All || 0) + 1;
      }
    });
    return map;
  }, [items, dirtyIds]);

  const savedByCategory = useMemo(() => {
    const map = {};
    listedItems.forEach(it => {
      const c = it.category_name || 'General';
      for (const key of [c, 'All']) {
        if (!map[key]) map[key] = { total: 0, saved: 0 };
        map[key].total += 1;
        if (it.is_saved && !dirtyIds.has(it.item_id)) map[key].saved += 1;
      }
    });
    return map;
  }, [listedItems, dirtyIds]);

  // Reopen shift
  const handleReopen = async () => {
    if (!existingEntry?.id) return;
    if (!reopenReason.trim()) {
      return toast.error('A mandatory reason is required to reopen this shift');
    }

    setReopening(true);
    try {
      const res = await axios.post(`/api/store/entries/${existingEntry.id}/reopen`, {
        reason: reopenReason
      });
      toast.success(res.data.message);
      setShowReopenModal(false);
      setReopenReason('');
      await fetchSheetData();
    } catch (err) {
      console.error('Error reopening entry:', err);
      toast.error(err.response?.data?.error || 'Failed to reopen entry');
    } finally {
      setReopening(false);
    }
  };

  if (!isValidBranch) {
    return (
      <div className="store-card" style={{ padding: '48px 24px', textAlign: 'center', margin: '20px auto', maxWidth: 600 }}>
        <div className="store-header-icon" style={{ width: 56, height: 56, margin: '0 auto 16px', borderRadius: 14 }}>
          <Building2 size={28} />
        </div>
        <h3 style={{ fontSize: 18, fontWeight: 800, margin: '0 0 8px', color: 'var(--text-primary, #111827)' }}>
          Select a Branch
        </h3>
        <p style={{ color: 'var(--text-secondary, #6b7280)', fontSize: 13, margin: '0 0 20px', lineHeight: 1.5 }}>
          Shift inventory counting and handovers are recorded per branch. Please select <strong>B1 (Branch 1)</strong>, <strong>B2 (Branch 2)</strong>, or <strong>B3 (Branch 3)</strong> from the top bar.
        </p>
      </div>
    );
  }

  const emptyText = hiddenCount > 0 && !search
    ? 'No items with available stock.'
    : 'No available items match. Items with no stock can be shown with the link above.';

  const quantityInput = (it, fd, m) => (isSheetLocked ? (
    <strong>{fd.key === 'in_hand_count' && !m.entered ? '—' : fmtQty(m[fd.math])}</strong>
  ) : (
    <input
      type="number" inputMode="decimal" step="any" min="0"
      className={`se-qty${fd.key === 'in_hand_count' ? ' is-inhand' : ''}`}
      value={it[fd.key] ?? ''}
      placeholder={fd.key === 'in_hand_count' ? `of ${fmtQty(m.totalAvailable)}` : '0'}
      onChange={e => editRow(it.item_id, fd.key, e.target.value)}
      aria-label={`${fd.label} ${it.item_name}`}
    />
  ));

  const newReceivedNote = (it) => (num(it.new_received) > 0 ? (
    <div className="se-new-received">+{fmtQty(it.new_received)} {it.unit} purchased since this was saved. Count In-Hand again to include it.</div>
  ) : null);

  const rowActions = (it) => (!isSheetLocked && (
    <span className="se-row-actions">
      <button type="button" className={`se-save${it.is_edited ? ' is-dirty' : ''}`} disabled={!!savingScope || saving} onClick={() => saveItem(it)}>
        {savingScope === `item:${it.item_id}` ? 'Saving…' : (it.is_saved && !it.is_edited ? '✓ Saved' : 'Save')}
      </button>
      {it.is_saved && existingEntry && (
        <button type="button" className="se-delete" disabled={!!savingScope || saving} onClick={() => deleteSaved(it)} title="Delete this count" aria-label={`Delete count of ${it.item_name}`}>
          <Trash2 size={14} />
        </button>
      )}
    </span>
  ));

  return (
    <div className="se-page" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Shift Controls Header */}
      <div className="card se-controls" style={{ 
        padding: '16px 20px', 
        borderRadius: 12, 
        background: 'var(--white)', 
        border: '1px solid var(--surface-2)',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 16
      }}>
        <div className="se-controls-left" style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          {/* Shift Picker Tabs */}
          <div className="se-shift" style={{ display: 'flex', background: 'var(--surface)', padding: 4, borderRadius: 8, border: '1px solid var(--surface-2)' }}>
            <button
              onClick={() => shift !== 'Day' && requestLeave(() => setShift('Day'))}
              style={{
                padding: '8px 16px',
                borderRadius: 6,
                border: 'none',
                background: shift === 'Day' ? 'var(--primary)' : 'transparent',
                color: shift === 'Day' ? '#000000' : 'var(--text-secondary)',
                fontWeight: 700,
                fontSize: 13,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 6
              }}
            >
              ☀️ Day Shift
            </button>
            <button
              onClick={() => shift !== 'Night' && requestLeave(() => setShift('Night'))}
              style={{
                padding: '8px 16px',
                borderRadius: 6,
                border: 'none',
                background: shift === 'Night' ? 'var(--primary)' : 'transparent',
                color: shift === 'Night' ? '#000000' : 'var(--text-secondary)',
                fontWeight: 700,
                fontSize: 13,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 6
              }}
            >
              🌙 Night Shift
            </button>
          </div>

          {/* Date Picker */}
          <div className="se-date" style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'var(--surface)', padding: '6px 12px', borderRadius: 8, border: '1px solid var(--surface-2)' }}>
            <Calendar size={16} color="var(--text-secondary)" />
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>Entry Date:</span>
            <input 
              type="date"
              value={entryDate}
              max={getSaudiTodayDate()}
              onChange={e => { const v = e.target.value; requestLeave(() => setEntryDate(v)); }}
              style={{
                border: 'none',
                background: 'transparent',
                fontWeight: 700,
                fontSize: 13,
                color: 'var(--text-primary)',
                outline: 'none',
                cursor: 'pointer'
              }}
            />
          </div>

          {/* Status Badge */}
          {isSubmitted ? (
            <span style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              background: '#ecfdf5',
              color: '#065f46',
              padding: '6px 12px',
              borderRadius: 20,
              fontSize: 12,
              fontWeight: 800,
              border: '1px solid #a7f3d0'
            }}>
              <CheckCircle2 size={14} /> Finalized & Submitted
            </span>
          ) : (
            <span style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              background: '#fef3c7',
              color: '#92400e',
              padding: '6px 12px',
              borderRadius: 20,
              fontSize: 12,
              fontWeight: 800,
              border: '1px solid #fde68a'
            }}>
              <Clock size={14} /> {existingEntry ? 'Draft in Progress' : 'New Counting Sheet'}
            </span>
          )}
        </div>

        {/* Action Buttons */}
        <div className="se-actions" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          {!isReadOnlyRole && (
            <button
              type="button"
              onClick={() => setShowNewItemReqModal(true)}
              style={{
                background: 'rgba(16, 185, 129, 0.12)',
                color: '#065f46',
                border: '1px solid rgba(16, 185, 129, 0.4)',
                padding: '9px 14px',
                borderRadius: 8,
                fontWeight: 700,
                fontSize: 13,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 6
              }}
            >
              + Add New Item
            </button>
          )}
          {isSubmitted ? (
            canReopenEntry && (
              <button 
                className="btn"
                onClick={() => setShowReopenModal(true)}
                style={{
                  background: '#fef2f2',
                  color: '#dc2626',
                  border: '1px solid #fecaca',
                  padding: '9px 16px',
                  borderRadius: 8,
                  fontWeight: 700,
                  fontSize: 13,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}
              >
                <RotateCcw size={15} /> Reopen for Correction
              </button>
            )
          ) : !isSheetLocked ? (
            <>
              <button
                className="btn se-hide-mobile"
                disabled={saving || loading}
                title="Save every item on this sheet as a draft"
                onClick={() => handleSaveOrSubmit('DRAFT')}
                style={{
                  background: 'var(--surface)',
                  color: 'var(--text-primary)',
                  border: '1.5px solid var(--surface-2)',
                  padding: '9px 16px',
                  borderRadius: 8,
                  fontWeight: 700,
                  fontSize: 13,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}
              >
                <Save size={15} /> {savingScope === 'all' ? 'Saving…' : 'Save All'}
              </button>
              <button
                className="btn se-hide-mobile"
                disabled={saving || loading || items.length === 0}
                onClick={() => setShowConfirmModal(true)}
                style={{
                  background: 'var(--primary)',
                  color: '#000000',
                  border: 'none',
                  padding: '9px 18px',
                  borderRadius: 8,
                  fontWeight: 800,
                  fontSize: 13,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  boxShadow: '0 2px 8px var(--primary-glow)'
                }}
              >
                <CheckCircle2 size={16} /> Submit Shift
              </button>
            </>
          ) : (
            <span style={{ fontSize: 12, fontWeight: 700, color: '#6b7280', display: 'flex', alignItems: 'center', gap: 5 }}>
              <Lock size={14} /> Read-Only (Older than yesterday)
            </span>
          )}

          {existingEntry && (isAdminOrDev || !isSheetLocked) && (
            <button
              type="button"
              className="btn btn-outline"
              disabled={!!savingScope}
              onClick={() => deleteSaved(null)}
              title="Delete this stock entry"
              style={{ padding: '8px', color: '#dc2626' }}
            >
              <Trash2 size={15} />
            </button>
          )}
          <button
            className="btn btn-outline"
            onClick={() => requestLeave(() => fetchSheetData())}
            title="Reload Sheet"
            style={{ padding: '8px' }}
          >
            <RefreshCw size={15} className={loading ? 'spin' : ''} />
          </button>
        </div>
      </div>

      {/* Formula Explainer Bar */}
      <div className="se-formula" style={{
        background: 'rgba(16, 60, 67, 0.05)',
        border: '1px solid rgba(16, 60, 67, 0.15)',
        borderRadius: 8,
        padding: '10px 16px',
        fontSize: 13,
        color: 'var(--secondary)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 10
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Info size={16} color="var(--secondary)" />
          <span>
            <strong>Consumed</strong> = Previous + Received − In-Hand &nbsp;|&nbsp; <strong>Remaining</strong> = In-Hand = Available everywhere
          </span>
        </div>
        <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-primary)' }}>
          Est. Shift Consumption: <span style={{ color: '#dc2626', fontWeight: 800 }}>{BRAND_CURRENCY}{summaryTotals.totalConsumptionVal.toFixed(2)}</span> ({summaryTotals.itemsWithConsumption} items consumed)
        </div>
      </div>

      {breakdown.length > 0 && (
        <details open className="store-card se-breakdown">
          <summary>Newly received items <span className="store-badge-count">{breakdown.length}</span></summary>
          <EntryItemsTable rows={breakdown} />
        </details>
      )}

      {/* Search and Category Filter */}
      <div className="se-filter-row" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <div className="se-search" style={{ position: 'relative', flex: 1, minWidth: 240 }}>
          <Search size={16} style={{ position: 'absolute', left: 12, top: 12, color: 'var(--text-muted)' }} />
          <input
            type="text"
            placeholder="Search item name or code…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{
              width: '100%',
              padding: '10px 12px 10px 36px',
              borderRadius: 8,
              border: '1.5px solid var(--surface-2)',
              background: 'var(--white)',
              outline: 'none',
              fontSize: 13
            }}
          />
        </div>

        {/* Category Pills (switching keeps edits; each category shows its save status) */}
        <div className="se-pills" style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 4, alignItems: 'center' }}>
          {categoriesList.map(cat => {
            const dirty = dirtyByCategory[cat] || 0;
            const st = savedByCategory[cat];
            const allSaved = st && st.total > 0 && st.saved === st.total;
            return (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                title={dirty ? `${dirty} unsaved change(s)` : (allSaved ? 'All items saved' : '')}
                style={{
                  padding: '6px 12px',
                  borderRadius: 20,
                  border: selectedCategory === cat ? '1px solid var(--secondary)' : '1px solid var(--surface-2)',
                  background: selectedCategory === cat ? 'var(--secondary)' : 'var(--white)',
                  color: selectedCategory === cat ? '#ffffff' : 'var(--text-secondary)',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6
                }}
              >
                {cat}
                {dirty > 0 ? (
                  <span style={{ background: '#f59e0b', color: '#fff', borderRadius: 10, padding: '0 6px', fontSize: 10 }}>{dirty}</span>
                ) : allSaved ? (
                  <CheckCircle2 size={12} color={selectedCategory === cat ? '#ffffff' : '#10b981'} />
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      {!isSheetLocked && items.length > 0 && (
        <div className="se-savebar" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10, fontSize: 12, color: 'var(--text-secondary)' }}>
          <span>
            Counted: <strong>{summaryTotals.countedItems}</strong> of {summaryTotals.totalItemsCount}. Items left empty keep their stock.
            {(hiddenCount > 0 || showAllItems) && (
              <button type="button" className="se-link" onClick={() => setShowAllItems(v => !v)}>
                {showAllItems ? 'Show available items only' : `Show ${hiddenCount} item(s) with no stock`}
              </button>
            )}
            {dirtyIds.size > 0 && <strong style={{ color: '#b45309' }}> {dirtyIds.size} unsaved change(s).</strong>}
          </span>
          <button
            type="button"
            className="btn"
            disabled={!!savingScope || saving || loading || filteredItems.length === 0}
            onClick={() => saveCategory(selectedCategory)}
            style={{ background: 'var(--white)', border: '1.5px solid var(--secondary)', color: 'var(--secondary)', padding: '7px 14px', borderRadius: 8, fontWeight: 700, fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <Save size={14} />
            {savingScope === `cat:${selectedCategory}` ? 'Saving…' : (selectedCategory === 'All' ? 'Save All Categories' : `Save Category: ${selectedCategory}`)}
          </button>
        </div>
      )}

      {/* Phones: one compact card per item */}
      <div className="se-cards">
        {loading ? (
          <div className="se-card se-card-empty"><RefreshCw size={20} className="spin" /> Loading counting sheet…</div>
        ) : filteredItems.length === 0 ? (
          <div className="se-card se-card-empty">{emptyText}</div>
        ) : filteredItems.map(it => {
          const m = rowMath(it);
          return (
            <div key={it.item_id} className={`se-card${it.is_edited ? ' is-dirty' : ''}`}>
              <div className="se-card-head">
                <div style={{ minWidth: 0 }}>
                  <div className="se-card-name">{it.item_name}</div>
                  <div className="se-card-sub">{it.item_code} • Available now: <strong>{fmtQty(it.current_stock)} {it.unit}</strong></div>
                </div>
                {it.is_edited
                  ? <span className="se-chip se-chip-warn">Unsaved</span>
                  : it.is_saved ? <span className="se-chip se-chip-ok">✓ Saved</span> : null}
              </div>
              <div className="se-inputs">
                {FIELDS.map(fd => (
                  <label key={fd.key}>
                    <span>{fd.label}</span>
                    {quantityInput(it, fd, m)}
                  </label>
                ))}
              </div>
              {newReceivedNote(it)}
              <div className="se-card-result">
                <span className={m.consumed > 0 ? 'is-consumed' : ''}>Consumed: <strong>{m.entered ? fmtQty(m.consumed) : '—'}</strong></span>
                <span className="is-remaining">Remaining: <strong>{m.entered ? fmtQty(m.remaining) : '—'}</strong></span>
                {m.surplus > 0 && <span className="is-surplus">+{fmtQty(m.surplus)} above available</span>}
                {rowActions(it)}
              </div>
            </div>
          );
        })}
      </div>

      {/* Mobile: Save All / Submit always within reach */}
      {!isSubmitted && !isSheetLocked && items.length > 0 && (
        <div className="se-mobile-actions">
          <span>{dirtyIds.size > 0 ? `${dirtyIds.size} unsaved` : 'All saved'}</span>
          <button type="button" className="se-btn-secondary" disabled={saving || loading} onClick={() => handleSaveOrSubmit('DRAFT')}>
            <Save size={15} /> {savingScope === 'all' ? 'Saving…' : 'Save All'}
          </button>
          <button type="button" className="se-btn-primary" disabled={saving || loading} onClick={() => setShowConfirmModal(true)}>
            <CheckCircle2 size={15} /> Submit
          </button>
        </div>
      )}

      {/* Stock Counting Table */}
      <div className="card table-container se-table-desktop" style={{ borderRadius: 12, border: '1px solid var(--surface-2)', background: 'var(--white)', overflowX: 'auto' }}>
        <table className="monthly-table se-table">
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Item</th>
              {FIELDS.map(fd => <th key={fd.key}>{fd.label}</th>)}
              <th>Consumed</th>
              <th>Remaining</th>
              {!isSheetLocked && <th aria-label="Actions"></th>}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="monthly-empty">Loading counting sheet…</td></tr>
            ) : filteredItems.length === 0 ? (
              <tr><td colSpan={7} className="monthly-empty">{emptyText}</td></tr>
            ) : filteredItems.map(it => {
              const m = rowMath(it);
              return (
                <tr key={it.item_id} className={it.is_edited ? 'is-dirty' : ''}>
                  <td style={{ textAlign: 'left' }}>
                    <div style={{ fontWeight: 700 }}>{it.item_name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {it.item_code} • Available now: <strong>{fmtQty(it.current_stock)} {it.unit}</strong>
                    </div>
                    {newReceivedNote(it)}
                  </td>
                  {FIELDS.map(fd => <td key={fd.key}>{quantityInput(it, fd, m)}</td>)}
                  <td className={m.consumed > 0 ? 'is-out' : ''}>
                    <strong>{m.entered ? fmtQty(m.consumed) : '—'}</strong>
                    {m.surplus > 0 && <div style={{ fontSize: 11, color: '#b45309' }}>+{fmtQty(m.surplus)} above available</div>}
                  </td>
                  <td className={m.entered ? 'is-in' : ''}><strong>{m.entered ? fmtQty(m.remaining) : '—'}</strong></td>
                  {!isSheetLocked && <td>{rowActions(it)}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Confirmation Modal before Submit */}
      {showConfirmModal && (
        <div style={{
          position: 'fixed', inset: 0,
          background: 'rgba(0,0,0,0.6)',
          backdropFilter: 'blur(4px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 10000, padding: 20
        }}>
          <div className="card" style={{ maxWidth: 460, width: '100%', padding: 24, borderRadius: 14, background: 'var(--white)' }}>
            <h3 style={{ fontSize: 18, fontWeight: 800, margin: '0 0 10px 0', color: 'var(--text-primary)' }}>
              Confirm Shift Submission
            </h3>
            <p style={{ fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.5, marginBottom: 16 }}>
              You are about to submit the <strong>{shift} Shift</strong> stock counting sheet for <strong>{storeDetails?.name}</strong> on <strong>{entryDate}</strong>.
            </p>

            <div style={{ background: 'var(--surface)', padding: 14, borderRadius: 8, marginBottom: 18, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Total Items Counted:</span>
                <strong>{summaryTotals.countedItems} of {summaryTotals.totalItemsCount}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Items Consumed:</span>
                <strong style={{ color: '#dc2626' }}>{summaryTotals.itemsWithConsumption} items</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Est. Consumption Cost:</span>
                <strong style={{ color: '#dc2626' }}>{BRAND_CURRENCY}{summaryTotals.totalConsumptionVal.toFixed(2)}</strong>
              </div>
            </div>

            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 20 }}>
              ⚠️ Items without an In-Hand quantity keep their current stock. Once submitted, editing is locked until the shift is reopened.
            </p>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                className="btn btn-secondary"
                disabled={saving}
                onClick={() => setShowConfirmModal(false)}
              >
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={saving}
                onClick={() => handleSaveOrSubmit('SUBMIT')}
                style={{ fontWeight: 800 }}
              >
                {saving ? 'Finalizing...' : 'Yes, Submit Shift'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reopen Shift Modal (Manager / Admin) */}
      {showReopenModal && (
        <div style={{
          position: 'fixed', inset: 0,
          background: 'rgba(0,0,0,0.6)',
          backdropFilter: 'blur(4px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 10000, padding: 20
        }}>
          <div className="card" style={{ maxWidth: 440, width: '100%', padding: 24, borderRadius: 14, background: 'var(--white)' }}>
            <h3 style={{ fontSize: 18, fontWeight: 800, margin: '0 0 8px 0', color: '#b91c1c' }}>
              Reopen Finalized Shift
            </h3>
            <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 14 }}>
              Reopening will unlock this shift counting sheet for corrections. A mandatory reason is required for the audit trail.
            </p>

            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
                Reason for Reopening <span style={{ color: '#ef4444' }}>*</span>
              </label>
              <textarea
                rows={3}
                placeholder="e.g. In-hand quantity for Chicken was miscounted by staff..."
                value={reopenReason}
                onChange={e => setReopenReason(e.target.value)}
                style={{
                  width: '100%',
                  padding: 10,
                  borderRadius: 8,
                  border: '1.5px solid var(--surface-2)',
                  outline: 'none',
                  fontSize: 13,
                  boxSizing: 'border-box'
                }}
              />
            </div>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                className="btn btn-secondary"
                disabled={reopening}
                onClick={() => setShowReopenModal(false)}
              >
                Cancel
              </button>
              <button
                className="btn"
                disabled={reopening || !reopenReason.trim()}
                onClick={handleReopen}
                style={{
                  background: '#dc2626',
                  color: '#ffffff',
                  fontWeight: 700,
                  borderRadius: 8,
                  border: 'none',
                  padding: '10px 16px'
                }}
              >
                {reopening ? 'Reopening...' : 'Confirm Reopen'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Add New Item Requisition Modal (Stock Entry — no vendor auto-assigned) */}
      <AddNewItemRequestModal
        isOpen={showNewItemReqModal}
        onClose={() => setShowNewItemReqModal(false)}
        defaultBranch={selectedBranch}
        source="Stock Entry"
        attachedVendor={null}
      />
    </div>
  );
}
