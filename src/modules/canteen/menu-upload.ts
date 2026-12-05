import {
  DEAL_KINDS,
  MAX_CATS,
  MAX_ITEMS,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_COLS,
  MAX_UPLOAD_ROWS,
  MENU_FIELDS,
  XLSX_QUEUE,
  XLSX_READS_PER_HOUR,
  XLSX_RSS_MB,
  XLSX_TIMEOUT_MS,
  XLSX_WAIT_MS,
  XLSX_WORKER_MB,
  csvCell,
  dealMinutesLeft,
  dealOf,
  nameKey,
  parseCsv,
  str,
  unq,
  uploadRow,
  xlsxBook,
} from './core.ts';
import { all, now, one, run, tx, uid } from '../../db.ts';
import fsp from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { HttpErr, S, bad, limit, wrap } from './ctx.ts';
import { needCan } from './access.ts';
import { menuLock } from './menu.ts';

// ---- menu upload (CSV or Excel): read the file, then preview (dry run) and import the mapped rows ----
// the template and the sample: UTF-8 with a BOM so Excel shows ₹ and Telugu; the sample is the file the tests import
export const csvOut = (res, name, body) =>
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` }).send(body);
export const xlsxOut = (res, name, buf) =>
  res
    .set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"` })
    .send(buf);
export const book = async spec => {
  try {
    return await xlsxBook(spec);
  } catch (e) {
    if (e?.code === 'ERR_MODULE_NOT_FOUND')
      throw new HttpErr(503, 'XLSX_MISSING', 'The Excel template needs the fflate package. Run npm ci on the server, or use the CSV sample');
    throw e;
  }
};
// read-excel-file is loaded only for an .xlsx (as qrcode is for QR codes): if it is missing, CSV uploads still work
let xlsxOk = null;
export const tooWide = (n, noun = 'menu') =>
  bad(
    `Too many columns: the file has ${n >= 1000 ? 'over 1,000' : n || `more than ${MAX_UPLOAD_COLS}`}, a ${noun} needs at most ${MAX_UPLOAD_COLS}. Delete the extra columns and save again`,
  );
const tooLarge = () => bad(`This sheet is too large or not readable: keep it under ${MAX_UPLOAD_ROWS} rows and ${MAX_UPLOAD_COLS} columns`);
const unreadable = () => bad('Could not read this Excel file. Save it as .xlsx or .csv and try again');
const tooMany = () => bad(`Up to ${MAX_UPLOAD_ROWS} rows in one file`);
const busy = () => new HttpErr(429, 'BUSY', 'The server is busy reading another file. Try again in a moment.');
// one .xlsx is read at a time (a worker costs real memory on a 1 GB server); two more may wait a few seconds, the rest are told to retry
let xlsxBusy = false;
const xlsxWaiting: any[] = [];
const xlsxSlot = () =>
  new Promise<void>((resolve, reject) => {
    if (!xlsxBusy) {
      xlsxBusy = true;
      return resolve();
    }
    if (xlsxWaiting.length >= XLSX_QUEUE) return reject(busy());
    const w = {
      resolve,
      t: setTimeout(() => {
        xlsxWaiting.splice(xlsxWaiting.indexOf(w), 1);
        reject(busy());
      }, XLSX_WAIT_MS),
    };
    xlsxWaiting.push(w);
  });
