import React, { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Package, RefreshCw, X } from 'lucide-react';
import axios from '../../api';
import BranchCheckboxes from './BranchCheckboxes';
import ItemUnitFields, { NO_UNIT_CONVERSION, unitFieldsOf } from './ItemUnitFields';
import StockLevelFields from './StockLevelFields';
import { levelError, levelsOf, levelsToSend } from './stockLevels';
import { CANONICAL_BRANCHES, branchesOf, findUnit, subUnitText } from './storeUtils';

// Name fields and their language codes (automatic translation)
const NAME_FIELDS = { name: 'en', urdu_name: 'ur', arabic_name: 'ar' };

const emptyForm = (lists, prefill) => ({
  item_code: '',
  name: '',
  urdu_name: '',
  arabic_name: '',
  category_id: prefill ? '' : (lists.categories[0]?.id || ''),
  primary_unit: prefill ? '' : (findUnit(lists.units, 'KG')?.short_code || lists.units[0]?.short_code || 'KG'),
  secondary_unit: '',
  unit_conversion_ratio: 1,
  ...NO_UNIT_CONVERSION,
  default_vendor_id: '',
  vendor_ids: [],
  branches: [...CANONICAL_BRANCHES],
  menu_item_ids: [],
  reorder_quantity: 10,
  notes: '',
  status: 'Active',
  branch_levels: {},
  ...prefill
});

const formOf = (item) => ({
  item_code: item.item_code || '',
  name: item.name || '',
  urdu_name: item.urdu_name || '',
  arabic_name: item.arabic_name || '',
  category_id: item.category_id || '',
  primary_unit: item.primary_unit || 'kg',
  secondary_unit: item.secondary_unit || '',
  unit_conversion_ratio: item.unit_conversion_ratio || 1,
  ...unitFieldsOf(item),
  default_vendor_id: item.default_vendor_id || '',
  vendor_ids: Array.isArray(item.vendor_ids) ? item.vendor_ids : (item.default_vendor_id ? [item.default_vendor_id] : []),
  branches: branchesOf(item),
  menu_item_ids: Array.isArray(item.menu_item_ids) ? item.menu_item_ids : [],
  reorder_quantity: item.reorder_quantity || 0,
  notes: item.notes || '',
  status: item.status || 'Active',
  branch_levels: levelsOf(item, CANONICAL_BRANCHES)
});

/**
 * The form of a store item. item = the item to edit; null adds a new one. prefill = values that a
 * scan has read: what it could not read stays empty. onSaved(saved, next): next is true for
 * "Save & Next". Give it a new key for every item.
 */
