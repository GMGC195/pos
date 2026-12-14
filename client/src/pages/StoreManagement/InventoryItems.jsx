import React, { useState, useEffect, useMemo, useRef } from 'react';
import axios from '../../api';
import toast from 'react-hot-toast';
import { 
  Package, 
  Plus, 
  Search, 
  Filter, 
  Edit3, 
  Trash2, 
  Download, 
  Upload, 
  FileSpreadsheet, 
  AlertTriangle, 
  CheckCircle2, 
  Eye, 
  RefreshCw, 
  Layers,
  ArrowUpDown,
  X,
  ExternalLink,
  ShieldCheck,
  Building2
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { BRAND_CURRENCY } from '../../branding';
import BranchCheckboxes from './BranchCheckboxes';
import { CANONICAL_BRANCHES, branchesOf, findUnit, subUnitText } from './storeUtils';

// Name fields and their language codes (automatic translation)
const NAME_FIELDS = { name: 'en', urdu_name: 'ur', arabic_name: 'ar' };

export default function InventoryItems({ user }) {
  const [items, setItems] = useState([]);
  const [categories, setCategories] = useState([]);
  const [units, setUnits] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [menuItems, setMenuItems] = useState([]);
  const [vendorError, setVendorError] = useState('');
  const [loading, setLoading] = useState(false);

  // Filters
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedVendor, setSelectedVendor] = useState('All');
  const [statusFilter, setStatusFilter] = useState('Active');

  // Add / Edit Modal state
  const [showModal, setShowModal] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [formData, setFormData] = useState({
    item_code: '',
    name: '',
    urdu_name: '',
    arabic_name: '',
    category_id: '',
    primary_unit: 'kg',
    secondary_unit: '',
    unit_conversion_ratio: 1,
    default_vendor_id: '',
    branches: [...CANONICAL_BRANCHES],
    menu_item_ids: [],
    min_stock_level: 5,
    reorder_quantity: 10,
    last_purchase_price: 0,
    notes: '',
    status: 'Active'
  });
  const [submitting, setSubmitting] = useState(false);
  // ---------------------------------------------------------------------------------
  // Item names in English / Urdu / Arabic with automatic translation.
  // Typing a name translates it into the other two fields, but a field the user typed or
  // corrected by hand is never overwritten; the same text is never translated twice.
  // ---------------------------------------------------------------------------------
  const nameOriginRef = useRef({ name: null, urdu_name: null, arabic_name: null }); // 'manual' | 'auto' | null
  const lastTranslatedRef = useRef({});
  const translateTimerRef = useRef(null);
  const formDataRef = useRef(formData);
  formDataRef.current = formData;
  const [translating, setTranslating] = useState({});
  const [translateNote, setTranslateNote] = useState('');

  const resetNameTracking = (data) => {
    const origin = {};
    Object.keys(NAME_FIELDS).forEach(f => { origin[f] = data && String(data[f] || '').trim() ? 'manual' : null; });
    nameOriginRef.current = origin;
    lastTranslatedRef.current = {};
    if (translateTimerRef.current) clearTimeout(translateTimerRef.current);
    setTranslating({});
    setTranslateNote('');
  };

  const runTranslation = async (sourceField, text) => {
    const clean = String(text || '').trim();
    if (!clean) return;
    if (lastTranslatedRef.current[sourceField] === clean) return; // nothing new to translate
    const targets = Object.keys(NAME_FIELDS).filter(f => f !== sourceField &&
      (nameOriginRef.current[f] !== 'manual' || !String(formDataRef.current[f] || '').trim()));
    if (targets.length === 0) return;
    lastTranslatedRef.current[sourceField] = clean;
    setTranslating(prev => ({ ...prev, ...Object.fromEntries(targets.map(t => [t, true])) }));
    setTranslateNote('');
    try {
      const res = await axios.post('/api/store/translate', {
        text: clean,
        source: NAME_FIELDS[sourceField],
        targets: targets.map(t => NAME_FIELDS[t])
      });
      // Ignore a late answer when the source text has changed meanwhile
      if (String(formDataRef.current[sourceField] || '').trim() !== clean) return;
      const tr = res.data?.translations || {};
      const updates = {};
      targets.forEach(t => {
        const val = tr[NAME_FIELDS[t]];
        if (val && nameOriginRef.current[t] !== 'manual') {
          updates[t] = val;
          nameOriginRef.current[t] = 'auto';
        }
      });
      if (Object.keys(updates).length) setFormData(prev => ({ ...prev, ...updates }));
      if (res.data?.errors && Object.keys(res.data.errors).length) {
        setTranslateNote('Some translations were unavailable; please type them manually.');
      }
    } catch (err) {
      lastTranslatedRef.current[sourceField] = null; // allow a retry on the next change
      setTranslateNote(err.response?.data?.error || 'Automatic translation is unavailable right now; you can type the names manually.');
    } finally {
      setTranslating(prev => ({ ...prev, ...Object.fromEntries(targets.map(t => [t, false])) }));
    }
  };

  const handleNameChange = (field, value) => {
    setFormData(prev => ({ ...prev, [field]: value }));
    nameOriginRef.current = { ...nameOriginRef.current, [field]: value.trim() ? 'manual' : null };
    if (translateTimerRef.current) clearTimeout(translateTimerRef.current);
    if (value.trim()) {
      translateTimerRef.current = setTimeout(() => runTranslation(field, value), 800);
    }
  };

  useEffect(() => () => { if (translateTimerRef.current) clearTimeout(translateTimerRef.current); }, []);

  // ---------------------------------------------------------------------------------
  // Branches, vendors and menu items
  // ---------------------------------------------------------------------------------
  const formBranches = Array.isArray(formData.branches) ? formData.branches : CANONICAL_BRANCHES;
  // Only vendors that serve at least one of the item's branches
  const vendorsForBranches = useMemo(
    () => vendors.filter(v => (v.status || 'Active') !== 'Inactive' && branchesOf(v).some(b => formBranches.includes(b))),
    [vendors, formBranches]
  );

  const handleBranchesChange = (next) => {
    setFormData(prev => {
      const stillOk = (vid) => {
        const v = vendors.find(x => String(x.id) === String(vid));
        return v && branchesOf(v).some(b => next.includes(b));
      };
      const updates = { branches: next };
      if (prev.default_vendor_id && !stillOk(prev.default_vendor_id)) {
        updates.default_vendor_id = '';
        toast('The selected vendor does not serve these branches; please select a vendor again.', { icon: 'ℹ️' });
      }
      if (Array.isArray(prev.vendor_ids)) updates.vendor_ids = prev.vendor_ids.filter(stillOk);
      return { ...prev, ...updates };
    });
  };

  const [menuSearch, setMenuSearch] = useState('');
  const visibleMenuItems = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    return q ? menuItems.filter(m => `${m.name} ${m.category_name || ''}`.toLowerCase().includes(q)) : menuItems;
  }, [menuItems, menuSearch]);

  const selectedUnit = findUnit(units, formData.primary_unit);


  // Import Modal state
  const [showImportModal, setShowImportModal] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef(null);

  // Delete modal state
  const [deletingItem, setDeletingItem] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const isAdminOrDev = useMemo(() => {
    const role = (user?.role || '').toLowerCase();
    return ['admin', 'developer'].includes(role);
  }, [user]);

  // Load auxiliary data (categories, units, vendors)
  const fetchAuxData = async () => {
    try {
      const [catsRes, unitsRes, vensRes, menuRes] = await Promise.all([
        axios.get('/api/store/locations/categories'),
        axios.get('/api/store/locations/units'),
        axios.get('/api/store/vendors'),
        axios.get('/api/store/items/menu-items').catch(() => ({ data: [] }))
      ]);
      setCategories(catsRes.data || []);
      setUnits(unitsRes.data || []);
      setVendors(vensRes.data || []);
      setMenuItems(menuRes.data || []);
    } catch (err) {
      console.error('Error fetching categories or units:', err);
    }
  };

  // Load store items catalog
  const fetchItems = async () => {
    setLoading(true);
    try {
      const params = {};
      if (selectedCategory !== 'All') params.category_id = selectedCategory;
      if (selectedVendor !== 'All') params.vendor_id = selectedVendor;
      if (statusFilter !== 'All') params.status = statusFilter;
      if (search.trim()) params.search = search.trim();

      const res = await axios.get('/api/store/items', { params });
      setItems(res.data || []);
    } catch (err) {
      console.error('Error fetching store items:', err);
      toast.error('Failed to load store items');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAuxData();
  }, []);

  useEffect(() => {
    fetchItems();
  }, [selectedCategory, selectedVendor, statusFilter]);

  // Open modal for new item
  const handleAddNew = async () => {
    setEditingItem(null);
    setVendorError('');
    setMenuSearch('');
    resetNameTracking(null);
    try {
      const res = await axios.get('/api/store/items/next-code');
      setFormData({
        item_code: res.data.nextCode || 'STR-1001',
        name: '',
        urdu_name: '',
        arabic_name: '',
        category_id: categories.length > 0 ? categories[0].id : '',
        primary_unit: units.length > 0 ? units[0].short_code : 'kg',
        secondary_unit: '',
        unit_conversion_ratio: 1,
        default_vendor_id: '',
        vendor_ids: [],
        branches: [...CANONICAL_BRANCHES],
        menu_item_ids: menuItems.map(m => m.id),
        min_stock_level: 5,
        reorder_quantity: 10,
        last_purchase_price: 0,
        notes: '',
        status: 'Active'
      });
    } catch {
      setFormData({
        item_code: '',
        name: '',
        urdu_name: '',
        arabic_name: '',
        category_id: categories.length > 0 ? categories[0].id : '',
        primary_unit: 'kg',
        secondary_unit: '',
        unit_conversion_ratio: 1,
        default_vendor_id: '',
        vendor_ids: [],
        branches: [...CANONICAL_BRANCHES],
        menu_item_ids: menuItems.map(m => m.id),
        min_stock_level: 5,
        reorder_quantity: 10,
        last_purchase_price: 0,
        notes: '',
        status: 'Active'
      });
    }
    setShowModal(true);
  };

  // Open modal for editing item
  const handleEdit = (item) => {
    setEditingItem(item);
    setVendorError('');
    setMenuSearch('');
    resetNameTracking(item);
    setFormData({
      item_code: item.item_code || '',
      name: item.name || '',
      urdu_name: item.urdu_name || '',
      arabic_name: item.arabic_name || '',
      category_id: item.category_id || '',
      primary_unit: item.primary_unit || 'kg',
      secondary_unit: item.secondary_unit || '',
      unit_conversion_ratio: item.unit_conversion_ratio || 1,
      default_vendor_id: item.default_vendor_id || '',
      vendor_ids: Array.isArray(item.vendor_ids) ? item.vendor_ids : (item.default_vendor_id ? [item.default_vendor_id] : []),
      branches: branchesOf(item),
      menu_item_ids: Array.isArray(item.menu_item_ids) ? item.menu_item_ids : [],
      min_stock_level: item.min_stock_level || 0,
      reorder_quantity: item.reorder_quantity || 0,
      last_purchase_price: item.last_purchase_price || 0,
      notes: item.notes || '',
      status: item.status || 'Active'
    });
    setShowModal(true);
  };

  // Form submit (Add or Edit)
  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.name.trim()) {
      toast.error('Item name is required');
      return;
    }
    if (!formData.primary_unit) {
      toast.error('Primary unit is required');
      return;
    }
    if (!Array.isArray(formData.branches) || formData.branches.length === 0) {
      toast.error('Select at least one branch (R1, R2 or R3)');
      return;
    }
    if (!formData.default_vendor_id) {
      setVendorError('Please select a vendor for this item.');
      toast.error('Vendor is required');
      return;
    }

    setSubmitting(true);
    try {
      if (editingItem) {
        await axios.put(`/api/store/items/${editingItem.id}`, formData);
        toast.success('Store item updated successfully');
      } else {
        await axios.post('/api/store/items', formData);
        toast.success('Store item created successfully');
      }
      setShowModal(false);
      fetchItems();
    } catch (err) {
      console.error('Error saving item:', err);
      toast.error(err.response?.data?.error || 'Failed to save store item');
    } finally {
      setSubmitting(false);
    }
  };

  // Delete / Archive item
  const confirmDelete = async () => {
    if (!deletingItem) return;
    setIsDeleting(true);
    try {
      const res = await axios.delete(`/api/store/items/${deletingItem.id}`);
      toast.success(res.data.message || 'Item removed');
      setDeletingItem(null);
      fetchItems();
    } catch (err) {
      console.error('Error deleting item:', err);
      toast.error(err.response?.data?.error || 'Failed to delete item');
    } finally {
      setIsDeleting(false);
    }
  };

  // Export to Excel
  const handleExportExcel = () => {
    if (items.length === 0) {
      toast.error('No items to export');
      return;
    }

    const exportData = items.map((it, idx) => ({
      'S.No': idx + 1,
      'Item Code': it.item_code,
      'Item Name': it.name,
      'Arabic Name': it.arabic_name || '',
      'Category': it.category_name || 'Unassigned',
      'Primary Unit': it.primary_unit,
      'Secondary Unit': it.secondary_unit || '',
      'Conversion Ratio': it.unit_conversion_ratio || 1,
      'Default Vendor': it.default_vendor_name || '',
      'Min Stock': Number(it.min_stock_level || 0),
      'Reorder Qty': Number(it.reorder_quantity || 0),
      [`Cost Price (${BRAND_CURRENCY})`]: Number(it.last_purchase_price || 0),
      'Status': it.status
    }));

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Store_Items');
    XLSX.writeFile(workbook, `AlRawaq_Store_Items_${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast.success('Excel file exported successfully');
  };

  // Handle Excel / File Upload for Bulk Import
  const handleFileUpload = (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        setImporting(true);
        const data = new Uint8Array(evt.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        const sheetName = workbook.SheetNames[0];
        const sheet = workbook.Sheets[sheetName];
        const rawJson = XLSX.utils.sheet_to_json(sheet);

        if (rawJson.length === 0) {
          toast.error('The uploaded sheet is empty.');
          setImporting(false);
          return;
        }

        // Map column headers
        const parsedItems = rawJson.map(row => ({
          item_code: row['Item Code'] || row['item_code'] || '',
          name: row['Item Name'] || row['name'] || row['Name'],
          arabic_name: row['Arabic Name'] || row['arabic_name'] || null,
          category_name: row['Category'] || row['category_name'] || 'General',
          primary_unit: row['Primary Unit'] || row['primary_unit'] || 'kg',
          secondary_unit: row['Secondary Unit'] || row['secondary_unit'] || null,
          unit_conversion_ratio: parseFloat(row['Conversion Ratio'] || row['unit_conversion_ratio']) || 1,
          min_stock_level: parseFloat(row['Min Stock'] || row['min_stock_level']) || 5,
          reorder_quantity: parseFloat(row['Reorder Qty'] || row['reorder_quantity']) || 10,
          last_purchase_price: parseFloat(row[`Cost Price (${BRAND_CURRENCY})`] || row['last_purchase_price']) || 0
        })).filter(it => it.name && it.name.trim());

        if (parsedItems.length === 0) {
          toast.error('No valid rows found with Item Name.');
          setImporting(false);
          return;
        }

        const res = await axios.post('/api/store/items/bulk', { items: parsedItems });
        toast.success(`Import finished: ${res.data.created} created, ${res.data.updated} updated.`);
        setShowImportModal(false);
        fetchItems();
      } catch (err) {
        console.error('Error importing Excel:', err);
        toast.error('Failed to parse file: ' + err.message);
      } finally {
        setImporting(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // Filter items in memory by quick search
  const filteredItems = useMemo(() => {
    return items.filter(it => {
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        it.name?.toLowerCase().includes(q) ||
        it.item_code?.toLowerCase().includes(q) ||
        it.arabic_name?.toLowerCase().includes(q) ||
        it.category_name?.toLowerCase().includes(q)
      );
    });
  }, [items, search]);

  return (
    <div className="store-module-wrap">
      {/* Top Action & Filter Header */}
      <div className="store-card">
        <div className="store-header-row">
          <div className="store-header-left">
            <div className="store-header-icon">
              <Package size={20} />
            </div>
            <div className="store-header-info">
              <h2 className="store-header-title">
                Store Items Catalog
                <span className="store-badge-count">
                  {filteredItems.length} Products
                </span>
              </h2>
              <p className="store-header-desc">
                Catalog for restaurant stores, ingredients, and consumables.
              </p>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="store-header-actions">
            <button
              onClick={fetchItems}
              disabled={loading}
              className="store-btn-icon"
              title="Refresh Catalog"
            >
              <RefreshCw size={15} className={loading ? 'spin' : ''} />
            </button>

            <button
              onClick={handleExportExcel}
              className="store-btn store-btn-outline"
              title="Export to Excel"
            >
              <Download size={15} />
              <span>Export</span>
            </button>

            <button
              onClick={() => setShowImportModal(true)}
              className="store-btn store-btn-outline"
              title="Import from Excel"
            >
              <Upload size={15} />
              <span>Import</span>
            </button>

            <button
              onClick={handleAddNew}
              className="store-btn store-btn-primary"
            >
              <Plus size={16} />
              <span>New Store Item</span>
            </button>
          </div>
        </div>

        {/* Filter Controls: Compact Layout */}
        <div className="store-filters-wrap" style={{ marginTop: 12 }}>
          {/* Row 1: Search, Supplier, Status Switchable */}
          <div className="store-filters-row">
            {/* Quick Search */}
            <div className="store-filter-col" style={{ flex: '2 1 220px' }}>
              <label className="store-filter-label">Search Item</label>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <Search size={14} style={{ position: 'absolute', left: 10, color: '#9ca3af' }} />
                <input
                  type="text"
                  placeholder="Search code, item name, or Arabic..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="store-filter-input"
                  style={{ paddingLeft: 30, height: 34 }}
                />
              </div>
            </div>

            {/* Vendor Filter */}
            <div className="store-filter-col" style={{ flex: '1.2 1 160px' }}>
              <label className="store-filter-label">Supplier</label>
              <select
                value={selectedVendor}
                onChange={(e) => setSelectedVendor(e.target.value)}
                className="store-filter-select"
                style={{ height: 34 }}
              >
                <option value="All">All Suppliers ({vendors.length})</option>
                {vendors.map(v => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
              </select>
            </div>

            {/* Status Switchable Segmented Buttons */}
            <div className="store-filter-col-fixed">
              <label className="store-filter-label">Status</label>
              <div className="store-branch-segmented" style={{ height: 34 }}>
                {['All', 'Active', 'Inactive'].map(st => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`store-branch-segmented-btn ${statusFilter === st ? 'active' : ''}`}
                    style={{ height: 26, padding: '0 12px' }}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Row 2: Horizontally Scrollable Category Selector */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
            <label className="store-filter-label">Category</label>
            <div className="store-category-bar">
              <button
                type="button"
                onClick={() => setSelectedCategory('All')}
                className={`store-category-pill ${selectedCategory === 'All' ? 'active' : ''}`}
              >
                All Categories ({items.length})
              </button>
              {categories.map(cat => {
                const count = items.filter(it => it.category_id === cat.id || it.category_name === cat.name).length;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`store-category-pill ${String(selectedCategory) === String(cat.id) ? 'active' : ''}`}
                  >
                    <span>{cat.icon || '📦'}</span>
                    <span>{cat.name}</span>
                    <span style={{ opacity: 0.7, fontSize: 10 }}>({count})</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Items Table */}
      <div className="store-table-card">
        <div style={{ overflowX: 'auto' }}>
          <table className="store-table">
            <thead>
              <tr>
                <th style={{ width: 100 }}>Code</th>
                <th>Item Name</th>
                <th>Category</th>
                <th style={{ textAlign: 'center' }}>Primary Unit</th>
                <th style={{ textAlign: 'center' }}>Secondary Unit</th>
                <th>Default Supplier</th>
                <th style={{ textAlign: 'right' }}>Min Stock</th>
                <th style={{ textAlign: 'right' }}>Cost Price</th>
                <th style={{ textAlign: 'center' }}>Status</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="10" style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--text-secondary, #6b7280)' }}>
                    <RefreshCw size={24} className="spin" style={{ margin: '0 auto 8px', color: 'var(--primary, #F4B400)' }} />
                    <div>Loading store items catalog...</div>
                  </td>
                </tr>
              ) : filteredItems.length === 0 ? (
                <tr>
                  <td colSpan="10" style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--text-secondary, #6b7280)' }}>
                    <Package size={36} style={{ margin: '0 auto 8px', opacity: 0.4 }} />
                    <div>No items found matching the current search & filters.</div>
                  </td>
                </tr>
              ) : (
                filteredItems.map(item => (
                  <tr key={item.id}>
                    {/* Item Code */}
                    <td style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--primary-dark, #d97706)' }}>
                      {item.item_code}
                    </td>

                    {/* Name & Arabic */}
                    <td>
                      <div style={{ fontWeight: 600, color: 'var(--text-primary, #111827)' }}>{item.name}</div>
                      {item.urdu_name && (
                        <div lang="ur" style={{ fontSize: 11, color: 'var(--text-secondary, #6b7280)', direction: 'rtl' }}>
                          {item.urdu_name}
                        </div>
                      )}
                      {item.arabic_name && (
                        <div lang="ar" style={{ fontSize: 11, color: 'var(--text-secondary, #6b7280)', direction: 'rtl' }}>
                          {item.arabic_name}
                        </div>
                      )}
                    </td>

                    {/* Category */}
                    <td>
                      <span style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '3px 8px',
                        borderRadius: 6,
                        background: 'var(--surface-2, #f3f4f6)',
                        border: '1px solid #e5e7eb',
                        fontSize: 11,
                        fontWeight: 600,
                        color: 'var(--secondary, #103C43)'
                      }}>
                        {item.category_icon && <span>{item.category_icon}</span>}
                        <span>{item.category_name || 'Unassigned'}</span>
                      </span>
                    </td>

                    {/* Primary Unit */}
                    <td style={{ textAlign: 'center' }}>
                      <span style={{
                        padding: '2px 8px',
                        borderRadius: 4,
                        background: 'rgba(244, 180, 0, 0.12)',
                        color: 'var(--primary-dark, #D4A000)',
                        border: '1px solid rgba(244, 180, 0, 0.3)',
                        fontSize: 11,
                        fontWeight: 700
                      }}>
                        {item.primary_unit}
                      </span>
                    </td>

                    {/* Secondary Unit */}
                    <td style={{ textAlign: 'center', color: 'var(--text-secondary, #6b7280)' }}>
                      {item.secondary_unit ? (
                        <span style={{ fontSize: 12 }}>
                          {item.secondary_unit} <span style={{ opacity: 0.6 }}>({item.unit_conversion_ratio || 1}x)</span>
                        </span>
                      ) : (
                        <span style={{ opacity: 0.4 }}>-</span>
                      )}
                    </td>

                    {/* Default Vendor */}
                    <td>
                      {item.default_vendor_name ? (
                        <span style={{ fontSize: 12, fontWeight: 500 }} title={item.default_vendor_name}>
                          {item.default_vendor_name}
                        </span>
                      ) : (
                        <span style={{ fontSize: 12, color: 'var(--text-secondary, #9ca3af)', fontStyle: 'italic' }}>None</span>
                      )}
                    </td>

                    {/* Min Stock */}
                    <td style={{ textAlign: 'right', fontWeight: 600, fontSize: 12 }}>
                      {Number(item.min_stock_level || 0).toLocaleString()} <span style={{ fontSize: 10, color: 'var(--text-secondary, #6b7280)' }}>{item.primary_unit}</span>
                    </td>

                    {/* Cost Price */}
                    <td style={{ textAlign: 'right', fontWeight: 700, fontSize: 12, color: 'var(--text-primary, #111827)' }}>
                      {Number(item.last_purchase_price || 0).toFixed(2)} <span style={{ fontSize: 10, color: 'var(--text-secondary, #6b7280)' }}>{BRAND_CURRENCY}</span>
                    </td>

                    {/* Status */}
                    <td style={{ textAlign: 'center' }}>
                      <span className={`store-status-badge ${item.status === 'Active' ? 'active' : 'inactive'}`}>
                        {item.status}
                      </span>
                    </td>

                    {/* Actions */}
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => handleEdit(item)}
                          className="store-action-btn"
                          title="Edit Item"
                        >
                          <Edit3 size={14} />
                        </button>
                        {isAdminOrDev && (
                          <button
                            type="button"
                            onClick={() => setDeletingItem(item)}
                            className="store-action-btn delete"
                            title="Delete or Archive Item"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ADD / EDIT MODAL */}
      {showModal && (
        <div className="store-modal-overlay" onClick={() => setShowModal(false)}>
          <div className="store-modal-dialog store-modal-dialog-lg" onClick={e => e.stopPropagation()}>
            <div className="store-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div className="store-header-icon">
                  <Package size={20} />
                </div>
                <div>
                  <h3 className="store-modal-title">
                    {editingItem ? 'Edit Store Item' : 'Create New Store Item'}
                  </h3>
                  <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>
                    Configure stock tracking, units, and vendor reorder levels.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="store-modal-close"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSubmit}>
              <div className="store-modal-body">
                <div className="store-form-grid-auto">
                  {/* Identity */}
                  <div className="store-form-group">
                    <label className="store-form-label">
                      Item Code <span style={{ color: 'var(--primary-dark, #d97706)' }}>*</span>
                    </label>
                    <input
                      type="text"
                      value={formData.item_code}
                      onChange={(e) => setFormData({ ...formData, item_code: e.target.value })}
                      required
                      placeholder="e.g. STR-1001"
                      className="store-form-input"
                      style={{ fontFamily: 'monospace', fontWeight: 700 }}
                    />
                  </div>

                  {/* Names: English / Urdu / Arabic with automatic translation */}
                  {[
                    { field: 'name', label: 'English Name', required: true, dir: 'ltr', placeholder: 'e.g. Mozzarella Cheese Block' },
                    { field: 'urdu_name', label: 'Urdu Name', dir: 'rtl', placeholder: 'مثال: موزریلا پنیر' },
                    { field: 'arabic_name', label: 'Arabic Name', dir: 'rtl', placeholder: 'مثال: جبنة موزاريلا قالب' }
                  ].map(f => (
                    <div className="store-form-group" key={f.field}>
                      <label className="store-form-label">
                        {f.label} {f.required && <span style={{ color: 'var(--red, #ef4444)' }}>*</span>}
                      </label>
                      <input
                        type="text"
                        dir={f.dir}
                        lang={NAME_FIELDS[f.field]}
                        value={formData[f.field] || ''}
                        onChange={(e) => handleNameChange(f.field, e.target.value)}
                        required={!!f.required}
                        placeholder={f.placeholder}
                        className="store-form-input"
                        aria-busy={!!translating[f.field]}
                      />
                      <span className="store-translate-hint">
                        {translating[f.field] ? (<><RefreshCw size={11} className="spin" /> Translating…</>) : ' '}
                      </span>
                    </div>
                  ))}
                  {translateNote && (
                    <div className="col-full" style={{ fontSize: 12, color: '#b45309', marginTop: -6 }}>
                      {translateNote}
                    </div>
                  )}

                  {/* Classification & units */}
                  <div className="store-form-group">
                    <label className="store-form-label">Category</label>
                    <select
                      value={formData.category_id}
                      onChange={(e) => setFormData({ ...formData, category_id: e.target.value })}
                      className="store-form-select"
                    >
                      <option value="">Unassigned</option>
                      {categories.map(c => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>

                  <div className="store-form-group">
                    <label className="store-form-label">
                      Primary Unit <span style={{ color: 'var(--red, #ef4444)' }}>*</span>
                    </label>
                    <select
                      value={formData.primary_unit}
                      onChange={(e) => setFormData({ ...formData, primary_unit: e.target.value })}
                      className="store-form-select"
                    >
                      {units.map(u => (
                        <option key={u.id} value={u.short_code}>{u.name} ({u.short_code})</option>
                      ))}
                      {!units.some(u => u.short_code === formData.primary_unit) && (
                        <option value={formData.primary_unit}>{formData.primary_unit}</option>
                      )}
                    </select>
                  </div>

                  {/* Sub-Unit comes from the selected unit (Store Settings → Units) */}
                  <div className="store-form-group">
                    <label className="store-form-label">Sub-Unit (from unit)</label>
                    <div
                      className="store-form-input"
                      style={{ background: 'var(--surface, #f9fafb)', color: selectedUnit?.sub_unit ? 'var(--text-primary)' : 'var(--text-muted)', fontWeight: selectedUnit?.sub_unit ? 700 : 400 }}
                      title="Set the Sub-Unit of each unit in Store Settings → Units"
                    >
                      {selectedUnit?.sub_unit ? `${selectedUnit.sub_unit} · ${subUnitText(selectedUnit)}` : 'None for this unit'}
                    </div>
                  </div>

                  <div className="store-form-group">
                    <label className="store-form-label">Status</label>
                    <select
                      value={formData.status}
                      onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                      className="store-form-select"
                    >
                      <option value="Active">Active</option>
                      <option value="Inactive">Inactive</option>
                    </select>
                  </div>

                  <div className="store-form-group">
                    <label className="store-form-label">Secondary Unit (Optional)</label>
                    <input
                      type="text"
                      value={formData.secondary_unit}
                      onChange={(e) => setFormData({ ...formData, secondary_unit: e.target.value })}
                      placeholder="e.g. Box, Carton, Pack"
                      className="store-form-input"
                    />
                  </div>

                  <div className="store-form-group">
                    <label className="store-form-label">Conversion Ratio (1 Sec = X Pri)</label>
                    <input
                      type="number"
                      step="0.001"
                      min="0.001"
                      value={formData.unit_conversion_ratio}
                      onChange={(e) => setFormData({ ...formData, unit_conversion_ratio: parseFloat(e.target.value) || 1 })}
                      className="store-form-input"
                    />
                  </div>

                  {/* Stock & price */}
                  <div className="store-form-group">
                    <label className="store-form-label">Cost Price ({BRAND_CURRENCY})</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={formData.last_purchase_price}
                      onChange={(e) => setFormData({ ...formData, last_purchase_price: parseFloat(e.target.value) || 0 })}
                      className="store-form-input"
                    />
                  </div>

                  <div className="store-form-group">
                    <label className="store-form-label">Min Stock Reorder Level</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={formData.min_stock_level}
                      onChange={(e) => setFormData({ ...formData, min_stock_level: parseFloat(e.target.value) || 0 })}
                      className="store-form-input"
                    />
                  </div>

                  <div className="store-form-group">
                    <label className="store-form-label">Suggested Reorder Qty</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={formData.reorder_quantity}
                      onChange={(e) => setFormData({ ...formData, reorder_quantity: parseFloat(e.target.value) || 0 })}
                      className="store-form-input"
                    />
                  </div>

                  {/* Branches */}
                  <div className="store-form-group col-full">
                    <BranchCheckboxes value={formBranches} onChange={handleBranchesChange} label="Available in Branches" />
                  </div>

                  {/* Vendor: mandatory, chosen by hand, only vendors of these branches */}
                  <div className="store-form-group">
                    <label className="store-form-label">
                      Vendor <span style={{ color: 'var(--red, #ef4444)' }}>*</span>
                    </label>
                    <select
                      value={formData.default_vendor_id || ''}
                      onChange={(e) => {
                        const vid = e.target.value;
                        const parsed = vid ? parseInt(vid, 10) : null;
                        const curr = Array.isArray(formData.vendor_ids) ? formData.vendor_ids : [];
                        const nextIds = parsed && !curr.includes(parsed) ? [...curr, parsed] : curr;
                        setFormData({ ...formData, default_vendor_id: vid, vendor_ids: nextIds });
                        if (vid) setVendorError('');
                      }}
                      className="store-form-select"
                      aria-invalid={!!vendorError}
                      style={vendorError ? { borderColor: '#ef4444' } : undefined}
                    >
                      <option value="">Select vendor…</option>
                      {vendorsForBranches.map(v => (
                        <option key={v.id} value={v.id}>{v.name}</option>
                      ))}
                    </select>
                    {vendorError ? (
                      <span style={{ fontSize: 11, color: '#dc2626' }}>{vendorError}</span>
                    ) : vendorsForBranches.length === 0 ? (
                      <span style={{ fontSize: 11, color: '#b45309' }}>No vendor serves the selected branches yet.</span>
                    ) : null}
                  </div>

                  <div className="store-form-group col-full">
                    <label className="store-form-label">
                      Other Suppliers (optional — {(formData.vendor_ids || []).length} selected)
                    </label>
                    <div className="store-check-list" style={{ maxHeight: 110 }}>
                      {vendorsForBranches.map(v => {
                        const curr = Array.isArray(formData.vendor_ids) ? formData.vendor_ids : [];
                        const checked = curr.includes(v.id);
                        return (
                          <label key={v.id}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const next = checked ? curr.filter(id => id !== v.id) : [...curr, v.id];
                                setFormData({ ...formData, vendor_ids: next });
                              }}
                            />
                            <span>{v.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* Menu items that use this store item (all selected for a new item) */}
                  <div className="store-form-group col-full">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <label className="store-form-label" style={{ margin: 0 }}>
                        Menu Items ({(formData.menu_item_ids || []).length} of {menuItems.length} selected)
                      </label>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <input
                          type="search"
                          value={menuSearch}
                          onChange={(e) => setMenuSearch(e.target.value)}
                          placeholder="Search menu items"
                          className="store-form-input"
                          style={{ width: 180, padding: '5px 10px' }}
                        />
                        <button type="button" className="store-btn store-btn-secondary" style={{ padding: '5px 10px', fontSize: 12 }}
                          onClick={() => setFormData({ ...formData, menu_item_ids: menuItems.map(m => m.id) })}>
                          All
                        </button>
                        <button type="button" className="store-btn store-btn-secondary" style={{ padding: '5px 10px', fontSize: 12 }}
                          onClick={() => setFormData({ ...formData, menu_item_ids: [] })}>
                          None
                        </button>
                      </div>
                    </div>
                    <div className="store-check-list">
                      {visibleMenuItems.length === 0 ? (
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>No menu items found.</span>
                      ) : visibleMenuItems.map(m => {
                        const curr = Array.isArray(formData.menu_item_ids) ? formData.menu_item_ids : [];
                        const checked = curr.includes(m.id);
                        return (
                          <label key={m.id} title={m.category_name ? `${m.name} — ${m.category_name}` : m.name}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => setFormData({
                                ...formData,
                                menu_item_ids: checked ? curr.filter(id => id !== m.id) : [...curr, m.id]
                              })}
                            />
                            <span>{m.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="store-form-group col-full">
                    <label className="store-form-label">Notes / Description</label>
                    <textarea
                      rows="2"
                      value={formData.notes}
                      onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                      placeholder="Optional storage notes, temperature requirements, shelf location, etc."
                      className="store-form-textarea"
                    ></textarea>
                  </div>
                </div>
              </div>

              {/* Buttons */}
              <div className="store-modal-footer">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="store-btn store-btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="store-btn store-btn-primary"
                >
                  {submitting && <RefreshCw size={14} className="spin" />}
                  <span>{editingItem ? 'Save Changes' : 'Create Item'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* IMPORT EXCEL MODAL */}
      {showImportModal && (
        <div className="store-modal-overlay" onClick={() => setShowImportModal(false)}>
          <div className="store-modal-dialog" onClick={e => e.stopPropagation()}>
            <div className="store-modal-header">
              <h3 className="store-modal-title">
                <FileSpreadsheet style={{ color: 'var(--primary-dark, #d97706)' }} size={20} />
                Bulk Import Store Items
              </h3>
              <button onClick={() => setShowImportModal(false)} className="store-modal-close">
                <X size={18} />
              </button>
            </div>

            <div className="store-modal-body">
              <p style={{ fontSize: 13, color: 'var(--text-secondary, #4b5563)', margin: '0 0 12px 0', lineHeight: 1.5 }}>
                Upload an Excel spreadsheet (<span style={{ fontFamily: 'monospace', fontWeight: 600 }}>.xlsx</span> or <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>.csv</span>) with the following headers:
              </p>
              <div style={{ padding: 12, borderRadius: 8, background: 'var(--surface-2, #f3f4f6)', border: '1px solid #d1d5db', fontSize: 11, fontFamily: 'monospace', color: 'var(--text-primary, #111827)', lineHeight: 1.6 }}>
                <div>Item Code, Item Name, Arabic Name, Category,</div>
                <div>Primary Unit, Secondary Unit, Conversion Ratio,</div>
                <div>Min Stock, Reorder Qty, Cost Price ({BRAND_CURRENCY})</div>
              </div>

              <div style={{ marginTop: 16 }}>
                <input
                  type="file"
                  ref={fileInputRef}
                  accept=".xlsx, .xls, .csv"
                  onChange={handleFileUpload}
                  className="store-form-input"
                />
              </div>

              {importing && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, fontSize: 13, color: 'var(--primary-dark, #d97706)', fontWeight: 600 }}>
                  <RefreshCw size={16} className="spin" />
                  Reading spreadsheet and processing catalog import...
                </div>
              )}
            </div>

            <div className="store-modal-footer">
              <button
                onClick={() => setShowImportModal(false)}
                className="store-btn store-btn-secondary"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONFIRM DELETE MODAL */}
      {deletingItem && (
        <div className="store-modal-overlay" onClick={() => setDeletingItem(null)}>
          <div className="store-modal-dialog" onClick={e => e.stopPropagation()}>
            <div className="store-modal-header">
              <h3 className="store-modal-title" style={{ color: 'var(--red, #ef4444)' }}>
                <AlertTriangle size={20} />
                Delete / Archive Item
              </h3>
              <button onClick={() => setDeletingItem(null)} className="store-modal-close">
                <X size={18} />
              </button>
            </div>
            <div className="store-modal-body">
              <p style={{ fontSize: 13, color: 'var(--text-primary, #111827)', margin: '0 0 12px 0', lineHeight: 1.5 }}>
                Are you sure you want to remove <strong>{deletingItem.name}</strong> ({deletingItem.item_code})?
              </p>
              <p style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)', background: 'var(--surface-2, #f3f4f6)', padding: 12, borderRadius: 8, border: '1px solid #d1d5db', margin: 0 }}>
                <ShieldCheck size={14} style={{ display: 'inline', marginRight: 4, color: '#059669' }} />
                If this item has existing shift count or purchase records, it will be automatically <strong>Archived</strong> instead of deleted to protect historical accounting audit logs.
              </p>
            </div>
            <div className="store-modal-footer">
              <button
                onClick={() => setDeletingItem(null)}
                className="store-btn store-btn-secondary"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                disabled={isDeleting}
                className="store-btn"
                style={{ background: 'var(--red, #ef4444)', color: '#ffffff', fontWeight: 700 }}
              >
                {isDeleting && <RefreshCw size={14} className="spin" />}
                Confirm Removal
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
