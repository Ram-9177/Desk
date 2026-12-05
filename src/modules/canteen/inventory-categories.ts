import { all, now, one, run, tx, uid } from '../../db.ts';
import { again, dayOf, str, syncSoldOut } from './core.ts';
import { HttpErr, S, bad, notFound, wrap } from './ctx.ts';
import { needCan } from './access.ts';
import { invCat, invFields, invRow, num } from './inventory.ts';
import { INV } from './kit.ts';
import { rangeOf } from './reports.ts';

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  // ---- inventory categories: add, rename, reorder, delete (items move to another category or to none) ----
  S.post(
    '/canteen/inventory/categories',
    wrap(async req => {
      await needCan(req, 'inv_categories');
      const name = str(req.body.name, 40);
      if (!name) throw bad('Category name required');
      if (await one('SELECT 1 FROM canteen_inv_categories WHERE tenant_id=? AND lower(name)=lower(?)', req.tenantId, name))
        throw bad('That category already exists');
      return invCat(req.tenantId, name);
    }),
  );
  S.patch(
    '/canteen/inventory/categories/:id',
    wrap(async req => {
      await needCan(req, 'inv_categories');
      const c = await one('SELECT * FROM canteen_inv_categories WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!c) throw notFound();
      if (req.body.name !== undefined) {
        const name = str(req.body.name, 40);
        if (!name) throw bad('Category name required');
        if (await one('SELECT 1 FROM canteen_inv_categories WHERE tenant_id=? AND lower(name)=lower(?) AND id<>?', req.tenantId, name, c.id))
          throw bad('Another category already has that name');
        await tx(async () => {
          await run('UPDATE canteen_inv_categories SET name=? WHERE id=?', name, c.id);
          await run('UPDATE canteen_inv_items SET category=? WHERE category_id=?', name, c.id);
        });
      }
      if (req.body.move === 'up' || req.body.move === 'down') {
        // swap places with the neighbour
        const list = await all('SELECT id FROM canteen_inv_categories WHERE tenant_id=? ORDER BY sort_order, lower(name)', req.tenantId),
          i = list.findIndex(x => x.id === c.id),
          j = req.body.move === 'up' ? i - 1 : i + 1;
        if (j >= 0 && j < list.length) {
          [list[i], list[j]] = [list[j], list[i]];
          await tx(async () => {
            for (const [k, x] of list.entries()) await run('UPDATE canteen_inv_categories SET sort_order=? WHERE id=?', k, x.id);
          });
        }
      }
      return { ok: true };
    }),
  );
  S.delete(
    '/canteen/inventory/categories/:id',
    wrap(async req => {
      await needCan(req, 'inv_categories');
      const c = await one('SELECT * FROM canteen_inv_categories WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!c) throw notFound();
      const n = (await one('SELECT count(*) n FROM canteen_inv_items WHERE category_id=?', c.id)).n,
        to = req.body?.move_to;
      if (n && to === undefined)
        throw new HttpErr(409, 'HAS_ITEMS', `${n} stock item${n === 1 ? ' is' : 's are'} in ${c.name}. Pick where to move ${n === 1 ? 'it' : 'them'} first.`);
      const dest = to ? await one('SELECT id, name FROM canteen_inv_categories WHERE id=? AND tenant_id=? AND id<>?', String(to), req.tenantId, c.id) : null;
      if (to && !dest) throw bad('Pick another category to move the items to');
      await tx(async () => {
        await run(
          'UPDATE canteen_inv_items SET category_id=?, category=?, updated_at=? WHERE category_id=?',
          dest?.id ?? null,
          dest?.name ?? null,
          now(),
          c.id,
        );
        await run('DELETE FROM canteen_inv_categories WHERE id=?', c.id);
      });
      return { moved: n, to: dest?.name ?? null };
    }),
  );
  S.post(
    '/canteen/inventory',
    wrap(async req => {
      await needCan(req, 'inv_items');
      const f = await invFields(req, req.body, false),
        qty = num(req.body.qty ?? 0, 'opening stock');
      if ((await one('SELECT count(*) n FROM canteen_inv_items WHERE tenant_id=?', req.tenantId)).n >= 1000) throw bad('Up to 1000 stock items');
      if (await one('SELECT 1 FROM canteen_inv_items WHERE tenant_id=? AND lower(name)=lower(?) AND active=1', req.tenantId, f.name))
        throw bad('That item is already in the inventory');
      const id = uid(),
        t = now();
      await run(
        `INSERT INTO canteen_inv_items (id, tenant_id, name, unit, category, category_id, qty, min_qty, cost_paise, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`,
        id,
        req.tenantId,
        f.name,
        f.unit,
        f.category ?? null,
        f.category_id ?? null,
        qty,
        f.min_qty ?? 0,
        f.cost_paise ?? 0,
        t,
        t,
      );
      if (qty)
        await run(
          `INSERT INTO canteen_inv_moves (id, tenant_id, item_id, kind, qty, before_qty, after_qty, cost_paise, note, user_id, user_name, created_at) VALUES (?,?,?,'count',?,0,?,0,'Opening stock',?,?,?)`,
          uid(),
          req.tenantId,
          id,
          qty,
          qty,
          req.user.id,
          req.user.name,
          t,
        );
      return invRow(await one('SELECT * FROM canteen_inv_items WHERE id=?', id));
    }),
  );
  S.patch(
    '/canteen/inventory/:id',
    wrap(async req => {
      await needCan(req, 'inv_items');
      const f = await invFields(req, req.body, true);
      if (!Object.keys(f).length) throw bad('Nothing to change');
      const cur = await one('SELECT name, active FROM canteen_inv_items WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!cur) throw notFound();
      if (
        (f.active ?? cur.active) &&
        (await one(
          'SELECT 1 FROM canteen_inv_items WHERE tenant_id=? AND lower(name)=lower(?) AND active=1 AND id<>?',
          req.tenantId,
          f.name ?? cur.name,
          req.params.id,
        ))
      )
        throw bad('Another stock item already has that name');
      const r = await run(
        `UPDATE canteen_inv_items SET ${Object.keys(f)
          .map(k => k + '=?')
          .join(',')}, updated_at=? WHERE id=? AND tenant_id=?`,
        ...Object.values(f),
        now(),
        req.params.id,
        req.tenantId,
      );
      if (!r.changes) throw notFound();
      if (f.active !== undefined) await syncSoldOut(req.tenantId);
      return { ok: true };
    }),
  );
  // a stock change: in (bought, with its cost), use (to the kitchen), waste (spoiled, spilt), count (the physical count: sets the level)
  S.post(
    '/canteen/inventory/:id/move',
    wrap(async req => {
      await needCan(req, ...INV, 'kitchen_out');
      const b = req.body,
        kind = ['in', 'use', 'waste', 'count'].includes(b.kind) ? b.kind : null;
      if (!kind) throw bad('Pick in, use, waste or count');
      await needCan(req, ...{ in: ['inv_in'], use: ['inv_use', 'kitchen_out'], waste: ['inv_use'], count: ['inv_count'] }[kind]);
      const qty = num(b.qty, 'quantity');
      if (kind !== 'count' && qty <= 0) throw bad('Enter a quantity above 0');
      const note = str(b.note, 200) || null;
      if (kind === 'waste' && !note) throw bad('Say why it was wasted');
      const cost = kind === 'in' && b.cost !== undefined && b.cost !== '' ? Math.round(num(b.cost, 'total cost') * 100) : 0;
      // the stock row is locked while it changes, so the kitchen, the store and orders never overwrite each other
      const id = await again(() =>
        tx(async () => {
          const it = await one('SELECT * FROM canteen_inv_items WHERE id=? AND tenant_id=? AND active=1 FOR UPDATE', req.params.id, req.tenantId);
          if (!it) throw notFound();
          const after = Math.round((kind === 'count' ? qty : kind === 'in' ? it.qty + qty : it.qty - qty) * 1000) / 1000;
          if (after < 0) throw bad(`Only ${it.qty} ${it.unit} in stock: you can't take out ${qty}. Do a count if the stock is wrong.`);
          const unitCost = kind === 'in' && cost ? cost / qty : null; // the latest purchase price becomes the cost per unit
          await run(
            `UPDATE canteen_inv_items SET qty=?, updated_at=?${unitCost != null ? ', cost_paise=?' : ''} WHERE id=?`,
            after,
            now(),
            ...(unitCost != null ? [unitCost] : []),
            it.id,
          );
          await run(
            `INSERT INTO canteen_inv_moves (id, tenant_id, item_id, kind, qty, before_qty, after_qty, cost_paise, note, user_id, user_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
            uid(),
            req.tenantId,
            it.id,
            kind,
            kind === 'count' ? Math.round((after - it.qty) * 1000) / 1000 : qty,
            it.qty,
            after,
            cost || (kind !== 'in' ? Math.round(Math.abs(after - it.qty) * it.cost_paise) : 0),
            note,
            req.user.id,
            req.user.name,
            now(),
          );
          return it.id;
        }),
      );
      await syncSoldOut(req.tenantId);
      return invRow(await one('SELECT * FROM canteen_inv_items WHERE id=?', id));
    }),
  );
  S.delete(
    '/canteen/inventory/:id',
    wrap(async req => {
      await needCan(req, 'inv_items');
      const r = await run('UPDATE canteen_inv_items SET active=0, updated_at=? WHERE id=? AND tenant_id=?', now(), req.params.id, req.tenantId);
      if (!r.changes) throw notFound();
      await syncSoldOut(req.tenantId);
      return { ok: true };
    }),
  );
  // purchases, use and waste over a period (inventory staff, managers and anyone with reports)
  S.get(
    '/canteen/inventory/report',
    wrap(async req => {
      const a = await needCan(req, 'inv_reports', 'reports'),
        today = dayOf(a.tenant.timezone),
        { from, to } = rangeOf(req.query, today), // the same periods as the sales report
        tz = a.tenant.timezone || 'Asia/Kolkata';
      const moves = (
        await all(
          `SELECT m.*, i.name item, i.unit, i.category FROM canteen_inv_moves m JOIN canteen_inv_items i ON i.id=m.item_id WHERE m.tenant_id=? AND m.created_at > ? ORDER BY m.created_at`,
          req.tenantId,
          new Date(Date.parse(from + 'T00:00:00Z') - 86400e3).toISOString(),
        )
      ).filter(m => {
        const d = dayOf(tz, new Date(m.created_at));
        return d >= from && d <= to;
      });
      const by: Obj = {};
      for (const m of moves) {
        const e = (by[m.item_id] ||= {
          item: m.item,
          category: m.category || 'No category',
          unit: m.unit,
          in: 0,
          use: 0,
          waste: 0,
          adjust: 0,
          bought_paise: 0,
          waste_paise: 0,
        });
        if (m.kind === 'in') {
          e.in += m.qty;
          e.bought_paise += m.cost_paise;
        } else if (m.kind === 'use') e.use += m.qty;
        else if (m.kind === 'return') e.use -= m.qty;
        else if (m.kind === 'waste') {
          e.waste += m.qty;
          e.waste_paise += m.cost_paise;
        } else e.adjust += m.qty;
      }
      const rows = Object.values(by as Obj).sort((x, y) => y.bought_paise - x.bought_paise || x.item.localeCompare(y.item));
      const by_category = Object.values(
        rows.reduce((m: Obj, r) => {
          const e = (m[r.category] ||= { category: r.category, bought_paise: 0, waste_paise: 0, items: 0 });
          e.bought_paise += r.bought_paise;
          e.waste_paise += r.waste_paise;
          e.items++;
          return m;
        }, {} as Obj),
      ).sort((x: any, y: any) => y.bought_paise - x.bought_paise);
      return {
        from,
        to: today,
        rows,
        by_category,
        bought_paise: rows.reduce((s, r) => s + r.bought_paise, 0),
        waste_paise: rows.reduce((s, r) => s + r.waste_paise, 0),
        moves: moves.length,
        by_person: Object.values(
          moves.reduce((m, x) => {
            const e = (m[x.user_id] ||= { name: x.user_name || 'Someone', changes: 0 });
            e.changes++;
            return m;
          }, {} as Obj),
        ),
      };
    }),
  );
}
