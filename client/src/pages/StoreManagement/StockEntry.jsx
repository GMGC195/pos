import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import axios from '../../api';
import toast from 'react-hot-toast';
import { 
  Clock, 
  Save, 
  CheckCircle2, 
  RotateCcw, 
  Search, 
  Filter, 
  AlertCircle, 
  Lock, 
  Info, 
  Calendar,
  Building2,
  Package,
  Layers,
  ChevronRight,
  TrendingDown,
  RefreshCw
} from 'lucide-react';
import { BRAND_CURRENCY } from '../../branding';
import { getSaudiTodayDate } from '../../utils/timezone';
import AddNewItemRequestModal from './AddNewItemRequestModal';
import { useStore } from '../../contexts/StoreContext';

// Overhead / In-Hand: the counted quantity is entered; Consumed = Total Available − In-Hand.
function rowMath(it) {
  const prev = parseFloat(it.previous_stock) || 0;
  const recv = parseFloat(it.received_stock) || 0;
  const totalAvailable = Math.round((prev + recv) * 1000) / 1000;
  const entered = it.in_hand_count !== '' && it.in_hand_count !== null && it.in_hand_count !== undefined;
  const inHand = entered ? Math.max(0, parseFloat(it.in_hand_count) || 0) : totalAvailable;
  const consumed = Math.max(0, Math.round((totalAvailable - inHand) * 1000) / 1000);
  const surplus = Math.max(0, Math.round((inHand - totalAvailable) * 1000) / 1000);
  return { prev, recv, totalAvailable, entered, inHand, consumed, surplus };
}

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
  onEntrySubmitted,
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
  // Rows edited since the last save (Save Item / Save Category / Save All)
  const [dirtyIds, setDirtyIds] = useState(() => new Set());
  const [savingScope, setSavingScope] = useState(null);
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

  const fetchSheetData = useCallback(async () => {
    if (!isValidBranch) {
      setItems([]);
      setStoreDetails(null);
      setExistingEntry(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await axios.get('/api/store/entries/sheet-data', {
        params: {
          branch: selectedBranch,
          entry_date: entryDate,
          shift
        }
      });
      setStoreDetails(res.data.store);
      setExistingEntry(res.data.entry);
      setIsSubmitted(res.data.is_submitted);
      setItems(res.data.items || []);
      setDirtyIds(new Set());
    } catch (err) {
      console.error('Error fetching sheet data:', err);
      toast.error('Failed to load counting sheet: ' + (err.response?.data?.error || err.message));
    } finally {
      setLoading(false);
    }
  }, [selectedBranch, isValidBranch, entryDate, shift]);

  useEffect(() => {
    fetchSheetData();
  }, [fetchSheetData]);

  const markDirty = (itemId) => setDirtyIds(prev => {
    if (prev.has(itemId)) return prev;
    const next = new Set(prev);
    next.add(itemId);
    return next;
  });

  const applyRow = (it, patch) => {
    const next = { ...it, ...patch };
    const m = rowMath(next);
    return {
      ...next,
      in_hand_stock: m.inHand,
      calculated_consumption: m.consumed,
      handover_stock: m.consumed,
      excess_consumption: 0
    };
  };

  // Overhead / In-Hand input: the quantity actually counted in hand
  const handleInHandChange = (itemId, val) => {
    if (isSheetLocked) return;
    if (val !== '' && (Number.isNaN(parseFloat(val)) || parseFloat(val) < 0)) return;
    setItems(prevItems => prevItems.map(it => (it.item_id === itemId ? applyRow(it, { in_hand_count: val }) : it)));
    markDirty(itemId);
  };

  // Update Received Stock manually if goods arrived mid-shift
  const handleReceivedChange = (itemId, val) => {
    if (isSheetLocked) return;
    if (val !== '' && (Number.isNaN(parseFloat(val)) || parseFloat(val) < 0)) return;
    setItems(prevItems => prevItems.map(it => (it.item_id === itemId ? applyRow(it, { received_stock: val }) : it)));
    markDirty(itemId);
  };

  // Extract categories for tabs
  const categoriesList = useMemo(() => {
    const cats = new Set(items.map(it => it.category_name).filter(Boolean));
    return ['All', ...Array.from(cats)];
  }, [items]);

  // Filter items
  const filteredItems = useMemo(() => {
    return items.filter(it => {
      const matchCat = selectedCategory === 'All' || it.category_name === selectedCategory;
      const matchSearch = !search || 
        it.item_name.toLowerCase().includes(search.toLowerCase()) ||
        it.item_code.toLowerCase().includes(search.toLowerCase()) ||
        (it.arabic_name && it.arabic_name.toLowerCase().includes(search.toLowerCase()));
      return matchCat && matchSearch;
    });
  }, [items, selectedCategory, search]);

  // Totals summary
  const summaryTotals = useMemo(() => {
    let totalItemsCount = items.length;
    let itemsWithConsumption = 0;
    let totalConsumptionVal = 0;

    items.forEach(it => {
      const c = rowMath(it).consumed;
      if (c > 0) itemsWithConsumption++;
      totalConsumptionVal += c * (parseFloat(it.unit_cost) || 0);
    });

    return {
      totalItemsCount,
      itemsWithConsumption,
      totalConsumptionVal: Math.round(totalConsumptionVal * 100) / 100
    };
  }, [items]);

  const buildPayloadRow = (it) => {
    const m = rowMath(it);
    return {
      item_id: it.item_id,
      unit: it.unit,
      previous_stock: m.prev,
      received_stock: m.recv,
      // Empty In-Hand = nothing counted yet = no consumption
      in_hand_count: m.entered ? m.inHand : m.totalAvailable,
      in_hand_stock: m.inHand,
      calculated_consumption: m.consumed,
      handover_stock: m.consumed,
      excess_consumption: 0,
      unit_cost: parseFloat(it.unit_cost) || 0,
      base_available: it.base_available,
      notes: it.notes || ''
    };
  };

  // Save only some rows (Save Item / Save Category / Save as Draft from the leave prompt).
  // Other edited rows stay edited; nothing else on the sheet is touched.
  const savePartial = async (rows, scope) => {
    if (isSheetLocked) return false;
    if (rows.length === 0) {
      toast('Nothing to save here.');
      return true;
    }
    setSavingScope(scope);
    try {
      const res = await axios.post('/api/store/entries/save', {
        branch: selectedBranch,
        entry_date: entryDate,
        shift,
        action: 'DRAFT',
        partial: true,
        items: rows.map(buildPayloadRow)
      });
      const savedIds = new Set(res.data.saved_item_ids || rows.map(r => r.item_id));
      setItems(prev => prev.map(it => (savedIds.has(it.item_id) ? { ...it, is_saved: true } : it)));
      setDirtyIds(prev => {
        const next = new Set(prev);
        savedIds.forEach(id => next.delete(id));
        return next;
      });
      if (res.data.entry_id && !existingEntry) {
        setExistingEntry({ id: res.data.entry_id, status: 'Draft' });
      }
      toast.success(res.data.message || 'Saved');
      return true;
    } catch (err) {
      console.error('Error saving rows:', err);
      toast.error(err.response?.data?.error || 'Failed to save');
      return false;
    } finally {
      setSavingScope(null);
    }
  };

  const saveItem = (it) => savePartial([it], `item:${it.item_id}`);
  const saveCategory = (cat) => savePartial(
    items.filter(it => (cat === 'All' || it.category_name === cat)),
    `cat:${cat}`
  );

  // Save All (full draft) or Submit Shift
  const handleSaveOrSubmit = async (actionType) => {
    setSaving(true);
    setSavingScope(actionType === 'SUBMIT' ? 'submit' : 'all');
    try {
      const payload = {
        branch: selectedBranch,
        entry_date: entryDate,
        shift,
        action: actionType, // 'DRAFT' | 'SUBMIT'
        items: items.map(buildPayloadRow)
      };

      const res = await axios.post('/api/store/entries/save', payload);
      toast.success(res.data.message);
      setShowConfirmModal(false);
      await fetchSheetData();
      if (onEntrySubmitted) onEntrySubmitted();
    } catch (err) {
      console.error('Error saving entry:', err);
      toast.error(err.response?.data?.error || 'Failed to save entry');
    } finally {
      setSaving(false);
      setSavingScope(null);
    }
  };

  // Unsaved-changes guard: leaving (tab, branch, sidebar, date, shift) asks
  // "Save as Draft" (saves the edited rows) or "Discard Changes" (reloads the sheet).
  const guardStateRef = useRef({});
  guardStateRef.current = { dirtyIds, items, isSheetLocked, savePartial, fetchSheetData };
  useEffect(() => registerUnsavedGuard({
    label: 'Stock Entry',
    hasChanges: () => !guardStateRef.current.isSheetLocked && guardStateRef.current.dirtyIds.size > 0,
    saveDraft: () => {
      const g = guardStateRef.current;
      return g.savePartial(g.items.filter(it => g.dirtyIds.has(it.item_id)), 'leave');
    },
    discard: () => {
      setDirtyIds(new Set());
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
    items.forEach(it => {
      const c = it.category_name || 'General';
      for (const key of [c, 'All']) {
        if (!map[key]) map[key] = { total: 0, saved: 0 };
        map[key].total += 1;
        if (it.is_saved && !dirtyIds.has(it.item_id)) map[key].saved += 1;
      }
    });
    return map;
  }, [items, dirtyIds]);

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
      if (onEntrySubmitted) onEntrySubmitted();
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

          <button 
            className="btn btn-outline"
            onClick={fetchSheetData}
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
            <strong>Stock Formula:</strong> Consumed = Previous Available + Received − In-Hand &nbsp;|&nbsp; After saving, Available stock = In-Hand
          </span>
        </div>
        <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-primary)' }}>
          Est. Shift Consumption: <span style={{ color: '#dc2626', fontWeight: 800 }}>{BRAND_CURRENCY}{summaryTotals.totalConsumptionVal.toFixed(2)}</span> ({summaryTotals.itemsWithConsumption} items consumed)
        </div>
      </div>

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
            Enter the quantity <strong>counted in hand</strong>. Consumed = Total Available − In-Hand.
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

      {/* Mobile: one compact card per item, In-Hand first */}
      <div className="se-cards">
        {loading ? (
          <div className="se-card se-card-empty"><RefreshCw size={20} className="spin" /> Loading counting sheet…</div>
        ) : filteredItems.length === 0 ? (
          <div className="se-card se-card-empty">No store items found matching search or filter.</div>
        ) : filteredItems.map(it => {
          const m = rowMath(it);
          const isDirty = dirtyIds.has(it.item_id);
          return (
            <div key={it.item_id} className={`se-card${isDirty ? ' is-dirty' : ''}`}>
              <div className="se-card-head">
                <div style={{ minWidth: 0 }}>
                  <div className="se-card-name">{it.item_name}</div>
                  <div className="se-card-sub">{it.item_code} • {it.category_name || 'General'} • {it.unit}</div>
                </div>
                {isDirty
                  ? <span className="se-chip se-chip-warn">Unsaved</span>
                  : it.is_saved ? <span className="se-chip se-chip-ok">✓ Saved</span> : null}
              </div>

              <div className="se-card-stats">
                <div><span>Prev. Available</span><strong>{m.prev}</strong></div>
                <div>
                  <span>Received</span>
                  {isSheetLocked ? <strong>+{m.recv}</strong> : (
                    <input
                      type="number" inputMode="decimal" step="any" min="0"
                      value={it.received_stock}
                      onChange={e => handleReceivedChange(it.item_id, e.target.value)}
                      aria-label={`Received ${it.item_name}`}
                    />
                  )}
                </div>
                <div><span>Total</span><strong>{m.totalAvailable}</strong></div>
              </div>

              <div className="se-card-entry">
                <label>
                  <span>In-Hand ({it.unit})</span>
                  {isSheetLocked ? (
                    <strong className="se-inhand-locked">{m.inHand}</strong>
                  ) : (
                    <input
                      type="number" inputMode="decimal" step="any" min="0"
                      className="se-inhand-input"
                      value={it.in_hand_count ?? ''}
                      placeholder={`of ${m.totalAvailable}`}
                      onChange={e => handleInHandChange(it.item_id, e.target.value)}
                    />
                  )}
                </label>
                {!isSheetLocked && (
                  <button
                    type="button"
                    className={`se-card-save${isDirty ? ' is-dirty' : ''}`}
                    disabled={!!savingScope || saving}
                    onClick={() => saveItem(it)}
                  >
                    {savingScope === `item:${it.item_id}` ? 'Saving…' : 'Save'}
                  </button>
                )}
              </div>

              <div className="se-card-result">
                <span className={m.consumed > 0 ? 'is-consumed' : ''}>Consumed: <strong>{m.consumed}</strong></span>
                <span className="is-remaining">Remaining: <strong>{m.inHand}</strong>{!m.entered && !isSheetLocked ? ' (not counted)' : ''}</span>
                {m.surplus > 0 && <span className="is-surplus">+{m.surplus} above available</span>}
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
      <div className="card table-container se-table-desktop" style={{ borderRadius: 12, border: '1px solid var(--surface-2)', background: 'var(--white)', overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
          <thead>
            <tr style={{ background: 'var(--surface)', borderBottom: '1.5px solid var(--surface-2)', color: 'var(--text-secondary)' }}>
              <th style={{ padding: '12px 16px', fontWeight: 800 }}>Item Name</th>
              <th style={{ padding: '12px 12px', fontWeight: 800, textAlign: 'right' }}>Previous Available</th>
              <th style={{ padding: '12px 12px', fontWeight: 800, textAlign: 'right' }}>Received</th>
              <th style={{ padding: '12px 12px', fontWeight: 800, textAlign: 'right', minWidth: 130 }}>
                Overhead / In-Hand <span style={{ color: '#ef4444' }}>*</span>
              </th>
              <th style={{ padding: '12px 16px', fontWeight: 800, textAlign: 'right', minWidth: 170 }}>In-Hand / Consumed</th>
              {!isSheetLocked && <th style={{ padding: '12px 12px', fontWeight: 800, textAlign: 'center', width: 90 }}>Save</th>}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={isSheetLocked ? 5 : 6} style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>
                  <RefreshCw size={24} className="spin" style={{ margin: '0 auto 8px' }} />
                  <div>Loading counting sheet...</div>
                </td>
              </tr>
            ) : filteredItems.length === 0 ? (
              <tr>
                <td colSpan={isSheetLocked ? 5 : 6} style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>
                  No store items found matching search or filter.
                </td>
              </tr>
            ) : (
              filteredItems.map((it, idx) => {
                const { prev, recv, totalAvailable, entered, inHand, consumed, surplus } = rowMath(it);
                const isDirty = dirtyIds.has(it.item_id);

                return (
                  <tr key={it.item_id} style={{ 
                    borderBottom: '1px solid var(--surface-2)',
                    background: isDirty ? '#fffbeb' : (idx % 2 === 0 ? 'var(--white)' : 'rgba(248, 248, 246, 0.5)')
                  }}>
                    {/* 1. Item Name */}
                    <td style={{ padding: '12px 16px' }}>
                      <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                        {it.item_name}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {it.item_code} • {it.category_name || 'General'} • <strong>{it.unit}</strong>
                        {it.arabic_name ? ` • ${it.arabic_name}` : ''}
                      </div>
                    </td>

                    {/* 2. Available Stock (Read-only from inventory) */}
                    <td style={{ padding: '12px 12px', textAlign: 'right' }}>
                      <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                        {prev} {it.unit}
                      </div>
                      <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                        Total Avail: {totalAvailable} {it.unit}
                      </div>
                    </td>

                    {/* 3. Received Stock (From Purchases + manual additions) */}
                    <td style={{ padding: '12px 12px', textAlign: 'right' }}>
                      {isSheetLocked ? (
                        <span style={{ fontWeight: 700, color: recv > 0 ? '#10b981' : 'var(--text-muted)' }}>
                          +{recv} {it.unit}
                        </span>
                      ) : (
                        <div>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            value={it.received_stock}
                            onChange={e => handleReceivedChange(it.item_id, e.target.value)}
                            placeholder="0"
                            style={{
                              width: 85,
                              padding: '6px 8px',
                              textAlign: 'right',
                              borderRadius: 6,
                              border: '1.5px solid var(--surface-2)',
                              background: 'var(--surface)',
                              outline: 'none',
                              fontWeight: 700,
                              fontSize: 13,
                              color: recv > 0 ? '#10b981' : 'var(--text-primary)'
                            }}
                          />
                          {Number(it.purchased_received || 0) > 0 && (
                            <div style={{ fontSize: 10, color: '#059669', marginTop: 2 }}>
                              Purchases: +{it.purchased_received}
                            </div>
                          )}
                        </div>
                      )}
                    </td>

                    {/* 4. Overhead / In-Hand input: the quantity counted in hand */}
                    <td style={{ padding: '12px 12px', textAlign: 'right' }}>
                      {isSheetLocked ? (
                        <span style={{ fontWeight: 800, fontSize: 14, color: 'var(--text-primary)' }}>
                          {inHand} {it.unit}
                        </span>
                      ) : (
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={it.in_hand_count ?? ''}
                          onChange={e => handleInHandChange(it.item_id, e.target.value)}
                          placeholder={`of ${totalAvailable}`}
                          style={{
                            width: 100,
                            padding: '6px 8px',
                            textAlign: 'right',
                            borderRadius: 6,
                            border: surplus > 0 ? '1.5px solid #f59e0b' : '1.5px solid var(--primary)',
                            background: '#fffdf5',
                            outline: 'none',
                            fontWeight: 800,
                            fontSize: 14,
                            color: 'var(--text-primary)'
                          }}
                        />
                      )}
                    </td>

                    {/* 5. Consumed / Remaining Output */}
                    <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                        <span style={{
                          display: 'inline-block',
                          padding: '3px 8px',
                          borderRadius: 6,
                          fontWeight: 700,
                          fontSize: 12,
                          background: '#ecfdf5',
                          color: '#065f46'
                        }}>
                          In-Hand: {inHand} {it.unit}{!entered && !isSheetLocked ? ' (not counted)' : ''}
                        </span>
                        <span style={{
                          display: 'inline-block',
                          padding: '3px 8px',
                          borderRadius: 6,
                          fontWeight: 700,
                          fontSize: 12,
                          background: consumed > 0 ? '#fee2e2' : '#f3f4f6',
                          color: consumed > 0 ? '#dc2626' : '#6b7280'
                        }}>
                          Consumed: {consumed} {it.unit}
                        </span>
                        {surplus > 0 && (
                          <span style={{
                            display: 'inline-block',
                            padding: '2px 7px',
                            borderRadius: 6,
                            fontWeight: 800,
                            fontSize: 11,
                            background: '#fef3c7',
                            color: '#b45309',
                            border: '1px solid #f59e0b'
                          }}>
                            Counted above available: +{surplus} {it.unit}
                          </span>
                        )}
                      </div>
                    </td>

                    {/* 6. Save Item */}
                    {!isSheetLocked && (
                      <td style={{ padding: '12px 12px', textAlign: 'center' }}>
                        <button
                          type="button"
                          disabled={!!savingScope || saving}
                          onClick={() => saveItem(it)}
                          title={isDirty ? 'Save this item' : (it.is_saved ? 'Saved' : 'Save this item')}
                          style={{
                            padding: '5px 10px',
                            borderRadius: 6,
                            border: isDirty ? '1.5px solid #f59e0b' : '1px solid var(--surface-2)',
                            background: isDirty ? '#fef3c7' : 'var(--white)',
                            color: isDirty ? '#92400e' : (it.is_saved ? '#059669' : 'var(--text-secondary)'),
                            fontWeight: 700,
                            fontSize: 11,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap'
                          }}
                        >
                          {savingScope === `item:${it.item_id}` ? 'Saving…' : (isDirty ? 'Save' : (it.is_saved ? '✓ Saved' : 'Save'))}
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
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
                <strong>{summaryTotals.totalItemsCount} items</strong>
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
              ⚠️ Once submitted, closing inventory quantities will be updated and ordinary editing will be locked.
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
