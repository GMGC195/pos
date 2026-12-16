import React from 'react';
import { fixedFactor, fmtQty, num, r4, sameUnit } from './stockMath';

export const NO_UNIT_CONVERSION = {
  convert_purchases: false,
  purchase_unit_none: false,
  pack_unit: '',
  pack_quantity: '',
  pack_size: '',
  consumption_unit: '',
  consumption_factor: ''
};

// Value of the "None" choice (no unit code can contain a space)
const NONE = 'no unit';

/** The purchase unit to show for an item: 'CTN', 'KG' (same as stock), or '' for None. */
export const purchaseUnitOf = (item) => {
  if (item.convert_purchases) return item.secondary_unit || '';
  return item.purchase_unit_none ? '' : (item.primary_unit || '');
};

const plain = (v) => (num(v) > 0 ? String(num(v)) : '');

/** Unit fields of a saved item for the form, without the database's trailing zeros. */
export const unitFieldsOf = (item) => ({
  convert_purchases: !!item.convert_purchases,
  purchase_unit_none: !!item.purchase_unit_none,
  unit_conversion_ratio: num(item.unit_conversion_ratio) || 1,
  pack_unit: item.pack_unit || '',
  pack_quantity: plain(item.pack_quantity),
  pack_size: plain(item.pack_size),
  consumption_unit: item.consumption_unit || '',
  consumption_factor: plain(item.consumption_factor)
});

// Purchase unit, optional pack and consumption unit of one item. Stock is always kept in the
// stock unit; fixed conversions (TON → KG) come from the unit list and cannot be typed over.
export default function ItemUnitFields({ units, formData, setFormData }) {
  const stock = formData.primary_unit;
  const set = (changes) => setFormData(prev => ({ ...prev, ...changes }));
  const on = formData.convert_purchases;
  const buy = on ? formData.secondary_unit : '';
  const pack = on ? formData.pack_unit : '';
  const use = formData.consumption_unit;

  const buyFixed = fixedFactor(units, buy, stock);
  const packFixed = sameUnit(pack, stock) ? 1 : fixedFactor(units, pack, stock);
  const useFixed = fixedFactor(units, stock, use);
  const packSize = packFixed || num(formData.pack_size);
  const perBuy = buyFixed || (pack ? r4(num(formData.pack_quantity) * packSize) : num(formData.unit_conversion_ratio));
  const perStock = useFixed || num(formData.consumption_factor);

  const unitOptions = (...skip) => units
    .filter(u => !skip.some(s => sameUnit(s, u.short_code)))
    .map(u => <option key={u.id} value={u.short_code}>{u.name} ({u.short_code})</option>);

  const factorInput = (label, value, fixed, onChange) => (
    <div className="store-form-group">
      <label className="store-form-label">{label}</label>
      <input
        type="number"
        inputMode="decimal"
        step="any"
        min="0"
        value={fixed ? String(r4(fixed)) : value}
        readOnly={!!fixed}
        title={fixed ? 'Fixed conversion from Store Settings → Units' : undefined}
        onChange={e => onChange(e.target.value)}
        aria-label={label}
        className="store-form-input"
        style={fixed ? { background: 'var(--surface, #f9fafb)', fontWeight: 700 } : undefined}
      />
    </div>
  );

  const unusedRatio = !on && formData.secondary_unit;

  return (
    <>
      <div className="store-form-group">
        <label className="store-form-label">Purchase Unit</label>
        <select
          value={buy || (formData.purchase_unit_none ? NONE : '')}
          onChange={e => set(e.target.value && e.target.value !== NONE
            ? { convert_purchases: true, purchase_unit_none: false, secondary_unit: e.target.value, unit_conversion_ratio: '', pack_unit: '', pack_quantity: '', pack_size: '' }
            : { convert_purchases: false, purchase_unit_none: e.target.value === NONE, secondary_unit: on ? '' : formData.secondary_unit, unit_conversion_ratio: on ? 1 : formData.unit_conversion_ratio, pack_unit: '', pack_quantity: '', pack_size: '' })}
          aria-label="Purchase Unit"
          className="store-form-select"
        >
          <option value="">Same as stock unit{stock ? ` (${stock})` : ''}</option>
          <option value={NONE}>None</option>
          {unitOptions(stock)}
        </select>
        {unusedRatio && (
          <div className="unit-note">
            Saved earlier: 1 {formData.secondary_unit} = {fmtQty(formData.unit_conversion_ratio)} {stock}. It has never changed stock. Choose a purchase unit to use a conversion.
          </div>
        )}
      </div>

      {buy && !buyFixed && (
        <div className="store-form-group">
          <label className="store-form-label">Packed In (Optional)</label>
          <select
            value={pack}
            onChange={e => set({ pack_unit: e.target.value, pack_quantity: '', pack_size: '', unit_conversion_ratio: '' })}
            aria-label="Packed In"
            className="store-form-select"
          >
            <option value="">No packs inside</option>
            {unitOptions(buy, stock)}
          </select>
        </div>
      )}
      {buy && !pack && factorInput(`1 ${buy} = how many ${stock}?`, formData.unit_conversion_ratio, buyFixed, v => set({ unit_conversion_ratio: v }))}
      {buy && pack && factorInput(`1 ${buy} = how many ${pack}?`, formData.pack_quantity, null, v => set({ pack_quantity: v }))}
      {buy && pack && factorInput(`1 ${pack} = how many ${stock}?`, formData.pack_size, packFixed, v => set({ pack_size: v }))}

      <div className="store-form-group">
        <label className="store-form-label">Consumption Unit</label>
        <select
          value={use}
          onChange={e => set({ consumption_unit: e.target.value, consumption_factor: '' })}
          aria-label="Consumption Unit"
          className="store-form-select"
        >
          <option value="">Same as stock unit</option>
          {unitOptions(stock)}
        </select>
      </div>
      {use && factorInput(`1 ${stock} = how many ${use}?`, formData.consumption_factor, useFixed, v => set({ consumption_factor: v }))}

      {((buy && perBuy > 0) || (use && perStock > 0)) && (
        <div className="unit-summary">
          {buy && perBuy > 0 && <div>Buying 5 {buy} adds <strong>{fmtQty(5 * perBuy)} {stock}</strong> to stock.</div>}
          {use && perStock > 0 && <div>Using 1 {stock} is shown as <strong>{fmtQty(perStock)} {use}</strong>.</div>}
        </div>
      )}
    </>
  );
}
