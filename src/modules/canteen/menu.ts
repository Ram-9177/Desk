import { all, now, one, run, tx, uid } from '../../db.ts';
import {
  MAX_CATS,
  MAX_ITEMS,
  canteenName,
  dayOf,
  hoursOf,
  isOpen,
  itemRules,
  menusOf,
  nameKey,
  payOf,
  portionsLeft,
  r3,
  stateOf,
  str,
  syncSoldOut,
  timedOf,
} from './core.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SHOWN, heicToJpeg, jpegClean, kindOf } from '../../lib/images.ts';
import { S, bad, notFound, wrap } from './ctx.ts';
import { needCan } from './access.ts';
import { MENU_ANY, blocksOf, menuOf, menuTick, needItem, shortLink } from './kit.ts';
import { IMG, UP, imgUrl } from './receipts.ts';

// menu changes that count or match (imports, Add item, Add category) run one at a time per campus, so two at once can't pass a cap together
export const menuLock = tid => one("SELECT pg_advisory_xact_lock(hashtext('canteen-menu:' || ?::text))", tid);
const itemFields = async (req, partial) => {
  const b = req.body,
    { f, error } = itemRules(b, partial);
  if (error) throw bad(error);
  if (b.category_id !== undefined) {
    f.category_id = b.category_id || null;
    if (f.category_id && !(await one('SELECT 1 FROM canteen_categories WHERE id=? AND tenant_id=?', f.category_id, req.tenantId))) throw bad('Pick a category');
  }
  return f;
};
// another active item with the same name (nameKey), oldest first; called under menuLock so two changes can't both pass
const nameTaken = async (tid, name, exceptId?) => {
  const k = nameKey(name);
  return (await all('SELECT id, name FROM canteen_items WHERE tenant_id=? AND active=1 ORDER BY created_at, id', tid)).find(
    i => i.id !== exceptId && nameKey(i.name) === k,
  );
};
const onMenu = i => bad(`"${i.name}" is already on the menu`);
// a new name, or bringing a removed item back, must not repeat a name on the menu; the item's own name (any case) and a price-only
// change never trip it, so a name that was on the menu twice before the rule can still be edited
// combos: name, price, category, emoji, and the items in it (1 to 10 menu items of this campus, each 1 to 20; no combo inside a combo)
const comboParts = async (req, parts) => {
  const list = Array.isArray(parts) ? parts : [];
  const by = new Map<any, any>();
  for (const p of list) {
    const id = String(p?.item_id || ''),
      qty = Math.floor(Number(p?.qty) || 1);
    if (!id) continue;
    if (!(qty >= 1 && qty <= 20)) throw bad('Each part: 1 to 20');
    by.set(id, Math.min(20, (by.get(id) || 0) + qty));
  }
  if (!by.size) throw bad('Add the items in the combo');
  if (by.size > 10) throw bad('Up to 10 different items in a combo');
  const rows = await all('SELECT id, is_combo, is_veg FROM canteen_items WHERE tenant_id=? AND id = ANY(?::text[])', req.tenantId, [...by.keys()]);
  if (rows.length !== by.size) throw bad("A part is not on this campus's menu");
  if (rows.some(r => r.is_combo)) throw bad('A combo cannot be a part of another combo');
  return { parts: [...by].map(([item_id, qty], i) => ({ item_id, qty, sort_order: i })), veg: rows.every(r => r.is_veg) };
};
const saveParts = async (id, parts) => {
  await run('DELETE FROM canteen_combo_parts WHERE combo_id=?', id);
  for (const p of parts) await run('INSERT INTO canteen_combo_parts (combo_id, item_id, qty, sort_order) VALUES (?,?,?,?)', id, p.item_id, p.qty, p.sort_order);
};

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  // ---- menu ----
  S.get(
    '/canteen/menu',
    wrap(async req => {
      const a = await needCan(req, ...MENU_ANY);
      await menuTick(a.tenant);
      return {
        campus_blocks: await blocksOf({ ...a.tenant, canteen_pay: null }),
        pay: payOf(a.tenant),
        link: shortLink(a.tenant),
        hours: hoursOf(a.tenant),
        state: stateOf(a.tenant),
        name: canteenName(a.tenant),
        open: isOpen(a.tenant),
        day: dayOf(a.tenant.timezone),
        slug: a.tenant.slug,
        time_menus: menusOf(a.tenant),
        menus_now: timedOf(a.tenant).now,
        ...(await menuOf(req.tenantId, true, a.tenant)),
        recipes: await all('SELECT item_id, inv_id, qty FROM canteen_recipes WHERE tenant_id=?', req.tenantId),
        left: await portionsLeft(req.tenantId),
        stock_items: await all('SELECT id, name, unit, qty FROM canteen_inv_items WHERE tenant_id=? AND active=1 ORDER BY lower(name)', req.tenantId),
      };
    }),
  );
  S.post(
    '/canteen/categories',
    wrap(async req => {
      await needCan(req, 'menu_categories');
      const name = str(req.body.name, 60);
      if (!name) throw bad('Category name required');
      return tx(async () => {
        await menuLock(req.tenantId);
        const n = (await one('SELECT count(*) n FROM canteen_categories WHERE tenant_id=?', req.tenantId)).n;
        if (n >= MAX_CATS) throw bad('Up to 50 categories');
        const id = uid();
        await run('INSERT INTO canteen_categories (id, tenant_id, name, sort_order, created_at) VALUES (?,?,?,?,?)', id, req.tenantId, name, n, now());
        return { id, name };
      });
    }),
  );
  S.patch(
    '/canteen/categories/:id',
    wrap(async req => {
      await needCan(req, 'menu_categories');
      const name = str(req.body.name, 60);
      const sets: any[] = [],
        args: any[] = [];
      if (name) {
        sets.push('name=?');
        args.push(name);
      }
      if (Number.isInteger(req.body.sort_order)) {
        sets.push('sort_order=?');
        args.push(req.body.sort_order);
      }
      if (!sets.length) throw bad('Nothing to change');
      const r = await run(`UPDATE canteen_categories SET ${sets.join(',')} WHERE id=? AND tenant_id=?`, ...args, req.params.id, req.tenantId);
      if (!r.changes) throw notFound();
      return { ok: true };
    }),
  );
  S.delete(
    '/canteen/categories/:id',
    wrap(async req => {
      await needCan(req, 'menu_categories');
      if ((await one('SELECT count(*) n FROM canteen_items WHERE category_id=? AND tenant_id=? AND active=1', req.params.id, req.tenantId)).n)
        throw bad('Move or remove the items in this category first');
      await run('UPDATE canteen_items SET category_id=NULL WHERE category_id=? AND tenant_id=?', req.params.id, req.tenantId);
      const r = await run('DELETE FROM canteen_categories WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!r.changes) throw notFound();
      return { ok: true };
    }),
  );
  S.post(
    '/canteen/items',
    wrap(async req => {
      await needItem(req, true);
      const f = await itemFields(req, false);
      return tx(async () => {
        await menuLock(req.tenantId);
        if ((await one('SELECT count(*) n FROM canteen_items WHERE tenant_id=?', req.tenantId)).n >= MAX_ITEMS) throw bad('Up to 500 items');
        if (f.active !== 0) {
          const t = await nameTaken(req.tenantId, f.name);
          if (t) throw onMenu(t);
        }
        const o = { id: uid(), tenant_id: req.tenantId, is_veg: 1, created_at: now(), ...f };
        await run(
          `INSERT INTO canteen_items (${Object.keys(o).join(',')}) VALUES (${Object.keys(o)
            .map(() => '?')
            .join(',')})`,
          ...Object.values(o),
        );
        return { id: o.id };
      });
    }),
  );
  S.post(
    '/canteen/combos',
    wrap(async req => {
      await needCan(req, 'menu_items');
      const b = req.body || {};
      const { f, error } = itemRules({ name: b.name, price: b.price, description: b.description, emoji: b.emoji }, false);
      if (error) throw bad(error);
      if (b.category_id && !(await one('SELECT 1 FROM canteen_categories WHERE id=? AND tenant_id=?', b.category_id, req.tenantId)))
        throw bad('Pick a category');
      const { parts, veg } = await comboParts(req, b.parts);
      return tx(async () => {
        await menuLock(req.tenantId);
        if ((await one('SELECT count(*) n FROM canteen_items WHERE tenant_id=?', req.tenantId)).n >= MAX_ITEMS) throw bad('Up to 500 items');
        const t = await nameTaken(req.tenantId, f.name);
        if (t) throw onMenu(t);
        const o = {
          id: uid(),
          tenant_id: req.tenantId,
          created_at: now(),
          ...f,
          category_id: b.category_id || null,
          is_veg: veg ? 1 : 0,
          is_combo: 1,
          active: 1,
        };
        await run(
          `INSERT INTO canteen_items (${Object.keys(o).join(',')}) VALUES (${Object.keys(o)
            .map(() => '?')
            .join(',')})`,
          ...Object.values(o),
        );
        await saveParts(o.id, parts);
        return { id: o.id };
      });
    }),
  );
  S.patch(
    '/canteen/combos/:id',
    wrap(async req => {
      await needCan(req, 'menu_items');
      const b = req.body || {};
      const c = await one('SELECT * FROM canteen_items WHERE id=? AND tenant_id=? AND is_combo=1', req.params.id, req.tenantId);
      if (!c) throw notFound();
      const { f, error } = itemRules(
        {
          ...(b.name !== undefined ? { name: b.name } : {}),
          ...(b.price !== undefined ? { price: b.price } : {}),
          ...(b.description !== undefined ? { description: b.description } : {}),
          ...(b.emoji !== undefined ? { emoji: b.emoji } : {}),
        },
        true,
      );
      if (error) throw bad(error);
      if (b.category_id !== undefined) {
        if (b.category_id && !(await one('SELECT 1 FROM canteen_categories WHERE id=? AND tenant_id=?', b.category_id, req.tenantId)))
          throw bad('Pick a category');
        f.category_id = b.category_id || null;
      }
      const pp = b.parts !== undefined ? await comboParts(req, b.parts) : null;
      if (pp) f.is_veg = pp.veg ? 1 : 0;
      return tx(async () => {
        await menuLock(req.tenantId);
        if (f.name && f.name.toLowerCase() !== c.name.toLowerCase()) {
          const t = await nameTaken(req.tenantId, f.name);
          if (t && t.id !== c.id) throw onMenu(t);
        }
        if (Object.keys(f).length)
          await run(
            `UPDATE canteen_items SET ${Object.keys(f)
              .map(k => k + '=?')
              .join(',')} WHERE id=?`,
            ...Object.values(f),
            c.id,
          );
        if (pp) await saveParts(c.id, pp.parts);
        return { ok: true };
      });
    }),
  );
  S.patch(
    '/canteen/items/:id',
    wrap(async req => {
      await needItem(req, false);
      const f = await itemFields(req, true);
      if (!Object.keys(f).length) throw bad('Nothing to change');
      if (f.sold_out !== undefined) f.sold_out_by = null; // marked by hand: no longer the inventory's mark
      return tx(async () => {
        await menuLock(req.tenantId);
        const cur = await one('SELECT name, active, is_combo FROM canteen_items WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
        if (!cur) throw notFound();
        if (cur.is_combo && f.deal_pct > 0) throw bad('A combo has its own price: it takes no deal');
        const name = f.name ?? cur.name,
          active = f.active ?? cur.active;
        if (active && (nameKey(name) !== nameKey(cur.name) || !cur.active)) {
          const t = await nameTaken(req.tenantId, name, req.params.id);
          if (t) throw onMenu(t);
        }
        await run(
          `UPDATE canteen_items SET ${Object.keys(f)
            .map(k => k + '=?')
            .join(',')} WHERE id=? AND tenant_id=?`,
          ...Object.values(f),
          req.params.id,
          req.tenantId,
        );
        return { ok: true };
      }).then(async r => {
        if (f.active !== undefined) await syncSoldOut(req.tenantId);
        return r;
      });
    }),
  ); // put back on the menu: sold out again if the store is short
  // counter and kitchen staff mark an item sold out / back in stock during the shift (only that; prices stay with the managers)
  S.post(
    '/canteen/items/:id/stock',
    wrap(async req => {
      await needCan(req, 'stock', 'menu_items');
      if (req.body.available !== undefined && req.body.sold_out === undefined) {
        // available / unavailable: stays as set until someone switches it back (a new day does not reset it)
        const r = await run(
          'UPDATE canteen_items SET available=? WHERE id=? AND tenant_id=? AND active=1',
          req.body.available ? 1 : 0,
          req.params.id,
          req.tenantId,
        );
        if (!r.changes) throw notFound();
        return { ok: true, short: [] };
      }
      const r = await run(
        'UPDATE canteen_items SET sold_out=?, sold_out_by=NULL WHERE id=? AND tenant_id=? AND active=1',
        req.body.sold_out ? 1 : 0,
        req.params.id,
        req.tenantId,
      );
      if (!r.changes) throw notFound();
      const short = req.body.sold_out
        ? []
        : (
            await all(
              'SELECT i.name, i.qty, i.unit, r.qty need FROM canteen_recipes r JOIN canteen_inv_items i ON i.id=r.inv_id AND i.active=1 WHERE r.item_id=? AND i.qty + 1e-9 < r.qty',
              req.params.id,
            )
          ).map(x => `${x.name} (${r3(x.qty)} ${x.unit} left, a plate needs ${x.need})`);
      return { ok: true, short };
    }),
  );
  // an item's recipe: the stock one plate takes (in each stock item's own unit). Taken out of the store when an order goes to the kitchen.
  S.put(
    '/canteen/items/:id/recipe',
    wrap(async req => {
      await needCan(req, 'menu_items');
      const it = await one('SELECT id FROM canteen_items WHERE id=? AND tenant_id=? AND active=1', req.params.id, req.tenantId);
      if (!it) throw notFound();
      const lines = Array.isArray(req.body.lines) ? req.body.lines : null;
      if (!lines) throw bad('Send the recipe lines');
      if (lines.length > 20) throw bad('Up to 20 stock items in one recipe');
      const by = new Map<any, any>();
      for (const l of lines) {
        const inv = await one('SELECT id, name, unit FROM canteen_inv_items WHERE id=? AND tenant_id=? AND active=1', String(l.inv_id || ''), req.tenantId);
        if (!inv) throw bad('Pick each stock item from the inventory list');
        const q = Number(String(l.qty ?? '').replace(/,/g, ''));
        if (!Number.isFinite(q) || q <= 0 || q > 10000) throw bad(`Enter how much ${inv.name} one plate takes (in ${inv.unit})`);
        by.set(inv.id, r3((by.get(inv.id) || 0) + q));
      } // the same stock item twice: added together
      await tx(async () => {
        await run('DELETE FROM canteen_recipes WHERE item_id=?', it.id);
        for (const [inv, q] of by) await run('INSERT INTO canteen_recipes (tenant_id, item_id, inv_id, qty) VALUES (?,?,?,?)', req.tenantId, it.id, inv, q);
      });
      await syncSoldOut(req.tenantId);
      return { lines: [...by].map(([inv_id, qty]) => ({ inv_id, qty })), left: (await portionsLeft(req.tenantId))[it.id] ?? null };
    }),
  );
  S.get(
    '/canteen/stock',
    wrap(async req => {
      await needCan(req, 'stock', 'menu_items');
      return await all(
        'SELECT id, name, sold_out, sold_out_by, coalesce(available, 1) available FROM canteen_items WHERE tenant_id=? AND active=1 ORDER BY name',
        req.tenantId,
      );
    }),
  );
  // an item's photo: a JPEG/PNG/GIF/WebP (iPhone HEIC is turned into JPEG), up to 4 MB; replacing or removing deletes the old file
  S.put(
    '/canteen/items/:id/photo',
    wrap(async req => {
      await needCan(req, 'menu_photos');
      const it = await one('SELECT id, image_key FROM canteen_items WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!it) throw notFound();
      let buf = Buffer.from(
          String(req.body.data || '')
            .split(',')
            .pop(),
          'base64',
        ),
        kind = kindOf(buf);
      if (kind === 'heic')
        try {
          buf = await heicToJpeg(buf);
          kind = 'jpeg';
        } catch {
          throw bad('This photo could not be read. Please try a JPEG or PNG.');
        }
      else if (kind === 'jpeg') buf = jpegClean(buf); // the menu is public: the photo goes up without the place it was taken or the phone's details
      if (!SHOWN[kind]) throw bad('Please choose a photo (JPEG, PNG, GIF or WebP)');
      if (buf.length > 4e6) throw bad('That photo is too big (up to 4 MB)');
      const key = `canteen-${crypto.randomBytes(12).toString('hex')}.${kind === 'jpeg' ? 'jpg' : kind}`;
      fs.mkdirSync(UP, { recursive: true });
      fs.writeFileSync(path.join(UP, key), buf);
      await run('UPDATE canteen_items SET image_key=? WHERE id=?', key, it.id);
      if (it.image_key && IMG.test(it.image_key)) fs.rm(path.join(UP, it.image_key), { force: true }, () => {});
      return { img: imgUrl(key) };
    }),
  );
  S.delete(
    '/canteen/items/:id/photo',
    wrap(async req => {
      await needCan(req, 'menu_photos');
      const it = await one('SELECT id, image_key FROM canteen_items WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!it) throw notFound();
      await run('UPDATE canteen_items SET image_key=NULL WHERE id=?', it.id);
      if (it.image_key && IMG.test(it.image_key)) fs.rm(path.join(UP, it.image_key), { force: true }, () => {});
      return { ok: true };
    }),
  );
  // removing an item hides it (old orders keep their copy of the name and price)
  S.delete(
    '/canteen/items/:id',
    wrap(async req => {
      await needCan(req, 'menu_items');
      const r = await run('UPDATE canteen_items SET active=0 WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!r.changes) throw notFound();
      return { ok: true };
    }),
  );
}
