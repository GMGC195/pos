import { useState } from 'react'
import axios from '../api'
import toast from 'react-hot-toast'
import { CURRENCY } from '../config'
import ManageCategoriesModal from '../components/ManageCategoriesModal'
import AddCategoryModal from '../components/AddCategoryModal'
import Cropper from 'react-easy-crop'
import { getCroppedImg } from '../utils/cropImage'
import { 
  Search, 
  Plus, 
  Edit, 
  Trash2, 
  CheckCircle2, 
  MoreVertical,
  Download
} from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { usePOS } from '../contexts/POSContext'
import {
  MENU_BRANCH_OPTIONS, DEFAULT_MENU_BRANCHES, INTERNAL_BRANCH,
  parseItemBranches, menuBranchShort, sortMenuBranches,
} from '../utils/menuBranches'

const SIZES = ['S', 'M', 'L', 'XL', 'XXL', 'REGULAR', 'HALF', 'FULL', 'HALF KG', '1 KG']

const emptyForm = {
  name: '', category_ids: [], price: '', image_url: '',
  size_options: [], status: 'Active', short_code: '',
  available_branches: DEFAULT_MENU_BRANCHES,
}

const parseSizeOpt = (str, defaultPrice) => {
  const numDefault = parseFloat(defaultPrice) || 0;
  if (typeof str !== 'string') return { name: '', price: numDefault };
  if (str.includes(':')) {
    const [name, p] = str.split(':');
    return { name, price: parseFloat(p) || 0 };
  }
  return { name: str, price: numDefault };
};

