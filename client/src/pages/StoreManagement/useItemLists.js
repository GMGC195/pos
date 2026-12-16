import { useCallback, useEffect, useState } from 'react';
import axios from '../../api';

const EMPTY = { categories: [], units: [], vendors: [], menuItems: [], ready: false };

/** The lists that the item form needs: categories, units, suppliers and menu items. */
export default function useItemLists(enabled = true) {
  const [lists, setLists] = useState(EMPTY);
  const reload = useCallback(async () => {
    try {
      const [categories, units, vendors, menuItems] = await Promise.all([
        axios.get('/api/store/locations/categories'), axios.get('/api/store/locations/units'), axios.get('/api/store/vendors'),
        axios.get('/api/store/items/menu-items').catch(() => ({ data: [] }))
      ]);
      setLists({ categories: categories.data || [], units: units.data || [], vendors: vendors.data || [], menuItems: menuItems.data || [], ready: true });
    } catch (err) {
      console.error('Error fetching the lists of the item form:', err);
    }
  }, []);
  useEffect(() => { if (enabled) reload(); }, [enabled, reload]);
  return { lists, reload };
}
