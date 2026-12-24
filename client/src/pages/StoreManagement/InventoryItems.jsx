import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import axios from '../../api';
import toast from 'react-hot-toast';
import {
  Package,
  Plus,
  Search,
  Edit3,
  Trash2,
  Download,
  Upload,
  AlertTriangle,
  RefreshCw,
  X,
  ShieldCheck
} from 'lucide-react';
import { BRAND_CURRENCY } from '../../branding';
import ItemFormModal from './ItemFormModal';
import ItemImportModal from './ItemImportModal';
import { purchaseUnitOf } from './ItemUnitFields';
import useItemLists from './useItemLists';
import RowMenu from './RowMenu';
import Pager from './Pager';
import { useDebounced } from './usePagedList';

const PAGE_SIZE = 20;
const ITEMS_KEY = 'storeItems';
import { branchesOf, categoryEmoji, formatBranchLabel } from './storeUtils';

// Optional numbers: empty (null) stays empty, it is never shown or saved as 0
const isEmpty = (v) => v === null || v === undefined || String(v).trim() === '';
const optionalCell = (v) => (isEmpty(v) || !Number.isFinite(Number(v)) ? null : Number(v));

// Minimum / maximum for the export: one number, or one per branch when they differ
const levelCell = (item, key) => {
  const levels = branchesOf(item).map(b => [b, optionalCell(item.branch_levels?.[b]?.[key])]);
  if (levels.every(([, v]) => v === levels[0][1])) return levels[0][1] ?? '';
  return levels.map(([b, v]) => `${formatBranchLabel(b)}: ${v ?? '-'}`).join(', ');
};

