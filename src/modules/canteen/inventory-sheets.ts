import { all } from '../../db.ts';
import { INV_COLS, INV_DEFAULT_CATS, INV_SAMPLE, INV_UNITS, campusTime, csvLine, dayOf, nameKey, plainNum } from './core.ts';
import { S, bad } from './ctx.ts';
import { needCan } from './access.ts';
import { book, csvOut, xlsxOut } from './menu-upload.ts';

// ---- inventory spreadsheets ----
// every stock change as a spreadsheet: one row per change, oldest first, in the campus's own time; optional ?from=&to= (campus days), all time by default.
// Quantity is signed (+ in, − used / wasted, a count is the difference it made); numbers stay numbers. The newest 20,000 changes at most.
const INV_CSV_MAX = 20000,
  KIND_LABEL = { in: 'Stock in', use: 'Used', waste: 'Wasted', count: 'Count', return: 'Put back' },
  isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !Number.isNaN(Date.parse(v));
// the stock as it is now: one row per item, in category order then name; its first six columns are the upload's, so it can be edited and uploaded back
const statusOf = i => (i.qty <= 0 ? 'Out' : i.qty <= i.min_qty ? 'Low' : 'OK');
// the reference files: an Excel template with dropdowns (units, this campus's categories and the usual ones) and the same rows as a CSV
const invCatNames = async tid => {
  const seen = new Set<any>(),
    out: any[] = [];
  for (const n of [
    ...(await all('SELECT name FROM canteen_inv_categories WHERE tenant_id=? ORDER BY sort_order, lower(name)', tid)).map(c => c.name),
    ...INV_DEFAULT_CATS,
  ])
    if (!seen.has(nameKey(n))) {
      seen.add(nameKey(n));
      out.push(n);
    }
  return out;
};

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  S.get('/canteen/inventory.csv', async (req, res, next) => {
    try {
      const a = await needCan(req, 'inv_reports', 'reports_csv'),
        tz = a.tenant.timezone || 'Asia/Kolkata',
        today = dayOf(tz);
      const from = isDay(req.query.from) ? req.query.from : null,
        to = isDay(req.query.to) ? req.query.to : null;
      if (from && to && from > to) throw bad('The start date is after the end date');
      const rows = (
        await all(
          `SELECT m.*, i.name item, i.unit, i.category FROM canteen_inv_moves m JOIN canteen_inv_items i ON i.id=m.item_id WHERE m.tenant_id=?${from ? ' AND m.created_at >= ?' : ''}${to ? ' AND m.created_at < ?' : ''} ORDER BY m.created_at DESC, m.id DESC LIMIT ${INV_CSV_MAX}`,
          req.tenantId,
          ...(from ? [new Date(Date.parse(from + 'T00:00:00Z') - 86400e3).toISOString()] : []),
          ...(to ? [new Date(Date.parse(to + 'T00:00:00Z') + 2 * 86400e3).toISOString()] : []),
        )
      )
        .filter(m => {
          const d = dayOf(tz, new Date(m.created_at));
          return (!from || d >= from) && (!to || d <= to);
        })
        .reverse();
      const signed = m => (m.kind === 'in' || m.kind === 'return' || m.kind === 'count' ? m.qty : -m.qty);
      const head = ['When (campus time)', 'Item', 'Category', 'Unit', 'Change', 'Quantity', 'Before', 'After', 'Cost (₹)', 'Note', 'By'];
      const lines = rows.map(m =>
        csvLine([
          [campusTime(tz, m.created_at)],
          [m.item, 1],
          [m.category, 1],
          [m.unit, 1],
          [KIND_LABEL[m.kind]],
          [plainNum(signed(m))],
          [plainNum(m.before_qty)],
          [plainNum(m.after_qty)],
          [plainNum((m.cost_paise || 0) / 100, 2)],
          [m.note, 1],
          [m.user_name, 1],
        ]),
      );
      const f = from || (rows.length ? dayOf(tz, new Date(rows[0].created_at)) : today),
        t = to || today;
      csvOut(res, `canteen-inventory-history-${f}-to-${t}.csv`, '﻿' + [head.join(','), ...lines].join('\r\n') + '\r\n');
    } catch (e) {
      next(e);
    }
  });
  S.get('/canteen/inventory-stock.csv', async (req, res, next) => {
    try {
      const a = await needCan(req, 'inv_view', 'inv_reports', 'reports_csv'),
        tz = a.tenant.timezone || 'Asia/Kolkata';
      const items = await all(
        `SELECT i.*, c.name cat, (SELECT max(m.created_at) FROM canteen_inv_moves m WHERE m.item_id=i.id) last_move FROM canteen_inv_items i
      LEFT JOIN canteen_inv_categories c ON c.id=i.category_id AND c.tenant_id=i.tenant_id WHERE i.tenant_id=? AND i.active=1 ORDER BY (c.id IS NULL), c.sort_order, lower(c.name), lower(i.name), i.id`,
        req.tenantId,
      );
      const head = [...INV_COLS, 'Stock value (₹)', 'Status', 'Last changed (campus time)'];
      const lines = items.map(i =>
        csvLine([
          [i.cat || '', 1],
          [i.name, 1],
          [i.unit, 1],
          [plainNum(i.qty)],
          [plainNum(i.min_qty)],
          [plainNum(+(i.cost_paise / 100).toFixed(4))],
          [plainNum((Math.max(0, i.qty) * i.cost_paise) / 100, 2)],
          [statusOf(i)],
          [campusTime(tz, i.last_move || i.updated_at || i.created_at)],
        ]),
      );
      csvOut(res, `canteen-inventory-stock-${dayOf(tz)}.csv`, '﻿' + [head.join(','), ...lines].join('\r\n') + '\r\n');
    } catch (e) {
      next(e);
    }
  });
  S.get('/canteen/inventory-template.xlsx', async (req, res, next) => {
    try {
      await needCan(req, 'inv_items', 'inv_view');
      const NUM = (col, title, what) => ({
        col,
        type: 'decimal',
        min: 0,
        max: 10000000,
        title,
        prompt: what,
        error: `${title}: enter a number, 0 or more (no text, no minus sign)`,
      });
      xlsxOut(
        res,
        'canteen-inventory-template.xlsx',
        await book({
          name: 'Stock',
          cols: [
            { head: INV_COLS[0], width: 18 },
            { head: INV_COLS[1], width: 28 },
            { head: INV_COLS[2], width: 11 },
            { head: INV_COLS[3], width: 12 },
            { head: INV_COLS[4], width: 15 },
            { head: INV_COLS[5], width: 18, num: '0.00' },
          ],
          rows: INV_SAMPLE,
          lists: [
            ['Category', await invCatNames(req.tenantId)],
            ['Unit', INV_UNITS],
          ],
          checks: [
            {
              col: 0,
              list: 0,
              warn: true,
              title: 'Category',
              prompt: 'Pick a category from the list, or type a new one (it is created when you upload, if you may add categories).',
              error: 'This category is not in the list yet. Keep it to create it on upload, or press No and pick one.',
            },
            {
              col: 1,
              type: 'textLength',
              min: 1,
              max: 80,
              title: 'Item',
              prompt: 'The stock item, e.g. Rice (sona masoori). A name already in the inventory updates that item.',
              error: 'Item: 1 to 80 characters',
            },
            { col: 2, list: 1, title: 'Unit', prompt: 'Pick the unit you count it in.', error: `Pick a unit from the list: ${INV_UNITS.join(', ')}` },
            NUM(
              3,
              'Stock now',
              'How much is there now, in the unit (0 if none). For an item already in the inventory a different number is recorded as a count.',
            ),
            NUM(4, 'Minimum level', 'Warn when the stock is at or below this (0 for no warning).'),
            NUM(5, 'Cost per unit', 'Rupees per unit, e.g. 52 or 0.45. No ₹ sign needed.'),
          ],
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  S.get('/canteen/inventory-sample.csv', async (req, res, next) => {
    try {
      await needCan(req, 'inv_items', 'inv_view');
      csvOut(
        res,
        'canteen-inventory-sample.csv',
        '﻿' + [INV_COLS.join(','), ...INV_SAMPLE.map(r => csvLine(r.map((v, i) => [typeof v === 'number' ? plainNum(v) : v, i < 3])))].join('\r\n') + '\r\n',
      );
    } catch (e) {
      next(e);
    }
  });
}
