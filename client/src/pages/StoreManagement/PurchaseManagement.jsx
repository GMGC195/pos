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
  Check,
  ChevronDown,
  Paperclip,
  ScanLine,
  UserPlus
} from 'lucide-react';
import { BRAND_CURRENCY } from '../../branding';
import { getSaudiTodayDate } from '../../utils/timezone';
import { useStore } from '../../contexts/StoreContext';
import { formatBranchLabel, newRequestKey } from './storeUtils';
import AddNewItemRequestModal from './AddNewItemRequestModal';
import InvoiceFiles, { uploadInvoiceFiles } from './InvoiceFiles';
import ScanPurchaseModal from './ScanPurchaseModal';
import SupplierFormModal from './SupplierFormModal';
import { dateText, dateTimeText } from './stockPeriodText';
import useStockSync from './useStockSync';
import { convertLine, editPriceLine, fmtMoney, fmtQty, num, priceLine, purchaseUnits, r2, r3, sameUnit } from './stockMath';

// Quantity and prices of a saved draft line, without the database's trailing zeros. The
// quantity is in the unit it was bought in (buy_unit), or in the stock unit.
const draftPrices = (di, options) => {
  const bought = num(di.purchase_quantity) > 0 && options.find(o => sameUnit(o.unit, di.purchase_unit));
  const quantity = bought ? di.purchase_quantity : di.quantity;
  return {
    buy_unit: bought ? bought.unit : options[options.length - 1].unit,
    quantity: String(num(quantity)),
    total_price: String(num(di.total_price)),
    unit_price: String(priceLine({ quantity, total: di.total_price }).unitPrice),
    price_source: 'total'
  };
};