export default function Inventory() {
  const {
    categories,
    setCategories,
    items,
    setItems,
    loading,
    inventoryCategory,
    setInventoryCategory,
    search,
    setSearch,
    loadData
  } = usePOS()
  const { user } = useAuth()
  const isAdmin = user?.role === 'Admin' || user?.role === 'Developer'

  // const [catFilter, setCatFilter] = useState('All') // Removed for persistence
  const [modal, setModal] = useState(null) // null | 'add' | 'edit'
  const [form, setForm] = useState(emptyForm)
  const [saving, setSaving] = useState(false)
  const [showManageCategories, setShowManageCategories] = useState(false)
  const [showAddCategory, setShowAddCategory] = useState(false)
  const [imgPreview, setImgPreview] = useState('')
  const [branchFilter, setBranchFilter] = useState('All') // New branch filter
  const [uploadingImage, setUploadingImage] = useState(false)
  const [newCustomSize, setNewCustomSize] = useState('')
  const [imageToCrop, setImageToCrop] = useState(null)
  const [crop, setCrop] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [croppedAreaPixels, setCroppedAreaPixels] = useState(null)
  const [showCategoryDropdown, setShowCategoryDropdown] = useState(false)

  // Filter items locally for the table
  const filteredItems = items.filter(item => {
    const matchesCategory = inventoryCategory === 'All' || 
      (item.category_names && item.category_names.includes(inventoryCategory)) ||
      item.category_name === inventoryCategory || 
      item.category === inventoryCategory;
    const matchesSearch = !search || 
      item.name.toLowerCase().includes(search.toLowerCase()) || 
      (item.category_names && item.category_names.some(c => c.toLowerCase().includes(search.toLowerCase()))) ||
      (item.category_name && item.category_name.toLowerCase().includes(search.toLowerCase())) ||
      (item.short_code && item.short_code.toLowerCase().includes(search.toLowerCase()));

    const branches = parseItemBranches(item.available_branches);
    const matchesBranch = branchFilter === 'All' || branches.includes(branchFilter);
    return matchesCategory && matchesSearch && matchesBranch;
  });

  const openAdd = () => {
    setForm(emptyForm)
    setImgPreview('')
    setModal('add')
  }

  const exportToExcel = async () => {
    try {
      const XLSX = await import('xlsx');
      const data = filteredItems.map(item => {
        let sizePrices = '';
        if (Array.isArray(item.size_options)) {
          sizePrices = item.size_options.map(o => {
             const opt = parseSizeOpt(o, item.price);
             return `${opt.name}: ${opt.price}`;
          }).join(', ');
        }
        
        const branches = sortMenuBranches(parseItemBranches(item.available_branches)).map(menuBranchShort);

        return {
          'Short Code': item.short_code || '',
          'Item Name': item.name,
          'Category': item.category_name || item.category || (item.category_names ? item.category_names.join(', ') : ''),
          'Sizes & Prices': sizePrices || `Default: ${item.price}`,
          'Status': item.status || 'Active',
          'Available Branches': branches.join(', ')
        };
      });

      const ws = XLSX.utils.json_to_sheet(data);
      
      // Set column widths so they don't look squished
      ws['!cols'] = [
        { wch: 15 }, // Short Code
        { wch: 30 }, // Item Name
        { wch: 25 }, // Category
        { wch: 45 }, // Sizes & Prices
        { wch: 15 }, // Status
        { wch: 30 }, // Available Branches
      ];

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Menu Items");
      XLSX.writeFile(wb, `Menu-Items-${new Date().toISOString().split('T')[0]}.xlsx`);
      toast.success('Excel downloaded successfully!');
    } catch (err) {
      console.error('Error exporting to Excel:', err);
      toast.error('Failed to export to Excel');
    }
  };

  const openEdit = item => {
    setForm({
      name: item.name,
      category_ids: item.category_ids || (item.category_id ? [item.category_id] : []),
      price: item.price,
      image_url: item.image_url,
      size_options: item.size_options || [],
      status: item.status,
      short_code: item.short_code || '',
      available_branches: sortMenuBranches(parseItemBranches(item.available_branches)),
      _id: item.id,
      _originalBranches: sortMenuBranches(parseItemBranches(item.available_branches)),
    })
    setImgPreview(item.image_url || '')
    setModal('edit')
  }

  const closeModal = () => { setModal(null); setForm(emptyForm); setImgPreview(''); setNewCustomSize(''); setImageToCrop(null); setShowCategoryDropdown(false); }

  const toggleSize = s => {
    setForm(f => {
      const existing = f.size_options.find(x => parseSizeOpt(x, 0).name === s);
      if (existing) {
        return { ...f, size_options: f.size_options.filter(x => x !== existing) };
      } else {
        return { ...f, size_options: [...f.size_options, `${s}:${f.price || 0}`] };
      }
    });
  }

  const updateSizePrice = (s, price) => {
    setForm(f => ({
      ...f,
      size_options: f.size_options.map(x => {
        if (parseSizeOpt(x, 0).name === s) return `${s}:${price}`;
        return x;
      })
    }));
  }

  const toggleFormBranch = value => {
    setForm(f => {
      const current = f.available_branches || []
      const next = current.includes(value) ? current.filter(b => b !== value) : [...current, value]
      return { ...f, available_branches: sortMenuBranches(next) }
    })
  }

  const handleSave = async () => {
    if (!form.name) return toast.error('Item name is required')
    const chosenBranches = sortMenuBranches(form.available_branches || [])
    // On edit, visibility is sent only when it was changed, so existing items
    // keep their saved visibility exactly as it is.
    const branchesChanged = modal === 'add'
      || chosenBranches.join('|') !== (form._originalBranches || []).join('|')
    if (isAdmin && branchesChanged && chosenBranches.length === 0) {
      return toast.error('Select at least one branch: R1, R2, R3 or INB')
    }
    setSaving(true)
    try {
      const payload = {
        name: form.name,
        category_ids: form.category_ids,
        price: parseFloat(form.price) || 0,
        image_url: form.image_url || '',
        size_options: form.size_options,
        status: form.status,
        short_code: form.short_code,
      }
      if (isAdmin && branchesChanged) payload.available_branches = chosenBranches
      if (modal === 'add') {
        const addRes = await axios.post('/api/items', payload)
        // Optimistic append to items list quickly to prevent flashing empty
        setItems(prev => [...prev, addRes.data])
      } else {
        const putRes = await axios.put(`/api/items/${form._id}`, payload)
        setItems(prev => prev.map(i => i.id === form._id ? putRes.data : i))
      }
      closeModal()
      await loadData(true)
      toast.success(modal === 'add' ? 'Item Added' : 'Item Updated')
    } catch (err) {
      console.error(err)
      toast.error(err?.response?.data?.error || 'Failed to save item.')
    } finally {
      setSaving(false)
    }
  }

  const handleImageUpload = (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader()
    reader.addEventListener('load', () => {
      setImageToCrop(reader.result)
    })
    reader.readAsDataURL(file)
    e.target.value = null; // reset input
  };

  const onCropComplete = (croppedArea, croppedAreaPixels) => {
    setCroppedAreaPixels(croppedAreaPixels)
  }

  const uploadCroppedImage = async () => {
    try {
      setUploadingImage(true)
      const croppedImageBlob = await getCroppedImg(imageToCrop, croppedAreaPixels)
      const formData = new FormData()
      formData.append('image', croppedImageBlob, 'cropped.jpg')

      const res = await axios.post('/api/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      })
      if (res.data && res.data.secure_url) {
        setForm(f => ({ ...f, image_url: res.data.secure_url }))
        setImgPreview(res.data.secure_url)
      }
      setImageToCrop(null)
    } catch (err) {
      console.error('Upload failed:', err)
      toast.error('Failed to upload image. Make sure Cloudinary keys are set in the backend.')
    } finally {
      setUploadingImage(false)
    }
  }

  const handleDelete = id => {
    toast((t) => (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '4px 0' }}>
        <span style={{ fontWeight: 600, fontSize: '14px', color: 'var(--text-primary)' }}>
          Are you sure you want to delete this item?
        </span>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button
            className="btn btn-sm btn-secondary"
            style={{ padding: '4px 10px', fontSize: '12px' }}
            onClick={() => toast.dismiss(t.id)}
          >
            Cancel
          </button>
          <button
            className="btn btn-sm btn-danger"
            style={{ padding: '4px 10px', fontSize: '12px', background: 'var(--red)', color: 'white', border: 'none' }}
            onClick={async () => {
              toast.dismiss(t.id);
              const loadingToast = toast.loading('Deleting...');
              try {
                await axios.delete(`/api/items/${id}`);
                setItems(prev => prev.filter(i => i.id !== id));
                toast.success('Item deleted', { id: loadingToast });
                await loadData(true);
              } catch (err) {
                toast.error('Delete failed: ' + (err?.response?.data?.error || err.message), { id: loadingToast });
              }
            }}
          >
            Delete
          </button>
        </div>
      </div>
    ), {
      duration: 6000,
      position: 'top-center',
    });
  }

  const toggleBranch = async (item, branchName) => {
    try {
      const branches = parseItemBranches(item.available_branches);
      const newBranches = branches.includes(branchName)
        ? branches.filter(b => b !== branchName)
        : sortMenuBranches([...branches, branchName]);
      
      // Optimistic update
      setItems(prev => prev.map(i => i.id === item.id ? { ...i, available_branches: newBranches } : i));
      
      await axios.patch(`/api/items/${item.id}/branches`, { available_branches: newBranches });
    } catch (err) {
      toast.error('Failed to update branch availability');
      loadData(true);
    }
  };

  return (
    <>
      {/* Toolbar */}
      <div className="inventory-toolbar">
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <Search size={16} style={{ position: 'absolute', left: 10, color: 'var(--text-muted)' }} />
          <input
            type="text"
            placeholder="Search items..."
            style={{ paddingLeft: 34 }}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
        <select value={inventoryCategory} onChange={e => setInventoryCategory(e.target.value)}>
          <option value="All">All Categories</option>
          {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
        </select>
        {isAdmin && (
          <select value={branchFilter} onChange={e => setBranchFilter(e.target.value)}>
            <option value="All">All Branches</option>
            <option value="Branch 1">Restaurant 1</option>
            <option value="Branch 2">Restaurant 2</option>
            <option value="Branch 3">Restaurant 3</option>
            <option value={INTERNAL_BRANCH}>Internal Branch (INB)</option>
          </select>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 10 }}>
          <button className="btn btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#fff', border: '1px solid var(--surface-2)', color: 'var(--text)' }} onClick={exportToExcel}>
            <Download size={18} /> Export Excel
          </button>
          <button className="btn btn-primary" style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'linear-gradient(135deg, #ff9800, #ff4b4b)', color: 'white', border: 'none' }} onClick={openAdd}>
            <Plus size={18} /> Add New Item
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="card" style={{ padding: 0 }}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Short Code</th>
                <th>Image</th>
                <th>Item Name</th>
                <th>Category</th>
                <th>Sizes & Prices</th>
                <th>Status</th>
                {isAdmin && <th>B1</th>}
                {isAdmin && <th>B2</th>}
                {isAdmin && <th>B3</th>}
                {isAdmin && <th title="Internal Branch">INB</th>}
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading
                ? Array.from({ length: 6 }).map((_, i) => (
                    <tr key={i}>
                      {Array.from({ length: isAdmin ? 12 : 8 }).map((__, j) => (
                        <td key={j}><div className="skeleton" style={{ height: 18, width: '80%', borderRadius: 4 }} /></td>
                      ))}
                    </tr>
                  ))
                : filteredItems.map((item, index) => (
                    <tr key={item.id}>
                      <td style={{ color: 'var(--text-muted)', fontWeight: 600 }}>{index + 1}</td>
                      <td>
                        {item.short_code ? <span className="badge" style={{ background: '#eee', color: '#333' }}>{item.short_code}</span> : '—'}
                      </td>
                      <td>
                        {item.image_url ? (
                          <img
                            src={item.image_url}
                            alt={item.name}
                            className="item-img"
                            onError={e => { e.target.style.display = 'none' }}
                          />
                        ) : (
                          <div style={{ width: 44, height: 44, borderRadius: 10, background: 'var(--surface-2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: 'var(--text-muted)', fontWeight: 600 }}>
                            No Img
                          </div>
                        )}
                      </td>
                      <td style={{ fontWeight: 600 }}>{item.name}</td>
                      <td>
                        {item.category_names && item.category_names.length > 0 ? (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {item.category_names.map(cName => (
                              <span key={cName} className="badge badge-info">{cName}</span>
                            ))}
                          </div>
                        ) : (
                          <span className="badge badge-info">{item.category_name || '—'}</span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {(item.size_options && item.size_options.length > 0) ? (
                            item.size_options.map(s => {
                               const { name, price } = parseSizeOpt(s, item.price);
                               return (
                                 <span key={name} className="badge badge-warning" style={{ padding: '4px 8px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                   {name}: {price.toFixed(2)}
                                 </span>
                               )
                            })
                          ) : (
                               <span className="badge badge-warning" style={{ padding: '4px 8px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                 {CURRENCY}{parseFloat(item.price).toFixed(2)}
                               </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <span className={`badge ${item.status === 'Active' ? 'badge-success' : 'badge-danger'}`}>
                          {item.status || 'Active'}
                        </span>
                      </td>
                      {isAdmin && (
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <input 
                              type="checkbox" 
                              checked={parseItemBranches(item.available_branches).includes('Branch 1')}
                              onChange={() => toggleBranch(item, 'Branch 1')}
                              style={{ cursor: 'pointer', width: 20, height: 20, accentColor: 'var(--primary)' }}
                              title="Toggle Branch 1"
                            />
                          </div>
                        </td>
                      )}
                      {isAdmin && (
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <input 
                              type="checkbox" 
                              checked={parseItemBranches(item.available_branches).includes('Branch 2')}
                              onChange={() => toggleBranch(item, 'Branch 2')}
                              style={{ cursor: 'pointer', width: 20, height: 20, accentColor: 'var(--primary)' }}
                              title="Toggle Branch 2"
                            />
                          </div>
                        </td>
                      )}
                      {isAdmin && (
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <input 
                              type="checkbox" 
                              checked={parseItemBranches(item.available_branches).includes('Branch 3')}
                              onChange={() => toggleBranch(item, 'Branch 3')}
                              style={{ cursor: 'pointer', width: 20, height: 20, accentColor: 'var(--primary)' }}
                              title="Toggle Branch 3"
                            />
                          </div>
                        </td>
                      )}
                      {isAdmin && (
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <input
                              type="checkbox"
                              checked={parseItemBranches(item.available_branches).includes(INTERNAL_BRANCH)}
                              onChange={() => toggleBranch(item, INTERNAL_BRANCH)}
                              style={{ cursor: 'pointer', width: 20, height: 20, accentColor: 'var(--primary)' }}
                              title="Toggle Internal Branch (INB)"
                            />
                          </div>
                        </td>
                      )}
                      <td>
                        <div className="table-actions" style={{ display: 'flex', gap: 8 }}>
                          <button className="btn btn-sm btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: 6 }} onClick={() => openEdit(item)}><Edit size={14} /> Edit</button>
                          <button className="btn btn-sm btn-danger" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => handleDelete(item.id)}><Trash2 size={16} /></button>
                        </div>
                      </td>
                    </tr>
                  ))
              }
              {!loading && filteredItems.length === 0 && (
                <tr>
                  <td colSpan={isAdmin ? 12 : 8} style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>
                    No items found. Click "Add New Item" to get started.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal */}
      {modal && (
        <div className="modal-overlay" onClick={e => { if (e.target.classList.contains('modal-overlay')) closeModal() }}>
          <style>{`
            .inventory-modal-body::-webkit-scrollbar {
              width: 12px;
            }
            .inventory-modal-body::-webkit-scrollbar-track {
              background: var(--surface);
              border-radius: 6px;
            }
            .inventory-modal-body::-webkit-scrollbar-thumb {
              background: #cbd5e1;
              border-radius: 6px;
              border: 3px solid var(--surface);
            }
            .inventory-modal-body::-webkit-scrollbar-thumb:hover {
              background: #94a3b8;
            }
          `}</style>
          <div className="modal" style={{ display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden', maxHeight: '90vh' }}>
            <div className="modal-header" style={{ padding: '24px 24px 0 24px', marginBottom: 16, flexShrink: 0 }}>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {modal === 'add' ? <><Plus size={20} /> Add New Item</> : <><Edit size={20} /> Edit Item</>}
              </h3>
              <button className="modal-close" onClick={closeModal}>✕</button>
            </div>

            <div className="inventory-modal-body" style={{ padding: '0 24px', overflowY: 'auto', flex: 1 }}>
              <div className="form-row">
              <div className="form-group">
                <label>Item Name *</label>
                <input className="form-control" placeholder="e.g. Margherita Classic" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
              </div>
              <div className="form-group">
                <label>Short Code</label>
                <input className="form-control" placeholder="e.g. SA1" value={form.short_code} onChange={e => setForm(f => ({ ...f, short_code: e.target.value }))} />
              </div>
              <div className="form-group">
                <label>Regular Price ({CURRENCY})</label>
                <input className="form-control" type="number" step="0.01" placeholder="0.00 (optional)" value={form.price} onChange={e => setForm(f => ({ ...f, price: e.target.value }))} />
              </div>
            </div>

            <div className="form-row">
              <div className="form-group">
                <label style={{ display: 'flex', justifyContent: 'space-between' }}>
                  Category
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button 
                      type="button" 
                      className="btn btn-sm" 
                      style={{ padding: '0 4px', fontSize: 11, color: 'var(--red)', background: 'transparent' }}
                      onClick={() => setShowAddCategory(true)}
                    >
                      + New
                    </button>
                    <button 
                      type="button" 
                      className="btn btn-sm" 
                      style={{ padding: '0 4px', fontSize: 12, color: 'var(--text-primary)', background: 'transparent', display: 'flex', alignItems: 'center' }}
                      title="Manage Categories"
                      onClick={() => setShowManageCategories(true)}
                    >
                      <MoreVertical size={16} />
                    </button>
                  </div>
                </label>
                <div style={{ position: 'relative' }}>
                  <div 
                    className="form-control" 
                    style={{ cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                    onClick={() => setShowCategoryDropdown(!showCategoryDropdown)}
                  >
                    <span>
                      {form.category_ids.length > 0 
                        ? `${form.category_ids.length} categories selected` 
                        : 'Select categories'}
                    </span>
                    <span style={{ fontSize: 10 }}>▼</span>
                  </div>
                  {showCategoryDropdown && (
                    <div style={{ 
                      position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 10, 
                      maxHeight: '200px', overflowY: 'auto', 
                      background: 'var(--surface)', border: '1px solid var(--border)', 
                      borderRadius: '6px', padding: '8px', marginTop: '4px',
                      boxShadow: '0 4px 6px rgba(0,0,0,0.1)'
                    }}>
                      {categories.map(c => (
                        <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', cursor: 'pointer', fontWeight: 400 }}>
                          <input 
                            type="checkbox" 
                            checked={form.category_ids.includes(c.id)}
                            onChange={(e) => {
                              const isChecked = e.target.checked;
                              setForm(f => ({
                                ...f,
                                category_ids: isChecked 
                                  ? [...f.category_ids, c.id] 
                                  : f.category_ids.filter(id => id !== c.id)
                              }))
                            }}
                          />
                          {c.name}
                        </label>
                      ))}
                      {categories.length === 0 && <span style={{ color: 'var(--text-muted)' }}>No categories found</span>}
                    </div>
                  )}
                </div>
              </div>
              <div className="form-group">
                <label>Status</label>
                <select className="form-control" value={form.status} onChange={e => setForm(f => ({ ...f, status: e.target.value }))}>
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>
            </div>

            {isAdmin && (
              <div className="form-group">
                <label>Branch Visibility</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {MENU_BRANCH_OPTIONS.map(opt => {
                    const checked = (form.available_branches || []).includes(opt.value)
                    return (
                      <label
                        key={opt.value}
                        title={opt.label}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', margin: 0,
                          padding: '6px 12px', borderRadius: 8, fontWeight: 600, fontSize: 13,
                          border: `1px solid ${checked ? 'var(--primary)' : 'var(--surface-2, #e5e7eb)'}`,
                          background: checked ? 'rgba(255, 75, 75, 0.08)' : 'transparent',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleFormBranch(opt.value)}
                          style={{ width: 16, height: 16, cursor: 'pointer', accentColor: 'var(--primary)' }}
                        />
                        {opt.short}
                      </label>
                    )
                  })}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
                  {modal === 'edit' && (form._originalBranches || []).length === 0 && (form.available_branches || []).length === 0
                    ? 'No branch set: shown in R1, R2 and R3 (not in INB). Select branches to restrict it.'
                    : 'R1-R3 = restaurants, INB = Internal Branch. The item appears only where selected.'}
                </div>
              </div>
            )}

            <div className="form-group">
              <label>Image URL</label>
              <div style={{ display: 'flex', gap: '10px' }}>
                <input
                  className="form-control"
                  placeholder="https://..."
                  value={form.image_url}
                  onChange={e => { setForm(f => ({ ...f, image_url: e.target.value })); setImgPreview(e.target.value) }}
                />
                <input 
                  type="file" 
                  accept="image/*" 
                  onChange={handleImageUpload}
                  style={{ display: 'none' }} 
                  id="imageUpload"
                />
                <label 
                  htmlFor="imageUpload" 
                  className="btn btn-secondary" 
                  style={{ cursor: 'pointer', whiteSpace: 'nowrap', opacity: uploadingImage ? 0.6 : 1, display: 'flex', alignItems: 'center' }}
                >
                  {uploadingImage ? 'Uploading...' : 'Upload Image'}
                </label>
              </div>
              {imgPreview && (
                <div style={{ position: 'relative', marginTop: 8 }}>
                  <img
                    src={imgPreview}
                    alt="Preview"
                    style={{ width: '100%', height: 120, objectFit: 'cover', borderRadius: 8 }}
                    onError={e => { e.target.style.display = 'none' }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    style={{ position: 'absolute', bottom: 8, right: 8, background: 'rgba(0,0,0,0.6)', color: 'white', border: 'none' }}
                    onClick={() => setImageToCrop(imgPreview)}
                  >
                    Adjust Crop
                  </button>
                </div>
              )}
            </div>

            <div className="form-group">
              <label>Size Options & Specific Prices</label>
              <div className="size-checkboxes" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {(() => {
                  const displaySizes = [...SIZES];
                  form.size_options.forEach(opt => {
                    const parsedName = parseSizeOpt(opt, 0).name;
                    if (!displaySizes.includes(parsedName) && parsedName.trim() !== '') {
                      displaySizes.push(parsedName);
                    }
                  });
                  return displaySizes.map(s => {
                    const optStr = form.size_options.find(x => parseSizeOpt(x, 0).name === s);
                    const isChecked = !!optStr;
                    const optPrice = isChecked ? parseSizeOpt(optStr, form.price).price : parseFloat(form.price) || 0;
                    return (
                      <div key={s} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <div
                          className={`size-check ${isChecked ? 'checked' : ''}`}
                          onClick={() => toggleSize(s)}
                          style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, minWidth: 60 }}
                        >
                          <input type="checkbox" checked={isChecked} readOnly />
                          <span style={{ fontWeight: 600 }}>{s}</span>
                        </div>
                        {isChecked && (
                          <input 
                            type="number" 
                            step="0.01"
                            className="form-control" 
                            style={{ width: 120, padding: '4px 8px' }}
                            value={optPrice} 
                            onChange={e => updateSizePrice(s, e.target.value)}
                            onClick={e => e.stopPropagation()}
                            placeholder="Price"
                          />
                        )}
                        {!SIZES.includes(s) && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ padding: '6px', color: 'var(--red)', background: 'transparent' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setForm(f => ({
                                ...f,
                                size_options: f.size_options.filter(x => parseSizeOpt(x, 0).name !== s)
                              }));
                            }}
                            title="Delete custom size"
                          >
                            <Trash2 size={16} />
                          </button>
                        )}
                      </div>
                    );
                  })
                })()}

                {/* Custom size input row */}
                <div style={{ display: 'flex', gap: 8, marginTop: 4, alignItems: 'center' }}>
                  <input 
                    className="form-control"
                    style={{ flex: 1 }}
                    placeholder="Enter Custom Size (e.g. T1)" 
                    value={newCustomSize}
                    onChange={e => setNewCustomSize(e.target.value.toUpperCase())}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (newCustomSize.trim()) {
                          const name = newCustomSize.trim();
                          const existing = form.size_options.find(x => parseSizeOpt(x, 0).name === name);
                          if (!existing) {
                            setForm(f => ({ ...f, size_options: [...f.size_options, `${name}:${parseFloat(f.price) || 0}`] }));
                          }
                          setNewCustomSize('');
                        }
                      }
                    }}
                  />
                  <button 
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      if (newCustomSize.trim()) {
                        const name = newCustomSize.trim();
                        const existing = form.size_options.find(x => parseSizeOpt(x, 0).name === name);
                        if (!existing) {
                          setForm(f => ({ ...f, size_options: [...f.size_options, `${name}:${parseFloat(f.price) || 0}`] }));
                        }
                        setNewCustomSize('');
                      }
                    }}
                  >
                    Add Size
                  </button>
                </div>
              </div>
            </div>

            </div>
            <div className="modal-footer" style={{ padding: '16px 24px 24px 24px', marginTop: 0, borderTop: '1px solid var(--surface-2)', flexShrink: 0 }}>
              <button className="btn btn-secondary" onClick={closeModal}>Cancel</button>
              <button className="btn btn-primary" style={{ display: 'flex', alignItems: 'center', gap: 6 }} onClick={handleSave} disabled={saving}>
                {saving ? 'Saving...' : modal === 'add' ? <><Plus size={18} /> Add Item</> : <><CheckCircle2 size={18} /> Save Changes</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Image Crop Modal */}
      {imageToCrop && (
        <div className="modal-overlay" style={{ zIndex: 1100 }}>
          <div className="modal" style={{ width: 500, maxWidth: '90%', padding: '20px', display: 'flex', flexDirection: 'column' }}>
            <h3>Adjust Image</h3>
            <div style={{ position: 'relative', width: '100%', height: 300, background: '#333', marginTop: 16, borderRadius: 8, overflow: 'hidden' }}>
              <Cropper
                image={imageToCrop}
                crop={crop}
                zoom={zoom}
                aspect={1}
                onCropChange={setCrop}
                onCropComplete={onCropComplete}
                onZoomChange={setZoom}
              />
            </div>
            <div style={{ marginTop: 16, display: 'flex', alignItems: 'center', gap: 16 }}>
              <span style={{ fontSize: 14 }}>Zoom</span>
              <input
                type="range"
                value={zoom}
                min={1}
                max={3}
                step={0.1}
                aria-labelledby="Zoom"
                onChange={(e) => setZoom(e.target.value)}
                style={{ flex: 1, accentColor: 'var(--primary)' }}
              />
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 24 }}>
              <button className="btn btn-secondary" onClick={() => setImageToCrop(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={uploadCroppedImage} disabled={uploadingImage}>
                {uploadingImage ? 'Uploading...' : 'Save & Upload'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showManageCategories && (
        <ManageCategoriesModal 
          categories={categories} 
          setCategories={setCategories} 
          onClose={() => setShowManageCategories(false)} 
          onCategoryChange={() => loadData()}
        />
      )}
      {showAddCategory && (
        <AddCategoryModal 
          categories={categories}
          setCategories={setCategories}
          onClose={() => setShowAddCategory(false)}
          onCategoryAdded={(cat) => setForm(f => ({ ...f, category_id: cat.id }))}
        />
      )}
    </>
  )
}
