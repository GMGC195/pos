import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, MoreVertical, Edit2, Check, Users, User, Globe, ArrowLeft, Search, Eye, RotateCcw, ListChecks } from 'lucide-react';
import toast from 'react-hot-toast';
import axios from '../api';
import { CURRENCY } from '../config';
import { EXPENSE_COMPONENTS_FALLBACK, RULE_SOURCE_LABELS, buildExpenseParts } from '../utils/expenseRules';

const SOURCE_COLORS = {
  default: { bg: '#f1f5f9', fg: '#475569', border: '#cbd5e1' },
  all_users: { bg: '#eff6ff', fg: '#1d4ed8', border: '#bfdbfe' },
  custom: { bg: '#f5f3ff', fg: '#6d28d9', border: '#ddd6fe' },
  individual: { bg: '#ecfdf5', fg: '#047857', border: '#a7f3d0' }
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmt = (n) => `${CURRENCY} ${round2(n).toFixed(2)}`;
const allUnchecked = (components) => Object.fromEntries(components.map(c => [c.key, false]));

const overlayStyle = { position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', zIndex: 1000 };
const boxStyle = { background: '#fff', borderRadius: '12px', width: '100%', maxWidth: '560px', maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 50px rgba(0,0,0,0.25)', overflow: 'hidden' };
const btn = (variant = 'primary') => ({
  padding: '7px 14px', borderRadius: '6px', fontSize: '12px', fontWeight: 700, cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', gap: '6px',
  ...(variant === 'primary'
    ? { background: '#1d4ed8', color: '#fff', border: '1px solid #1d4ed8' }
    : variant === 'danger'
      ? { background: '#fff', color: '#b91c1c', border: '1px solid #fecaca' }
      : { background: '#fff', color: '#334155', border: '1px solid #cbd5e1' })
});

function SourceBadge({ source }) {
  const c = SOURCE_COLORS[source] || SOURCE_COLORS.default;
  return (
    <span style={{ fontSize: '10px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px', background: c.bg, color: c.fg, border: `1px solid ${c.border}`, textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap' }}>
      {RULE_SOURCE_LABELS[source] || source}
    </span>
  );
}

// Read-only list of which components a rule set counts.
function RuleChips({ rules, components }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
      {components.map(c => {
        const on = !!rules?.[c.key];
        return (
          <span key={c.key} style={{ fontSize: '11px', fontWeight: 700, padding: '3px 8px', borderRadius: '6px', background: on ? '#ecfdf5' : '#f8fafc', color: on ? '#047857' : '#94a3b8', border: `1px solid ${on ? '#a7f3d0' : '#e2e8f0'}`, textDecoration: on ? 'none' : 'line-through' }}>
            {on ? '✓' : '✕'} {c.label}
          </span>
        );
      })}
    </div>
  );
}

function RuleCheckboxes({ value, onChange, components, amounts }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
      {components.map(c => (
        <label key={c.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '8px 10px', border: '1px solid #e2e8f0', borderRadius: '8px', cursor: 'pointer', background: value[c.key] ? '#f0fdf4' : '#fff' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: '#1e293b' }}>
            <input type="checkbox" checked={!!value[c.key]} onChange={e => onChange({ ...value, [c.key]: e.target.checked })} style={{ width: 16, height: 16, cursor: 'pointer' }} />
            {c.label}
          </span>
          {amounts && <span style={{ fontSize: '12px', fontWeight: 700, color: '#475569' }}>{fmt(amounts[c.key])}</span>}
        </label>
      ))}
    </div>
  );
}

function when(info) {
  if (!info?.updated_at) return null;
  const d = new Date(info.updated_at);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.toLocaleString()}${info.updated_by ? ` · ${info.updated_by}` : ''}`;
}

/**
 * Expense breakdown and Total Expense rule management for one payroll row.
 * Views: breakdown → edit (individual) | all-users | custom (pick users → rules) | overview
 */
export default function ExpenseBreakdownModal({ row, month, canEdit, onClose, onRulesChanged }) {
  const [view, setView] = useState('breakdown');
  const [menuOpen, setMenuOpen] = useState(false);
  const [rulesData, setRulesData] = useState(null);
  const [saving, setSaving] = useState(false);
  const [editRules, setEditRules] = useState({});
  const [draftRules, setDraftRules] = useState({});
  const [customStep, setCustomStep] = useState(1);
  const [customSelected, setCustomSelected] = useState([]);
  const [userSearch, setUserSearch] = useState('');
  const [inspectId, setInspectId] = useState(null);
  const menuRef = useRef(null);

  const components = rulesData?.components || EXPENSE_COMPONENTS_FALLBACK;
  const exp = row?.expense_breakdown;
  const effective = row?.expense_rules || { rules: exp?.rules, source: 'default' };

  const loadRules = async () => {
    try {
      const res = await axios.get('/api/payroll/expense-rules');
      setRulesData(res.data);
    } catch (err) {
      toast.error(err?.response?.data?.error || 'Could not load expense rules');
    }
  };

  useEffect(() => { loadRules(); }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  const parts = useMemo(() => buildExpenseParts(row, view === 'edit' ? editRules : null), [row, view, editRules]);
  const amounts = useMemo(() => Object.fromEntries((parts || []).map(p => [p.key, p.amount])), [parts]);
  const total = (parts || []).reduce((s, p) => s + (p.included ? p.amount : 0), 0);

  const overrides = rulesData?.overrides || [];
  const overrideCount = overrides.length;

  const afterSave = async (message) => {
    toast.success(message);
    await Promise.all([loadRules(), onRulesChanged ? onRulesChanged() : null]);
  };

  const errorText = (err, fallback) => err?.response?.data?.error || err?.message || fallback;

  const saveIndividual = async () => {
    setSaving(true);
    try {
      const res = await axios.put(`/api/payroll/expense-rules/employee/${row.id}`, { rules: editRules });
      await afterSave(res.data?.message || 'Expense rule saved for this user.');
      setView('breakdown');
    } catch (err) {
      toast.error(errorText(err, 'Could not save the expense rule'));
    } finally {
      setSaving(false);
    }
  };

  const resetIndividual = async () => {
    setSaving(true);
    try {
      const res = await axios.delete(`/api/payroll/expense-rules/employee/${row.id}`);
      await afterSave(res.data?.message || 'User now follows the All Users / default rule.');
      setView('breakdown');
    } catch (err) {
      toast.error(errorText(err, 'Could not reset the expense rule'));
    } finally {
      setSaving(false);
    }
  };

  const clearUserRule = async (employeeId) => {
    setSaving(true);
    try {
      const res = await axios.delete(`/api/payroll/expense-rules/employee/${employeeId}`);
      await afterSave(res.data?.message || 'Rule removed.');
      setInspectId(null);
    } catch (err) {
      toast.error(errorText(err, 'Could not remove the rule'));
    } finally {
      setSaving(false);
    }
  };

  const applyAllUsers = async () => {
    setSaving(true);
    try {
      const res = await axios.put('/api/payroll/expense-rules/all-users', { rules: draftRules });
      await afterSave(res.data?.message || 'Expense rule applied to all users.');
      setView('breakdown');
    } catch (err) {
      toast.error(errorText(err, 'Could not apply the rule to all users'));
    } finally {
      setSaving(false);
    }
  };

  const applyCustom = async () => {
    setSaving(true);
    try {
      const res = await axios.put('/api/payroll/expense-rules/custom', { employee_ids: customSelected, rules: draftRules });
      await afterSave(res.data?.message || 'Expense rule applied to the selected users.');
      setView('breakdown');
    } catch (err) {
      toast.error(errorText(err, 'Could not apply the rule to the selected users'));
    } finally {
      setSaving(false);
    }
  };

  const openView = (next) => {
    setMenuOpen(false);
    setDraftRules(allUnchecked(components));
    if (next === 'custom') {
      setCustomStep(1);
      setCustomSelected([]);
      setUserSearch('');
    }
    setInspectId(null);
    setView(next);
  };

  if (!row) return null;

  const header = (title, subtitle, back) => (
    <div style={{ padding: '14px 16px', borderBottom: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: '10px' }}>
      {back && (
        <button onClick={back} title="Back" style={{ ...btn('ghost'), padding: '5px 7px' }}><ArrowLeft size={14} /></button>
      )}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>{title}</div>
        {subtitle && <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>{subtitle}</div>}
      </div>
      {view === 'breakdown' && canEdit && (
        <div ref={menuRef} style={{ position: 'relative' }}>
          <button onClick={() => setMenuOpen(o => !o)} title="Rule options" style={{ ...btn('ghost'), padding: '5px 7px' }}>
            <MoreVertical size={16} />
          </button>
          {menuOpen && (
            <div style={{ position: 'absolute', right: 0, top: '110%', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', boxShadow: '0 10px 25px rgba(0,0,0,0.15)', minWidth: '230px', zIndex: 5, overflow: 'hidden' }}>
              {[
                { key: 'all-users', icon: <Globe size={14} />, label: 'Apply Rule for All Users' },
                { key: 'custom', icon: <Users size={14} />, label: 'Apply Rule for Custom Users' },
                { key: 'overview', icon: <Eye size={14} />, label: 'View Existing Rules' }
              ].map(item => (
                <button key={item.key} onClick={() => openView(item.key)} style={{ width: '100%', textAlign: 'left', padding: '10px 12px', background: '#fff', border: 'none', borderBottom: '1px solid #f1f5f9', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600, color: '#1e293b', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {item.icon}{item.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <button onClick={onClose} title="Close" style={{ ...btn('ghost'), padding: '5px 7px' }}><X size={16} /></button>
    </div>
  );

  const footer = (children) => (
    <div style={{ padding: '12px 16px', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>{children}</div>
  );

  const body = (children) => <div style={{ padding: '14px 16px', overflowY: 'auto', flex: 1 }}>{children}</div>;

  const savedPanel = (title, info, emptyText) => (
    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px 12px', marginBottom: '14px' }}>
      <div style={{ fontSize: '11px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '6px' }}>{title}</div>
      {info ? (
        <>
          <RuleChips rules={info.rules} components={components} />
          {when(info) && <div style={{ fontSize: '10.5px', color: '#94a3b8', marginTop: '6px' }}>Saved {when(info)}</div>}
        </>
      ) : (
        <div style={{ fontSize: '12px', color: '#64748b' }}>{emptyText}</div>
      )}
    </div>
  );

  let content;

  if (view === 'breakdown' || view === 'edit') {
    const editing = view === 'edit';
    const shownParts = parts || [];
    content = (
      <>
        {header(editing ? 'Edit Expense Rules' : 'Expense Breakdown', `${row.name}${row.employee_id ? ` · ${row.employee_id}` : ''} · ${month}`, editing ? () => setView('breakdown') : null)}
        {body(
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '12px', fontSize: '12px', color: '#475569' }}>
              <span>Rules in effect from:</span>
              <SourceBadge source={effective.source} />
              {when(effective) && <span style={{ fontSize: '10.5px', color: '#94a3b8' }}>{when(effective)}</span>}
            </div>

            {!exp || shownParts.length === 0 ? (
              <div style={{ fontSize: '12px', color: '#64748b' }}>No expense breakdown is available for this row.</div>
            ) : editing ? (
              <>
                <div style={{ fontSize: '12px', color: '#475569', marginBottom: '8px' }}>Tick the components to count in this user's Total Expense. Only this user is affected.</div>
                <RuleCheckboxes value={editRules} onChange={setEditRules} components={components} amounts={amounts} />
              </>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {shownParts.map(p => (
                  <div key={p.key} style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 10px', background: p.included ? '#fff' : '#f8fafc', opacity: p.included ? 1 : 0.75 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>
                        <span style={{ width: 18, height: 18, borderRadius: 4, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: p.included ? '#16a34a' : '#e2e8f0', color: '#fff' }}>
                          {p.included && <Check size={12} strokeWidth={3} />}
                        </span>
                        {p.label}
                        <span style={{ fontSize: '10px', fontWeight: 700, color: p.included ? '#16a34a' : '#94a3b8' }}>{p.included ? 'Included' : 'Not included'}</span>
                      </span>
                      <span style={{ fontSize: '13px', fontWeight: 800, color: p.included ? '#0f172a' : '#94a3b8', textDecoration: p.included ? 'none' : 'line-through' }}>{fmt(p.amount)}</span>
                    </div>
                    {Array.isArray(p.items) && p.items.length > 0 && (
                      <div style={{ marginTop: '6px', paddingLeft: '26px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        {p.items.map((it, i) => (
                          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11.5px', color: '#64748b' }}>
                            <span>{it.label}{it.recurring ? ' (monthly)' : ''}{it.untracked ? ' (no total limit recorded, not counted)' : ''}</span>
                            <span>{fmt(it.amount)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {!editing && exp?.info && (exp.info.additions_in_salary?.length > 0 || exp.info.loan_recoveries?.length > 0) && (
              <div style={{ marginTop: '12px', fontSize: '11.5px', color: '#64748b', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '8px 10px' }}>
                <div style={{ fontWeight: 700, color: '#92400e', marginBottom: '4px' }}>Shown for reference, never added (already inside the salary paid, or counted when the loan was given)</div>
                {[...(exp.info.additions_in_salary || []).map(i => ({ ...i, kind: 'Addition' })), ...(exp.info.loan_recoveries || []).map(i => ({ ...i, kind: 'Loan installment' }))].map((it, i) => (
                  <div key={i} style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>{it.label} · {it.kind}</span><span>{fmt(it.amount)}</span>
                  </div>
                ))}
              </div>
            )}

            <div style={{ marginTop: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#eff6ff', border: '1.5px solid #bfdbfe', borderRadius: '8px', padding: '10px 12px' }}>
              <span style={{ fontSize: '12px', fontWeight: 800, color: '#1d4ed8', textTransform: 'uppercase' }}>{editing ? 'Total Expense (preview)' : 'Total Expense'}</span>
              <span style={{ fontSize: '16px', fontWeight: 900, color: '#1e3a8a' }}>{fmt(total)}</span>
            </div>
          </>
        )}
        {canEdit && exp && footer(editing ? (
          <>
            {(effective.source === 'individual' || effective.source === 'custom') && (
              <button disabled={saving} onClick={resetIndividual} style={btn('danger')} title="Remove this user's own rule so the All Users / default rule applies">
                <RotateCcw size={13} /> Use {rulesData?.all_users ? 'All Users' : 'default'} rule
              </button>
            )}
            <button disabled={saving} onClick={() => setView('breakdown')} style={btn('ghost')}>Cancel</button>
            <button disabled={saving} onClick={saveIndividual} style={btn('primary')}><Check size={13} /> {saving ? 'Saving…' : 'Save for this user'}</button>
          </>
        ) : (
          <button onClick={() => { setEditRules({ ...(effective.rules || exp.rules || {}) }); setView('edit'); }} style={btn('primary')}>
            <Edit2 size={13} /> Edit
          </button>
        ))}
      </>
    );
  } else if (view === 'all-users') {
    content = (
      <>
        {header('All Users – Selected Rule', 'Applies to every user without their own custom or individual rule', () => setView('breakdown'))}
        {body(
          <>
            {savedPanel('Currently saved for All Users', rulesData?.all_users, rulesData ? 'No All Users rule saved yet: the default rule applies (everything except Internet).' : 'Loading…')}
            <div style={{ fontSize: '12px', color: '#475569', marginBottom: '8px' }}>Select the components to include in Total Expense:</div>
            <RuleCheckboxes value={draftRules} onChange={setDraftRules} components={components} />
            {overrideCount > 0 && (
              <div style={{ marginTop: '12px', fontSize: '11.5px', color: '#6d28d9', background: '#f5f3ff', border: '1px solid #ddd6fe', borderRadius: '8px', padding: '8px 10px' }}>
                {overrideCount} user{overrideCount === 1 ? ' has' : 's have'} a custom or individual rule and will keep it.
              </div>
            )}
          </>
        )}
        {footer(
          <>
            <button disabled={saving} onClick={() => setView('breakdown')} style={btn('ghost')}>Cancel</button>
            <button disabled={saving} onClick={applyAllUsers} style={btn('primary')}><Check size={13} /> {saving ? 'Applying…' : 'Apply'}</button>
          </>
        )}
      </>
    );
  } else if (view === 'custom') {
    const employees = rulesData?.employees || [];
    const overrideById = Object.fromEntries(overrides.map(o => [o.employee_id, o]));
    const q = userSearch.trim().toLowerCase();
    const filtered = employees.filter(e => !q || `${e.name} ${e.employee_code || ''} ${e.branch || ''}`.toLowerCase().includes(q));
    const toggle = (id) => setCustomSelected(sel => sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id]);
    const allFilteredSelected = filtered.length > 0 && filtered.every(e => customSelected.includes(e.id));

    content = customStep === 1 ? (
      <>
        {header('Apply Rule for Custom Users', 'Step 1 of 2 – select users', () => setView('breakdown'))}
        {body(
          <>
            <div style={{ position: 'relative', marginBottom: '8px' }}>
              <Search size={14} style={{ position: 'absolute', left: 10, top: 9, color: '#94a3b8' }} />
              <input value={userSearch} onChange={e => setUserSearch(e.target.value)} placeholder="Search users…" style={{ width: '100%', padding: '7px 10px 7px 30px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '12.5px', boxSizing: 'border-box' }} />
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 700, color: '#334155', padding: '4px 2px 8px' }}>
              <input type="checkbox" checked={allFilteredSelected} onChange={() => setCustomSelected(sel => allFilteredSelected ? sel.filter(id => !filtered.some(e => e.id === id)) : [...new Set([...sel, ...filtered.map(e => e.id)])])} />
              Select all shown ({filtered.length})
              <span style={{ marginLeft: 'auto', color: '#1d4ed8' }}>{customSelected.length} selected</span>
            </label>
            {!rulesData ? (
              <div style={{ fontSize: '12px', color: '#64748b' }}>Loading users…</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '45vh', overflowY: 'auto' }}>
                {filtered.map(e => {
                  const o = overrideById[e.id];
                  return (
                    <label key={e.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 10px', border: '1px solid #e2e8f0', borderRadius: '6px', cursor: 'pointer', background: customSelected.includes(e.id) ? '#eff6ff' : '#fff' }}>
                      <input type="checkbox" checked={customSelected.includes(e.id)} onChange={() => toggle(e.id)} />
                      <span style={{ flex: 1, fontSize: '12.5px', fontWeight: 600, color: '#1e293b' }}>
                        {e.name}<span style={{ color: '#94a3b8', fontWeight: 500 }}>{e.employee_code ? ` · ${e.employee_code}` : ''}{e.branch ? ` · ${e.branch}` : ''}</span>
                      </span>
                      <SourceBadge source={o ? o.source : (rulesData.all_users ? 'all_users' : 'default')} />
                    </label>
                  );
                })}
                {filtered.length === 0 && <div style={{ fontSize: '12px', color: '#64748b' }}>No users match.</div>}
              </div>
            )}
          </>
        )}
        {footer(
          <>
            <button onClick={() => setView('breakdown')} style={btn('ghost')}>Cancel</button>
            <button disabled={customSelected.length === 0} onClick={() => { setDraftRules(allUnchecked(components)); setCustomStep(2); }} style={{ ...btn('primary'), opacity: customSelected.length === 0 ? 0.5 : 1 }}>
              <Check size={13} /> Done
            </button>
          </>
        )}
      </>
    ) : (
      <>
        {header('Custom Users – Selected Rule', `Step 2 of 2 – ${customSelected.length} user${customSelected.length === 1 ? '' : 's'} selected`, () => setCustomStep(1))}
        {body(
          <>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '12px' }}>
              {customSelected.map(id => {
                const e = employees.find(x => x.id === id);
                return <span key={id} style={{ fontSize: '11px', fontWeight: 600, padding: '2px 8px', borderRadius: '999px', background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe' }}>{e?.name || `#${id}`}</span>;
              })}
            </div>
            <div style={{ fontSize: '12px', color: '#475569', marginBottom: '8px' }}>Select the components to include in Total Expense for these users only:</div>
            <RuleCheckboxes value={draftRules} onChange={setDraftRules} components={components} />
          </>
        )}
        {footer(
          <>
            <button disabled={saving} onClick={() => setCustomStep(1)} style={btn('ghost')}>Back</button>
            <button disabled={saving} onClick={applyCustom} style={btn('primary')}><Check size={13} /> {saving ? 'Applying…' : 'Apply'}</button>
          </>
        )}
      </>
    );
  } else if (view === 'overview') {
    const groups = [
      { source: 'custom', title: 'Custom Users', icon: <Users size={14} /> },
      { source: 'individual', title: 'Individual Users', icon: <User size={14} /> }
    ];
    content = (
      <>
        {header('Existing Expense Rules', 'Inspect the saved rules before changing them', () => setView('breakdown'))}
        {body(
          <>
            {savedPanel('Default rule (no other rule configured)', rulesData ? { rules: rulesData.defaults } : null, 'Loading…')}
            {savedPanel('All Users', rulesData?.all_users, rulesData ? 'Not configured: users without their own rule follow the default rule.' : 'Loading…')}
            {groups.map(g => {
              const list = overrides.filter(o => o.source === g.source);
              return (
                <div key={g.source} style={{ marginBottom: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '6px' }}>
                    {g.icon}{g.title} ({list.length})
                  </div>
                  {list.length === 0 ? (
                    <div style={{ fontSize: '12px', color: '#94a3b8' }}>None.</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      {list.map(o => (
                        <div key={o.employee_id} style={{ border: '1px solid #e2e8f0', borderRadius: '6px' }}>
                          <button onClick={() => setInspectId(inspectId === o.employee_id ? null : o.employee_id)} style={{ width: '100%', textAlign: 'left', padding: '7px 10px', background: inspectId === o.employee_id ? '#f8fafc' : '#fff', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', borderRadius: '6px' }}>
                            <ListChecks size={13} color="#64748b" />
                            <span style={{ flex: 1, fontSize: '12.5px', fontWeight: 600, color: '#1e293b' }}>
                              {o.name}<span style={{ color: '#94a3b8', fontWeight: 500 }}>{o.employee_code ? ` · ${o.employee_code}` : ''}{o.branch ? ` · ${o.branch}` : ''}</span>
                            </span>
                            <span style={{ fontSize: '11px', color: '#64748b' }}>{components.filter(c => o.rules?.[c.key]).length}/{components.length} counted</span>
                          </button>
                          {inspectId === o.employee_id && (
                            <div style={{ padding: '4px 10px 10px' }}>
                              <RuleChips rules={o.rules} components={components} />
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '8px', gap: '8px' }}>
                                <span style={{ fontSize: '10.5px', color: '#94a3b8' }}>{when(o) ? `Saved ${when(o)}` : ''}</span>
                                {canEdit && (
                                  <button disabled={saving} onClick={() => clearUserRule(o.employee_id)} style={{ ...btn('danger'), padding: '4px 10px', fontSize: '11px' }}>
                                    <RotateCcw size={12} /> Remove rule
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </>
        )}
      </>
    );
  }

  return (
    <div style={overlayStyle} onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div style={boxStyle}>{content}</div>
    </div>
  );
}