// The unit a line is bought in, and what its quantity adds to the stock
const buyOption = (line) => {
  const options = line.buy_options || [];
  return options.find(o => sameUnit(o.unit, line.buy_unit)) || options[0] || { unit: line.unit, factor: 1 };
};
const stockQty = (line) => r3(num(line.quantity) * buyOption(line).factor);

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
  // Suppliers, and items that a supplier did not deliver before: only Admin / Developer (the server
  // has the same rule)
  const canAddSupplier = canCreatePurchase && ['admin', 'developer'].includes((user?.role || '').trim().toLowerCase());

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
  // The branch chosen in the top bar. With "All" there, the user picks one here ('' = none yet).
  const [formBranch, setFormBranch] = useState(selectedBranch !== 'All' ? selectedBranch : '');
  const [formInvoiceNumber, setFormInvoiceNumber] = useState('');
  const [formInvoiceDate, setFormInvoiceDate] = useState(() => getSaudiTodayDate());
  const [formPaymentMethod, setFormPaymentMethod] = useState('Cash');
  const [formPaymentStatus, setFormPaymentStatus] = useState('Paid');
  const [formNotes, setFormNotes] = useState('');
  const [showDetails, setShowDetails] = useState(false); // invoice number, date and payment
  const [showAddSupplier, setShowAddSupplier] = useState(false);
  const [showScan, setShowScan] = useState(false);
  const [scanned, setScanned] = useState(null); // { count, approved, skipped } of the scan in this form
  // Invoice pictures / PDFs: chosen but not uploaded yet, and those already saved with the draft
  const [pendingFiles, setPendingFiles] = useState([]);
  const [draftFiles, setDraftFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const branchOfFormRef = useRef(selectedBranch);
  const requestKeyRef = useRef(newRequestKey());
  const touchedRef = useRef(false); // something typed since the last save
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
  const itemsLoadRef = useRef(0);
  const itemsVendorRef = useRef('');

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
      if (branchOfFormRef.current !== selectedBranch) return; // the branch was changed meanwhile
      const { draft, items, attachments } = res.data || {};
      if (draft) {
        applyDraftToForm(draft, items || [], attachments || []);
      }
    } catch (err) {
      console.error('Error restoring active draft:', err);
    }
  };

  const applyDraftToForm = (draft, items = [], attachments = []) => {
    setDraftFiles(attachments);
    setPendingFiles([]);
    touchedRef.current = false;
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

  const reloadItems = () => axios.get('/api/store/items?status=Active').then(r => setStoreItems(r.data || [])).catch(console.error);

  useEffect(() => {
    axios.get('/api/store/vendors?status=Active').then(r => setVendors(r.data || [])).catch(console.error);
    reloadItems();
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

  const paymentDone = formPaymentStatus === 'Paid';

  useEffect(() => {
    fetchPurchases();
    fetchDrafts();
  }, [selectedBranch, vendorFilter, statusFilter, fromDate, toDate]);

  useEffect(() => {
    if (branchOfFormRef.current === selectedBranch) return;
    branchOfFormRef.current = selectedBranch;
    // Another branch: never carry the form or a draft of the previous branch over to it
    resetFormAfterComplete();
    setFormBranch(selectedBranch !== 'All' ? selectedBranch : '');
    restoreActiveDraft();
  }, [selectedBranch]);

  // Automatically load all menu items registered under selected vendor + branch available qty
  const loadVendorItems = async (vendorId, branchName) => {
    const loadId = ++itemsLoadRef.current;
    // Another vendor: the items of the previous one leave the screen at once
    if (itemsVendorRef.current !== String(vendorId)) setLineItems([]);
    itemsVendorRef.current = String(vendorId);
    if (!vendorId || vendorId === 'All' || !branchName) {
      setLineItems([]);
      setLoadingVendorItems(false);
      return;
    }
    setLoadingVendorItems(true);
    try {
      const res = await axios.get(`/api/store/vendors/${vendorId}/items`, {
        params: { branch: branchName }
      });
      if (loadId !== itemsLoadRef.current) return; // the vendor was changed again meanwhile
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
          const buy_options = purchaseUnits(it);
          const typed = draftMatch ? draftPrices(draftMatch, buy_options) : {
            buy_unit: (buy_options.find(o => sameUnit(o.unit, prevMatch?.buy_unit)) || buy_options[0]).unit,
            quantity: prevMatch?.quantity || '', total_price: prevMatch?.total_price || '',
            unit_price: prevMatch?.unit_price || '', price_source: prevMatch?.price_source || 'total'
          };
          return {
            item_id: idStr,
            item_name: it.item_name,
            item_code: it.item_code,
            unit: it.primary_unit || 'KG',
            buy_options,
            category_name: it.category_name || 'Other',
            available_quantity: parseFloat(it.available_quantity) || 0,
            ...typed,
            isFromVendor: true
          };
        });

        // Also append any ad-hoc draft items not in vendor's default list
        Object.values(draftItemsMap).forEach(di => {
          if (!mapped.some(m => m.item_id === String(di.item_id))) {
            const buy_options = purchaseUnits({ ...di, primary_unit: di.primary_unit || di.unit });
            mapped.push({
              item_id: String(di.item_id),
              item_name: di.item_name,
              item_code: di.item_code,
              unit: di.unit || 'KG',
              buy_options,
              category_name: di.category_name || 'Other',
              available_quantity: 0,
              ...draftPrices(di, buy_options),
              isFromVendor: false
            });
          }
        });
        // The lines of a scanned invoice come first
        const fromScan = (m) => (draftItemsMap[m.item_id]?.from_scan ? 0 : 1);
        return mapped.sort((a, b) => fromScan(a) - fromScan(b));
      });
    } catch (err) {
      if (loadId !== itemsLoadRef.current) return;
      console.error('Error loading vendor items:', err);
      toast.error('Failed to load vendor menu items');
    } finally {
      if (loadId === itemsLoadRef.current) setLoadingVendorItems(false);
    }
  };

  useEffect(() => {
    loadVendorItems(formVendorId, formBranch);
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
        buy_options: purchaseUnits(sel),
        buy_unit: purchaseUnits(sel)[0].unit,
        category_name: sel ? (sel.category_name || 'Other') : 'Other',
        available_quantity: 0
      };
      return updated;
    });
  };

  const handleLineChange = (itemObj, field, val) => {
    touchedRef.current = true;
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
      const buy = buyOption(it);
      const converted = !sameUnit(buy.unit, it.unit);
      const p = convertLine({ purchaseQuantity: it.quantity, factor: buy.factor, total: it.total_price, unit: it.unit_price, source: it.price_source });
      return {
        item_id: parseInt(it.item_id, 10),
        quantity: p.quantity,
        ...(converted ? { purchase_unit: buy.unit, purchase_quantity: p.purchaseQuantity, purchase_factor: buy.factor } : {}),
        unit: it.unit,
        total_price: p.totalPrice,
        unit_price: p.purchaseUnitPrice,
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
    const draft = res.data?.draft;
    if (draft?.id) {
      setActiveDraftId(draft.id);
      touchedRef.current = false;
      if (pendingFiles.length > 0) {
        try {
          setDraftFiles(await uploadInvoiceFiles(draft.id, pendingFiles));
          setPendingFiles([]);
        } catch (err) {
          toast.error(`The draft is saved, but not its invoice files: ${err.response?.data?.error || 'no connection'}`);
        }
      }
    }
    fetchDrafts();
    return draft;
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
    if (!formVendorId) { toast.error('Please select a vendor first'); return false; }
    setSavingDraft(true);
    try {
      await persistDraftToServer(completedCategories, activeCategory);
      toast.success('Purchase saved as draft');
      return true;
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save draft');
      return false;
    } finally {
      setSavingDraft(false);
    }
  };

  const resetFormAfterComplete = () => {
    setActiveDraftId(null);
    setCompletedCategories([]);
    setActiveCategory('All');
    setFormInvoiceNumber('');
    setFormInvoiceDate(getSaudiTodayDate());
    setFormPaymentMethod('Cash');
    setFormPaymentStatus('Paid');
    setFormNotes('');
    setShowDetails(false);
    setScanned(null);
    setPendingFiles([]);
    setDraftFiles([]);
    requestKeyRef.current = newRequestKey();
    touchedRef.current = false;
    setLineItems(prev => prev.map(it => ({ ...it, quantity: '', total_price: '', unit_price: '' })));
  };

  // Leaving the page or changing the branch with typed quantities asks first (save as draft /
  // discard / stay), like Stock Entry
  const { registerUnsavedGuard } = storeContext;
  const guardRef = useRef({});
  guardRef.current = { saveDraft: handleSaveAsDraft, reset: resetFormAfterComplete };
  useEffect(() => registerUnsavedGuard({
    label: 'Purchase',
    hasChanges: () => touchedRef.current,
    saveDraft: () => guardRef.current.saveDraft(),
    discard: () => guardRef.current.reset()
  }), [registerUnsavedGuard]);

  const addFiles = (files) => { touchedRef.current = true; setPendingFiles(prev => [...prev, ...files]); };

  // Invoice files of an already saved purchase (its details are open)
  const changeSavedFiles = async (work) => {
    setUploading(true);
    try {
      const attachments = await work();
      setSelectedPurchaseDetail(prev => (prev ? { ...prev, attachments, unsentFiles: [] } : prev));
      fetchPurchases();
    } catch (err) {
      toast.error(err.response?.data?.error || 'The invoice files could not be changed');
    } finally {
      setUploading(false);
    }
  };
  const addSavedFiles = (id, files) => changeSavedFiles(() => uploadInvoiceFiles(id, files));
  const removeSavedFile = (file) => {
    if (!window.confirm(`Remove ${file.file_name} from this purchase?`)) return;
    changeSavedFiles(async () => (await axios.delete(`/api/store/purchases/attachments/${file.id}`)).data.attachments);
  };
  const removeDraftFile = async (file) => {
    if (!window.confirm(`Remove ${file.file_name} from this draft?`)) return;
    try {
      setDraftFiles((await axios.delete(`/api/store/purchases/attachments/${file.id}`)).data.attachments);
    } catch (err) {
      toast.error(err.response?.data?.error || 'The file could not be removed');
    }
  };

  // The checked rows of a scanned invoice fill the form; it is saved with Confirm Purchase like
  // any other purchase
  const applyScan = ({ vendorId, files, number, date, lines, approved, skipped }) => {
    setShowScan(false);
    setScanned({ count: lines.length, approved, skipped });
    setPendingFiles(files);
    setFormInvoiceNumber(number);
    if (date) setFormInvoiceDate(date);
    setShowDetails(true);
    setActiveCategory('All');
    touchedRef.current = true;
    pendingDraftItemsRef.current = lines;
    if (String(vendorId) === String(formVendorId)) loadVendorItems(vendorId, formBranch); else setFormVendorId(String(vendorId));
  };

  const handleSupplierAdded = (vendor) => {
    setShowAddSupplier(false);
    setVendors(prev => [...prev, vendor]);
    const serves = !Array.isArray(vendor.branches) || vendor.branches.includes(formBranch);
    if (!serves) { toast(`${vendor.name} does not serve ${formatBranchLabel(formBranch)}, so it is not offered here.`); return; }
    setFormVendors(prev => [...prev, vendor].sort((a, b) => a.name.localeCompare(b.name)));
    // A purchase that is being typed keeps its supplier
    if (!touchedRef.current && !activeDraftId) setFormVendorId(String(vendor.id));
    setPurchaseTab('add');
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

    // Buying an item that the supplier did not have adds it to the supplier's items
    const added = activeLines.filter(it => !it.isFromVendor).map(it => it.item_name);
    const vendorName = formVendors.find(v => String(v.id) === String(formVendorId))?.name || draftVendorName || 'this vendor';
    if (added.length > 0 && !window.confirm(`These items are not allowed for ${vendorName} yet:\n\n${added.join('\n')}\n\nAllow them for this vendor and save the purchase?`)) return undefined;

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
          items: formattedItems,
          request_key: requestKeyRef.current
        });
        saved = res.data.purchase;
        toast.success(res.data.message || 'Purchase saved successfully');
      }

      // The purchase is saved; a failed upload is offered again in its details
      let unsentFiles = [];
      if (saved?.id && pendingFiles.length > 0) {
        try {
          await uploadInvoiceFiles(saved.id, pendingFiles);
        } catch (err) {
          unsentFiles = pendingFiles;
          toast.error(`The purchase is saved, but not its invoice files: ${err.response?.data?.error || 'no connection'}`);
        }
      }
      resetFormAfterComplete();
      refreshBranchStock();
      await Promise.all([fetchPurchases(), fetchDrafts()]);
      if (onPurchaseCreated) onPurchaseCreated();
      setPurchaseTab('list');
      // Show Previous / Received / Total / Per Item of what was just saved
      if (saved?.id) handleViewDetail(saved.id, unsentFiles);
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
        applyDraftToForm(res.data.draft, res.data.items || [], res.data.attachments || []);
      } else {
        applyDraftToForm(draft, []);
      }
      setPurchaseTab('add');
      toast.success(`Loaded draft ${draft.purchase_number}`);
    } catch {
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

  const handleViewDetail = async (id, unsentFiles = []) => {
    try {
      const res = await axios.get(`/api/store/purchases/${id}`);
      setSelectedPurchaseDetail({ ...res.data, unsentFiles });
    } catch {
      toast.error('Failed to load purchase details');
    }
  };

  // With the details closed, anything different from the defaults is still visible
  const detailsSummary = [
    formInvoiceNumber && `Invoice ${formInvoiceNumber}`,
    formInvoiceDate && formInvoiceDate !== getSaudiTodayDate() && dateText(formInvoiceDate),
    (formPaymentStatus !== 'Paid' || formPaymentMethod !== 'Cash') && `${formPaymentStatus} (${formPaymentMethod})`
  ].filter(Boolean).join(' • ');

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
      {/* Tabs, vendor and the form's buttons in one row */}
      <div className="store-card purchase-bar">
        <div className="store-tabs">
          {canCreatePurchase && (
            <button
              type="button"
              onClick={() => setPurchaseTab('add')}
              className={`store-tab-btn ${purchaseTab === 'add' ? 'active' : ''}`}
            >
              <Plus size={15} />
              <span>Add New Purchase</span>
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
        {purchaseTab === 'add' && canCreatePurchase && (
          <select
            value={formVendorId}
            onChange={e => {
              if (touchedRef.current && !window.confirm('Change the vendor? The quantities typed for this vendor are not saved.')) return;
              touchedRef.current = pendingFiles.length > 0;
              setFormVendorId(e.target.value);
              setActiveDraftId(null);
              setDraftFiles([]);
              setCompletedCategories([]);
              setActiveCategory('All');
            }}
            required
            disabled={!formBranch}
            aria-label="Vendor"
            form="purchase-form"
            className="store-form-select purchase-vendor"
          >
            <option value="">{!formBranch ? 'Choose the branch first' : (formVendors.length ? 'Select Vendor...' : 'No supplier assigned to this branch')}</option>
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
        )}
          <div className="purchase-bar-actions">
            {canCreatePurchase && purchaseTab === 'add' && (
              <button
                type="button" className="store-btn store-btn-outline purchase-scan-btn" disabled={!formBranch} onClick={() => setShowScan(true)}
                title={formBranch ? 'Read the items, quantities and prices from a picture or PDF of the invoice' : 'Choose the branch first'}
              >
                <ScanLine size={15} /> <span>Add Stock Using OCR</span>
              </button>
            )}
            {canCreatePurchase && canAddSupplier && (
              <button type="button" className="store-btn store-btn-outline" title="Add Supplier" aria-label="Add Supplier" onClick={() => setShowAddSupplier(true)}>
                <UserPlus size={15} /> <span>Add Supplier</span>
              </button>
            )}
            {canCreatePurchase && purchaseTab === 'add' && (
              <button type="button" className="store-btn store-btn-outline" aria-label={showDetails ? 'Hide Details' : 'Add More Details'} aria-expanded={showDetails} aria-controls="purchase-details" onClick={() => setShowDetails(v => !v)}>
                <ChevronDown size={15} style={{ transform: showDetails ? 'rotate(180deg)' : 'none' }} /> <span>{showDetails ? 'Hide Details' : 'Add More Details'}</span>
              </button>
            )}
            <button type="button" onClick={() => { fetchPurchases(); fetchDrafts(); }} disabled={loading} className="store-btn-icon" title="Refresh Purchases">
              <RefreshCw size={15} className={loading ? 'spin' : ''} />
            </button>
          </div>
      </div>

      {/* TAB 1: ADD NEW PURCHASES */}
      {purchaseTab === 'add' && canCreatePurchase && (
        <form id="purchase-form" className="purchase-form" onSubmit={handleSubmitPurchase}>
          {/* Open draft, branch (when all are selected) and the optional details */}
          {(activeDraftId || selectedBranch === 'All' || showDetails || detailsSummary) && (
          <div className="store-card purchase-head">
            {activeDraftId && (
              <div style={{
                padding: '6px 12px',
                borderRadius: 8,
                background: 'rgba(244, 180, 0, 0.14)',
                border: '1px solid var(--primary)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 12
              }}>
                <span>
                  <strong>Saved draft</strong> is open{completedCategories.length > 0 ? ` (${completedCategories.length} categories done)` : ''}.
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

            {selectedBranch === 'All' && (
              <div className="purchase-branch">
                <span>Purchase for branch:</span>
                {branches.map(b => (
                  <button key={b} type="button" aria-pressed={formBranch === b} disabled={!!activeDraftId && formBranch !== b} onClick={() => setFormBranch(b)}>{formatBranchLabel(b)}</button>
                ))}
              </div>
            )}

              {!showDetails && detailsSummary && (
                <button type="button" className="se-link purchase-details-summary" onClick={() => setShowDetails(true)}>{detailsSummary}</button>
              )}

            {showDetails && (
            <div id="purchase-details" className="purchase-head-grid">
              <div>
                <label className="store-form-label">Invoice Date *</label>
                <input
                  type="date"
                  aria-label="Invoice Date"
                  value={formInvoiceDate}
                  onChange={e => setFormInvoiceDate(e.target.value)}
                  required
                  className="store-form-input"
                />
              </div>

              <div>
                <label className="store-form-label">Invoice Number</label>
                <input
                  type="text"
                  placeholder="e.g. INV-90412"
                  aria-label="Invoice Number"
                  value={formInvoiceNumber}
                  onChange={e => setFormInvoiceNumber(e.target.value)}
                  className="store-form-input"
                />
              </div>

              <div>
                <label className="store-form-label">Payment Method</label>
                <select
                  aria-label="Payment Method"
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
                  aria-label="Payment Status"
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
            )}
          </div>
          )}

          {scanned && (
            <div className="store-card scan-summary" role="status">
              <p><strong>From the scanned invoice: {scanned.count} {scanned.count === 1 ? 'item' : 'items'}.</strong> Check them, then press Confirm Purchase.</p>
              {scanned.approved.length > 0 && <p>New for this vendor: {scanned.approved.join(', ')}</p>}
              {scanned.skipped.length > 0 && <p>Skipped: {scanned.skipped.join(', ')}</p>}
            </div>
          )}

          {/* Category-Wise Switchable Filter Pills */}
          {formVendorId && vendorCategories.length > 0 && (
            <div className="store-card purchase-cat-card">
              <div className="purchase-cat-pills" style={{ display: 'flex', alignItems: 'center', gap: 8, overflowX: 'auto', flexWrap: 'wrap' }}>
                <span className="purchase-cat-label" style={{ fontSize: 11, fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', marginRight: 4 }}>
                  Categories:
                </span>
                <button
                  type="button"
                  onClick={() => setActiveCategory('All')}
                  style={{
                    padding: '4px 12px',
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
                        padding: '4px 12px',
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
            <div className="purchase-items-head">
              <h3>
                Receiving{formBranch ? ` in ${formatBranchLabel(formBranch)}` : ''}{activeCategory !== 'All' ? ` — ${activeCategory}` : ''}
              </h3>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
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
                {canAddSupplier && <button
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
                </button>}
              </div>
            </div>

            {/* Desktop Column Headers */}
            <div className="purchase-entry-header">
              <div className="pe-item">Item Name</div>
              <div className="pe-buy">Unit</div>
              <div className="pe-qty">Receive Quantity</div>
              <div className="pe-total">Total Price ({BRAND_CURRENCY.trim()})</div>
              <div className="pe-unit">Per Unit Price ({BRAND_CURRENCY.trim()})</div>
            </div>

            {/* Rows */}
            <div>
              {loadingVendorItems ? (
                <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  <RefreshCw size={20} className="spin" style={{ margin: '0 auto 8px' }} />
                  <div>Loading vendor items...</div>
                </div>
              ) : !formVendorId ? (
                <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
                  Select a <strong>Vendor</strong> above to show all of its items.
                </div>
              ) : displayedLineItems.length === 0 ? (
                <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
                  This vendor has no items here. Use <strong>Add New Item</strong>{canAddSupplier && <>, <strong>Add Row</strong></>}, or another category.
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
                              {line.item_code} • {line.category_name}
                            </div>
                          </div>
                        ) : (
                          <div>
                            <label className="purchase-mobile-label">Item</label>
                            <select
                              value={line.item_id}
                              onChange={e => handleItemSelect(e.target.value, lineIdxInAll)}
                              className="store-form-select"
                              style={{ fontSize: 13 }}
                            >
                              <option value="">Select Item...</option>
                              {storeItems.map(it => (
                                <option key={it.id} value={it.id}>
                                  {it.name} ({it.item_code}) — {fmtQty(branchStock[String(it.id)])} {it.primary_unit} in stock
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>

                      <div className="pe-buy">
                        {(line.buy_options || []).length > 1 ? (
                          <select
                            value={buyOption(line).unit}
                            onChange={e => handleLineChange(line, 'buy_unit', e.target.value)}
                            className="store-form-select pe-buy-unit"
                            aria-label={`Unit bought ${line.item_name || ''}`}
                          >
                            {line.buy_options.map(o => <option key={o.unit} value={o.unit}>{o.unit}</option>)}
                          </select>
                        ) : <span className="unit-badge">{line.unit}</span>}
                      </div>
                      <label className="pe-qty">
                        <span className="pe-previous">Previous: <strong>{fmtQty(previousQty)} {line.unit}</strong></span>
                        <span className="purchase-mobile-label">Receive Qty</span>
                        <input
                          type="number" inputMode="decimal" step="any" min="0" placeholder="0"
                          value={line.quantity}
                          onChange={e => handleLineChange(line, 'quantity', e.target.value)}
                          className="store-form-input"
                          aria-label={`Receive quantity ${line.item_name || ''}`}
                          style={{ fontWeight: qty > 0 ? 700 : 400, borderColor: qty > 0 ? '#10b981' : undefined }}
                        />
                      </label>
                      <label className="pe-total">
                        <span className="purchase-mobile-label">Total Price</span>
                        <input
                          type="number" inputMode="decimal" step="any" min="0" placeholder="0.00"
                          value={line.total_price}
                          onChange={e => handleLineChange(line, 'total_price', e.target.value)}
                          className="store-form-input"
                          aria-label={`Total price ${line.item_name || ''}`}
                          style={{ fontWeight: total > 0 ? 700 : 400 }}
                        />
                      </label>
                      <label className="pe-unit">
                        <span className="purchase-mobile-label">Price / {buyOption(line).unit}</span>
                        <input
                          type="number" inputMode="decimal" step="any" min="0" placeholder="0.00"
                          value={line.unit_price}
                          onChange={e => handleLineChange(line, 'unit_price', e.target.value)}
                          className="store-form-input"
                          aria-label={`Per unit price ${line.item_name || ''}`}
                          style={{ fontWeight: num(line.unit_price) > 0 ? 700 : 400 }}
                        />
                      </label>
                      {qty > 0 && (
                        <div className="pe-after">
                          {buyOption(line).factor !== 1 && (
                            <span className="pe-converted">{fmtQty(qty)} {buyOption(line).unit} × {Number(buyOption(line).factor)} = <strong>{fmtQty(stockQty(line))} {line.unit}</strong> • </span>
                          )}
                          Stock after: <strong>{fmtQty(r3(previousQty + stockQty(line)))} {line.unit}</strong>
                        </div>
                      )}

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

            {formVendorId && (
              <div className="purchase-invoice">
                <strong><Paperclip size={14} /> Invoice</strong>
                <InvoiceFiles
                  saved={draftFiles} pending={pendingFiles} onAdd={addFiles}
                  onRemovePending={f => setPendingFiles(prev => prev.filter(x => x !== f))}
                  onRemoveSaved={removeDraftFile} busy={saving || savingDraft}
                />
                {pendingFiles.length + draftFiles.length > 0 && (
                  <button type="button" className="se-link" onClick={() => setShowScan(true)}><ScanLine size={14} /> Add Stock Using OCR</button>
                )}
              </div>
            )}

            {/* Footer Totals & Action Buttons */}
            <div className="purchase-footer" style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
              padding: '8px 12px',
              background: 'var(--surface, #f9fafb)',
              borderTop: '1px solid var(--surface-2, #e5e7eb)'
            }}>
              <div className="purchase-footer-total" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                <span>Items: <strong>{formTotals.activeCount}</strong></span>{' '}
                <span>Total: <strong style={{ fontSize: 16, color: 'var(--secondary)' }}>{BRAND_CURRENCY} {fmtMoney(formTotals.grandTotal)}</strong></span>
                {!paymentDone && (
                  <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 800, color: '#92400e', background: '#fef3c7', padding: '2px 8px', borderRadius: 10 }}>
                    {formPaymentStatus}: added to the vendor balance
                  </span>
                )}
              </div>

              <div className="purchase-footer-actions" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={savingDraft || !formVendorId}
                  onClick={handleSaveAsDraft}
                  title="Save as draft"
                  className="store-btn store-btn-secondary"
                  style={{ padding: '10px 16px', fontWeight: 700 }}
                >
                  <Save size={15} />
                  <span>Draft</span>
                </button>

                {vendorCategories.length > 0 && (
                  <button
                    type="button"
                    disabled={savingDraft || !formVendorId}
                    onClick={handleSaveAndNextCategory}
                    title="Save as draft and open the next category"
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
                    <span>Next</span>
                    <ArrowRight size={15} />
                  </button>
                )}

                <button
                  type="submit"
                  disabled={saving || savingDraft}
                  className="store-btn store-btn-primary"
                  style={{ padding: '10px 22px', fontWeight: 800 }}
                >
                  {saving ? <RefreshCw size={15} className="spin" /> : <CheckCircle2 size={15} />}
                  <span>{saving ? 'Saving...' : 'Confirm Purchase'}</span>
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

          <div className="card table-container isl-table-wrap" style={{ borderRadius: 12, border: '1px solid var(--surface-2)', background: 'var(--white)', overflow: 'hidden' }}>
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
                        {(p.invoice_number || p.attachments_count > 0) && (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            {p.invoice_number && `Inv: ${p.invoice_number} `}
                            {p.attachments_count > 0 && <span title="Invoice files"><Paperclip size={11} /> {p.attachments_count}</span>}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '12px 12px' }}>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{p.vendor_name}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{p.vendor_phone || ''}</div>
                      </td>
                      <td style={{ padding: '12px 12px' }}>
                        <span style={{ fontWeight: 700, color: 'var(--secondary)' }}>{formatBranchLabel(p.branch)}</span>
                      </td>
                      <td style={{ padding: '12px 12px', color: 'var(--text-secondary)' }}>
                        {dateText(p.invoice_date)}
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
          <div className="isl-cards">
            {loading && <div className="monthly-empty">Loading purchases…</div>}
            {!loading && filteredPurchases.length === 0 && <div className="monthly-empty">No purchases match.</div>}
            {!loading && filteredPurchases.map(p => (
              <button type="button" key={p.id} className="monthly-card pit-card ih-card" onClick={() => handleViewDetail(p.id)}>
                <span className="ih-card-main">
                  <strong>{p.vendor_name}</strong>
                  <span className="pit-sub">{dateText(p.invoice_date)} • {formatBranchLabel(p.branch)} • {p.purchase_number}</span>
                  {(p.invoice_number || p.attachments_count > 0) && (
                    <span className="pit-sub">
                      {p.invoice_number && `Inv ${p.invoice_number} `}{p.attachments_count > 0 && <><Paperclip size={11} /> {p.attachments_count}</>}
                    </span>
                  )}
                </span>
                <span className="ih-card-qty">
                  <strong>{BRAND_CURRENCY}{fmtMoney(p.total_amount)}</strong>
                  <span className={`stx-type ${p.payment_status === 'Paid' ? 'is-receiving' : 'is-consumption'}`}>{p.payment_status}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      {/* TAB 3: SAVED DRAFTS */}
      {purchaseTab === 'drafts' && canCreatePurchase && (
        <>
        <div className="card table-container isl-table-wrap" style={{ borderRadius: 12, border: '1px solid var(--surface-2)', background: 'var(--white)', overflow: 'hidden' }}>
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
                    No saved draft purchases. Use <strong>Draft</strong> or <strong>Next</strong> in Add New Purchase.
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
        <div className="isl-cards">
          {drafts.length === 0 && <div className="monthly-empty">No saved drafts.</div>}
          {drafts.map(d => (
            <div key={d.id} className="monthly-card">
              <div className="monthly-card-head">
                <div style={{ minWidth: 0 }}>
                  <strong>{d.vendor_name}</strong>
                  <div className="pit-sub">{formatBranchLabel(d.branch)} • {d.items_count} item(s) • {dateTimeText(d.updated_at || d.created_at)}</div>
                </div>
                <strong>{BRAND_CURRENCY}{fmtMoney(d.total_amount)}</strong>
              </div>
              <div className="purchase-draft-actions">
                <button type="button" className="store-btn store-btn-outline" onClick={() => handleOpenDraft(d)}>Edit</button>
                <button type="button" className="store-btn store-btn-primary" onClick={() => handleCompleteDraftDirectly(d)}><CheckCircle2 size={14} /> Complete</button>
                <button type="button" className="store-action-btn delete" onClick={() => handleDeleteDraft(d)} aria-label={`Delete draft of ${d.vendor_name}`}><Trash2 size={15} /></button>
              </div>
            </div>
          ))}
        </div>
        </>
      )}

      {/* View Purchase Detail Modal */}
      {selectedPurchaseDetail && (
        <div className="store-modal-overlay store-sheet-overlay" onClick={uploading ? undefined : () => setSelectedPurchaseDetail(null)}>
          <div className="store-modal-dialog store-sheet purchase-detail" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
            <div className="store-modal-header">
              <div style={{ minWidth: 0 }}>
                <h3 className="store-modal-title">Purchase {selectedPurchaseDetail.purchase?.purchase_number}</h3>
                <div className="pit-sub">
                  {[dateText(selectedPurchaseDetail.purchase.invoice_date), selectedPurchaseDetail.purchase.invoice_number && `Invoice ${selectedPurchaseDetail.purchase.invoice_number}`,
                    `${selectedPurchaseDetail.purchase.payment_status} (${selectedPurchaseDetail.purchase.payment_method})`].filter(Boolean).join(' • ')}
                </div>
              </div>
              <button type="button" className="store-modal-close" title="Close" disabled={uploading} onClick={() => setSelectedPurchaseDetail(null)}><X size={20} /></button>
            </div>
            <div className="store-modal-body">

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, background: 'var(--surface)', padding: 14, borderRadius: 8, fontSize: 13, marginBottom: 18 }}>
              <div>
                <span style={{ color: 'var(--text-secondary)', display: 'block' }}>Vendor:</span>
                <strong>{selectedPurchaseDetail.purchase?.vendor_name}</strong>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{selectedPurchaseDetail.purchase?.vendor_phone}</div>
              </div>
              <div>
                <span style={{ color: 'var(--text-secondary)', display: 'block' }}>Branch:</span>
                <strong>{formatBranchLabel(selectedPurchaseDetail.purchase?.branch)}</strong>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>By {selectedPurchaseDetail.purchase.received_by_name || '—'}, {dateTimeText(selectedPurchaseDetail.purchase.created_at)}</div>
              </div>
            </div>

            <div className="pd-items">
              {selectedPurchaseDetail.items?.map((it, idx) => (
                <div key={it.id || idx} className="pd-item">
                  <div className="pd-line">
                    <strong>{it.item_name}</strong>
                    <strong>{BRAND_CURRENCY}{fmtMoney(it.total_price)}</strong>
                  </div>
                  <div className="pd-line">
                    <span>
                      {it.previous_quantity !== null && it.previous_quantity !== undefined && <>Previous: {fmtQty(it.previous_quantity)} {it.unit} • </>}
                      Received: <strong className="is-in">+{fmtQty(it.quantity)} {it.unit}</strong>
                      {num(it.purchase_quantity) > 0 && ` (${fmtQty(it.purchase_quantity)} ${it.purchase_unit} × ${Number(it.purchase_factor)})`}
                    </span>
                    <span>
                      {num(it.purchase_quantity) > 0 && <>{BRAND_CURRENCY}{fmtMoney(num(it.total_price) / num(it.purchase_quantity), 4)} / {it.purchase_unit} • </>}
                      {BRAND_CURRENCY}{fmtMoney(it.unit_price, 4)} / {it.unit}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <section className="purchase-invoice is-detail">
              <strong><Paperclip size={14} /> Invoice</strong>
              {selectedPurchaseDetail.attachments.length === 0 && selectedPurchaseDetail.unsentFiles.length === 0 && !canCreatePurchase && <span className="pit-sub">No invoice files.</span>}
              <InvoiceFiles
                saved={selectedPurchaseDetail.attachments} pending={selectedPurchaseDetail.unsentFiles} busy={uploading}
                onAdd={canCreatePurchase ? files => addSavedFiles(selectedPurchaseDetail.purchase.id, files) : undefined}
                onRemoveSaved={canCreatePurchase ? removeSavedFile : undefined}
              />
              {selectedPurchaseDetail.unsentFiles.length > 0 && (
                <button type="button" className="store-btn store-btn-primary" disabled={uploading} onClick={() => addSavedFiles(selectedPurchaseDetail.purchase.id, selectedPurchaseDetail.unsentFiles)}>
                  Upload the {selectedPurchaseDetail.unsentFiles.length} file(s) again
                </button>
              )}
            </section>
            </div>

            <div className="store-modal-footer" style={{ justifyContent: 'space-between' }}>
              <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--secondary)' }}>
                Total: {BRAND_CURRENCY}{parseFloat(selectedPurchaseDetail.purchase?.total_amount).toFixed(2)}
              </div>
              <button type="button" className="store-btn store-btn-secondary" disabled={uploading} onClick={() => setSelectedPurchaseDetail(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddSupplier && <SupplierFormModal onClose={() => setShowAddSupplier(false)} onSaved={handleSupplierAdded} />}

      {/* Add New Item Requisition Modal (auto-attaches selected vendor) */}
      {showScan && (
        <ScanPurchaseModal
          branch={formBranch} vendors={formVendors} vendorId={formVendorId} items={storeItems} canAllow={canAddSupplier}
          savedFiles={draftFiles} pendingFiles={pendingFiles} invoice={{ number: formInvoiceNumber, date: formInvoiceDate }}
          onClose={() => setShowScan(false)} onApply={applyScan} reloadItems={reloadItems}
          onVendorCreated={v => { setVendors(prev => [...prev, v]); if (!Array.isArray(v.branches) || v.branches.includes(formBranch)) setFormVendors(prev => [...prev, v].sort((a, b) => a.name.localeCompare(b.name))); }}
        />
      )}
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
