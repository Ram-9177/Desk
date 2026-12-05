import { all, now, one, run, tx, uid } from '../../db.ts';
import { INV_SYN, MAX_UPLOAD_COLS, MAX_UPLOAD_ROWS, invHead, invUploadRow, nameKey, plainNum, str, unq } from './core.ts';
import { HttpErr, S, bad, limit, wrap } from './ctx.ts';
import { readUpload, tooWide } from './menu-upload.ts';
import { needCan } from './access.ts';

// ---- Upload stock (.csv or .xlsx): a preview (nothing saved) and the import, which works it all out again and saves it in one go ----
// A name already in the inventory (active, any case or spacing) updates its unit, category, minimum and cost; a different Stock now is
// recorded as a count noted "Upload" (needs Counts, else that part is skipped and said so). Other names are added, their stock as an
// "Opening stock" count. A new category needs Inventory categories. Each name once per file. Refused rows are listed and never saved.
const invLock = tid => one("SELECT pg_advisory_xact_lock(hashtext('canteen-inv:' || ?::text))", tid);
const INV_FIELD_LABEL = { name: 'Item', unit: 'Unit', qty: 'Stock now', min_qty: 'Minimum level', cost: 'Cost per unit (₹)' };
const invPlan = async (req, a, recs) => {
  if (!recs.length) throw bad('The file is empty');
  const [head, ...body] = recs;
  if (!body.length) throw bad('The file has only the header row: add one stock item per row under it');
  if (body.length > MAX_UPLOAD_ROWS) throw bad(`Up to ${MAX_UPLOAD_ROWS} rows in one file (this one has ${body.length})`);
  const width = Math.max(...recs.map(r => r.cells.length));
  if (width > MAX_UPLOAD_COLS) throw tooWide(width, 'stock list');
  const col: Obj = {};
  head.cells.forEach((c, i) => {
    const h = invHead(c),
      f = Object.keys(INV_SYN).find(k => INV_SYN[k].includes(h));
    if (f && col[f] == null) col[f] = i;
  });
  const missing = Object.keys(INV_FIELD_LABEL).filter(k => col[k] == null);
  if (missing.length)
    throw bad(`The first row must name the columns. Missing: ${missing.map(k => INV_FIELD_LABEL[k]).join(', ')}. Download the template to see them`);
  const tid = req.tenantId,
    can = a.can;
  const cats = await all('SELECT id, name FROM canteen_inv_categories WHERE tenant_id=?', tid),
    catOf = new Map(cats.map(c => [nameKey(c.name), c]));
  const items = await all('SELECT * FROM canteen_inv_items WHERE tenant_id=? AND active=1 ORDER BY created_at, id', tid),
    have = new Map<any, any>();
  for (const i of items) if (!have.has(nameKey(i.name))) have.set(nameKey(i.name), i);
  const nAll = (await one('SELECT count(*)::int n FROM canteen_inv_items WHERE tenant_id=?', tid)).n;
  const seen = new Map<any, any>(),
    newCats = new Map<any, any>(),
    out: any[] = [],
    q = n => plainNum(n),
    rs = p => '₹' + plainNum(+(p / 100).toFixed(4));
  let adds = 0;
  for (const r of body) {
    const cell = k => (col[k] == null ? '' : (r.cells[col[k]] ?? '')),
      row = r.line;
    const raw = Object.fromEntries(Object.keys(INV_SYN).map(k => [k, cell(k)])),
      v = invUploadRow(raw),
      label = unq(String(raw.name).trim()).slice(0, 80);
    const refuse = reason => out.push({ row, item: label, action: 'refused', reason });
    if (v.error) {
      refuse(v.error);
      continue;
    }
    const f = v.f,
      nk = nameKey(f.name);
    if (seen.has(nk)) {
      refuse(`Same item as row ${seen.get(nk)}: each item once per file`);
      continue;
    }
    seen.set(nk, row);
    let cat = null; // { id } of an existing category, { key, name } of a new one, or null for an empty cell
    if (f.category) {
      const ck = nameKey(f.category),
        c = catOf.get(ck);
      if (c) cat = c;
      else if (newCats.has(ck)) cat = { key: ck, name: newCats.get(ck) };
      else if (!can.inv_categories) {
        refuse(
          `Category “${f.category}” is not in your inventory, and adding categories needs the Inventory categories feature. Pick one of: ${cats.map(c => c.name).join(', ') || 'none yet (leave it empty)'}`,
        );
        continue;
      } else if (cats.length + newCats.size >= 100) {
        refuse('Up to 100 inventory categories');
        continue;
      } else {
        newCats.set(ck, f.category);
        cat = { key: ck, name: f.category };
      }
    }
    const old = have.get(nk);
    if (!old) {
      if (nAll + adds >= 1000) {
        refuse('Up to 1000 stock items');
        continue;
      }
      adds++;
      out.push({
        row,
        item: f.name,
        action: 'add',
        reason: `${q(f.qty)} ${f.unit}${cat ? ' in ' + cat.name : ''}${cat?.key ? ' (new category)' : ''}`,
        f,
        cat,
      });
      continue;
    }
    const ch: any[] = [],
      set: Obj = {};
    let stock = false,
      skipped = '';
    if (old.unit !== f.unit) {
      ch.push(`unit ${old.unit} → ${f.unit}`);
      set.unit = f.unit;
    }
    if (cat && (cat.key || cat.id !== old.category_id)) {
      ch.push(`category ${old.category || 'none'} → ${cat.name}`);
      set.cat = cat;
    }
    if (Math.abs(old.min_qty - f.min_qty) > 1e-9) {
      ch.push(`minimum ${q(old.min_qty)} → ${q(f.min_qty)}`);
      set.min_qty = f.min_qty;
    }
    if (Math.abs(old.cost_paise - f.cost_paise) >= 0.01) {
      ch.push(`cost ${rs(old.cost_paise)} → ${rs(f.cost_paise)}`);
      set.cost_paise = f.cost_paise;
    }
    if (Math.abs(old.qty - f.qty) > 1e-9) {
      if (can.inv_count) {
        ch.push(`stock ${q(old.qty)} → ${q(f.qty)} ${f.unit} (a count)`);
        stock = true;
      } else
        skipped = `Stock now ${q(f.qty)} differs from ${q(old.qty)} ${old.unit} in the inventory: changing a stock level needs the Counts feature, so it is not changed`;
    }
    if (!ch.length && skipped) {
      refuse(skipped);
      continue;
    }
    if (!ch.length) {
      out.push({ row, item: old.name, action: 'unchanged', reason: '' });
      continue;
    }
    out.push({ row, item: old.name, action: 'update', reason: ch.join('; ') + (skipped ? '. ' + skipped : ''), old, f, set, stock });
  }
  const n = k => out.filter(x => x.action === k).length;
  return {
    total: body.length,
    added: n('add'),
    updated: n('update'),
    unchanged: n('unchanged'),
    refused: n('refused'),
    categories_created: [...newCats.values()],
    out,
    newCats,
  };
};
const invShow = (p, dry, name) => ({
  dry_run: dry,
  file: name,
  total: p.total,
  added: p.added,
  updated: p.updated,
  unchanged: p.unchanged,
  refused: p.refused,
  categories_created: p.categories_created,
  rows: p.out.map(({ row, item, action, reason }) => ({ row, item, action, reason })),
});
const invUpload = dry =>
  wrap(async req => {
    const a = await needCan(req, 'inv_items');
    limit('inv-upload:' + req.user.id, 120);
    const recs = await readUpload(req, req.body, { noun: 'stock list', key: 'inv-xlsx:' }),
      tid = req.tenantId,
      name = str(req.body.name, 200);
    if (dry) return invShow(await invPlan(req, a, recs), true, name);
    return tx(async () => {
      await invLock(tid);
      const p = await invPlan(req, a, recs),
        e = req.body.expect;
      // the preview the person saw must still be true: someone else may have changed the stock in between
      if (e && ['added', 'updated', 'unchanged', 'refused'].some(k => e[k] !== undefined && +e[k] !== p[k]))
        throw new HttpErr(409, 'CHANGED', 'The inventory changed since the preview. Check the new preview and import again.');
      if (!p.added && !p.updated) throw bad('Nothing to import: every row is unchanged or refused');
      const t = now(),
        catId = new Map<any, any>();
      let so = (await one('SELECT coalesce(max(sort_order),0)+1 n FROM canteen_inv_categories WHERE tenant_id=?', tid)).n;
      for (const [ck, cname] of p.newCats) {
        const id = uid();
        catId.set(ck, id);
        await run('INSERT INTO canteen_inv_categories (id, tenant_id, name, sort_order, created_at) VALUES (?,?,?,?,?)', id, tid, cname, so++, t);
      }
      const catOfRow = c => (c ? { id: c.key ? catId.get(c.key) : c.id, name: c.name } : null);
      const move = (item, qty, before, after, cost, note) =>
        run(
          `INSERT INTO canteen_inv_moves (id, tenant_id, item_id, kind, qty, before_qty, after_qty, cost_paise, note, user_id, user_name, created_at) VALUES (?,?,?,'count',?,?,?,?,?,?,?,?)`,
          uid(),
          tid,
          item,
          qty,
          before,
          after,
          cost,
          note,
          req.user.id,
          req.user.name,
          t,
        );
      for (const x of p.out) {
        if (x.action === 'add') {
          const id = uid(),
            c = catOfRow(x.cat);
          await run(
            `INSERT INTO canteen_inv_items (id, tenant_id, name, unit, category, category_id, qty, min_qty, cost_paise, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`,
            id,
            tid,
            x.f.name,
            x.f.unit,
            c?.name ?? null,
            c?.id ?? null,
            x.f.qty,
            x.f.min_qty,
            x.f.cost_paise,
            t,
            t,
          );
          if (x.f.qty) await move(id, x.f.qty, 0, x.f.qty, 0, 'Opening stock');
        } else if (x.action === 'update') {
          const c = x.set.cat ? catOfRow(x.set.cat) : null,
            cost = x.set.cost_paise ?? x.old.cost_paise;
          const set = {
            ...(x.set.unit ? { unit: x.set.unit } : {}),
            ...(c ? { category_id: c.id, category: c.name } : {}),
            ...(x.set.min_qty !== undefined ? { min_qty: x.set.min_qty } : {}),
            ...(x.set.cost_paise !== undefined ? { cost_paise: x.set.cost_paise } : {}),
            ...(x.stock ? { qty: x.f.qty } : {}),
            updated_at: t,
          };
          const r = await run(
            `UPDATE canteen_inv_items SET ${Object.keys(set)
              .map(k => k + '=?')
              .join(',')} WHERE id=? AND tenant_id=? AND active=1 AND qty=?`,
            ...Object.values(set),
            x.old.id,
            tid,
            x.old.qty,
          );
          if (!r.changes) throw new HttpErr(409, 'CHANGED', `The stock of ${x.old.name} just changed. Check the new preview and import again.`); // nothing is saved
          if (x.stock)
            await move(
              x.old.id,
              Math.round((x.f.qty - x.old.qty) * 1000) / 1000,
              x.old.qty,
              x.f.qty,
              Math.round(Math.abs(x.f.qty - x.old.qty) * cost),
              'Upload',
            );
        }
      }
      return invShow(p, false, name);
    });
  });

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  S.post('/canteen/inventory/upload/preview', invUpload(true));
  S.post('/canteen/inventory/upload/import', invUpload(false));
}
