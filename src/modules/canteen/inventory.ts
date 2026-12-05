import { INV_UNITS, str } from './core.ts';
import { all, now, one, run, uid } from '../../db.ts';
import { S, bad, wrap } from './ctx.ts';
import { needCan } from './access.ts';
import { INV } from './kit.ts';

// ---- inventory: raw stock (rice, oil, milk, gas …), every change kept with who and why ----
const UNITS = INV_UNITS;
export const num = (v, what, min = 0) => {
  if (v === undefined || v === null || String(v).trim() === '') throw bad(`Enter the ${what}`);
  const n = Number(String(v).replace(/,/g, ''));
  if (!Number.isFinite(n) || n < min || n > 1e7) throw bad(`Enter a valid ${what}`);
  return Math.round(n * 1000) / 1000;
};
export const invRow = r => ({
  id: r.id,
  name: r.name,
  unit: r.unit,
  category: r.category,
  category_id: r.category_id,
  qty: r.qty,
  min_qty: r.min_qty,
  cost_paise: r.cost_paise,
  active: !!r.active,
  low: r.active && r.qty <= r.min_qty,
  out: r.active && r.qty <= 0,
  value_paise: Math.round(Math.max(0, r.qty) * r.cost_paise),
  updated_at: r.updated_at,
});
export const invFields = async (req, b, partial) => {
  const f: Obj = {};
  if (!partial || b.name !== undefined) {
    f.name = str(b.name, 80);
    if (!f.name) throw bad('Name required');
  }
  if (!partial || b.unit !== undefined) {
    f.unit = str(b.unit, 20).toLowerCase();
    if (!UNITS.includes(f.unit)) throw bad('Pick a unit from the list');
  }
  if (b.category_id !== undefined) {
    if (!b.category_id) Object.assign(f, { category_id: null, category: null });
    else {
      const c = await one('SELECT id, name FROM canteen_inv_categories WHERE id=? AND tenant_id=?', String(b.category_id), req.tenantId);
      if (!c) throw bad('Pick a category from the list');
      Object.assign(f, { category_id: c.id, category: c.name });
    }
  } else if (b.category !== undefined) {
    const name = str(b.category, 40); // a category by name: the existing one, or a new one
    if (!name) Object.assign(f, { category_id: null, category: null });
    else {
      const c = await invCat(req.tenantId, name);
      Object.assign(f, { category_id: c.id, category: c.name });
    }
  }
  if (b.min_qty !== undefined) f.min_qty = String(b.min_qty).trim() === '' ? 0 : num(b.min_qty, 'minimum level');
  if (b.cost !== undefined) f.cost_paise = String(b.cost).trim() === '' ? 0 : num(b.cost, 'cost per unit') * 100;
  if (b.active !== undefined) f.active = b.active ? 1 : 0;
  return f;
};
export const invCat = async (tid, name) => {
  const c = await one('SELECT id, name FROM canteen_inv_categories WHERE tenant_id=? AND lower(name)=lower(?)', tid, name);
  if (c) return c;
  if ((await one('SELECT count(*) n FROM canteen_inv_categories WHERE tenant_id=?', tid)).n >= 100) throw bad('Up to 100 inventory categories');
  const id = uid(),
    n = (await one('SELECT coalesce(max(sort_order),0)+1 n FROM canteen_inv_categories WHERE tenant_id=?', tid)).n;
  await run(
    'INSERT INTO canteen_inv_categories (id, tenant_id, name, sort_order, created_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING',
    id,
    tid,
    name,
    n,
    now(),
  );
  return one('SELECT id, name FROM canteen_inv_categories WHERE tenant_id=? AND lower(name)=lower(?)', tid, name);
};

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  S.get(
    '/canteen/inventory',
    wrap(async req => {
      await needCan(req, ...INV);
      const items: Obj[] = (await all('SELECT * FROM canteen_inv_items WHERE tenant_id=? ORDER BY active DESC, category NULLS LAST, name', req.tenantId)).map(
          invRow,
        ),
        live = items.filter(i => i.active);
      const moves = await all(
        `SELECT m.*, i.name item, i.unit FROM canteen_inv_moves m JOIN canteen_inv_items i ON i.id=m.item_id WHERE m.tenant_id=? ORDER BY m.created_at DESC LIMIT 60`,
        req.tenantId,
      );
      const cats = (await all('SELECT id, name, sort_order FROM canteen_inv_categories WHERE tenant_id=? ORDER BY sort_order, lower(name)', req.tenantId)).map(
        c => {
          const its = live.filter(i => i.category_id === c.id);
          return { ...c, items: its.length, low: its.filter(i => i.low).length, value_paise: its.reduce((x, i) => x + i.value_paise, 0) };
        },
      );
      const rec = await all(
        'SELECT r.inv_id, r.qty, c.name FROM canteen_recipes r JOIN canteen_items c ON c.id=r.item_id AND c.active=1 WHERE r.tenant_id=? ORDER BY lower(c.name)',
        req.tenantId,
      );
      for (const i of items) i.used_in = rec.filter(r => r.inv_id === i.id).map(r => ({ name: r.name, qty: r.qty }));
      return {
        cats,
        units: UNITS,
        items,
        low: live.filter(i => i.low).length,
        out: live.filter(i => i.out).length,
        value_paise: live.reduce((s, i) => s + i.value_paise, 0),
        categories: [...new Set(live.map(i => i.category).filter(Boolean))].sort(),
        moves,
      };
    }),
  );
}