export default function ItemFormModal({ item = null, prefill = null, lists, title, onClose, onSaved }) {
  const { categories, units, vendors, menuItems } = lists;
  const [formData, setFormData] = useState(() => (item ? formOf(item) : emptyForm(lists, prefill)));
  const [submitting, setSubmitting] = useState(false);
  // ---------------------------------------------------------------------------------
  // Item names in English / Urdu / Arabic with automatic translation.
  // Typing a name translates it into the other two fields, but a field the user typed or
  // corrected by hand is never overwritten; the same text is never translated twice.
  // ---------------------------------------------------------------------------------
  // 'manual' | 'auto' | null
  const nameOriginRef = useRef(Object.fromEntries(Object.keys(NAME_FIELDS).map(f => [f, String(formData[f] || '').trim() ? 'manual' : null])));
  const lastTranslatedRef = useRef({});
  const translateTimerRef = useRef(null);
  const formDataRef = useRef(formData);
  useEffect(() => { formDataRef.current = formData; });
  const [translating, setTranslating] = useState({});
  const [translateNote, setTranslateNote] = useState('');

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
  // A name that came from a scan is translated at once
  useEffect(() => {
    const given = Object.keys(NAME_FIELDS).filter(f => String(prefill?.[f] || '').trim());
    if (given.length > 0 && given.length < 3) runTranslation(given[0], prefill[given[0]]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        toast('The selected supplier does not serve these branches, so it was removed from the item.', { icon: 'ℹ️' });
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

  const handleSubmit = async (e) => {
    e.preventDefault();
    const next = e.nativeEvent.submitter?.value === 'next';
    if (!formData.name.trim()) { toast.error('Item name is required'); return; }
    if (!formData.primary_unit) { toast.error('Primary unit is required'); return; }
    if (prefill && !formData.category_id) { toast.error('Choose the category'); return; }
    if (formBranches.length === 0) { toast.error('Select at least one branch (B1, B2 or B3)'); return; }
    const wrongLevel = levelError(formData.branch_levels, formBranches);
    if (wrongLevel) { toast.error(wrongLevel); return; }
    setSubmitting(true);
    try {
      const body = { ...formData, branch_levels: levelsToSend(formData.branch_levels, formBranches) };
      const res = item ? await axios.put(`/api/store/items/${item.id}`, body) : await axios.post('/api/store/items', body);
      toast.success(item ? 'Store item updated successfully' : 'Store item created successfully');
      onSaved(res.data, next);
    } catch (err) {
      console.error('Error saving item:', err);
      toast.error(err.response?.data?.error || 'Failed to save store item');
      setSubmitting(false);
    }
  };

  return (
    <div className="store-modal-overlay" onClick={submitting ? undefined : onClose}>
      <div className="store-modal-dialog store-modal-dialog-lg" role="dialog" aria-modal="true" aria-label="Store item" onClick={e => e.stopPropagation()}>
        <div className="store-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="store-header-icon">
              <Package size={20} />
            </div>
            <div>
              <h3 className="store-modal-title">{title || (item ? 'Edit Store Item' : 'Create New Store Item')}</h3>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>
                The cost price is taken from the purchases and shown in In Stock.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} disabled={submitting} className="store-modal-close" title="Close">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="store-modal-body">
            <div className="store-form-grid-auto">
              {/* Identity */}
              <div className="store-form-group">
                <label className="store-form-label">Item Code {item && <span style={{ color: 'var(--primary-dark, #d97706)' }}>*</span>}</label>
                <input
                  type="text"
                  value={formData.item_code}
                  onChange={(e) => setFormData({ ...formData, item_code: e.target.value })}
                  required={!!item}
                  placeholder={item ? '' : 'Automatic'}
                  aria-label="Item Code"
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
                    aria-label={f.label}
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
                  aria-label="Category"
                  required={!!prefill}
                  value={formData.category_id}
                  onChange={(e) => setFormData({ ...formData, category_id: e.target.value })}
                  className="store-form-select"
                >
                  <option value="">{prefill ? 'Choose the category…' : 'Unassigned'}</option>
                  {categories.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>

              <div className="store-form-group">
                <label className="store-form-label">
                  Stock Unit (Primary) <span style={{ color: 'var(--red, #ef4444)' }}>*</span>
                </label>
                <select
                  aria-label="Stock Unit"
                  required
                  value={formData.primary_unit}
                  onChange={(e) => setFormData({
                    ...formData,
                    primary_unit: e.target.value,
                    // The purchase unit became the stock unit: back to "Same as stock unit"
                    ...(formData.convert_purchases && formData.secondary_unit === e.target.value
                      ? { ...NO_UNIT_CONVERSION, secondary_unit: '', unit_conversion_ratio: 1 } : {})
                  })}
                  className="store-form-select"
                >
                  {units.map(u => (
                    <option key={u.id} value={u.short_code}>{u.name} ({u.short_code})</option>
                  ))}
                  {!formData.primary_unit && <option value="">Choose the unit…</option>}
                  {formData.primary_unit && !units.some(u => u.short_code === formData.primary_unit) && (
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

              <ItemUnitFields units={units} formData={formData} setFormData={setFormData} />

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

              {formBranches.length > 0 && (
                <StockLevelFields
                  branches={formBranches} unit={formData.primary_unit} value={formData.branch_levels}
                  onChange={branch_levels => setFormData(prev => ({ ...prev, branch_levels }))}
                />
              )}

              {/* Vendor: optional, never preselected, only vendors of these branches */}
              <div className="store-form-group">
                <label className="store-form-label">Supplier (Optional)</label>
                <select
                  aria-label="Supplier"
                  value={formData.default_vendor_id || ''}
                  onChange={(e) => {
                    const vid = e.target.value;
                    const parsed = vid ? parseInt(vid, 10) : null;
                    let curr = Array.isArray(formData.vendor_ids) ? formData.vendor_ids : [];
                    // "No vendor" also removes the vendor that was assigned
                    if (!parsed) curr = curr.filter(v => String(v) !== String(formData.default_vendor_id));
                    const nextIds = parsed && !curr.includes(parsed) ? [...curr, parsed] : curr;
                    setFormData({ ...formData, default_vendor_id: vid, vendor_ids: nextIds });
                  }}
                  className="store-form-select"
                >
                  <option value="">No supplier</option>
                  {vendorsForBranches.map(v => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
                {vendorsForBranches.length === 0 && (
                  <span style={{ fontSize: 11, color: 'var(--text-secondary, #6b7280)' }}>No supplier serves the selected branches yet.</span>
                )}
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

              {/* Menu items that use this store item (none selected for a new item) */}
              <div className="store-form-group col-full">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <label className="store-form-label" style={{ margin: 0 }}>
                    Used in Menu Items (Optional — {(formData.menu_item_ids || []).length} of {menuItems.length} selected)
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

          <div className="store-modal-footer">
            <button type="button" onClick={onClose} disabled={submitting} className="store-btn store-btn-secondary">Cancel</button>
            {!item && <button type="submit" value="close" disabled={submitting} className="store-btn store-btn-outline">Save & Close</button>}
            <button type="submit" value={item ? 'close' : 'next'} disabled={submitting} className="store-btn store-btn-primary">
              {submitting && <RefreshCw size={14} className="spin" />}
              <span>{item ? 'Save Changes' : 'Save & Next'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
