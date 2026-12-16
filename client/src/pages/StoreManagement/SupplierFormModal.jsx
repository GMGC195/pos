import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { X } from 'lucide-react';
import axios from '../../api';
import BranchCheckboxes from './BranchCheckboxes';
import { CANONICAL_BRANCHES, branchesOf } from './storeUtils';

// Add / edit a supplier (Suppliers page and Purchases). vendor = null adds a new one; onSaved
// receives the saved supplier.
export default function SupplierFormModal({ vendor = null, onClose, onSaved }) {
  const [saving, setSaving] = useState(false);
  const [allStoreItems, setAllStoreItems] = useState([]);
  const [selectedItemIds, setSelectedItemIds] = useState([]);
  const [itemsReady, setItemsReady] = useState(!vendor);
  const [name, setName] = useState(vendor?.name || '');
  const [contactPerson, setContactPerson] = useState(vendor?.contact_person || '');
  const [phone, setPhone] = useState(vendor?.phone || '');
  const [whatsapp, setWhatsapp] = useState(vendor?.whatsapp || '');
  const [email, setEmail] = useState(vendor?.email || '');
  const [address, setAddress] = useState(vendor?.address || '');
  const [taxNumber, setTaxNumber] = useState(vendor?.tax_number || '');
  const [paymentTerms, setPaymentTerms] = useState(vendor?.payment_terms || 'Cash');
  // Branches the supplier serves; all three for a new one
  const [vendorBranches, setVendorBranches] = useState(() => (vendor ? branchesOf(vendor) : [...CANONICAL_BRANCHES]));

  useEffect(() => {
    axios.get('/api/store/items?status=Active').then(r => setAllStoreItems(r.data || [])).catch(() => {});
    if (!vendor) return;
    axios.get(`/api/store/vendors/${vendor.id}/items`)
      .then(r => { setSelectedItemIds((r.data || []).map(it => it.item_id)); setItemsReady(true); })
      .catch(() => toast.error('The items of this supplier could not be loaded. Close and open it again.'));
  }, [vendor]);

  const handleSave = async (e) => {
    e.preventDefault();
    if (!name.trim()) { toast.error('Supplier name is required'); return; }
    if (vendorBranches.length === 0) { toast.error('Select at least one branch (B1, B2 or B3) for this supplier'); return; }
    setSaving(true);
    try {
      const payload = {
        name, contact_person: contactPerson, phone, whatsapp, email, address, tax_number: taxNumber,
        payment_terms: paymentTerms, notes: vendor?.notes || '', branches: vendorBranches, item_ids: selectedItemIds
      };
      const res = vendor
        ? await axios.put(`/api/store/vendors/${vendor.id}`, payload)
        : await axios.post('/api/store/vendors', payload);
      toast.success(vendor ? 'Supplier updated' : 'Supplier added');
      onSaved(res.data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save the supplier');
      setSaving(false);
    }
  };

  return (
    <div className="store-modal-overlay" onClick={saving ? undefined : onClose}>
      <div className="store-modal-dialog store-modal-dialog-lg supplier-dialog" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
        <div className="store-modal-header">
          <h3 className="store-modal-title">{vendor ? 'Edit Supplier' : 'Add Supplier'}</h3>
          <button type="button" className="store-modal-close" onClick={onClose} disabled={saving} title="Close"><X size={18} /></button>
        </div>
        <form onSubmit={handleSave}>
          <div className="store-modal-body supplier-fields">
            <div>
              <label className="store-form-label">
                Company / Vendor Name <span style={{ color: '#ef4444' }}>*</span>
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Almarai Dairy Co."
                value={name}
                onChange={e => setName(e.target.value)}
                className="store-form-input"
              />
            </div>

            {/* Branches: the supplier is offered only in the branches ticked here */}
            <BranchCheckboxes value={vendorBranches} onChange={setVendorBranches} label="Supplies Branches" />

            <div className="store-form-grid-2">
              <div>
                <label className="store-form-label">
                  Contact Person
                </label>
                <input
                  type="text"
                  placeholder="e.g. Tariq Khan"
                  value={contactPerson}
                  onChange={e => setContactPerson(e.target.value)}
                  className="store-form-input"
                />
              </div>

              <div>
                <label className="store-form-label">
                  Phone / Mobile
                </label>
                <input
                  type="text"
                  placeholder="e.g. +966 50 123 4567"
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  className="store-form-input"
                />
              </div>
            </div>

            <div className="store-form-grid-2">
              <div>
                <label className="store-form-label">
                  WhatsApp
                </label>
                <input
                  type="text"
                  placeholder="e.g. +966 50 123 4567"
                  value={whatsapp}
                  onChange={e => setWhatsapp(e.target.value)}
                  className="store-form-input"
                />
              </div>

              <div>
                <label className="store-form-label">
                  Email Address
                </label>
                <input
                  type="email"
                  placeholder="e.g. sales@vendor.com"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  className="store-form-input"
                />
              </div>
            </div>

            <div className="store-form-grid-2">
              <div>
                <label className="store-form-label">
                  Tax / VAT Number
                </label>
                <input
                  type="text"
                  placeholder="15-digit Tax ID"
                  value={taxNumber}
                  onChange={e => setTaxNumber(e.target.value)}
                  className="store-form-input"
                />
              </div>

              <div>
                <label className="store-form-label">
                  Payment Terms
                </label>
                <select
                  value={paymentTerms}
                  onChange={e => setPaymentTerms(e.target.value)}
                  className="store-form-input"
                >
                  <option value="Cash">Cash on Delivery</option>
                  <option value="Credit 15 Days">Credit 15 Days</option>
                  <option value="Credit 30 Days">Credit 30 Days</option>
                  <option value="Bank Transfer">Bank Transfer</option>
                </select>
              </div>
            </div>

            <div>
              <label className="store-form-label">
                Address / Location Notes
              </label>
              <input
                type="text"
                placeholder="e.g. Makkah Industrial Area, Warehouse #12"
                value={address}
                onChange={e => setAddress(e.target.value)}
                className="store-form-input"
              />
            </div>

            <div>
              <label className="store-form-label">
                Supplied Items ({selectedItemIds.length} selected)
              </label>
              <div style={{
                maxHeight: 150,
                overflowY: 'auto',
                border: '1.5px solid var(--surface-2)',
                borderRadius: 8,
                padding: 8,
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
                gap: 6,
                background: 'var(--surface)'
              }}>
                {allStoreItems.length === 0 ? (
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>No active store items found.</span>
                ) : allStoreItems.map(it => {
                  const checked = selectedItemIds.includes(it.id);
                  return (
                    <label
                      key={it.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                        padding: '4px 8px',
                        borderRadius: 6,
                        background: checked ? 'rgba(244, 180, 0, 0.14)' : 'white',
                        border: checked ? '1px solid var(--primary)' : '1px solid var(--surface-2)',
                        cursor: 'pointer'
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setSelectedItemIds(prev =>
                            checked ? prev.filter(x => x !== it.id) : [...prev, it.id]
                          );
                        }}
                      />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {it.name} ({it.primary_unit})
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="store-modal-footer">
            <button type="button" className="store-btn store-btn-secondary" disabled={saving} onClick={onClose}>Cancel</button>
            <button type="submit" className="store-btn store-btn-primary" disabled={saving || !itemsReady}>
              {saving ? 'Saving…' : 'Save Supplier'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
