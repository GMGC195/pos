import React, { useState, useEffect, useMemo, useRef } from 'react';
import axios from '../../api';
import toast from 'react-hot-toast';
import {
  ShoppingCart,
  Plus,
  Search,
  Trash2,
  Eye,
  X,
  RefreshCw,
  ListChecks,
  CheckCircle2,
  FileText,
  ArrowRight,
  Save,
  Check
} from 'lucide-react';
import { BRAND_CURRENCY } from '../../branding';
import { getSaudiTodayDate } from '../../utils/timezone';
import { useStore } from '../../contexts/StoreContext';
import { formatBranchLabel } from './storeUtils';
import AddNewItemRequestModal from './AddNewItemRequestModal';
import useStockSync from './useStockSync';
import { editPriceLine, fmtMoney, fmtQty, num, priceLine, r2, r3 } from './stockMath';

// Quantity and prices of a saved draft line, without the database's trailing zeros
const draftPrices = (di) => ({
  quantity: String(num(di.quantity)),
  total_price: String(num(di.total_price)),
  unit_price: String(priceLine({ quantity: di.quantity, total: di.total_price }).unitPrice),
  price_source: 'total'
});

export default function PurchaseManagement({
  selectedBranch: propBranch,
  onPurchaseCreated,
  user,
  readOnly = false
}) {
  const storeContext = useStore();
  const selectedBranch = propBranch || storeContext?.selectedBranch || 'All';
  const branches = storeContext?.branches || ['Branch 1', 'Branch 2', 'Branch 3'];
  const setSelectedBranch = storeContext?.setSelectedBranch || (() => {});

  const canCreatePurchase = useMemo(() => {
    if (readOnly) return false;
    const role = (user?.role || '').trim().toLowerCase();
    return ['admin', 'developer', 'store man', 'data entry'].includes(role);
  }, [user, readOnly]);

  // Tabs: 'add' (Add New Purchases - default) | 'list' (See Purchases) | 'drafts' (Saved Drafts)
  const [purchaseTab, setPurchaseTab] = useState(() => (canCreatePurchase ? 'add' : 'list'));

  const [purchases, setPurchases] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [storeItems, setStoreItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);

  // See Purchases Filters
  const [vendorFilter, setVendorFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Modals
  const [showNewItemReqModal, setShowNewItemReqModal] = useState(false);
  const [selectedPurchaseDetail, setSelectedPurchaseDetail] = useState(null);

  // Add New Purchases Form State
  const [activeDraftId, setActiveDraftId] = useState(null);
  const [formVendorId, setFormVendorId] = useState('');
  const [formBranch, setFormBranch] = useState(
    selectedBranch && selectedBranch !== 'All' ? selectedBranch : 'Branch 1'
  );
  const [formInvoiceNumber, setFormInvoiceNumber] = useState('');
  const [formInvoiceDate, setFormInvoiceDate] = useState(() => getSaudiTodayDate());
  const [formPaymentMethod, setFormPaymentMethod] = useState('Cash');
  const [formPaymentStatus, setFormPaymentStatus] = useState('Paid');
  const [formNotes, setFormNotes] = useState('');
  // Suppliers assigned to the purchase branch (vendor branch checkboxes)
  const [formVendors, setFormVendors] = useState([]);
  // Current stock of the purchase branch per item (same figure Stock Entry saves to).
  // Reloaded on branch change, after every purchase and when the app regains focus,
  // so Available Qty is never an old number.
  const [branchStock, setBranchStock] = useState({});
  // Name of the vendor of a restored draft (it may be inactive or not assigned to the branch)
  const [draftVendorName, setDraftVendorName] = useState('');

  // Category-wise progress state (persisted in PostgreSQL via Drafts)
  const [activeCategory, setActiveCategory] = useState('All');
  const [completedCategories, setCompletedCategories] = useState([]);
  const pendingDraftItemsRef = useRef(null);

  // Line items: { item_id, item_name, item_code, unit, category_name, available_quantity, quantity, total_price, unit_price, price_source, isFromVendor }
  const [lineItems, setLineItems] = useState([]);
  const [loadingVendorItems, setLoadingVendorItems] = useState(false);

  const fetchPurchases = async () => {
    setLoading(true);
    try {
      const res = await axios.get('/api/store/purchases', {
        params: {
          branch: selectedBranch,
          vendor_id: vendorFilter,
          payment_status: statusFilter,
          from_date: fromDate,
          to_date: toDate
        }
      });
      setPurchases(res.data || []);
    } catch (err) {
      console.error('Error fetching purchases:', err);
      toast.error('Failed to load purchases.');
    } finally {
      setLoading(false);
    }
  };

  const fetchDrafts = async () => {
    if (!canCreatePurchase) return;
    try {
      const res = await axios.get('/api/store/purchases/drafts', {
        params: { branch: selectedBranch }
      });
      setDrafts(res.data || []);
    } catch (err) {
      console.error('Error fetching drafts:', err);
    }
  };

  // Restore latest active draft on mount so category progress & entries persist across refreshes/navigation
  const restoreActiveDraft = async () => {
    if (!canCreatePurchase) return;
    try {
      const res = await axios.get('/api/store/purchases/drafts/active', {
        params: { branch: selectedBranch }
      });
      const { draft, items } = res.data || {};
      if (draft) {
        applyDraftToForm(draft, items || []);
      }
    } catch (err) {
      console.error('Error restoring active draft:', err);
    }
  };

  const applyDraftToForm = (draft, items = []) => {
    setActiveDraftId(draft.id);
    pendingDraftItemsRef.current = items;
    setDraftVendorName(draft.vendor_name || '');
    setFormVendorId(draft.vendor_id ? String(draft.vendor_id) : '');
    if (draft.branch) setFormBranch(draft.branch);
    setFormInvoiceNumber(draft.invoice_number || '');
    if (draft.invoice_date) setFormInvoiceDate(String(draft.invoice_date).slice(0, 10));
    setFormPaymentMethod(draft.payment_method || 'Cash');
    setFormPaymentStatus(draft.payment_status || 'Paid');
    setFormNotes(draft.notes || '');
    setCompletedCategories(Array.isArray(draft.completed_categories) ? draft.completed_categories : []);
    setActiveCategory(draft.last_active_category || 'All');
  };

  useEffect(() => {
    axios.get('/api/store/vendors?status=Active').then(r => setVendors(r.data || [])).catch(console.error);
    axios.get('/api/store/items?status=Active').then(r => setStoreItems(r.data || [])).catch(console.error);
    restoreActiveDraft();
  }, []);

  // Only suppliers that serve the selected purchase branch can be chosen
  useEffect(() => {
    if (!formBranch || formBranch === 'All') { setFormVendors([]); return; }
    let cancelled = false;
    axios.get('/api/store/vendors', { params: { status: 'Active', branch: formBranch } })
      .then(r => {
        if (cancelled) return;
        const list = r.data || [];
        setFormVendors(list);
        // Clear a vendor that does not serve this branch, but keep the vendor of an open draft
        // (shown as not active for this branch) so the draft is never silently emptied.
        if (!activeDraftIdRef.current) {
          setFormVendorId(prev => (prev && !list.some(v => String(v.id) === String(prev)) ? '' : prev));
        }
      })
      .catch(err => { if (!cancelled) { console.error(err); setFormVendors([]); } });
    return () => { cancelled = true; };
  }, [formBranch]);

  const refreshBranchStock = React.useCallback(async () => {
    if (!formBranch || formBranch === 'All') { setBranchStock({}); return; }
    try {
      const res = await axios.get('/api/store/inventory', { params: { branch: formBranch } });
      const map = {};
      (res.data || []).forEach(r => { map[String(r.item_id)] = parseFloat(r.current_stock) || 0; });
      setBranchStock(map);
    } catch (err) {
      console.error('Error loading branch stock:', err);
    }
  }, [formBranch]);

  useEffect(() => { refreshBranchStock(); }, [refreshBranchStock]);
  useStockSync(refreshBranchStock);

  const availableOf = (line) => {
    const key = String(line.item_id || '');
    if (key && Object.prototype.hasOwnProperty.call(branchStock, key)) return branchStock[key];
    return parseFloat(line.available_quantity) || 0;
  };

  const activeDraftIdRef = useRef(null);
  useEffect(() => { activeDraftIdRef.current = activeDraftId; }, [activeDraftId]);

  // "Payment Done" (checked by default). Unchecking = Credit Purchase: saved as Unpaid
  // (Credit / Pending) and added to the vendor's outstanding balance.
  const paymentDone = formPaymentStatus === 'Paid';
  const handlePaymentDoneChange = (checked) => {
    if (checked) {
      setFormPaymentStatus('Paid');
      if (formPaymentMethod === 'Credit') setFormPaymentMethod('Cash');
      return;
    }
    const ok = window.confirm(
      'Is this a Credit Purchase?\n\nThe purchase will be saved as Credit / Pending (Unpaid) and the amount will be added to the vendor\'s outstanding balance.'
    );
    if (!ok) return;
    setFormPaymentStatus('Unpaid');
    setFormPaymentMethod('Credit');
  };

  useEffect(() => {
    fetchPurchases();
    fetchDrafts();
  }, [selectedBranch, vendorFilter, statusFilter, fromDate, toDate]);

  useEffect(() => {
    if (selectedBranch && selectedBranch !== 'All') {
      setFormBranch(selectedBranch);
    }
  }, [selectedBranch]);

  // Automatically load all menu items registered under selected vendor + branch available qty
  const loadVendorItems = async (vendorId, branchName) => {
    if (!vendorId || vendorId === 'All') {
      setLineItems([]);
      return;
    }
    setLoadingVendorItems(true);
    try {
      const res = await axios.get(`/api/store/vendors/${vendorId}/items`, {
        params: { branch: branchName }
      });
      const vItems = res.data || [];
      const draftItemsMap = {};
      if (Array.isArray(pendingDraftItemsRef.current)) {
        pendingDraftItemsRef.current.forEach(di => {
          draftItemsMap[String(di.item_id)] = di;
        });
        pendingDraftItemsRef.current = null;
      }

      setLineItems(prev => {
        // Preserve already-typed values if only branch changed for the same vendor
        const prevMap = {};
        prev.forEach(p => {
          if (p.item_id) prevMap[String(p.item_id)] = p;
        });

        const mapped = vItems.map(it => {
          const idStr = String(it.item_id);
          const draftMatch = draftItemsMap[idStr];
          const prevMatch = prevMap[idStr];
          const typed = draftMatch ? draftPrices(draftMatch) : {
            quantity: prevMatch?.quantity || '', total_price: prevMatch?.total_price || '',
            unit_price: prevMatch?.unit_price || '', price_source: prevMatch?.price_source || 'total'
          };
          return {
            item_id: idStr,
            item_name: it.item_name,
            item_code: it.item_code,
            unit: it.primary_unit || 'KG',
            category_name: it.category_name || 'Other',
            available_quantity: parseFloat(it.available_quantity) || 0,
            ...typed,
            isFromVendor: true
          };
        });

        // Also append any ad-hoc draft items not in vendor's default list
        Object.values(draftItemsMap).forEach(di => {
          if (!mapped.some(m => m.item_id === String(di.item_id))) {
            mapped.push({
              item_id: String(di.item_id),
              item_name: di.item_name,
              item_code: di.item_code,
              unit: di.unit || 'KG',
              category_name: di.category_name || 'Other',
              available_quantity: 0,
              ...draftPrices(di),
              isFromVendor: false
            });
          }
        });
        return mapped;
      });
    } catch (err) {
      console.error('Error loading vendor items:', err);
      toast.error('Failed to load vendor menu items');
    } finally {
      setLoadingVendorItems(false);
    }
  };

  useEffect(() => {
    if (formVendorId) {
      loadVendorItems(formVendorId, formBranch);
    } else {
      setLineItems([]);
    }
  }, [formVendorId, formBranch]);

  // Unique categories for the selected vendor's items
  const vendorCategories = useMemo(() => {
    const cats = [];
    lineItems.forEach(it => {
      const cat = it.category_name || 'Other';
      if (!cats.includes(cat)) cats.push(cat);
    });
    return cats;
  }, [lineItems]);

  // Filtered rows based on activeCategory
  const displayedLineItems = useMemo(() => {
    if (activeCategory === 'All') return lineItems;
    return lineItems.filter(it => (it.category_name || 'Other') === activeCategory);
  }, [lineItems, activeCategory]);

  const handleItemSelect = (itemIdVal, rowIndexInLineItems) => {
    const sel = storeItems.find(it => it.id === parseInt(itemIdVal, 10));
    if (itemIdVal && lineItems.some((it, i) => i !== rowIndexInLineItems && String(it.item_id) === String(itemIdVal))) {
      toast.error(`${sel?.name || 'This item'} is already in the list`);
      return;
    }
    setLineItems(prev => {
      const updated = [...prev];
      updated[rowIndexInLineItems] = {
        ...updated[rowIndexInLineItems],
        item_id: itemIdVal,
        item_name: sel ? sel.name : '',
        item_code: sel ? sel.item_code : '',
        unit: sel ? sel.primary_unit : 'KG',
        category_name: sel ? (sel.category_name || 'Other') : 'Other',
        available_quantity: 0
      };
      return updated;
    });
  };

  const handleLineChange = (itemObj, field, val) => {
    setLineItems(prev =>
      prev.map(it => (it === itemObj ? editPriceLine(it, field, val) : it))
    );
  };

  const addLine = () => {
    setLineItems(prev => [
      ...prev,
      {
        item_id: '',
        item_name: '',
        item_code: '',
        unit: 'KG',
        category_name: activeCategory !== 'All' ? activeCategory : 'Other',
        available_quantity: 0,
        quantity: '',
        total_price: '',
        unit_price: '',
        price_source: 'total',
        isFromVendor: false
      }
    ]);
  };

  // Lines with a quantity, priced the same way the server saves them
  const purchasedLines = () => lineItems
    .filter(it => it.item_id && num(it.quantity) > 0)
    .map(it => {
      const p = priceLine({ quantity: it.quantity, total: it.total_price, unit: it.unit_price, source: it.price_source });
      return {
        item_id: parseInt(it.item_id, 10),
        quantity: p.quantity,
        unit: it.unit,
        total_price: p.totalPrice,
        unit_price: p.unitPrice,
        price_source: it.price_source === 'unit' ? 'unit' : 'total',
        tax_rate: 0
      };
    });

  const formTotals = useMemo(() => {
    let grandTotal = 0;
    let activeCount = 0;
    lineItems.forEach(it => {
      if (num(it.quantity) > 0) {
        activeCount++;
        grandTotal += r2(it.total_price);
      }
    });
    return {
      activeCount,
      grandTotal: Math.round(grandTotal * 100) / 100
    };
  }, [lineItems]);

  const persistDraftToServer = async (nextCompletedCats, nextActiveCat) => {
    if (!formVendorId) {
      toast.error('Please select a vendor first');
      return null;
    }
    const res = await axios.post('/api/store/purchases/draft', {
      draft_id: activeDraftId,
      vendor_id: parseInt(formVendorId, 10),
      branch: formBranch,
      invoice_number: formInvoiceNumber,
      invoice_date: formInvoiceDate,
      payment_method: formPaymentMethod,
      payment_status: formPaymentStatus,
      notes: formNotes,
      completed_categories: nextCompletedCats,
      last_active_category: nextActiveCat,
      items: purchasedLines()
    });
    if (res.data?.draft?.id) {
      setActiveDraftId(res.data.draft.id);
    }
    fetchDrafts();
    return res.data?.draft;
  };

  // Save & Next Category
  const handleSaveAndNextCategory = async () => {
    if (!formVendorId) return toast.error('Please select a vendor first');
    if (vendorCategories.length === 0) return toast.error('No categories available for this vendor');

    const currentCat =
      activeCategory !== 'All'
        ? activeCategory
        : (vendorCategories.find(c => !completedCategories.includes(c)) || vendorCategories[0]);

    const nextCompleted = completedCategories.includes(currentCat)
      ? completedCategories
      : [...completedCategories, currentCat];

    const currentIdx = vendorCategories.indexOf(currentCat);
    const nextCat =
      currentIdx >= 0 && currentIdx + 1 < vendorCategories.length
        ? vendorCategories[currentIdx + 1]
        : (vendorCategories.find(c => !nextCompleted.includes(c)) || 'All');

    setSavingDraft(true);
    try {
      await persistDraftToServer(nextCompleted, nextCat);
      setCompletedCategories(nextCompleted);
      setActiveCategory(nextCat);
      toast.success(`Saved "${currentCat}" ✓ — switched to ${nextCat === 'All' ? 'All Categories' : nextCat}`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save category progress');
    } finally {
      setSavingDraft(false);
    }
  };

  // Explicit Save as Draft
  const handleSaveAsDraft = async () => {
    if (!formVendorId) return toast.error('Please select a vendor first');
    setSavingDraft(true);
    try {
      await persistDraftToServer(completedCategories, activeCategory);
      toast.success('Purchase saved as draft');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save draft');
    } finally {
      setSavingDraft(false);
    }
  };

  const resetFormAfterComplete = () => {
    setActiveDraftId(null);
    setCompletedCategories([]);
    setActiveCategory('All');
    setFormInvoiceNumber('');
    setFormNotes('');
    setLineItems(prev => prev.map(it => ({ ...it, quantity: '', total_price: '', unit_price: '' })));
  };

  // Finalize Purchase (either direct or completing the active draft)
  const handleSubmitPurchase = async (e) => {
    e.preventDefault();
    if (!formVendorId) return toast.error('Please select a vendor');
    if (!formBranch || formBranch === 'All') return toast.error('Please select a branch');

    const activeLines = lineItems.filter(it => it.item_id && parseFloat(it.quantity) > 0);
    if (activeLines.length === 0) {
      return toast.error('Please enter Quantity Received (> 0) for at least one item');
    }

    for (const [idx, it] of activeLines.entries()) {
      const total = parseFloat(it.total_price);
      if (isNaN(total) || total < 0) {
        return toast.error(`Please enter the Total or Per Item Price for ${it.item_name || `row #${idx + 1}`}`);
      }
    }

    const formattedItems = purchasedLines();

    setSaving(true);
    try {
      let saved;
      if (activeDraftId) {
        const res = await axios.post(`/api/store/purchases/${activeDraftId}/complete`, {
          vendor_id: parseInt(formVendorId, 10),
          branch: formBranch,
          invoice_number: formInvoiceNumber,
          invoice_date: formInvoiceDate,
          payment_method: formPaymentMethod,
          payment_status: formPaymentStatus,
          notes: formNotes,
          items: formattedItems
        });
        saved = res.data.purchase;
        toast.success(res.data.message || 'Purchase completed and stock updated');
      } else {
        const res = await axios.post('/api/store/purchases', {
          vendor_id: parseInt(formVendorId, 10),
          branch: formBranch,
          invoice_number: formInvoiceNumber,
          invoice_date: formInvoiceDate,
          delivery_date: formInvoiceDate,
          payment_method: formPaymentMethod,
          payment_status: formPaymentStatus,
          notes: formNotes,
          items: formattedItems
        });
        saved = res.data.purchase;
        toast.success(res.data.message || 'Purchase saved successfully');
      }

      resetFormAfterComplete();
      refreshBranchStock();
      await Promise.all([fetchPurchases(), fetchDrafts()]);
      if (onPurchaseCreated) onPurchaseCreated();
      setPurchaseTab('list');
      // Show Previous / Received / Total / Per Item of what was just saved
      if (saved?.id) handleViewDetail(saved.id);
    } catch (err) {
      console.error('Error completing purchase:', err);
      toast.error(err.response?.data?.error || 'Failed to save purchase');
    } finally {
      setSaving(false);
    }
  };

  // Reopen a saved draft from Drafts tab
  const handleOpenDraft = async (draft) => {
    try {
      const res = await axios.get('/api/store/purchases/drafts/active', {
        params: { id: draft.id, branch: draft.branch }
      });
      if (res.data?.draft) {
        applyDraftToForm(res.data.draft, res.data.items || []);
      } else {
        applyDraftToForm(draft, []);
      }
      setPurchaseTab('add');
      toast.success(`Loaded draft ${draft.purchase_number}`);
    } catch (err) {
      toast.error('Failed to open draft');
    }
  };

  // Complete a draft directly from Drafts tab
  const handleCompleteDraftDirectly = async (draft) => {
    try {
      const res = await axios.post(`/api/store/purchases/${draft.id}/complete`, {});
      toast.success(res.data.message || 'Draft completed and inventory updated');
      if (activeDraftId === draft.id) {
        resetFormAfterComplete();
      }
      refreshBranchStock();
      await Promise.all([fetchPurchases(), fetchDrafts()]);
      if (onPurchaseCreated) onPurchaseCreated();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to complete draft');
    }
  };

  const handleDeleteDraft = async (draft) => {
    if (!window.confirm(`Delete draft ${draft.purchase_number}?`)) return;
    try {
      await axios.delete(`/api/store/purchases/drafts/${draft.id}`);
      toast.success('Draft deleted');
      if (activeDraftId === draft.id) {
        resetFormAfterComplete();
      }
      fetchDrafts();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete draft');
    }
  };

  const handleViewDetail = async (id) => {
    try {
      const res = await axios.get(`/api/store/purchases/${id}`);
      setSelectedPurchaseDetail(res.data);
    } catch (err) {
      toast.error('Failed to load purchase details');
    }
  };

  const filteredPurchases = useMemo(() => {
    return purchases.filter(p => {
      const matchSearch =
        !search ||
        p.vendor_name.toLowerCase().includes(search.toLowerCase()) ||
        (p.invoice_number && p.invoice_number.toLowerCase().includes(search.toLowerCase())) ||
        p.purchase_number.toLowerCase().includes(search.toLowerCase());
      return matchSearch;
    });
  }, [purchases, search]);

  return (
    <div className="store-module-wrap">
      {/* Top Card: Header + Tabs */}
      <div className="store-card">
        <div className="store-header-row">
          <div className="store-header-left">
            <div className="store-header-icon">
              <ShoppingCart size={20} />
            </div>
            <div className="store-header-info">
              <h2 className="store-header-title">
                Store Purchases & Receiving
                <span className="store-badge-count">{filteredPurchases.length} Records</span>
              </h2>
              <p className="store-header-desc">
                Select a supplier to enter purchases by category, save drafts, or review completed invoices.
              </p>
            </div>
          </div>

          <div className="store-header-actions">
            <button
              onClick={() => { fetchPurchases(); fetchDrafts(); }}
              disabled={loading}
              className="store-btn-icon"
              title="Refresh Purchases"
            >
              <RefreshCw size={15} className={loading ? 'spin' : ''} />
            </button>
          </div>
        </div>

        {/* Sub-Tabs: Add New Purchases | See Purchases | Drafts */}
        <div className="store-tabs">
          {canCreatePurchase && (
            <button
              type="button"
              onClick={() => setPurchaseTab('add')}
              className={`store-tab-btn ${purchaseTab === 'add' ? 'active' : ''}`}
            >
              <Plus size={15} />
              <span>Add New Purchases</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setPurchaseTab('list')}
            className={`store-tab-btn ${purchaseTab === 'list' ? 'active' : ''}`}
          >
            <ListChecks size={15} />
            <span>See Purchases ({filteredPurchases.length})</span>
          </button>
          {canCreatePurchase && (
            <button
              type="button"
              onClick={() => setPurchaseTab('drafts')}
              className={`store-tab-btn ${purchaseTab === 'drafts' ? 'active' : ''}`}
            >
              <FileText size={15} />
              <span>Drafts ({drafts.length})</span>
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: ADD NEW PURCHASES */}
      {purchaseTab === 'add' && canCreatePurchase && (
        <form onSubmit={handleSubmitPurchase} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Supplier & Invoice Header */}
          <div className="store-card">
            {activeDraftId && (
              <div style={{
                marginBottom: 12,
                padding: '8px 12px',
                borderRadius: 8,
                background: 'rgba(244, 180, 0, 0.14)',
                border: '1px solid var(--primary)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 12
              }}>
                <span>
                  <strong>Editing Saved Draft</strong> — Category progress ({completedCategories.length} completed) is automatically saved.
                </span>
                <button
                  type="button"
                  onClick={resetFormAfterComplete}
                  style={{ background: 'none', border: 'none', color: '#92400e', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                >
                  Start Fresh
                </button>
              </div>
            )}

            <div className="purchase-head-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
              <div className="purchase-head-vendor">
                <label className="store-form-label">
                  Supplier / Vendor <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <select
                  value={formVendorId}
                  onChange={e => {
                    setFormVendorId(e.target.value);
                    setActiveDraftId(null);
                    setCompletedCategories([]);
                    setActiveCategory('All');
                  }}
                  required
                  className="store-form-select"
                >
                  <option value="">{formVendors.length ? 'Select Vendor...' : 'No supplier assigned to this branch'}</option>
                  {formVendorId && !formVendors.some(v => String(v.id) === String(formVendorId)) && (
                    <option value={formVendorId}>
                      {draftVendorName || `Vendor #${formVendorId}`} (not active for this branch)
                    </option>
                  )}
                  {formVendors.map(v => (
                    <option key={v.id} value={v.id}>
                      {v.name} {v.phone ? `(${v.phone})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="store-form-label">
                  Branch <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <select
                  value={formBranch}
                  onChange={e => setFormBranch(e.target.value)}
                  required
                  className="store-form-select"
                >
                  {branches.map(b => (
                    <option key={b} value={b}>
                      {b} ({formatBranchLabel(b)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="store-form-label">Invoice Date *</label>
                <input
                  type="date"
                  value={formInvoiceDate}
                  onChange={e => setFormInvoiceDate(e.target.value)}
                  required
                  className="store-form-input"
                />
              </div>

              <div>
                <label className="store-form-label">Vendor Invoice #</label>
                <input
                  type="text"
                  placeholder="e.g. INV-90412"
                  value={formInvoiceNumber}
                  onChange={e => setFormInvoiceNumber(e.target.value)}
                  className="store-form-input"
                />
              </div>

              <div>
                <label className="store-form-label">Payment Method</label>
                <select
                  value={formPaymentMethod}
                  onChange={e => {
                    setFormPaymentMethod(e.target.value);
                    setFormPaymentStatus(e.target.value === 'Cash' ? 'Paid' : 'Unpaid');
                  }}
                  className="store-form-select"
                >
                  <option value="Cash">Cash</option>
                  <option value="Credit">Credit (On Account)</option>
                  <option value="Bank Transfer">Bank Transfer</option>
                </select>
              </div>

              <div>
                <label className="store-form-label">Payment Status</label>
                <select
                  value={formPaymentStatus}
                  onChange={e => setFormPaymentStatus(e.target.value)}
                  className="store-form-select"
                >
                  <option value="Paid">Paid</option>
                  <option value="Unpaid">Unpaid (Credit / Pending)</option>
                  <option value="Partial">Partial</option>
                </select>
              </div>
            </div>
          </div>

          {/* Category-Wise Switchable Filter Pills */}
          {formVendorId && vendorCategories.length > 0 && (
            <div className="store-card purchase-cat-card" style={{ padding: '10px 14px' }}>
              <div className="purchase-cat-pills" style={{ display: 'flex', alignItems: 'center', gap: 8, overflowX: 'auto', flexWrap: 'wrap' }}>
                <span className="purchase-cat-label" style={{ fontSize: 11, fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', marginRight: 4 }}>
                  Categories:
                </span>
                <button
                  type="button"
                  onClick={() => setActiveCategory('All')}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 20,
                    border: activeCategory === 'All' ? '1px solid var(--primary)' : '1px solid var(--surface-2)',
                    background: activeCategory === 'All' ? 'var(--primary)' : 'var(--white)',
                    color: '#000000',
                    fontSize: 12,
                    fontWeight: activeCategory === 'All' ? 800 : 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  All ({lineItems.length})
                </button>
                {vendorCategories.map(cat => {
                  const isActive = activeCategory === cat;
                  const isDone = completedCategories.includes(cat);
                  const count = lineItems.filter(it => (it.category_name || 'Other') === cat).length;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setActiveCategory(cat)}
                      style={{
                        padding: '6px 14px',
                        borderRadius: 20,
                        border: isActive ? '1px solid var(--primary)' : isDone ? '1px solid #10b981' : '1px solid var(--surface-2)',
                        background: isActive ? 'var(--primary)' : isDone ? '#ecfdf5' : 'var(--white)',
                        color: isActive ? '#000000' : isDone ? '#065f46' : 'var(--text-primary)',
                        fontSize: 12,
                        fontWeight: isActive || isDone ? 700 : 500,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {isDone && <Check size={13} strokeWidth={3} />}
                      <span>{cat} ({count})</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Vendor Items Entry Table */}
          <div className="store-card purchase-items-card" style={{ padding: 0, overflow: 'hidden' }}>
            <div className="purchase-items-head" style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
              padding: '14px 16px',
              borderBottom: '1px solid var(--surface-2, #e5e7eb)'
            }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: 'var(--text-primary)' }}>
                  Menu Items Received {activeCategory !== 'All' ? `— ${activeCategory}` : ''}
                </h3>
                <span className="purchase-items-hint" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Previous = stock in {formatBranchLabel(formBranch)} before this purchase. Enter the Total Price or the Per Item Price; the other is calculated.
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <label
                  title="Uncheck for a Credit Purchase (amount added to the vendor's outstanding)"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 10px',
                    borderRadius: 6,
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: 'pointer',
                    border: paymentDone ? '1px solid rgba(16, 185, 129, 0.5)' : '1px solid #f59e0b',
                    background: paymentDone ? 'rgba(16, 185, 129, 0.10)' : '#fef3c7',
                    color: paymentDone ? '#065f46' : '#92400e'
                  }}
                >
                  <input
                    type="checkbox"
                    checked={paymentDone}
                    onChange={e => handlePaymentDoneChange(e.target.checked)}
                  />
                  {paymentDone ? 'Payment Done' : 'Credit Purchase (Pending)'}
                </label>
                <button
                  type="button"
                  onClick={() => {
                    if (!formVendorId) {
                      toast.error('Please select a vendor first so it can be attached to the item request.');
                      return;
                    }
                    setShowNewItemReqModal(true);
                  }}
                  style={{
                    background: 'rgba(16, 185, 129, 0.12)',
                    color: '#065f46',
                    border: '1px solid rgba(16, 185, 129, 0.4)',
                    padding: '6px 12px',
                    borderRadius: 6,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4
                  }}
                >
                  <Plus size={14} /> Add New Item
                </button>
                <button
                  type="button"
                  onClick={addLine}
                  style={{
                    background: 'rgba(244, 180, 0, 0.15)',
                    color: '#000000',
                    border: '1px solid var(--primary)',
                    padding: '6px 12px',
                    borderRadius: 6,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4
                  }}
                >
                  <Plus size={14} /> Add Row
                </button>
              </div>
            </div>

            {/* Desktop Column Headers */}
            <div className="purchase-entry-header">
              <div className="pe-item">Item</div>
              <div className="pe-avail">Previous Qty</div>
              <div className="pe-qty">Received Qty</div>
              <div className="pe-total">Total Price ({BRAND_CURRENCY.trim()})</div>
            </div>

            {/* Rows */}
            <div>
              {loadingVendorItems ? (
                <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  <RefreshCw size={20} className="spin" style={{ margin: '0 auto 8px' }} />
                  <div>Loading vendor menu items...</div>
                </div>
              ) : !formVendorId ? (
                <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
                  Select a <strong>Supplier / Vendor</strong> above to automatically load all menu items supplied by that vendor.
                </div>
              ) : displayedLineItems.length === 0 ? (
                <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
                  No menu items in this category. Use <strong>Add New Item</strong> or switch category.
                </div>
              ) : (
                displayedLineItems.map((line, idx) => {
                  const qty = num(line.quantity);
                  const total = num(line.total_price);
                  const previousQty = num(availableOf(line));
                  const lineIdxInAll = lineItems.indexOf(line);

                  return (
                    <div
                      key={`${line.item_id || 'new'}-${idx}`}
                      className="purchase-entry-row"
                      style={{ background: qty > 0 ? 'rgba(16, 185, 129, 0.04)' : 'transparent' }}
                    >
                      {/* 1. Menu Item */}
                      <div className="pe-item">
                        {line.isFromVendor ? (
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)' }}>
                              {line.item_name}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                              {line.item_code} • {line.category_name} • Unit: <strong>{line.unit}</strong>
                            </div>
                          </div>
                        ) : (
                          <div>
                            <label className="purchase-mobile-label">Menu Item</label>
                            <select
                              value={line.item_id}
                              onChange={e => handleItemSelect(e.target.value, lineIdxInAll)}
                              className="store-form-select"
                              style={{ fontSize: 13 }}
                            >
                              <option value="">Select Menu Item...</option>
                              {storeItems.map(it => (
                                <option key={it.id} value={it.id}>
                                  {it.name} ({it.item_code}) — {fmtQty(branchStock[String(it.id)])} {it.primary_unit} in stock
                                </option>
                              ))}
                            </select>
                            {line.unit && line.item_id && (
                              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                                Unit: <strong>{line.unit}</strong>
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Previous | Received | Total, with the per item price underneath */}
                      <div className="pe-avail">
                        <label className="purchase-mobile-label">Previous</label>
                        <div className="pe-readonly">{fmtQty(previousQty)}</div>
                      </div>
                      <div className="pe-qty">
                        <label className="purchase-mobile-label">Received</label>
                        <input
                          type="number" inputMode="decimal" step="any" min="0" placeholder="0"
                          value={line.quantity}
                          onChange={e => handleLineChange(line, 'quantity', e.target.value)}
                          className="store-form-input"
                          aria-label={`Received quantity ${line.item_name || ''}`}
                          style={{ textAlign: 'right', fontWeight: qty > 0 ? 700 : 400, borderColor: qty > 0 ? '#10b981' : undefined }}
                        />
                      </div>
                      <div className="pe-total">
                        <label className="purchase-mobile-label">Total Price</label>
                        <input
                          type="number" inputMode="decimal" step="any" min="0" placeholder="0.00"
                          value={line.total_price}
                          onChange={e => handleLineChange(line, 'total_price', e.target.value)}
                          className="store-form-input"
                          aria-label={`Total price ${line.item_name || ''}`}
                          style={{ textAlign: 'right', fontWeight: total > 0 ? 700 : 400 }}
                        />
                      </div>
                      <div className="pe-after">
                        {qty > 0 && <>Stock after purchase: <strong>{fmtQty(r3(previousQty + qty))} {line.unit}</strong></>}
                      </div>
                      <div className="pe-unit">
                        <span>Per Item Price</span>
                        <input
                          type="number" inputMode="decimal" step="any" min="0" placeholder="0.00"
                          value={line.unit_price}
                          onChange={e => handleLineChange(line, 'unit_price', e.target.value)}
                          className="store-form-input"
                          aria-label={`Per item price ${line.item_name || ''}`}
                          style={{ textAlign: 'right', fontWeight: num(line.unit_price) > 0 ? 700 : 400 }}
                        />
                      </div>

                      {/* Remove Row */}
                      <div className="pe-del" style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          onClick={() => setLineItems(prev => prev.filter(it => it !== line))}
                          style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', padding: 4 }}
                          title="Remove row"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer Totals & Action Buttons */}
            <div className="purchase-footer" style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              padding: '14px 16px',
              background: 'var(--surface, #f9fafb)',
              borderTop: '1px solid var(--surface-2, #e5e7eb)'
            }}>
              <div className="purchase-footer-total" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                Items with quantity: <strong>{formTotals.activeCount}</strong> &nbsp;|&nbsp;
                Grand Total: <strong style={{ fontSize: 16, color: 'var(--secondary)' }}>{BRAND_CURRENCY} {formTotals.grandTotal.toFixed(2)}</strong>
                {!paymentDone && (
                  <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 800, color: '#92400e', background: '#fef3c7', padding: '2px 8px', borderRadius: 10 }}>
                    Credit — added to vendor outstanding
                  </span>
                )}
              </div>

              <div className="purchase-footer-actions" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={savingDraft || !formVendorId}
                  onClick={handleSaveAsDraft}
                  className="store-btn store-btn-secondary"
                  style={{ padding: '10px 16px', fontWeight: 700 }}
                >
                  <Save size={15} />
                  <span>Save as Draft</span>
                </button>

                {vendorCategories.length > 0 && (
                  <button
                    type="button"
                    disabled={savingDraft || !formVendorId}
                    onClick={handleSaveAndNextCategory}
                    style={{
                      padding: '10px 16px',
                      borderRadius: 8,
                      border: '1.5px solid var(--secondary, #103C43)',
                      background: '#ffffff',
                      color: 'var(--secondary, #103C43)',
                      fontWeight: 800,
                      fontSize: 13,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6
                    }}
                  >
                    <span>Save & Next</span>
                    <ArrowRight size={15} />
                  </button>
                )}

                <button
                  type="submit"
                  disabled={saving}
                  className="store-btn store-btn-primary"
                  style={{ padding: '10px 22px', fontWeight: 800 }}
                >
                  {saving ? <RefreshCw size={15} className="spin" /> : <CheckCircle2 size={15} />}
                  <span>{saving ? 'Saving...' : 'Save Purchases'}</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* TAB 2: SEE PURCHASES */}
      {purchaseTab === 'list' && (
        <>
          <div className="store-card">
            <div className="store-mobile-location-bar">
              <div className="store-filter-col">
                <label className="store-filter-label">Branch</label>
                <select
                  value={selectedBranch}
                  onChange={e => setSelectedBranch(e.target.value)}
                  className="store-filter-select"
                >
                  <option value="All">All Branches</option>
                  {branches.map(b => (
                    <option key={b} value={b}>{formatBranchLabel(b)}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="store-filters-wrap">
              <div className="store-filters-row">
                <div className="store-filter-col" style={{ flex: '1.4 1 180px' }}>
                  <label className="store-filter-label">Search Invoices</label>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <Search size={14} style={{ position: 'absolute', left: 10, color: '#9ca3af' }} />
                    <input
                      type="text"
                      placeholder="Search vendor, invoice, PO..."
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      className="store-filter-input"
                      style={{ paddingLeft: 30 }}
                    />
                  </div>
                </div>

                <div className="store-filter-col" style={{ flex: '1.1 1 130px' }}>
                  <label className="store-filter-label">Supplier</label>
                  <select
                    value={vendorFilter}
                    onChange={e => setVendorFilter(e.target.value)}
                    className="store-filter-select"
                  >
                    <option value="All">All Vendors</option>
                    {vendors.map(v => (
                      <option key={v.id} value={v.id}>{v.name}</option>
                    ))}
                  </select>
                </div>

                <div className="store-filter-col" style={{ flex: '1 1 120px' }}>
                  <label className="store-filter-label">Payment Status</label>
                  <select
                    value={statusFilter}
                    onChange={e => setStatusFilter(e.target.value)}
                    className="store-filter-select"
                  >
                    <option value="All">All Statuses</option>
                    <option value="Paid">Paid</option>
                    <option value="Unpaid">Unpaid</option>
                    <option value="Partial">Partial</option>
                  </select>
                </div>

                <div className="store-filter-col" style={{ flex: '0.9 1 115px' }}>
                  <label className="store-filter-label">From Date</label>
                  <input
                    type="date"
                    value={fromDate}
                    onChange={e => setFromDate(e.target.value)}
                    className="store-filter-input"
                  />
                </div>

                <div className="store-filter-col" style={{ flex: '0.9 1 115px' }}>
                  <label className="store-filter-label">To Date</label>
                  <input
                    type="date"
                    value={toDate}
                    onChange={e => setToDate(e.target.value)}
                    className="store-filter-input"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="card table-container" style={{ borderRadius: 12, border: '1px solid var(--surface-2)', background: 'var(--white)', overflow: 'hidden' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--surface)', borderBottom: '1.5px solid var(--surface-2)', color: 'var(--text-secondary)' }}>
                  <th style={{ padding: '12px 16px', fontWeight: 800 }}>Purchase #</th>
                  <th style={{ padding: '12px 12px', fontWeight: 800 }}>Vendor</th>
                  <th style={{ padding: '12px 12px', fontWeight: 800 }}>Branch</th>
                  <th style={{ padding: '12px 12px', fontWeight: 800 }}>Invoice Date</th>
                  <th style={{ padding: '12px 12px', fontWeight: 800, textAlign: 'right' }}>Total Amount</th>
                  <th style={{ padding: '12px 12px', fontWeight: 800, textAlign: 'center' }}>Payment</th>
                  <th style={{ padding: '12px 16px', fontWeight: 800, textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>
                      <RefreshCw size={24} className="spin" style={{ margin: '0 auto 8px' }} />
                      <div>Loading purchase invoices...</div>
                    </td>
                  </tr>
                ) : filteredPurchases.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>
                      No purchase records found matching the current filters.
                    </td>
                  </tr>
                ) : (
                  filteredPurchases.map((p, idx) => (
                    <tr key={p.id} style={{ borderBottom: '1px solid var(--surface-2)', background: idx % 2 === 0 ? 'var(--white)' : 'rgba(248, 248, 246, 0.5)' }}>
                      <td style={{ padding: '12px 16px' }}>
                        <div style={{ fontWeight: 800, color: 'var(--secondary)' }}>{p.purchase_number}</div>
                        {p.invoice_number && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Inv: {p.invoice_number}</div>}
                      </td>
                      <td style={{ padding: '12px 12px' }}>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{p.vendor_name}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{p.vendor_phone || ''}</div>
                      </td>
                      <td style={{ padding: '12px 12px' }}>
                        <span style={{ fontWeight: 700, color: 'var(--secondary)' }}>{formatBranchLabel(p.branch)}</span>
                      </td>
                      <td style={{ padding: '12px 12px', color: 'var(--text-secondary)' }}>
                        {new Date(p.invoice_date).toLocaleDateString()}
                      </td>
                      <td style={{ padding: '12px 12px', textAlign: 'right', fontWeight: 800, color: 'var(--text-primary)' }}>
                        {BRAND_CURRENCY}{parseFloat(p.total_amount).toFixed(2)}
                      </td>
                      <td style={{ padding: '12px 12px', textAlign: 'center' }}>
                        <span style={{
                          padding: '3px 8px',
                          borderRadius: 12,
                          fontSize: 11,
                          fontWeight: 700,
                          background: p.payment_status === 'Paid' ? '#dcfce7' : '#fee2e2',
                          color: p.payment_status === 'Paid' ? '#166534' : '#991b1b'
                        }}>
                          {p.payment_status} ({p.payment_method})
                        </span>
                      </td>
                      <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                        <button
                          className="btn btn-outline"
                          onClick={() => handleViewDetail(p.id)}
                          style={{ padding: '6px 12px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        >
                          <Eye size={14} /> View
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* TAB 3: SAVED DRAFTS */}
      {purchaseTab === 'drafts' && canCreatePurchase && (
        <div className="card table-container" style={{ borderRadius: 12, border: '1px solid var(--surface-2)', background: 'var(--white)', overflow: 'hidden' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
            <thead>
              <tr style={{ background: 'var(--surface)', borderBottom: '1.5px solid var(--surface-2)', color: 'var(--text-secondary)' }}>
                <th style={{ padding: '12px 16px', fontWeight: 800 }}>Draft #</th>
                <th style={{ padding: '12px 12px', fontWeight: 800 }}>Vendor</th>
                <th style={{ padding: '12px 12px', fontWeight: 800 }}>Branch</th>
                <th style={{ padding: '12px 12px', fontWeight: 800 }}>Categories Done</th>
                <th style={{ padding: '12px 12px', fontWeight: 800, textAlign: 'center' }}>Items</th>
                <th style={{ padding: '12px 12px', fontWeight: 800, textAlign: 'right' }}>Draft Total</th>
                <th style={{ padding: '12px 16px', fontWeight: 800, textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {drafts.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>
                    No saved draft purchases. Use <strong>Save as Draft</strong> or <strong>Save & Next Category</strong> in Add New Purchases.
                  </td>
                </tr>
              ) : (
                drafts.map(d => (
                  <tr key={d.id} style={{ borderBottom: '1px solid var(--surface-2)' }}>
                    <td style={{ padding: '12px 16px', fontWeight: 700, fontFamily: 'monospace' }}>
                      {d.purchase_number}
                      <div style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'inherit' }}>
                        {new Date(d.updated_at || d.created_at).toLocaleString()}
                      </div>
                    </td>
                    <td style={{ padding: '12px 12px', fontWeight: 700 }}>{d.vendor_name}</td>
                    <td style={{ padding: '12px 12px', fontWeight: 700, color: 'var(--secondary)' }}>
                      {formatBranchLabel(d.branch)}
                    </td>
                    <td style={{ padding: '12px 12px', fontSize: 12 }}>
                      {Array.isArray(d.completed_categories) && d.completed_categories.length > 0
                        ? d.completed_categories.map(c => `✓ ${c}`).join(', ')
                        : <span style={{ color: 'var(--text-muted)' }}>In progress</span>}
                    </td>
                    <td style={{ padding: '12px 12px', textAlign: 'center', fontWeight: 700 }}>
                      {d.items_count}
                    </td>
                    <td style={{ padding: '12px 12px', textAlign: 'right', fontWeight: 800 }}>
                      {BRAND_CURRENCY}{parseFloat(d.total_amount || 0).toFixed(2)}
                    </td>
                    <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => handleOpenDraft(d)}
                          className="store-btn store-btn-outline"
                          style={{ height: 30, padding: '0 10px', fontSize: 12 }}
                        >
                          Edit Draft
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCompleteDraftDirectly(d)}
                          className="store-btn store-btn-primary"
                          style={{ height: 30, padding: '0 10px', fontSize: 12 }}
                        >
                          <CheckCircle2 size={13} />
                          <span>Complete Purchase</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteDraft(d)}
                          className="store-action-btn delete"
                          style={{ height: 30, width: 30 }}
                          title="Delete Draft"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* View Purchase Detail Modal */}
      {selectedPurchaseDetail && (
        <div style={{
          position: 'fixed', inset: 0,
          background: 'rgba(0,0,0,0.6)',
          backdropFilter: 'blur(3px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 10000, padding: 20
        }}>
          <div className="card" style={{ maxWidth: 680, width: '100%', padding: 24, borderRadius: 14, background: 'var(--white)', maxHeight: '85vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div>
                <h3 style={{ fontSize: 18, fontWeight: 800, margin: 0 }}>
                  Purchase Invoice: {selectedPurchaseDetail.purchase?.purchase_number}
                </h3>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Invoice #{selectedPurchaseDetail.purchase?.invoice_number || 'N/A'} • {new Date(selectedPurchaseDetail.purchase?.invoice_date).toLocaleDateString()}
                </span>
              </div>
              <button onClick={() => setSelectedPurchaseDetail(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)' }}>
                <X size={20} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, background: 'var(--surface)', padding: 14, borderRadius: 8, fontSize: 13, marginBottom: 18 }}>
              <div>
                <span style={{ color: 'var(--text-secondary)', display: 'block' }}>Vendor:</span>
                <strong>{selectedPurchaseDetail.purchase?.vendor_name}</strong>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{selectedPurchaseDetail.purchase?.vendor_phone}</div>
              </div>
              <div>
                <span style={{ color: 'var(--text-secondary)', display: 'block' }}>Branch:</span>
                <strong>{formatBranchLabel(selectedPurchaseDetail.purchase?.branch)}</strong>
              </div>
            </div>

            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginBottom: 18 }}>
              <thead>
                <tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--surface-2)' }}>
                  <th style={{ padding: '8px 10px', textAlign: 'left' }}>Item</th>
                  <th style={{ padding: '8px 8px', textAlign: 'right' }}>Previous</th>
                  <th style={{ padding: '8px 8px', textAlign: 'right' }}>Received</th>
                  <th style={{ padding: '8px 10px', textAlign: 'right' }}>Total Amount</th>
                </tr>
              </thead>
              <tbody>
                {selectedPurchaseDetail.items?.map((it, idx) => (
                  <React.Fragment key={it.id || idx}>
                    <tr>
                      <td style={{ padding: '8px 10px 2px', fontWeight: 700 }}>
                        {it.item_name}
                        <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{it.item_code}</div>
                      </td>
                      <td style={{ padding: '8px 8px 2px', textAlign: 'right' }}>
                        {it.previous_quantity === null || it.previous_quantity === undefined ? '—' : `${fmtQty(it.previous_quantity)} ${it.unit}`}
                      </td>
                      <td style={{ padding: '8px 8px 2px', textAlign: 'right', fontWeight: 700, color: '#059669' }}>
                        +{fmtQty(it.quantity)} {it.unit}
                      </td>
                      <td style={{ padding: '8px 10px 2px', textAlign: 'right', fontWeight: 700 }}>
                        {BRAND_CURRENCY}{fmtMoney(it.total_price)}
                      </td>
                    </tr>
                    <tr style={{ borderBottom: '1px solid var(--surface-2)' }}>
                      <td colSpan={4} style={{ padding: '2px 10px 8px', textAlign: 'right', color: 'var(--text-secondary)' }}>
                        Per item price: <strong>{BRAND_CURRENCY}{fmtMoney(it.unit_price, 4)}</strong> / {it.unit}
                      </td>
                    </tr>
                  </React.Fragment>
                ))}
              </tbody>
            </table>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--secondary)' }}>
                Total: {BRAND_CURRENCY}{parseFloat(selectedPurchaseDetail.purchase?.total_amount).toFixed(2)}
              </div>
              <button className="btn btn-secondary" onClick={() => setSelectedPurchaseDetail(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add New Item Requisition Modal (auto-attaches selected vendor) */}
      <AddNewItemRequestModal
        isOpen={showNewItemReqModal}
        onClose={() => setShowNewItemReqModal(false)}
        defaultBranch={formBranch || selectedBranch}
        source="Purchases"
        attachedVendor={vendors.find(v => String(v.id) === String(formVendorId)) || null}
      />
    </div>
  );
}