const xlsxFree = () => {
  const w = xlsxWaiting.shift();
  if (w) {
    clearTimeout(w.t);
    w.resolve();
  } else xlsxBusy = false;
};
// the worker gets the raw file and answers with menu-sized records or a reason; memory, time, a crash or an early exit are all "too large"
const readInWorker = data =>
  new Promise(resolve => {
    const w = new Worker(new URL('../../lib/xlsx-worker.ts', import.meta.url), {
      workerData: data,
      resourceLimits: { maxOldGenerationSizeMb: XLSX_WORKER_MB, maxYoungGenerationSizeMb: 16 },
    });
    let settled = false;
    const end = m => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      w.terminate()
        .catch(() => {})
        .finally(() => resolve(m));
    }; // the slot frees once the worker is gone
    const timer = setTimeout(() => end({ big: true }), XLSX_TIMEOUT_MS);
    // resourceLimits cap the worker's heap, not V8's large-object space: the reader's 16,384-cell rows went to 8 GB of RSS under a 48 MB
    // limit. So the server's own memory is watched too, every 10 ms: 96 MB above where it started ends the worker (a menu needs a few MB).
    const base = process.memoryUsage.rss(),
      watch = setInterval(() => {
        if (process.memoryUsage.rss() - base > XLSX_RSS_MB * 1048576) end({ big: true });
      }, 10);
    w.on('message', end);
    w.on('error', () => end({ big: true }));
    w.on('exit', () => end({ big: true }));
  });