export default function InventoryItems({ user }) {
  const { lists, reload: reloadLists } = useItemLists();
  const { categories, vendors } = lists;

  // Filters
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedVendor, setSelectedVendor] = useState('All');
  const [statusFilter, setStatusFilter] = useState('Active');

  // Add / Edit form: { key, item } (item null = a new one)
  const [form, setForm] = useState(null);

  // Import Modal state
  const [showImportModal, setShowImportModal] = useState(false);

  // Delete modal state
  const [deletingItem, setDeletingItem] = useState(null);

  const isAdminOrDev = useMemo(() => {
    const role = (user?.role || '').toLowerCase();
    return ['admin', 'developer'].includes(role);
  }, [user]);

  // "Allow User to Add Items" is read from the server (the account's setting); the server checks
  // it again on every save, so a hidden button is never the only protection.
  const { data: perms } = useQuery({
    queryKey: [ITEMS_KEY, 'permissions', user?.id],
    queryFn: () => axios.get('/api/store/items/permissions').then(r => r.data),
    staleTime: 60 * 1000
  });
  const canAddItems = perms ? !!perms.can_add_items : isAdminOrDev;
  const canDeleteItems = isAdminOrDev;

  // Store items in pages of 20: search and filters run on the server
  const settledSearch = useDebounced(search.trim());
  const filters = {
    category_id: selectedCategory, vendor_id: selectedVendor, status: statusFilter,
    ...(settledSearch ? { search: settledSearch } : {})
  };
  // One page of 20 through React Query: a delete updates this cached page in place (no reload,
  // the scroll position stays), and a change of filters goes back to page 1.
  const queryClient = useQueryClient();
  const filtersKey = JSON.stringify(filters);
  const [pageAt, setPageAt] = useState({ key: filtersKey, page: 1 });
  const page = pageAt.key === filtersKey ? pageAt.page : 1;
  const listKey = [ITEMS_KEY, 'list', filters, page];
  const { data: list, isFetching: loading, error: listError } = useQuery({
    queryKey: listKey,
    queryFn: () => axios.get('/api/store/items', { params: { ...filters, page, limit: PAGE_SIZE } }).then(r => r.data),
    placeholderData: keepPreviousData,
    staleTime: 0
  });
  useEffect(() => {
    if (listError) toast.error(listError.response?.data?.error || 'Failed to load the list');
  }, [listError]);
  const setPage = (next) => setPageAt({ key: filtersKey, page: next });
  const fetchItems = () => queryClient.invalidateQueries({ queryKey: [ITEMS_KEY, 'list'] });
  const items = list?.rows || [];

  // Selection for bulk delete (ids, kept while the filters stay the same)
  const [selection, setSelection] = useState({ key: filtersKey, ids: new Set() });
  const selectedIds = selection.key === filtersKey ? selection.ids : new Set();
  const setSelectedIds = (fn) => setSelection(prev => ({ key: filtersKey, ids: fn(prev.key === filtersKey ? prev.ids : new Set()) }));
  const toggleSelected = (id) => setSelectedIds(ids => { const n = new Set(ids); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pageIds = items.map(i => i.id);
  const allOnPageSelected = pageIds.length > 0 && pageIds.every(id => selectedIds.has(id));
  const toggleAllOnPage = () => setSelectedIds(ids => {
    const n = new Set(ids);
    if (allOnPageSelected) pageIds.forEach(id => n.delete(id)); else pageIds.forEach(id => n.add(id));
    return n;
  });
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [bulkResult, setBulkResult] = useState(null);

  // The row that gets the focus after a delete (the next one, or the one before the last)
  const [focusId, setFocusId] = useState(null);
  const rowRefs = useRef(new Map());
  useEffect(() => {
    if (focusId == null) return;
    // The table row on wide screens, the card on phones (whichever is shown)
    const el = [rowRefs.current.get(focusId), rowRefs.current.get(`card-${focusId}`)].find(e => e && e.offsetParent !== null);
    if (el) {
      el.focus({ preventScroll: true });
      const box = el.getBoundingClientRect();
      if (box.top < 0 || box.bottom > window.innerHeight) el.scrollIntoView({ block: 'nearest' });
    }
  }, [focusId, list]);

  // Take items out of every cached page (counts too) without fetching the list again
  const dropFromCache = (removed) => {
    const gone = new Map(removed.map(r => [r.id, r]));
    queryClient.setQueriesData({ queryKey: [ITEMS_KEY, 'list'] }, (old) => {
      if (!old?.rows) return old;
      const leaving = old.rows.filter(r => gone.has(r.id));
      if (leaving.length === 0) return old;
      const category_counts = { ...(old.category_counts || {}) };
      leaving.forEach(r => { if (r.category_id != null && category_counts[r.category_id]) category_counts[r.category_id] -= 1; });
      return {
        ...old,
        rows: old.rows.filter(r => !gone.has(r.id)),
        total: Math.max(0, (old.total || 0) - leaving.length),
        all_count: old.all_count != null ? Math.max(0, old.all_count - leaving.length) : old.all_count,
        category_counts
      };
    });
  };
  const neighbourOf = (id, without) => {
    const idx = items.findIndex(i => i.id === id);
    const rest = items.filter(i => !without.has(i.id));
    if (rest.length === 0) return null;
    const after = items.slice(idx + 1).find(i => !without.has(i.id));
    return (after || rest[rest.length - 1]).id;
  };

  const deleteMutation = useMutation({
    mutationFn: (item) => axios.delete(`/api/store/items/${item.id}`).then(r => r.data),
    onMutate: async (item) => {
      await queryClient.cancelQueries({ queryKey: [ITEMS_KEY, 'list'] });
      const snapshot = queryClient.getQueriesData({ queryKey: [ITEMS_KEY, 'list'] });
      setFocusId(neighbourOf(item.id, new Set([item.id])));
      dropFromCache([item]);
      setSelectedIds(ids => { const n = new Set(ids); n.delete(item.id); return n; });
      setDeletingItem(null);
      return { snapshot };
    },
    onError: (err, item, ctx) => {
      ctx?.snapshot?.forEach(([key, data]) => queryClient.setQueryData(key, data));
      setFocusId(item.id);
      toast.error(err.response?.data?.error || 'Failed to delete item');
    },
    onSuccess: (data) => {
      if (data?.result === 'archived') toast.success(`Archived instead of deleted: ${data.reason || 'it has history.'}`, { duration: 6000 });
      else toast.success(data?.message || 'Item removed');
    },
    // Refill the page in the background (the 21st item moves up; counts from the server)
    onSettled: () => queryClient.invalidateQueries({ queryKey: [ITEMS_KEY, 'list'] })
  });
  const isDeleting = deleteMutation.isPending;

  const bulkMutation = useMutation({
    mutationFn: (ids) => axios.post('/api/store/items/bulk-delete', { ids }).then(r => r.data),
    onSuccess: (data, ids) => {
      const removed = data.results.filter(r => r.result === 'deleted' || r.result === 'archived' || r.result === 'not_found');
      const removedIds = new Set(removed.map(r => r.id));
      const firstId = ids.find(id => items.some(i => i.id === id));
      if (firstId != null) setFocusId(neighbourOf(firstId, removedIds));
      dropFromCache(removed);
      setSelectedIds(sel => { const n = new Set(sel); removedIds.forEach(id => n.delete(id)); return n; });
      setBulkConfirm(false);
      const problems = data.results.filter(r => r.result !== 'deleted');
      if (problems.length > 0) setBulkResult(data);
      else toast.success(`${data.deleted} item${data.deleted === 1 ? '' : 's'} deleted`);
    },
    onError: (err) => toast.error(err.response?.data?.error || 'Failed to delete the selected items'),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [ITEMS_KEY, 'list'] })
  });
  const listTopRef = useRef(null);
  const openPage = (page) => {
    setPage(page);
    if ((listTopRef.current?.getBoundingClientRect().top ?? 0) < 0) listTopRef.current.scrollIntoView({ block: 'start' });
  };

  const handleSaved = (saved, next) => {
    setForm(next ? { key: Date.now(), item: null } : null);
    fetchItems();
  };

  // Delete / Archive item (once: the button is off while it runs)
  const confirmDelete = () => {
    if (!deletingItem || isDeleting) return;
    deleteMutation.mutate(deletingItem);
  };

  // Export to Excel: every item of the current filters, not only this page
  const handleExportExcel = async () => {
    let allItems;
    try {
      allItems = (await axios.get('/api/store/items', { params: filters })).data || [];
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to export the items');
      return;
    }
    if (allItems.length === 0) {
      toast.error('No items to export');
      return;
    }

    const exportData = allItems.map((it, idx) => ({
      'S.No': idx + 1,
      'Item Code': it.item_code,
      'Item Name': it.name,
      'Urdu Name': it.urdu_name || '',
      'Arabic Name': it.arabic_name || '',
      'Category': it.category_name || 'Unassigned',
      'Primary Unit': it.primary_unit,
      'Secondary Unit': it.secondary_unit || '',
      'Conversion Ratio': it.unit_conversion_ratio || 1,
      'Supplier': it.default_vendor_name || '',
      'Min Stock': levelCell(it, 'min'),
      'Max Stock': levelCell(it, 'max'),
      'Reorder Qty': Number(it.reorder_quantity || 0),
      [`Cost Price (${BRAND_CURRENCY})`]: optionalCell(it.last_purchase_price) ?? '',
      'Status': it.status
    }));

    const XLSX = await import('xlsx');
    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Store_Items');
    XLSX.writeFile(workbook, `AlRawaq_Store_Items_${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast.success('Excel file exported successfully');
  };

  const branchTags = (item) => (
    <span className="branch-tags">{branchesOf(item).map(b => <span key={b}>{formatBranchLabel(b)}</span>)}</span>
  );
  const inactiveTag = (item) => (item.status === 'Active' ? null : <span className="items-inactive">{item.status}</span>);
  const rowMenu = (item) => (
    <RowMenu
      label={`Actions for ${item.name}`}
      disabled={!lists.ready}
      items={[
        { label: 'Edit', icon: <Edit3 size={15} />, onClick: () => setForm({ key: item.id, item }) },
        { label: 'Delete', icon: <Trash2 size={15} />, danger: true, onClick: () => setDeletingItem(item) }
      ]}
    />
  );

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
                  {list?.total ?? 0} Products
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

            {canAddItems && <button
              onClick={() => setShowImportModal(true)}
              className="store-btn store-btn-outline"
              title="Import from Excel, CSV, pictures or PDF"
              disabled={!lists.ready}
            >
              <Upload size={15} />
              <span>Import</span>
            </button>}

            {canAddItems && <button
              onClick={() => setForm({ key: 'new', item: null })}
              disabled={!lists.ready}
              className="store-btn store-btn-primary"
            >
              <Plus size={16} />
              <span>New Store Item</span>
            </button>}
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
                All Categories ({list?.all_count ?? 0})
              </button>
              {categories.map(cat => {
                const count = list?.category_counts?.[cat.id] || 0;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`store-category-pill ${String(selectedCategory) === String(cat.id) ? 'active' : ''}`}
                  >
                    {categoryEmoji(cat.icon) && <span>{categoryEmoji(cat.icon)}</span>}
                    <span>{cat.name}</span>
                    <span style={{ opacity: 0.7, fontSize: 10 }}>({count})</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Bulk selection bar */}
      {canDeleteItems && items.length > 0 && (
        <div className={`items-select-bar${selectedIds.size > 0 ? ' has-selection' : ''}`}>
          <label className="items-select-all">
            <input type="checkbox" checked={allOnPageSelected} onChange={toggleAllOnPage} aria-label="Select all items on this page" />
            <span>Select All</span>
          </label>
          {selectedIds.size > 0 && (
            <>
              <strong className="items-select-count">Selected: {selectedIds.size} Item{selectedIds.size === 1 ? '' : 's'}</strong>
              <button type="button" className="store-btn store-btn-secondary items-select-clear" onClick={() => setSelectedIds(() => new Set())}>Clear</button>
              <button
                type="button"
                className="store-btn items-select-delete"
                onClick={() => setBulkConfirm(true)}
                disabled={bulkMutation.isPending}
              >
                <Trash2 size={14} />
                <span>Delete Selected</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Items Table */}
      <div ref={listTopRef} className={`store-table-card isl-table-wrap${loading ? ' is-loading' : ''}`}>
        <div style={{ overflowX: 'auto' }}>
          <table className="store-table">
            <thead>
              <tr>
                {canDeleteItems && (
                  <th style={{ width: 36 }}>
                    <input type="checkbox" checked={allOnPageSelected} onChange={toggleAllOnPage} disabled={items.length === 0} aria-label="Select all items on this page" />
                  </th>
                )}
                <th style={{ width: 100 }}>Store Code</th>
                <th>Name</th>
                <th>Category</th>
                <th style={{ textAlign: 'center' }}>Unit</th>
                <th style={{ textAlign: 'center' }}>Purchase Unit</th>
                <th>Supplier</th>
                <th>Assigned Branches</th>
                {isAdminOrDev && <th style={{ textAlign: 'right' }}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {!list ? (
                <tr>
                  <td colSpan="9" style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--text-secondary, #6b7280)' }}>
                    <RefreshCw size={24} className="spin" style={{ margin: '0 auto 8px', color: 'var(--primary, #F4B400)' }} />
                    <div>Loading store items catalog...</div>
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan="9" style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--text-secondary, #6b7280)' }}>
                    <Package size={36} style={{ margin: '0 auto 8px', opacity: 0.4 }} />
                    <div>No items found matching the current search & filters.</div>
                  </td>
                </tr>
              ) : (
                items.map(item => (
                  <tr
                    key={item.id}
                    ref={el => { if (el) rowRefs.current.set(item.id, el); else rowRefs.current.delete(item.id); }}
                    tabIndex={-1}
                    className={`${focusId === item.id ? 'items-row-focus' : ''}${selectedIds.has(item.id) ? ' items-row-selected' : ''}`}
                  >
                    {canDeleteItems && (
                      <td>
                        <input type="checkbox" checked={selectedIds.has(item.id)} onChange={() => toggleSelected(item.id)} aria-label={`Select ${item.name}`} />
                      </td>
                    )}
                    {/* Item Code */}
                    <td style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--primary-dark, #d97706)' }}>
                      {item.item_code}
                    </td>

                    {/* Name & Arabic */}
                    <td>
                      <div style={{ fontWeight: 600, color: 'var(--text-primary, #111827)' }}>{item.name}{inactiveTag(item)}</div>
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
                        {categoryEmoji(item.category_icon) && <span>{categoryEmoji(item.category_icon)}</span>}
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
                      {purchaseUnitOf(item) ? (
                        <span style={{ fontSize: 12 }}>
                          {purchaseUnitOf(item)}
                          {item.convert_purchases && <span style={{ opacity: 0.6 }}> ({Number(item.unit_conversion_ratio) || 1}x)</span>}
                        </span>
                      ) : (
                        <span style={{ opacity: 0.4 }}>-</span>
                      )}
                    </td>

                    {/* Supplier */}
                    <td>
                      {item.default_vendor_name ? (
                        <span style={{ fontSize: 12, fontWeight: 500 }} title={item.default_vendor_name}>
                          {item.default_vendor_name}
                        </span>
                      ) : (
                        <span style={{ fontSize: 12, color: 'var(--text-secondary, #9ca3af)', fontStyle: 'italic' }}>None</span>
                      )}
                    </td>

                    <td>{branchTags(item)}</td>
                    {isAdminOrDev && <td style={{ textAlign: 'right' }}>{rowMenu(item)}</td>}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Phones: one card per item */}
      <div className="isl-cards items-cards">
        {!list && <div className="monthly-empty">Loading store items…</div>}
        {list && items.length === 0 && <div className="monthly-empty">No items match.</div>}
        {items.map(item => (
          <div
            key={item.id}
            ref={el => { if (el) rowRefs.current.set(`card-${item.id}`, el); else rowRefs.current.delete(`card-${item.id}`); }}
            tabIndex={-1}
            className={`monthly-card${focusId === item.id ? ' items-row-focus' : ''}${selectedIds.has(item.id) ? ' items-row-selected' : ''}`}
          >
            <div className="monthly-card-head">
              {canDeleteItems && (
                <input type="checkbox" className="items-card-check" checked={selectedIds.has(item.id)} onChange={() => toggleSelected(item.id)} aria-label={`Select ${item.name}`} />
              )}
              <div style={{ minWidth: 0, flex: 1 }}>
                <strong>{item.name}</strong>{inactiveTag(item)}
                <div className="pit-sub">{[item.item_code, item.category_name || 'Unassigned'].join(' • ')}</div>
              </div>
              {isAdminOrDev && rowMenu(item)}
            </div>
            <div className="items-card-facts">
              <span><small>Unit</small><strong>{item.primary_unit}</strong></span>
              <span><small>Purchase Unit</small><strong>{purchaseUnitOf(item) || '—'}</strong></span>
              <span><small>Supplier</small><strong>{item.default_vendor_name || '—'}</strong></span>
              <span><small>Branches</small>{branchTags(item)}</span>
            </div>
          </div>
        ))}
      </div>

      <Pager list={list} loading={loading} noun="items" onPage={openPage} />

      {/* CONFIRM BULK DELETE */}
      {bulkConfirm && (
        <div className="store-modal-overlay" onClick={() => !bulkMutation.isPending && setBulkConfirm(false)}>
          <div className="store-modal-dialog" onClick={e => e.stopPropagation()}>
            <div className="store-modal-header">
              <h3 className="store-modal-title" style={{ color: 'var(--red, #ef4444)' }}>
                <AlertTriangle size={20} />
                Delete {selectedIds.size} Item{selectedIds.size === 1 ? '' : 's'}
              </h3>
              <button onClick={() => setBulkConfirm(false)} className="store-modal-close" disabled={bulkMutation.isPending}>
                <X size={18} />
              </button>
            </div>
            <div className="store-modal-body">
              <p style={{ fontSize: 13, margin: '0 0 12px 0', lineHeight: 1.5 }}>
                Are you sure you want to remove the <strong>{selectedIds.size} selected item{selectedIds.size === 1 ? '' : 's'}</strong>?
              </p>
              <p style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)', background: 'var(--surface-2, #f3f4f6)', padding: 12, borderRadius: 8, border: '1px solid #d1d5db', margin: 0 }}>
                <ShieldCheck size={14} style={{ display: 'inline', marginRight: 4, color: '#059669' }} />
                Items with purchases, stock counts, stock movements or item requests are <strong>Archived</strong> instead of deleted, so no history is lost. You will see which ones and why.
              </p>
            </div>
            <div className="store-modal-footer">
              <button onClick={() => setBulkConfirm(false)} className="store-btn store-btn-secondary" disabled={bulkMutation.isPending}>Cancel</button>
              <button
                onClick={() => !bulkMutation.isPending && bulkMutation.mutate([...selectedIds])}
                disabled={bulkMutation.isPending}
                className="store-btn"
                style={{ background: 'var(--red, #ef4444)', color: '#ffffff', fontWeight: 700 }}
              >
                {bulkMutation.isPending && <RefreshCw size={14} className="spin" />}
                Delete {selectedIds.size} Item{selectedIds.size === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BULK DELETE RESULT: what was not deleted, and why */}
      {bulkResult && (
        <div className="store-modal-overlay" onClick={() => setBulkResult(null)}>
          <div className="store-modal-dialog" onClick={e => e.stopPropagation()}>
            <div className="store-modal-header">
              <h3 className="store-modal-title">Delete Selected: Result</h3>
              <button onClick={() => setBulkResult(null)} className="store-modal-close"><X size={18} /></button>
            </div>
            <div className="store-modal-body">
              <p style={{ fontSize: 13, margin: '0 0 10px 0' }}>
                <strong>{bulkResult.deleted}</strong> deleted, <strong>{bulkResult.archived}</strong> archived, <strong>{bulkResult.failed}</strong> not removed.
              </p>
              <ul className="items-bulk-result">
                {bulkResult.results.filter(r => r.result !== 'deleted').map(r => (
                  <li key={r.id} className={`is-${r.result}`}>
                    <strong>{r.name ? `${r.item_code} ${r.name}` : `Item #${r.id}`}</strong>
                    <span className="items-bulk-tag">{r.result === 'archived' ? 'Archived' : r.result === 'not_found' ? 'Not found' : 'Not deleted'}</span>
                    <small>{r.reason}</small>
                  </li>
                ))}
              </ul>
            </div>
            <div className="store-modal-footer">
              <button onClick={() => setBulkResult(null)} className="store-btn store-btn-primary">OK</button>
            </div>
          </div>
        </div>
      )}

      {form && <ItemFormModal key={form.key} item={form.item} lists={lists} onClose={() => setForm(null)} onSaved={handleSaved} />}

      {showImportModal && <ItemImportModal lists={lists} onClose={() => setShowImportModal(false)} onImported={() => { fetchItems(); reloadLists(); }} />}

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