const readXlsx = async (req, buf, noun = 'menu', key = 'menu-xlsx:') => {
  if (xlsxOk === null) {
    try {
      await import('fflate');
      await import('read-excel-file/node');
      xlsxOk = true;
    } catch {
      console.error('Menu upload: the "read-excel-file" package is not installed. Run: npm ci --omit=dev');
    }
  }
  if (!xlsxOk) {
    xlsxOk = null;
    throw new HttpErr(503, 'XLSX_MISSING', 'Excel files need the read-excel-file package. Run npm ci on the server, or upload a .csv');
  }
  limit(key + req.user.id, XLSX_READS_PER_HOUR);
  await xlsxSlot();
  let m;
  try {
    m = await readInWorker(buf);
  } finally {
    xlsxFree();
  }
  if (m.recs) return m.recs;
  throw m.wide ? tooWide(0, noun) : m.many ? tooMany() : m.bad ? unreadable() : tooLarge();
};
// One uploaded .csv or .xlsx ({ name, data: a data: URL }) as its non-blank rows { cells, line }: the menu upload and the stock upload share it,
// with every limit (5 MB, the worker for .xlsx, 500 rows, 50 columns). `noun` names the file in the messages ("a menu file is usually a few KB").
export const readUpload = async (req, body, { noun = 'menu', key = 'menu-xlsx:' }: Obj = {}) => {
  const name = str(body?.name, 200),
    m = /^data:[^,]*;base64,/.exec(typeof body?.data === 'string' ? body.data : '');
  if (!m) throw bad('Choose a .csv or .xlsx file');
  if (body.data.length > Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 200) throw bad(`The file is bigger than 5 MB: a ${noun} file is usually a few KB`); // before decoding
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] || '').toLowerCase();
  if (ext === 'xls') throw bad('This is an old Excel file (.xls). Save it as .xlsx or .csv and upload that');
  if (ext !== 'csv' && ext !== 'xlsx') throw bad('Choose a .csv or .xlsx file');
  const buf = Buffer.from(body.data.slice(m[0].length), 'base64');
  if (buf.length > MAX_UPLOAD_BYTES) throw bad(`The file is bigger than 5 MB: a ${noun} file is usually a few KB`);
  if (ext === 'xlsx') return readXlsx(req, buf, noun, key);
  if (buf.includes(0) || buf.subarray(0, 2).toString('latin1') === 'PK') throw bad("This doesn't look like a CSV file. Save it as .csv or .xlsx and try again");
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    text = new TextDecoder('windows-1252').decode(buf);
  } // older Excel saves "CSV" in the Windows code page
  try {
    return parseCsv(text.replace(/^\ufeff/, ''));
  } catch (e) {
    if (e.wide) throw tooWide(1000, noun);
    if (e.big) throw bad(`This file is too large: keep it under ${MAX_UPLOAD_ROWS} rows and ${MAX_UPLOAD_COLS} columns`);
    throw e;
  }
};

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  S.get('/canteen/menu-template.csv', async (req, res, next) => {
    try {
      await needCan(req, 'menu_upload');
      csvOut(res, 'canteen-menu-template.csv', '\ufeff' + MENU_FIELDS.join(',') + '\r\nSnacks,Samosa,15,Two pieces with chutney,Veg,No,Yes,1,,,\r\n');
    } catch (e) {
      next(e);
    }
  });
  // the menu as it is now, in the template's columns: edit it and upload it back (each name updates its item). Active items only,
  // prices in rupees (12.5, 30), a deal only while it runs, in menu order (categories, then items; no category last)
  S.get('/canteen/menu-export.csv', async (req, res, next) => {
    try {
      const a = await needCan(req, 'menu_upload', 'menu_items');
      // a name on the menu twice (from before names were unique): only the oldest copy, the one an upload of this file updates
      const first = new Set<any>(),
        keys = new Set<any>();
      for (const i of await all('SELECT id, name FROM canteen_items WHERE tenant_id=? AND active=1 ORDER BY created_at, id', req.tenantId)) {
        const k = nameKey(i.name);
        if (!keys.has(k)) {
          keys.add(k);
          first.add(i.id);
        }
      }
      const items = (
        await all(
          `SELECT i.id, c.name cat, i.name, i.price_paise, i.description, i.is_veg, i.sold_out, i.sort_order, i.deal_pct, i.deal_kind, i.deal_until FROM canteen_items i
      LEFT JOIN canteen_categories c ON c.id=i.category_id AND c.tenant_id=i.tenant_id WHERE i.tenant_id=? AND i.active=1 ORDER BY (c.id IS NULL), c.sort_order, c.name, c.id, i.sort_order, i.name, i.created_at, i.id`,
          req.tenantId,
        )
      ).filter(i => first.has(i.id));
      const line = i => {
        const d = dealOf(i);
        return [
          [i.cat, 1],
          [i.name, 1],
          [i.price_paise / 100],
          [i.description, 1],
          [i.is_veg === 0 ? 0 : 1],
          [i.sold_out ? 1 : 0],
          [1],
          [i.sort_order ?? 0],
          [d ? d.pct : ''],
          [d ? d.kind : ''],
          [d?.until ? dealMinutesLeft(d.until) : ''],
        ]
          .map(([v, text]) => csvCell(v, text))
          .join(',');
      };
      csvOut(res, `canteen-menu-${a.tenant.slug}.csv`, '\ufeff' + [MENU_FIELDS.join(','), ...items.map(line)].join('\r\n') + '\r\n');
    } catch (e) {
      next(e);
    }
  });
  S.get('/canteen/menu-sample.csv', async (req, res, next) => {
    try {
      await needCan(req, 'menu_upload');
      csvOut(res, 'canteen-menu-sample.csv', await fsp.readFile(new URL('../../../samples/canteen-menu-sample.csv', import.meta.url)));
    } catch (e) {
      next(e);
    }
  });
  // the sample as an Excel file with dropdowns: the same columns and rows (numbers as numbers), a category list (this campus's menu categories,
  // then the sample's), Veg / Non-veg, Yes / No, the deal types, and number checks for the price, order, deal % and minutes
  S.get('/canteen/menu-template.xlsx', async (req, res, next) => {
    try {
      await needCan(req, 'menu_upload');
      const [, ...body] = parseCsv((await fsp.readFile(new URL('../../../samples/canteen-menu-sample.csv', import.meta.url), 'utf8')).replace(/^﻿/, ''));
      const NUMS = new Set(['price', 'sort_order', 'deal_pct', 'deal_minutes']),
        F = k => MENU_FIELDS.indexOf(k);
      const rows = body.map(r =>
        MENU_FIELDS.map((k, i) => {
          const v = r.cells[i] ?? '';
          return NUMS.has(k) && v !== '' && Number.isFinite(+v) ? +v : v;
        }),
      );
      const seen = new Set<any>(),
        cats: any[] = [];
      for (const n of [
        ...(await all('SELECT name FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order, name', req.tenantId)).map(c => c.name),
        ...rows.map(r => r[F('category')]),
      ])
        if (n && !seen.has(nameKey(n))) {
          seen.add(nameKey(n));
          cats.push(n);
        }
      const W = {
        category: 16,
        name: 26,
        price: 10,
        description: 36,
        is_veg: 10,
        sold_out: 10,
        active: 10,
        sort_order: 11,
        deal_pct: 10,
        deal_kind: 12,
        deal_minutes: 13,
      };
      const YN = (k, title, what) => ({ col: F(k), list: 2, title, prompt: what, error: `${title}: pick Yes or No` });
      xlsxOut(
        res,
        'canteen-menu-template.xlsx',
        await book({
          name: 'Menu',
          cols: MENU_FIELDS.map(k => ({ head: k, width: W[k], num: k === 'price' ? '0.00' : undefined })),
          rows,
          lists: [
            ['category', cats],
            ['is_veg', ['Veg', 'Non-veg']],
            ['yes / no', ['Yes', 'No']],
            ['deal_kind', Object.keys(DEAL_KINDS)],
          ],
          checks: [
            {
              col: F('category'),
              list: 0,
              warn: true,
              title: 'Category',
              prompt: 'Pick a menu category, or type a new one: it is created when you upload.',
              error: 'This category is not on your menu yet. Keep it to create it on upload, or press No and pick one.',
            },
            {
              col: F('name'),
              type: 'textLength',
              min: 1,
              max: 80,
              title: 'Item name',
              prompt: 'The dish as students see it. A name already on the menu updates that item.',
              error: 'Item name: 1 to 80 characters',
            },
            {
              col: F('price'),
              type: 'decimal',
              min: 0,
              max: 100000,
              title: 'Price (₹)',
              prompt: 'Rupees, e.g. 40 or 12.50. No ₹ sign needed.',
              error: 'Price: a number from 0 to 1,00,000',
            },
            {
              col: F('description'),
              type: 'textLength',
              min: 0,
              max: 200,
              title: 'Description',
              prompt: 'Optional, up to 200 characters.',
              error: 'Description: up to 200 characters',
            },
            { col: F('is_veg'), list: 1, title: 'Veg', prompt: 'Veg or Non-veg.', error: 'Pick Veg or Non-veg' },
            YN('sold_out', 'Sold out', 'Yes if it is sold out right now.'),
            YN('active', 'On the menu', 'Yes to show it on the menu, No to hide it.'),
            {
              col: F('sort_order'),
              type: 'whole',
              min: 0,
              max: 999999,
              title: 'Order',
              prompt: 'Its place in its category: 1 first.',
              error: 'Order: a whole number, 0 or more',
            },
            {
              col: F('deal_pct'),
              type: 'whole',
              min: 0,
              max: 90,
              title: 'Deal %',
              prompt: 'Optional: 1 to 90 for a deal, empty or 0 for none.',
              error: 'Deal %: a whole number from 0 to 90',
            },
            {
              col: F('deal_kind'),
              list: 3,
              title: 'Deal type',
              prompt: 'With a deal %: discount, flash (flash sale) or eod (end-of-day sale).',
              error: 'Pick discount, flash or eod',
            },
            {
              col: F('deal_minutes'),
              type: 'whole',
              min: 5,
              max: 1440,
              title: 'Deal minutes',
              prompt: 'For a flash or end-of-day sale: how long it runs, 5 to 1440 minutes.',
              error: 'Deal minutes: a whole number from 5 to 1440',
            },
          ],
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  S.post(
    '/canteen/menu/read',
    wrap(async req => {
      await needCan(req, 'menu_upload');
      const recs = await readUpload(req, req.body); // the non-blank rows as { cells, line }
      if (!recs.length) throw bad('The file is empty');
      const [head, ...body] = recs;
      if (!body.length) throw bad('The file has only the header row: add one menu item per row under it');
      if (body.length > MAX_UPLOAD_ROWS) throw bad(`Up to ${MAX_UPLOAD_ROWS} rows in one file (this one has ${body.length})`);
      const width = Math.max(...recs.map(r => r.cells.length));
      if (width > MAX_UPLOAD_COLS) throw tooWide(width); // trailing empty cells are already gone
      const pad = c => Array.from({ length: width }, (_, i) => c[i] ?? '');
      return {
        columns: pad(head.cells).map((c, i) => str(c, 80) || `Column ${i + 1}`),
        rows: body.map(r => pad(r.cells)),
        lines: body.map(r => r.line),
        total: body.length,
      };
    }),
  );
  // Same rules as Add item, per row. A name is one item across the whole menu (nameKey): an active item with that name, in any category,
  // is updated and, when the file gives another category, moved there (an empty category cell leaves it where it is); otherwise the row
  // adds an item. A name twice in one file is rejected the second time. A missing category is created. Names already on the menu twice
  // (from before this rule) update the oldest and are listed in `duplicates`. Rejected rows are skipped and listed; nothing is saved
  // unless dry_run is false, then all in one go.
  S.post(
    '/canteen/menu/import',
    wrap(async req => {
      await needCan(req, 'menu_upload');
      const tid = req.tenantId,
        list = req.body.rows,
        dry = req.body.dry_run !== false;
      if (!Array.isArray(list) || !list.length) throw bad('No rows to import');
      if (list.length > MAX_UPLOAD_ROWS) throw bad(`Up to ${MAX_UPLOAD_ROWS} rows in one file`);
      return tx(async () => {
        await menuLock(tid); // one menu change at a time per campus: the caps and the name matching stay true
        const cats = await all('SELECT id, name FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order, name', tid),
          catId = new Map<any, any>();
        for (const c of cats) if (!catId.has(nameKey(c.name))) catId.set(nameKey(c.name), c.id);
        const have = new Map<any, any>(),
          twice = new Map<any, any>(); // name key → the oldest active item; the names on the menu more than once
        for (const i of await all(
          'SELECT i.id, i.name, c.name cat, i.deal_pct, i.deal_kind, i.deal_until, i.is_combo FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id AND c.tenant_id=i.tenant_id WHERE i.tenant_id=? AND i.active=1 ORDER BY i.created_at, i.id',
          tid,
        )) {
          const k = nameKey(i.name);
          if (!have.has(k)) have.set(k, i);
          else if (!twice.has(k)) twice.set(k, have.get(k).name);
        }
        const newCats = new Map<any, any>(),
          seen = new Map<any, any>(),
          rejected: any[] = [],
          adds: any[] = [],
          updates: any[] = [];
        list.forEach((r, i) => {
          const row = Number.isInteger(r?.row) ? r.row : i + 2,
            v = uploadRow(r);
          if (v.error) return rejected.push({ row, reason: v.error });
          const nk = nameKey(v.f.name);
          if (seen.has(nk)) return rejected.push({ row, reason: `Same item as row ${seen.get(nk)}` });
          seen.set(nk, row);
          const cn = unq(str(r.category, 60)),
            ck = nameKey(cn),
            cid = cn ? catId.get(ck) : null,
            old = have.get(nk);
          const move = !!old && !!cn && ck !== nameKey(old.cat); // the category it is in already (by name), or an empty cell: it stays put
          if (cn && !cid && !newCats.has(ck) && (!old || move)) newCats.set(ck, cn);
          if (!old) return adds.push({ cid, ck, f: v.f });
          // the item's own deal (same % and type, e.g. a downloaded menu uploaded back) is left alone: a running sale keeps its end, an ended
          // one stays ended. Only another % or type starts a new deal from the file's minutes.
          if (old.is_combo && v.f.deal_pct > 0) return rejected.push({ row, reason: `${old.name} is a combo: it has its own price and takes no deal` });
          if (v.f.deal_pct && v.f.deal_pct === old.deal_pct && v.f.deal_kind === old.deal_kind) {
            delete v.f.deal_pct;
            delete v.f.deal_kind;
            delete v.f.deal_until;
          }
          updates.push({ id: old.id, move, cid, ck, f: v.f });
        });
        const nItems = (await one('SELECT count(*) n FROM canteen_items WHERE tenant_id=?', tid)).n;
        if (nItems + adds.length > MAX_ITEMS)
          throw bad(`The menu holds up to ${MAX_ITEMS} items: it has ${nItems} and this file adds ${adds.length}. Remove old items or rows and try again`);
        if (cats.length + newCats.size > MAX_CATS) throw bad(`Up to ${MAX_CATS} categories: there are ${cats.length} and this file adds ${newCats.size}`);
        if (!dry) {
          let so = cats.length;
          for (const [ck, name] of newCats) {
            const id = uid();
            catId.set(ck, id);
            await run('INSERT INTO canteen_categories (id, tenant_id, name, sort_order, created_at) VALUES (?,?,?,?,?)', id, tid, name, so++, now());
          }
          for (const a of adds) {
            const o = { id: uid(), tenant_id: tid, is_veg: 1, created_at: now(), category_id: a.cid === null ? null : a.cid || catId.get(a.ck), ...a.f };
            await run(
              `INSERT INTO canteen_items (${Object.keys(o).join(',')}) VALUES (${Object.keys(o)
                .map(() => '?')
                .join(',')})`,
              ...Object.values(o),
            );
          }
          for (const u of updates) {
            const set = u.move ? { ...u.f, category_id: u.cid || catId.get(u.ck) } : u.f;
            await run(
              `UPDATE canteen_items SET ${Object.keys(set)
                .map(k => k + '=?')
                .join(',')} WHERE id=? AND tenant_id=?`,
              ...Object.values(set),
              u.id,
              tid,
            );
          }
        }
        // updated counts every matched item, moved the ones of them that change category
        return {
          dry_run: dry,
          added: adds.length,
          updated: updates.length,
          moved: updates.filter(u => u.move).length,
          categories_created: newCats.size,
          rejected,
          duplicates: { count: twice.size, names: [...twice.values()].slice(0, 5) },
        };
      });
    }),
  );

  // end-of-day sale on everything still in stock (or a flash sale on all), and ending every deal at once
  S.post(
    '/canteen/deals/all',
    wrap(async req => {
      await needCan(req, 'menu_deals');
      const b = req.body,
        pct = Math.floor(Number(b.pct) || 0),
        mins = Math.floor(Number(b.minutes) || 0),
        kind = b.kind === 'flash' ? 'flash' : 'eod';
      if (pct < 1 || pct > 90) throw bad('Discount must be 1% to 90%');
      if (mins < 5 || mins > 1440) throw bad('Pick how long: 5 minutes to 24 hours');
      const r = await run(
        'UPDATE canteen_items SET deal_pct=?, deal_kind=?, deal_until=? WHERE tenant_id=? AND active=1 AND sold_out=0 AND coalesce(is_combo,0)=0 AND NOT (deal_pct >= ? AND deal_kind IS NOT NULL AND (deal_until IS NULL OR deal_until > ?))',
        pct,
        kind,
        new Date(Date.now() + mins * 6e4).toISOString(),
        req.tenantId,
        pct,
        now(),
      ); // an item with a bigger live deal keeps it
      return { items: r.changes };
    }),
  );
  S.delete(
    '/canteen/deals',
    wrap(async req => {
      await needCan(req, 'menu_deals');
      const r = await run('UPDATE canteen_items SET deal_pct=0, deal_kind=NULL, deal_until=NULL WHERE tenant_id=? AND deal_pct>0', req.tenantId);
      return { ended: r.changes };
    }),
  );
}
