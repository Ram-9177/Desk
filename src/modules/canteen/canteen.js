// Canteen: students order food from a campus link and collect it at the counter with a token (#047).
// The super admin switches the canteen on for a campus and picks one or two desk providers as canteen managers.
// Managers build the menu, open the canteen for the day (sold-out per item), accept or reject orders (a reason is
// required), mark them ready and then collected; collected orders feed the canteen reports.
// Students browse without logging in; the first order on a device verifies their email with a one-time code.
// Self-contained: own tables, own routes; wired from server.js with one call.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { kindOf, heicToJpeg, SHOWN, jpegClean } from '../../lib/images.js';
import { campusOn, ITEM_EMOJIS } from '../../../public/shared.js';
// qrcode is loaded only when a QR code is asked for: if the package is missing (npm ci not run after a deploy),
// only the QR image fails, with a clear message, and the rest of ONE Desk keeps running
let qrLib = null;
const qrSvg = async text => {
  if (!qrLib) {
    try {
      qrLib = (await import('qrcode')).default;
    } catch {
      console.error('QR code: the "qrcode" package is not installed. Run: npm ci --omit=dev');
      const e = new Error('QR codes need the qrcode package. Run npm ci on the server.');
      e.status = 503;
      e.code = 'QR_MISSING';
      throw e;
    }
  }
  return qrLib.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0F172A', light: '#FFFFFF' } });
};
import { pool, one, all, run, uid, now, tx, SAME_ORG } from '../../db.js';
import fsp from 'node:fs/promises'; // the menu upload reads files with promises; photos use the plain fs above
import { Worker } from 'node:worker_threads';

await pool.query(`
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_on INT DEFAULT 0;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_open_day TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_stock_day TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_name TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_hours TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_menus TEXT; -- time menus (Morning, Night …): [{ id, name, from, to, items: [item ids] }]
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_menu_marks TEXT; -- the menu runs already started ("<day>:<menu id>"), so each start puts its items back in stock once
CREATE TABLE IF NOT EXISTS canteen_managers (tenant_id TEXT NOT NULL REFERENCES tenants(id), user_id TEXT NOT NULL REFERENCES users(id), created_at TEXT, PRIMARY KEY (tenant_id, user_id));
CREATE TABLE IF NOT EXISTS canteen_categories (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, sort_order INT DEFAULT 0, created_at TEXT);
CREATE TABLE IF NOT EXISTS canteen_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), category_id TEXT REFERENCES canteen_categories(id),
  name TEXT NOT NULL, description TEXT, price_paise INT NOT NULL CHECK (price_paise >= 0), is_veg INT DEFAULT 1, sold_out INT DEFAULT 0, active INT DEFAULT 1,
  sort_order INT DEFAULT 0, created_at TEXT);
CREATE INDEX IF NOT EXISTS ci_t ON canteen_items(tenant_id, category_id);
CREATE TABLE IF NOT EXISTS canteen_otps (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, email TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at TEXT NOT NULL,
  attempts INT DEFAULT 0, used_at TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS co_e ON canteen_otps(tenant_id, email, created_at);
CREATE TABLE IF NOT EXISTS canteen_devices (token_hash TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, email TEXT NOT NULL, created_at TEXT, last_used_at TEXT);
CREATE TABLE IF NOT EXISTS canteen_orders (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), day TEXT NOT NULL, token_no INT NOT NULL,
  view_key TEXT NOT NULL, device_hash TEXT, email TEXT NOT NULL, name TEXT NOT NULL, phone TEXT, note TEXT, items TEXT NOT NULL, total_paise INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'placed' CHECK (status IN ('placed','accepted','rejected','ready','collected','cancelled')), reject_reason TEXT,
  created_at TEXT, accepted_at TEXT, ready_at TEXT, collected_at TEXT, closed_at TEXT, handled_by TEXT, UNIQUE (tenant_id, day, token_no));
CREATE INDEX IF NOT EXISTS cord_day ON canteen_orders(tenant_id, day, status);
CREATE INDEX IF NOT EXISTS cord_dev ON canteen_orders(device_hash, created_at);
-- payment before the kitchen (cash at the counter, or UPI to the canteen's own UPI ID with the student's reference number), and door delivery
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_pay TEXT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS pay_mode TEXT DEFAULT 'cash';
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS pay_status TEXT DEFAULT 'unpaid';
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS upi_ref TEXT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS paid_at TEXT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS paid_by TEXT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS fulfil TEXT DEFAULT 'pickup';
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS deliver_to TEXT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS deliver_addr TEXT;
-- kitchen staff (kind='kitchen') sit in the same table as the managers; the kitchen works the KOT: start cooking, then ready
ALTER TABLE canteen_managers ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'manager';
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS kot_started_at TEXT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS kot_by TEXT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS has_booked INT DEFAULT 0;
-- deals on an item: a plain discount, a flash sale or an end-of-day sale, as % off, until a time (NULL = until ended)
ALTER TABLE canteen_items ADD COLUMN IF NOT EXISTS deal_pct INT DEFAULT 0;
ALTER TABLE canteen_items ADD COLUMN IF NOT EXISTS image_key TEXT;
-- a person's own permissions (JSON list of features); NULL = their job's defaults
ALTER TABLE canteen_managers ADD COLUMN IF NOT EXISTS perms TEXT;
-- other jobs the same person also works (JSON list, e.g. ["inventory"]); NULL = only their main job (kind)
ALTER TABLE canteen_managers ADD COLUMN IF NOT EXISTS also TEXT;
-- inventory: raw stock (rice, oil, milk, gas …) with every change kept
CREATE TABLE IF NOT EXISTS canteen_inv_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, unit TEXT NOT NULL, category TEXT,
  qty DOUBLE PRECISION NOT NULL DEFAULT 0, min_qty DOUBLE PRECISION NOT NULL DEFAULT 0, cost_paise INT NOT NULL DEFAULT 0, active INT DEFAULT 1, created_at TEXT, updated_at TEXT);
CREATE INDEX IF NOT EXISTS cinv_t ON canteen_inv_items(tenant_id, active);
ALTER TABLE canteen_inv_items ALTER COLUMN cost_paise TYPE DOUBLE PRECISION; -- per gram or ml the cost is a fraction of a paisa
-- inventory categories (Grains, Dairy, Vegetables …): their own list; an item keeps the category's id and, for reading, its name
CREATE TABLE IF NOT EXISTS canteen_inv_categories (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, sort_order INT DEFAULT 0, created_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS cinvc_name ON canteen_inv_categories(tenant_id, lower(name));
ALTER TABLE canteen_inv_items ADD COLUMN IF NOT EXISTS category_id TEXT;
-- categories typed on items before this list existed become real categories
INSERT INTO canteen_inv_categories (id, tenant_id, name, sort_order, created_at)
  SELECT md5(tenant_id || ':' || lower(category)), tenant_id, min(category), 0, now()::text FROM canteen_inv_items WHERE category IS NOT NULL AND category_id IS NULL GROUP BY tenant_id, lower(category) ON CONFLICT DO NOTHING;
UPDATE canteen_inv_items i SET category_id = c.id FROM canteen_inv_categories c WHERE i.category_id IS NULL AND i.category IS NOT NULL AND c.tenant_id = i.tenant_id AND lower(c.name) = lower(i.category);
CREATE TABLE IF NOT EXISTS canteen_inv_moves (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, item_id TEXT NOT NULL REFERENCES canteen_inv_items(id), kind TEXT NOT NULL CHECK (kind IN ('in','use','waste','count')),
  qty DOUBLE PRECISION NOT NULL, before_qty DOUBLE PRECISION, after_qty DOUBLE PRECISION, cost_paise INT DEFAULT 0, note TEXT, user_id TEXT, user_name TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS cinvm_t ON canteen_inv_moves(tenant_id, created_at);
-- the counter (POS): walk-in sales by counter staff (kind='counter'), cash received / change, and printed bills and KOTs
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS channel TEXT DEFAULT 'online';
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS cash_tendered_paise INT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS bill_prints INT DEFAULT 0;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS kot_prints INT DEFAULT 0;
-- a running bill number per canteen (given when the payment is taken), dine in / takeaway with a table number at the counter
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS bill_no INT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS service TEXT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS table_no TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS cord_bill ON canteen_orders(tenant_id, bill_no) WHERE bill_no IS NOT NULL;
ALTER TABLE canteen_items ADD COLUMN IF NOT EXISTS deal_kind TEXT;
ALTER TABLE canteen_items ADD COLUMN IF NOT EXISTS deal_until TEXT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS delivery_fee_paise INT DEFAULT 0;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS out_at TEXT;
ALTER TABLE canteen_orders DROP CONSTRAINT IF EXISTS canteen_orders_status_check;
ALTER TABLE canteen_orders ADD CONSTRAINT canteen_orders_status_check CHECK (status IN ('placed','accepted','rejected','ready','out','collected','cancelled'));
-- (a UTR is guarded across all campuses by cord_upi_held, below)
-- automatic printing: a computer at the counter or in the kitchen is a print station; a print asked for on another screen waits there for it
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS bill_ask INT DEFAULT 0;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS kot_ask INT DEFAULT 0;
-- inventory and kitchen in sync: a menu item's recipe (stock per plate) leaves the store when its order goes to the kitchen
CREATE TABLE IF NOT EXISTS canteen_recipes (tenant_id TEXT NOT NULL, item_id TEXT NOT NULL REFERENCES canteen_items(id) ON DELETE CASCADE, inv_id TEXT NOT NULL REFERENCES canteen_inv_items(id),
  qty DOUBLE PRECISION NOT NULL CHECK (qty > 0), PRIMARY KEY (item_id, inv_id));
CREATE INDEX IF NOT EXISTS crec_t ON canteen_recipes(tenant_id);
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS stock_out INT DEFAULT 0; -- 1 = its recipes were taken out of stock, 2 = put back (rejected before cooking)
ALTER TABLE canteen_items ADD COLUMN IF NOT EXISTS emoji TEXT; -- the creator's pick (one of ITEM_EMOJIS); NULL = from the name
ALTER TABLE canteen_items ADD COLUMN IF NOT EXISTS available INT DEFAULT 1; -- 0 = shown but cannot be ordered (POS or online) until switched back; unlike sold out, a new day does not reset it
ALTER TABLE canteen_items ADD COLUMN IF NOT EXISTS sold_out_by TEXT; -- 'stock' = sold out because the store ran short (back by itself when stock comes in)
ALTER TABLE canteen_inv_moves ADD COLUMN IF NOT EXISTS order_id TEXT;
CREATE INDEX IF NOT EXISTS cinvm_o ON canteen_inv_moves(order_id) WHERE order_id IS NOT NULL;
ALTER TABLE canteen_inv_moves DROP CONSTRAINT IF EXISTS canteen_inv_moves_kind_check;
ALTER TABLE canteen_inv_moves ADD CONSTRAINT canteen_inv_moves_kind_check CHECK (kind IN ('in','use','waste','count','return'));
-- running numbers (a day's tokens 't:<day>', the bill number 'bill'): taken in one atomic step, so a lunch rush never collides
CREATE TABLE IF NOT EXISTS canteen_counters (tenant_id TEXT NOT NULL, k TEXT NOT NULL, last INT NOT NULL, PRIMARY KEY (tenant_id, k));
-- the student's feedback on a collected / delivered order: 1-5 stars per item taken, an optional comment each, and one note for the order
CREATE TABLE IF NOT EXISTS canteen_ratings (tenant_id TEXT NOT NULL, order_id TEXT NOT NULL REFERENCES canteen_orders(id) ON DELETE CASCADE, item_id TEXT NOT NULL, item_name TEXT NOT NULL,
  stars INT NOT NULL CHECK (stars BETWEEN 1 AND 5), comment TEXT, day TEXT NOT NULL, created_at TEXT, PRIMARY KEY (order_id, item_id));
CREATE INDEX IF NOT EXISTS crat_t ON canteen_ratings(tenant_id, day);
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS feedback_note TEXT;
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS rated_at TEXT;
-- kitchen sections, each with its network (IP) printer: a paid order's KOT prints as one slip per section with that section's items.
-- The print helper (tools/print-agent.mjs) on a kitchen computer takes the jobs with the campus print key and sends them to the printers.
CREATE TABLE IF NOT EXISTS canteen_sections (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, printer_ip TEXT, printer_port INT DEFAULT 9100,
  paper TEXT DEFAULT '80', is_default INT DEFAULT 0, active INT DEFAULT 1, sort_order INT DEFAULT 0, last_status TEXT, last_error TEXT, last_at TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS csec_t ON canteen_sections(tenant_id);
ALTER TABLE canteen_categories ADD COLUMN IF NOT EXISTS section_id TEXT;
-- combos: an item (is_combo) made of other items, at its own price; sold out when a part is, printed and taken from stock as its parts
ALTER TABLE canteen_items ADD COLUMN IF NOT EXISTS is_combo INT DEFAULT 0;
ALTER TABLE canteen_items ADD COLUMN IF NOT EXISTS show_photo INT DEFAULT 1; -- 0 = show the emoji even though the item has a photo
CREATE TABLE IF NOT EXISTS canteen_combo_parts (combo_id TEXT NOT NULL REFERENCES canteen_items(id) ON DELETE CASCADE, item_id TEXT NOT NULL, qty INT NOT NULL CHECK (qty BETWEEN 1 AND 20),
  sort_order INT DEFAULT 0, PRIMARY KEY (combo_id, item_id));
CREATE TABLE IF NOT EXISTS canteen_print_jobs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), order_id TEXT, section_id TEXT, kind TEXT NOT NULL DEFAULT 'kot',
  title TEXT, lines TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','printed','failed')), tries INT DEFAULT 0, prints INT DEFAULT 0,
  reprint INT DEFAULT 0, error TEXT, next_at TEXT, created_at TEXT, claimed_at TEXT, printed_at TEXT);
CREATE INDEX IF NOT EXISTS cpj_q ON canteen_print_jobs(tenant_id, status);
CREATE INDEX IF NOT EXISTS cpj_o ON canteen_print_jobs(order_id) WHERE order_id IS NOT NULL;
-- the screens that ask every few seconds (orders board, kitchen, print stations, a student's order page) used to read through
-- every order the campus ever had: these keep them to the live and recent ones
CREATE INDEX IF NOT EXISTS cord_live ON canteen_orders (tenant_id, status) WHERE status IN ('placed','accepted','ready','out');
CREATE INDEX IF NOT EXISTS cord_paid ON canteen_orders (tenant_id, paid_at) WHERE pay_status='paid';
CREATE INDEX IF NOT EXISTS cord_accepted ON canteen_orders (tenant_id, accepted_at) WHERE accepted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS cord_ready ON canteen_orders (tenant_id, ready_at) WHERE ready_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS cord_asked ON canteen_orders (tenant_id) WHERE bill_ask=1 OR kot_ask=1;
CREATE INDEX IF NOT EXISTS cord_created ON canteen_orders (tenant_id, created_at);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_print_key_hash TEXT; -- sha256 of the print helper's key (the key itself is shown once)
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_print_seen TEXT; -- when the print helper last asked for jobs
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS canteen_kot_sections INT DEFAULT 0; -- 1 = KOTs print as section slips (not at the print stations)
`);
// a UPI reference (UTR) pays for one order only, on any campus. Added on its own: a database that already has the same UTR on
// two campuses still starts (and says so); the checks below refuse new duplicates either way
await pool
  .query(
    `DROP INDEX IF EXISTS cord_upi; DROP INDEX IF EXISTS cord_upi_all;
  CREATE UNIQUE INDEX IF NOT EXISTS cord_upi_held ON canteen_orders (upper(upi_ref)) WHERE upi_ref IS NOT NULL AND NOT (status IN ('rejected','cancelled') AND coalesce(pay_status,'unpaid')<>'paid')`,
  )
  .catch(e =>
    console.error('canteen: a UPI reference is already on two orders, so the database cannot guard it (the desk still refuses new duplicates):', e.message),
  );
// an order that was rejected or cancelled without being paid (a wrong or made-up UTR) does not hold its UTR; a paid one keeps it, refunded or not
const UTR_HELD = "NOT (status IN ('rejected','cancelled') AND coalesce(pay_status,'unpaid')<>'paid')";
export const utrTaken = async (ref, exceptId = '') =>
  !!ref && !!(await one(`SELECT 1 x FROM canteen_orders WHERE upper(upi_ref)=upper(?) AND id<>? AND ${UTR_HELD}`, ref, exceptId));

export const STATUS = {
  placed: 'Waiting for payment',
  accepted: 'Being prepared',
  rejected: 'Rejected',
  ready: 'Ready to collect',
  out: 'Out for delivery',
  collected: 'Collected',
  cancelled: 'Cancelled',
};
// placed = waiting for payment; accepted = paid and in the kitchen (only staff confirming the payment moves it there)
const NEXT = { placed: ['accepted', 'rejected'], accepted: ['ready', 'rejected'], ready: ['collected', 'out', 'rejected'], out: ['collected', 'rejected'] }; // ready/out → rejected: never collected
const LIVE = "('placed','accepted','ready','out')";
// Payments and delivery, per campus. Defaults: cash only, pickup only, 20 minutes to pay.
const PAY_DEFAULT = {
  cash: true,
  upi_id: '',
  upi_name: '',
  delivery: false,
  delivery_fee: 0,
  delivery_note: '',
  pay_window_min: 20,
  delivery_blocks: [],
  paper: '80',
  auto_kot: false,
  auto_bill: true,
  bill_footer: 'Thanks for choosing us',
  tagline: '',
  delivery_cash: false,
  kot_at_counter: true,
  prep_sla_min: 15,
  delivery_sla_min: 20,
}; // the canteen's own SLA (minutes), separate from the ticket desk's // one printer at the counter: the KOT prints there right after the bill // online orders (pickup or delivery) are paid by UPI; cash only at the counter
const FLOORS = ['Ground floor', '1st floor', '2nd floor', '3rd floor', '4th floor', '5th floor', '6th floor'];
export const payOf = tn => {
  try {
    return { ...PAY_DEFAULT, ...JSON.parse(tn.canteen_pay || '{}') };
  } catch {
    return { ...PAY_DEFAULT };
  }
};
// what the screens need to print: paper, and where bills and KOTs go (kot_to: counter, kitchen or none)
// tn: with section printers on, KOTs print as section slips through the print helper, never on a screen or print station
export const printCfg = (pr, tn) => ({
  paper: pr.paper,
  auto_bill: pr.auto_bill !== false,
  kot_at_counter: !!pr.kot_at_counter && !pr.auto_kot,
  auto_kot: !!pr.auto_kot,
  footer: pr.bill_footer,
  tagline: pr.tagline,
  sections: !!tn?.canteen_kot_sections,
  kot_to: tn?.canteen_kot_sections ? 'none' : pr.auto_kot ? 'kitchen' : pr.kot_at_counter ? 'counter' : 'none',
});
// print stations: the counter and kitchen computers ask for their prints every few seconds; one seen in the last 25 s is on
const stations = new Map(),
  STATION_MS = 25000;
const stationOn = (tid, role) => Date.now() - (stations.get(tid + ':' + role) || 0) < STATION_MS;
// a KOT asked for by hand goes to the kitchen printer, unless the campus prints KOTs at the counter
const kotRole = (pr, tid) => (pr.auto_kot ? 'kitchen' : pr.kot_at_counter ? 'counter' : stationOn(tid, 'kitchen') ? 'kitchen' : 'counter');
// the next number of a series; the first one of a series starts after what the orders already have
const nextNo = async (tid, k, seedSql, ...seed) =>
  (
    await one(
      `INSERT INTO canteen_counters (tenant_id, k, last) VALUES (?, ?, (${seedSql}) + 1)
  ON CONFLICT (tenant_id, k) DO UPDATE SET last = canteen_counters.last + 1 RETURNING last`,
      tid,
      k,
      ...seed,
    )
  ).last;
export const nextToken = (tid, day) => nextNo(tid, 't:' + day, 'SELECT coalesce(max(token_no),0) FROM canteen_orders WHERE tenant_id=? AND day=?', tid, day);
// a deadlock or serialization failure under a rush: try again (a few times) instead of failing the order
const again = async fn => {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= 3 || !['40P01', '40001'].includes(e.code)) throw e;
      await new Promise(r => setTimeout(r, 20 + Math.random() * 80));
    }
  }
};
// ---- inventory and kitchen in sync ----
const r3 = n => Math.round(n * 1000) / 1000;
// what an order takes from the store: per stock item, the recipe quantity times the plates
const needsOf = async (tid, items0) => {
  const items = items0.flatMap(i => (Array.isArray(i.parts) && i.parts.length ? i.parts.map(p => ({ id: p.id, name: p.name, qty: p.qty * i.qty })) : [i])); // a combo: its parts' recipes
  const ids = [...new Set(items.map(i => String(i.id)))],
    m = new Map();
  if (!ids.length) return m;
  const rec = await all('SELECT item_id, inv_id, qty FROM canteen_recipes WHERE tenant_id=? AND item_id = ANY(?::text[])', tid, ids);
  for (const i of items)
    for (const r of rec.filter(x => x.item_id === String(i.id))) {
      const e = m.get(r.inv_id) || { qty: 0, for: [] };
      e.qty = r3(e.qty + r.qty * i.qty);
      e.for.push(`${i.qty}× ${i.name}`);
      m.set(r.inv_id, e);
    }
  return m;
};
// menu items whose recipe the store can't make even once are sold out (marked 'stock'); they come back by themselves when the stock does.
// A sold-out mark made by hand is left alone.
export const syncSoldOut = async tid => {
  const rows = await all(
    'SELECT r.item_id, r.qty need, i.qty have FROM canteen_recipes r JOIN canteen_inv_items i ON i.id=r.inv_id AND i.active=1 WHERE r.tenant_id=?',
    tid,
  );
  const short = [...new Set(rows.filter(r => r.have + 1e-9 < r.need).map(r => r.item_id))];
  await again(() =>
    run(`UPDATE canteen_items SET sold_out=1, sold_out_by='stock' WHERE tenant_id=? AND active=1 AND sold_out=0 AND id = ANY(?::text[])`, tid, short),
  );
  await again(() =>
    run(`UPDATE canteen_items SET sold_out=0, sold_out_by=NULL WHERE tenant_id=? AND sold_out_by='stock' AND NOT (id = ANY(?::text[]))`, tid, short),
  );
};
const moveIns = (tid, itemId, kind, qty, before, after, cost, note, who, orderId) =>
  run(
    `INSERT INTO canteen_inv_moves (id, tenant_id, item_id, kind, qty, before_qty, after_qty, cost_paise, note, user_id, user_name, created_at, order_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    uid(),
    tid,
    itemId,
    kind,
    qty,
    before,
    after,
    cost,
    note,
    who?.id || null,
    who?.name || 'Kitchen',
    now(),
    orderId || null,
  );
// an order goes to the kitchen: its recipes leave the store (once; never below zero: a shortfall is noted for a count)
export const stockOut = async (tid, o, who) => {
  try {
    const items = typeof o.items === 'string' ? JSON.parse(o.items) : o.items,
      need = await needsOf(tid, items);
    if (!need.size) return;
    await again(() =>
      tx(async () => {
        const c = await run('UPDATE canteen_orders SET stock_out=1 WHERE id=? AND coalesce(stock_out,0)=0', o.id);
        if (!c.changes) return;
        for (const [inv, e] of [...need].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
          /* always the same order of locks: two orders never wait on each other */ const it = await one(
            'SELECT * FROM canteen_inv_items WHERE id=? AND tenant_id=? AND active=1 FOR UPDATE',
            inv,
            tid,
          );
          if (!it) continue;
          const after = r3(Math.max(0, it.qty - e.qty)),
            took = r3(it.qty - after),
            short = r3(e.qty - took);
          await run('UPDATE canteen_inv_items SET qty=?, updated_at=? WHERE id=?', after, now(), it.id);
          await moveIns(
            tid,
            it.id,
            'use',
            took,
            it.qty,
            after,
            Math.round(took * it.cost_paise),
            `Order ${tokenLabel(o.token_no)} to the kitchen: ${e.for.join(', ')}${short > 0 ? ` · short by ${short} ${it.unit}: count this stock` : ''}`,
            who,
            o.id,
          );
        }
      }),
    );
    await syncSoldOut(tid);
  } catch (e) {
    console.error('canteen: stock out for order', o.id, e.message);
  }
};
// rejected before cooking started: what it took goes back (as taken, even if the recipe changed since)
export const stockBack = async (tid, o, who) => {
  try {
    await again(() =>
      tx(async () => {
        const c = await run('UPDATE canteen_orders SET stock_out=2 WHERE id=? AND stock_out=1', o.id);
        if (!c.changes) return;
        for (const m of await all(
          `SELECT item_id, sum(qty) q FROM canteen_inv_moves WHERE order_id=? AND kind='use' GROUP BY item_id ORDER BY item_id`,
          o.id,
        )) {
          if (!(m.q > 0)) continue;
          const it = await one('SELECT * FROM canteen_inv_items WHERE id=? AND tenant_id=? FOR UPDATE', m.item_id, tid);
          if (!it) continue;
          const after = r3(it.qty + m.q);
          await run('UPDATE canteen_inv_items SET qty=?, updated_at=? WHERE id=?', after, now(), it.id);
          await moveIns(
            tid,
            it.id,
            'return',
            r3(m.q),
            it.qty,
            after,
            Math.round(m.q * it.cost_paise),
            `Put back: order ${tokenLabel(o.token_no)} rejected before cooking`,
            who,
            o.id,
          );
        }
      }),
    );
    await syncSoldOut(tid);
  } catch (e) {
    console.error('canteen: stock back for order', o.id, e.message);
  }
};
// plates each recipe item can still make from the store (items without a recipe are not listed)
const portionsLeft = async tid => {
  const m = {};
  for (const r of await all(
    'SELECT r.item_id, r.qty need, i.qty have FROM canteen_recipes r JOIN canteen_inv_items i ON i.id=r.inv_id AND i.active=1 WHERE r.tenant_id=?',
    tid,
  ))
    m[r.item_id] = Math.min(m[r.item_id] ?? Infinity, Math.max(0, Math.floor((r.have + 1e-9) / r.need)));
  return m;
};
const UPI_ID = /^[\w.\-]{2,60}@[A-Za-z][\w.\-]{1,40}$/,
  UTR = /^[A-Za-z0-9]{6,30}$/;
const upiLink = (p, o) =>
  `upi://pay?${new URLSearchParams({ pa: p.upi_id, pn: p.upi_name || 'Canteen', am: (o.total_paise / 100).toFixed(2), cu: 'INR', tn: `Canteen order ${tokenLabel(o.token_no)}` })}`;
export const DEAL_KINDS = { discount: 'Discount', flash: 'Flash sale', eod: 'End-of-day sale' };
// an item's live deal and the price a student pays now
export const dealOf = it =>
  it.deal_pct > 0 && it.deal_kind && (!it.deal_until || it.deal_until > new Date().toISOString())
    ? { pct: it.deal_pct, kind: it.deal_kind, until: it.deal_until }
    : null;
const priceNow = it => {
  const d = dealOf(it);
  return d ? Math.round((it.price_paise * (100 - d.pct)) / 100) : it.price_paise;
};
// ---- permissions: every small action is its own feature (grouped for the Set up screen); each canteen job has defaults, and a person can be given their own set ----
export const FEATURES = [
  ['pos', 'Counter POS: sell to walk-in customers (with its UPI QR)', 'Counter'],
  ['print_bill', 'Print / reprint bills', 'Counter'],
  ['orders', 'See the orders board', 'Orders'],
  ['pay', 'Confirm payments: cash received / UPI verified, to the kitchen', 'Orders'],
  ['reject', 'Reject / not collected / not delivered (with a reason)', 'Orders'],
  ['ready', 'Mark ready / packed', 'Orders'],
  ['handover', 'Out for delivery, collected, delivered', 'Orders'],
  ['openclose', 'Open / close the canteen for the day', 'Day'],
  ['kitchen', 'Kitchen KOT screen: start cooking, ready, print KOT', 'Kitchen'],
  ['kitchen_out', 'Take stock out of the store from the kitchen screen', 'Kitchen'],
  ['stock', 'Mark menu items sold out / back in stock', 'Stock'],
  ['menu_items', 'Add, edit and remove items and prices', 'Menu'],
  ['menu_photos', 'Item photos & emoji', 'Menu'],
  ['menu_categories', 'Menu categories', 'Menu'],
  ['menu_deals', 'Deals: item deals, sale on everything, end deals', 'Menu'],
  ['menu_upload', 'Upload / download the menu file', 'Menu'],
  ['settings_name', 'Canteen name', 'Settings'],
  ['settings_hours', 'Canteen timings', 'Settings'],
  ['settings_payments', 'Payments, delivery and printing', 'Settings'],
  ['settings_print', 'Kitchen sections and printers', 'Settings'],
  ['reports', 'Canteen reports screen', 'Reports'],
  ['reports_csv', 'Download orders (CSV)', 'Reports'],
  ['inv_view', 'See the inventory: stock levels and history', 'Inventory'],
  ['inv_in', 'Stock in (purchases)', 'Inventory'],
  ['inv_use', 'Used and wasted', 'Inventory'],
  ['inv_count', 'Counts that set the stock level', 'Inventory'],
  ['inv_items', 'Add, edit and remove stock items', 'Inventory'],
  ['inv_categories', 'Inventory categories', 'Inventory'],
  ['inv_reports', 'Inventory report and CSV', 'Inventory'],
];
const FKEYS = FEATURES.map(f => f[0]),
  FWITH = p => FKEYS.filter(f => f.startsWith(p));
export const JOBS = {
  manager: FKEYS,
  counter: ['pos', 'print_bill', 'orders', 'pay', 'reject', 'ready', 'handover', 'openclose', 'stock'],
  kitchen: ['kitchen', 'kitchen_out', 'stock', 'ready'],
  owner: ['reports', 'reports_csv', 'inv_reports'],
  inventory: FWITH('inv_'),
};
// settings saved before the fine features (a plain list of the 9 old keys) open up to the actions each old key covered
const OLD = {
  pos: ['pos', 'print_bill'],
  orders: ['orders', 'pay', 'reject', 'ready', 'handover', 'print_bill'],
  openclose: ['openclose'],
  stock: ['stock'],
  kitchen: ['kitchen', 'ready'],
  menu: FWITH('menu_'),
  settings: FWITH('settings_'),
  reports: ['reports', 'reports_csv'],
  inventory: FWITH('inv_'),
};
// stored as {"v":2,"f":[...]}; a plain list is the old form
const permList = s => {
  try {
    const p = JSON.parse(s || 'null');
    if (Array.isArray(p)) return [...new Set(p.flatMap(f => OLD[f] || []))];
    if (p && Array.isArray(p.f)) return p.f.filter(f => FKEYS.includes(f));
  } catch {
    /* default */
  }
  return null;
};
const JOBK = Object.keys(JOBS),
  sameSet = (a, b) => [...a].sort().join() === [...b].sort().join();
// the extra jobs a person works besides their main one
const alsoOf = row => {
  try {
    const l = JSON.parse(row?.also || 'null');
    return Array.isArray(l) ? [...new Set(l.filter(j => JOBK.includes(j) && j !== (row.kind || 'manager')))] : [];
  } catch {
    return [];
  }
};
const jobsOf = row => (row ? [row.kind || 'manager', ...alsoOf(row)] : []);
// a person's default features: everything any of their jobs gives
const defaultsOf = jobs => FKEYS.filter(f => jobs.some(j => (JOBS[j] || []).includes(f)));
const permsOf = row => {
  if (!row) return [];
  return permList(row.perms) || defaultsOf(jobsOf(row));
};
// the roles a person can switch between, read from the features they have (so custom ticks count too)
const rolesOf = can => {
  const inv = FWITH('inv_').filter(f => can[f]);
  return [
    (can.pos || can.orders) && 'counter',
    can.kitchen && 'kitchen',
    inv.length && !(can.reports && inv.every(f => f === 'inv_reports')) && 'inventory',
    can.reports && 'owner',
    [...FWITH('menu_'), ...FWITH('settings_')].some(f => can[f]) && 'manager',
  ].filter(Boolean);
};
const MAX_KITCHEN = 10,
  MAX_MANAGERS = 2,
  MAX_LINES = 30,
  MAX_QTY = 20,
  MAX_OPEN_PER_DEVICE = 3,
  OTP_MIN = 10,
  DEVICE_DAYS = 180;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const str = (v, max) =>
  String(v ?? '')
    .trim()
    .slice(0, max);
const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const rupees = p => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);
export const tokenLabel = n => '#' + String(n).padStart(3, '0');
const dayOf = (tz, d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Kolkata' }).format(d);
export const canteenName = tn => tn.canteen_name || `${tn.name} Canteen`;
export const canteenLive = tn => !!tn?.canteen_on && campusOn(tn, 'canteen'); // Canteen → Set up on, and the campus has Canteen on (Tenants → Features)
const isOpen = tn => canteenLive(tn) && tn.canteen_open_day === dayOf(tn.timezone); // opened by a manager today
// Timings: serving hours, days and last-order cut-off set by the managers. No timings saved = no time limit.
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const hoursOf = tn => {
  try {
    const h = JSON.parse(tn.canteen_hours || 'null');
    if (h && HM.test(h.open) && HM.test(h.close)) return h;
  } catch {
    /* none */
  }
  return null;
};
const localNow = tz => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map(x => [x.type, x.value]),
  );
  return { dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), min: +p.hour * 60 + +p.minute };
};
const toMin = hm => +hm.slice(0, 2) * 60 + +hm.slice(3);
const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
// What students see: can they order now, and why not
export function stateOf(tn) {
  const h = hoursOf(tn),
    opened = isOpen(tn),
    base = { hours: h };
  if (!canteenLive(tn)) return { ...base, accepting: false, why: 'off' };
  if (!h) return { ...base, accepting: opened, why: opened ? 'open' : 'closed' };
  const { dow, min } = localNow(tn.timezone),
    today = h.days.includes(dow),
    o = toMin(h.open),
    c = toMin(h.close),
    last = c - (h.last_order_min || 0);
  if (!today) return { ...base, accepting: false, why: 'not_today' };
  if (min < o) return { ...base, accepting: false, why: 'later', opens_at: h.open };
  if (min >= c) return { ...base, accepting: false, why: 'over' };
  if (min >= last) return { ...base, accepting: false, why: 'last_orders_done', closes_at: h.close };
  if (!opened) return { ...base, accepting: false, why: 'closed' };
  return { ...base, accepting: true, why: 'open', closes_at: h.close, last_order_at: hm(last), mins_left: last - min };
}
// Time menus (Morning, Night …), inside the day the canteen is open: an item on a time menu is on sale only while one of its menus runs
// (from–to, local time; a menu may run past midnight, e.g. 22:00–02:00). An item on no time menu sells whenever the canteen is open.
export const MAX_MENUS = 8;
export const menusOf = tn => {
  try {
    const m = JSON.parse(tn?.canteen_menus || '[]');
    return Array.isArray(m) ? m.filter(x => x && HM.test(x.from) && HM.test(x.to) && Array.isArray(x.items)) : [];
  } catch {
    return [];
  }
};
const inWin = (min, from, to) => {
  const a = toMin(from),
    b = toMin(to);
  return a < b ? min >= a && min < b : min >= a || min < b;
};
export function timedOf(tn) {
  const menus = menusOf(tn),
    { min } = localNow(tn?.timezone),
    now = menus.filter(m => inWin(min, m.from, m.to)),
    timed = new Set(menus.flatMap(m => m.items)),
    on = new Set(now.flatMap(m => m.items)),
    later = menus.filter(m => !now.includes(m)).sort((x, y) => ((toMin(x.from) - min + 1440) % 1440) - ((toMin(y.from) - min + 1440) % 1440));
  return {
    menus,
    now: now.map(m => ({ id: m.id, name: m.name, from: m.from, to: m.to })),
    next: later[0] ? { id: later[0].id, name: later[0].name, from: later[0].from, to: later[0].to } : null,
    off: id => timed.has(id) && !on.has(id), // on a time menu, and none of its menus is running now
    of: id => menus.filter(m => m.items.includes(id)).map(m => m.name),
    min,
  };
}
const addDays = (ymd, n) => {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const parsePrice = v => {
  const n = Number(String(v ?? '').replace(/[₹,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 100000) return null;
  return Math.round(n * 100);
};
// One rule for "the same item": a name is unique across a campus's menu (its active items), compared without case, outer spaces
// or repeated inner spaces ("Masala  Dosa " = "masala dosa"), é typed either way. Used by Add item, Edit item, the import and its category names.
export const nameKey = v =>
  String(v ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
// a downloaded menu file: a cell with a comma, quote or newline is quoted; typed text starting = + - @ (or a tab or CR) gets a ' so a spreadsheet
// shows it instead of running it (the upload takes that ' off again: see unq)
const csvCell = (v, text) => {
  let s = String(v ?? '');
  if (text && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const unq = s => (/^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s);
// minutes left on a running deal as the file writes them (5 to 1440, what the upload accepts)
const dealMinutesLeft = until => Math.min(1440, Math.max(5, Math.ceil((Date.parse(until) - Date.now()) / 6e4)));
// The rules for an item's own fields, shared by Add / Edit item and the menu upload (no database: the category is checked by the caller).
// Returns { f } with the columns to save, or { error } with the message a manager sees.
export function itemRules(b, partial) {
  const f = {};
  if (!partial || b.name !== undefined) {
    f.name = str(b.name, 80).replace(/\s+/g, ' ');
    if (!f.name) return { error: 'Item name required' };
  } // stored with repeated spaces collapsed
  if (!partial || b.price !== undefined) {
    f.price_paise = parsePrice(b.price);
    if (f.price_paise == null) return { error: 'Enter a price in rupees, e.g. 40 or 12.50' };
  }
  if (b.description !== undefined) f.description = str(b.description, 200) || null;
  if (b.emoji !== undefined) {
    const e = str(b.emoji, 16);
    if (e && !ITEM_EMOJIS.includes(e)) return { error: 'Pick the emoji from the list' };
    f.emoji = e || null;
  } // '' = automatic, from the name
  if (b.show_photo !== undefined) f.show_photo = b.show_photo ? 1 : 0;
  if (b.is_veg !== undefined) f.is_veg = b.is_veg ? 1 : 0;
  if (b.sold_out !== undefined) f.sold_out = b.sold_out ? 1 : 0;
  if (b.available !== undefined) f.available = b.available ? 1 : 0;
  if (b.active !== undefined) f.active = b.active ? 1 : 0;
  if (Number.isInteger(b.sort_order)) f.sort_order = b.sort_order;
  if (b.deal_pct !== undefined) {
    const pct = Math.floor(Number(b.deal_pct) || 0);
    if (pct === 0) Object.assign(f, { deal_pct: 0, deal_kind: null, deal_until: null });
    else {
      if (pct < 1 || pct > 90) return { error: 'Discount must be 1% to 90%' };
      if (!DEAL_KINDS[b.deal_kind]) return { error: 'Pick discount, flash sale or end-of-day sale' };
      const mins = Math.floor(Number(b.deal_minutes) || 0);
      if (b.deal_kind !== 'discount' && !(mins >= 5 && mins <= 1440)) return { error: 'A flash or end-of-day sale needs a time: 5 minutes to 24 hours' };
      Object.assign(f, { deal_pct: pct, deal_kind: b.deal_kind, deal_until: mins ? new Date(Date.now() + mins * 6e4).toISOString() : null });
    }
  }
  return { f };
}
// ---- menu upload: what a file column can map to, and turning one file row (text cells) into what itemRules takes ----
export const MENU_FIELDS = ['category', 'name', 'price', 'description', 'is_veg', 'sold_out', 'active', 'sort_order', 'deal_pct', 'deal_kind', 'deal_minutes'];
const MAX_UPLOAD_ROWS = 500,
  MAX_UPLOAD_COLS = 50,
  MAX_UPLOAD_BYTES = 5 * 1024 * 1024,
  MAX_ITEMS = 500,
  MAX_CATS = 50;
// an .xlsx is unpacked, counted and read in a small worker, one at a time (xlsx-worker.js): one cell at XFD200000 in a 1.5 KB file would otherwise take all the memory
const XLSX_WORKER_MB = 48,
  XLSX_RSS_MB = 96,
  XLSX_TIMEOUT_MS = 5000,
  XLSX_WAIT_MS = 4000,
  XLSX_QUEUE = 2,
  XLSX_READS_PER_HOUR = 40;
const FLAG = { 1: 1, yes: 1, y: 1, true: 1, veg: 1, 0: 0, no: 0, n: 0, false: 0, nonveg: 0 };
const FLAG_NAME = { is_veg: 'Veg', sold_out: 'Sold out', active: 'Shown on the menu' };
const KIND_OF = Object.fromEntries(
  Object.entries(DEAL_KINDS).flatMap(([k, l]) => [
    [k, k],
    [l.toLowerCase(), k],
  ]),
); // 'flash' or the label 'Flash sale'
export function uploadRow(r) {
  const t = k => String(r?.[k] ?? '').trim(),
    b = { name: unq(t('name')), price: t('price') };
  if (b.name && !b.price) return { error: 'Enter a price in rupees, e.g. 40 or 12.50' }; // an empty cell is not ₹0
  if (t('description')) b.description = unq(t('description'));
  for (const k of ['is_veg', 'sold_out', 'active'])
    if (t(k)) {
      const v =
        FLAG[
          t(k)
            .toLowerCase()
            .replace(/[\s_-]/g, '')
        ];
      if (v === undefined) return { error: `${FLAG_NAME[k]}: use yes or no (not “${t(k).slice(0, 20)}”)` };
      b[k] = !!v;
    }
  if (t('sort_order')) {
    if (!/^-?\d{1,6}$/.test(t('sort_order'))) return { error: 'Order must be a whole number' };
    b.sort_order = +t('sort_order');
  }
  if (t('deal_pct')) {
    b.deal_pct = t('deal_pct').replace(/\s*%$/, '');
    if (!/^\d+(\.\d+)?$/.test(b.deal_pct) || (+b.deal_pct > 0 && +b.deal_pct < 1)) return { error: 'Deal % must be a number from 1 to 90' }; // 0.5 would floor to 0 and clear a deal
    b.deal_kind = KIND_OF[t('deal_kind').toLowerCase()] || t('deal_kind');
    b.deal_minutes = t('deal_minutes');
  }
  return itemRules(b, false);
}
// a CSV as Excel and Google Sheets save it: comma, semicolon or tab (whichever the header row has most of), "quoted" cells with "" inside
// Returns the non-blank records as { cells, line } (line = the row number in the file), trailing empty cells dropped.
function parseCsv(text) {
  const head = text.slice(0, text.search(/\r|\n|$/)).replace(/"[^"]*"/g, ''),
    delim = [',', ';', '\t'].reduce((a, d) => (head.split(d).length > head.split(a).length ? d : a), ',');
  const recs = [];
  let row = [],
    cell = '',
    q = false,
    cells = 0,
    line = 0;
  const big = () => Object.assign(new Error('big'), { big: true });
  const end = () => {
    line++;
    row.push(cell);
    const c = row.map(cellText);
    let n = c.length;
    while (n && !c[n - 1]) n--;
    row = [];
    cell = '';
    if (!n) return; // a blank row: skipped, not counted
    if (recs.length >= 5000 || (cells += n) > 100000) throw big();
    recs.push({ cells: c.slice(0, n), line });
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"' && !cell.trim()) {
      q = true;
      cell = '';
    } else if (c === delim) {
      row.push(cell);
      cell = '';
      if (row.length > 1000) throw Object.assign(new Error('wide'), { wide: true });
    } // stop early: 200,000 commas are not a menu
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      end();
    } else cell += c;
  }
  if (cell || row.length) end();
  return recs;
}
const cellText = v =>
  v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'number' ? String(+v.toPrecision(12)) : String(v).trim(); // 20.499999999 from a formula reads 20.5

// ---- a small .xlsx writer (OOXML by hand, zipped with fflate) for the reference files people fill in: one "data" sheet with a bold, frozen
// header, column widths and number formats, plus a hidden "Lists" sheet holding the dropdown values; <dataValidations> give the dropdowns
// (list), number checks (decimal / whole, with a minimum and maximum) and a length check, each with an input message and an error message.
const xmlEsc = v =>
  String(v ?? '')
    .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colName = i => {
  let s = '';
  for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};
export const XLSX_ROWS = 500; // the checks cover as many rows as an upload takes
// sheet: { name, cols: [{ head, width, num: '0.00' | '0.###' }], rows: [[cell…]] (numbers stay numbers), lists: [[title, [values]]],
//   checks: [{ col, list: index into lists, warn: true (a value not in the list is allowed after a warning) } | { col, type: 'decimal' | 'whole' | 'textLength', min, max }
//   with title, prompt, error] }
export async function xlsxBook({ name, cols, rows, lists = [], checks = [] }) {
  const { zipSync, strToU8 } = await import('fflate');
  const strs = [],
    sIdx = new Map(),
    si = v => {
      v = String(v);
      if (!sIdx.has(v)) {
        sIdx.set(v, strs.length);
        strs.push(v);
      }
      return sIdx.get(v);
    };
  const NUMF = { '0.00': 2 },
    style = c => (c.num === '0.00' ? 2 : 0); // 0 = General, 1 = header, 2 = two decimals
  const cell = (ref, v, s) =>
    v === '' || v == null
      ? ''
      : typeof v === 'number'
        ? `<c r="${ref}"${s ? ` s="${s}"` : ''}><v>${v}</v></c>`
        : `<c r="${ref}" t="s"${s ? ` s="${s}"` : ''}><v>${si(v)}</v></c>`;
  const rowXml = (cells, r, head) => `<row r="${r}">${cells.map((v, c) => cell(colName(c) + r, v, head ? 1 : style(cols[c] || {}))).join('')}</row>`;
  const last = colName(cols.length - 1),
    END = XLSX_ROWS + 1;
  const dv = checks.map(k => {
    const ref = `${colName(k.col)}2:${colName(k.col)}${END}`,
      msg = `showInputMessage="1" showErrorMessage="1" promptTitle="${xmlEsc(k.title.slice(0, 32))}" prompt="${xmlEsc(k.prompt.slice(0, 255))}" errorTitle="${xmlEsc(k.title.slice(0, 32))}" error="${xmlEsc(k.error.slice(0, 255))}"`;
    if (k.list != null) {
      const [, vals] = lists[k.list],
        L = colName(k.list);
      return `<dataValidation type="list"${k.warn ? ' errorStyle="warning"' : ''} allowBlank="1" ${msg} sqref="${ref}"><formula1>Lists!$${L}$2:$${L}$${vals.length + 1}</formula1></dataValidation>`;
    }
    return `<dataValidation type="${k.type}" operator="between" allowBlank="1" ${msg} sqref="${ref}"><formula1>${k.min}</formula1><formula2>${k.max}</formula2></dataValidation>`;
  });
  const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
    X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const sheet1 =
    `${X}<worksheet ${NS}><dimension ref="A1:${last}${rows.length + 1}"/><sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/><cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width || 14}"${style(c) ? ` style="${style(c)}"` : ''} customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${rowXml(
      cols.map(c => c.head),
      1,
      true,
    )}${rows.map((r, i) => rowXml(r, i + 2)).join('')}</sheetData>` +
    `<autoFilter ref="A1:${last}${rows.length + 1}"/>${dv.length ? `<dataValidations count="${dv.length}">${dv.join('')}</dataValidations>` : ''}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
  const tall = Math.max(1, ...lists.map(([, v]) => v.length + 1));
  const sheet2 =
    `${X}<worksheet ${NS}><dimension ref="A1:${colName(Math.max(0, lists.length - 1))}${tall}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>` +
    `<cols>${lists.map((l, i) => `<col min="${i + 1}" max="${i + 1}" width="22" customWidth="1"/>`).join('') || '<col min="1" max="1" width="22" customWidth="1"/>'}</cols><sheetData>` +
    Array.from({ length: tall }, (_, r) =>
      rowXml(
        lists.map(([t, v]) => (r ? (v[r - 1] ?? '') : t)),
        r + 1,
        r === 0,
      ),
    ).join('') +
    '</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';
  const files = {
    '[Content_Types].xml':
      `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>',
    '_rels/.rels':
      `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>',
    'docProps/core.xml': `${X}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEsc(name)}</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`,
    'docProps/app.xml': `${X}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>One Desk</Application></Properties>`,
    'xl/workbook.xml':
      `${X}<workbook ${NS}><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="${xmlEsc(name)}" sheetId="1" r:id="rId1"/><sheet name="Lists" sheetId="2" state="hidden" r:id="rId2"/></sheets>` +
      `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${xmlEsc(name)}'!$A$1:$${last}$${rows.length + 1}</definedName></definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels':
      `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>',
    'xl/styles.xml':
      `${X}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font></fonts>` +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="${NUMF['0.00']}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    'xl/worksheets/sheet1.xml': sheet1,
    'xl/worksheets/sheet2.xml': sheet2,
  };
  files['xl/sharedStrings.xml'] =
    `${X}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strs.length}" uniqueCount="${strs.length}">${strs.map(v => `<si><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${xmlEsc(v)}</t></si>`).join('')}</sst>`;
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), { level: 6 }));
}
// ---- inventory spreadsheets: the columns the stock upload reads (and the template, the sample and the stock list start with) ----
export const INV_UNITS = ['kg', 'g', 'litre', 'ml', 'pcs', 'packet', 'dozen', 'tray', 'bottle', 'can', 'box', 'cylinder', 'bag'];
export const INV_COLS = ['Category', 'Item', 'Unit', 'Stock now', 'Minimum level', 'Cost per unit (₹)'];
export const INV_DEFAULT_CATS = ['Grains', 'Dairy', 'Vegetables', 'Oil & spices', 'Gas & fuel', 'Beverages'];
// dummy rows for a campus canteen: what a store room really holds, in the units it is bought in
export const INV_SAMPLE = [
  ['Grains', 'Rice (sona masoori)', 'kg', 50, 20, 52],
  ['Grains', 'Toor dal', 'kg', 20, 8, 140],
  ['Grains', 'Sugar', 'kg', 25, 10, 44],
  ['Oil & spices', 'Sunflower oil', 'litre', 30, 10, 135],
  ['Dairy', 'Milk', 'litre', 40, 15, 56],
  ['Dairy', 'Eggs (tray of 30)', 'tray', 6, 2, 180],
  ['Vegetables', 'Onions', 'kg', 25, 10, 35],
  ['Vegetables', 'Tomatoes', 'kg', 15, 6, 30],
  ['Gas & fuel', 'Gas cylinder (19 kg)', 'cylinder', 3, 1, 1850],
  ['Beverages', 'Tea powder', 'kg', 4, 1.5, 420],
];
// a unit as people type it ("Kgs", "Liters", "pc") → the stored unit
const UNIT_ALIAS = {
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  gm: 'g',
  gms: 'g',
  gram: 'g',
  grams: 'g',
  l: 'litre',
  lt: 'litre',
  ltr: 'litre',
  ltrs: 'litre',
  liter: 'litre',
  liters: 'litre',
  litres: 'litre',
  millilitre: 'ml',
  milliliter: 'ml',
  mls: 'ml',
  pc: 'pcs',
  piece: 'pcs',
  pieces: 'pcs',
  nos: 'pcs',
  no: 'pcs',
  packets: 'packet',
  pkt: 'packet',
  pack: 'packet',
  dozens: 'dozen',
  dz: 'dozen',
  trays: 'tray',
  bottles: 'bottle',
  cans: 'can',
  boxes: 'box',
  cylinders: 'cylinder',
  bags: 'bag',
};
export const invUnit = v => {
  const u = String(v ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  return INV_UNITS.includes(u) ? u : UNIT_ALIAS[u] || null;
};
// header names a stock file may use, compared without case, spaces, symbols or a ₹ / Rs / INR mark ("Cost per unit (₹)", "cost_per_unit", "COST (Rs)")
const INV_SYN = {
  category: ['category', 'group', 'section'],
  name: ['item', 'name', 'itemname', 'stockitem', 'product'],
  unit: ['unit', 'units', 'uom'],
  qty: ['stocknow', 'stock', 'qty', 'quantity', 'currentstock', 'instock', 'onhand', 'closingstock'],
  min_qty: ['minimumlevel', 'minimum', 'min', 'minqty', 'minlevel', 'reorderlevel', 'alertlevel', 'minimumstock'],
  cost: ['costperunit', 'cost', 'unitcost', 'rate', 'price', 'priceperunit', 'costunit'],
};
export const invHead = h =>
  String(h ?? '')
    .toLowerCase()
    .replace(/₹|\b(rs|inr)\b\.?/g, '')
    .replace(/[^a-z0-9]/g, '');
// a number cell: commas, spaces and ₹ ignored; blank, text and below-zero values are refused with the column's name
const invNum = (v, label) => {
  const t = String(v ?? '').replace(/[₹,\s]/g, '');
  if (!t) return { error: `${label} is empty: enter a number (0 if none)` };
  const n = Number(t);
  if (!Number.isFinite(n) || !/^-?(\d+\.?\d*|\.\d+)$/.test(t)) return { error: `${label}: “${String(v).trim().slice(0, 20)}” is not a number` };
  if (n < 0) return { error: `${label} can't be below 0` };
  if (n > 1e7) return { error: `${label} is too large` };
  return { n: Math.round(n * 1000) / 1000 };
};
// one file row (cells by field) → { f: { name, unit, category, qty, min_qty, cost_paise } } or { error }
export function invUploadRow(r) {
  const t = k => String(r?.[k] ?? '').trim(),
    name = unq(t('name')).replace(/\s+/g, ' ').slice(0, 80);
  if (!name) return { error: 'Item name is empty' };
  const unit = invUnit(t('unit'));
  if (!t('unit')) return { error: `Unit is empty: use one of ${INV_UNITS.join(', ')}` };
  if (!unit) return { error: `Unit “${t('unit').slice(0, 20)}” is not one we use: pick one of ${INV_UNITS.join(', ')}` };
  const f = { name, unit, category: unq(t('category')).replace(/\s+/g, ' ').slice(0, 40) };
  for (const [k, label] of [
    ['qty', 'Stock now'],
    ['min_qty', 'Minimum level'],
    ['cost', 'Cost per unit'],
  ]) {
    const x = invNum(r?.[k], label);
    if (x.error) return x;
    f[k] = x.n;
  }
  f.cost_paise = Math.round(f.cost * 100000) / 1000;
  delete f.cost;
  return { f };
}
// a number as a spreadsheet cell: plain digits, no thousands separators, no -0, no float noise (20.499999999 → 20.5)
export const plainNum = (n, dp) => {
  if (n == null || !Number.isFinite(+n)) return '';
  const x = dp != null ? (+n).toFixed(dp) : String(+(+n).toPrecision(12));
  return /^-0(\.0*)?$/.test(x) ? x.slice(1) : x;
};
// a moment in the campus's own time, sortable: 2026-11-29 14:05
export const campusTime = (tz, iso) => {
  if (!iso) return '';
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(iso))
      .map(x => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};
// a CSV line: [value, text?] pairs; text gets the formula guard, numbers are written as they are (a negative number never gets the ')
const csvLine = cells => cells.map(([v, text]) => csvCell(v, text)).join(',');

export function canteen(d) {
  const { app, P, S, wrap, bad, notFound, HttpErr, limit, tenantBySlug, tenantRow, base, sendMail, SECRET } = d;
  // ---- anti-fake receipt: a colour for the day (same for students and staff) and a check code per order; the band shows the canteen's name ----
  const COLORS = [
    ['Teal', '#0F766E'],
    ['Purple', '#7E22CE'],
    ['Orange', '#EA580C'],
    ['Blue', '#1D4ED8'],
    ['Pink', '#DB2777'],
    ['Green', '#15803D'],
    ['Brown', '#92400E'],
    ['Red', '#B91C1C'],
    ['Indigo', '#4338CA'],
    ['Olive', '#4D7C0F'],
  ];
  const WORDS = [
    'MANGO',
    'LOTUS',
    'TIGER',
    'RIVER',
    'PEARL',
    'CEDAR',
    'MAPLE',
    'COMET',
    'EAGLE',
    'JASMINE',
    'MONSOON',
    'SAFFRON',
    'GINGER',
    'NEEM',
    'BANYAN',
    'COCONUT',
    'PEACOCK',
    'TULSI',
    'CARDAMOM',
    'LYCHEE',
  ];
  const hmac = v => crypto.createHmac('sha256', SECRET).update(v).digest();
  const dayCheck = (tid, day) => {
    const h = hmac(`canteen-day\n${tid}\n${day}`);
    const c = COLORS[h[0] % COLORS.length];
    return { color: c[0], hex: c[1], word: WORDS[h[1] % WORDS.length], day };
  };
  const checkCode = o => String((hmac(`canteen-order\n${o.id}`).readUInt32BE(0) % 9000) + 1000);
  // ---- item photos: kept beside the desk's other uploads, shown on screens (menu, counter, kitchen), never printed ----
  const UP = process.env.UPLOAD_DIR || 'data/uploads',
    IMG = /^canteen-[a-f0-9]{24}\.(jpg|png|gif|webp)$/;
  var imgUrl = k => (k && IMG.test(k) ? `/api/canteen-img/${k}` : null);
  app.get('/api/canteen-img/:key', (req, res, next) => {
    if (!IMG.test(req.params.key)) return next(notFound());
    const f = path.resolve(UP, req.params.key);
    if (!fs.existsSync(f)) return next(notFound());
    res.set('Cache-Control', 'public, max-age=86400').sendFile(f);
  });
  const forbid = () => new HttpErr(403, 'FORBIDDEN', 'Only the canteen managers can do this');
  const otpHash = (tid, email, code) => crypto.createHmac('sha256', SECRET).update(`${tid}\n${email}\n${code}`).digest('hex');

  // ---------- who may do what ----------
  async function access(req) {
    const u = req.user,
      tid = req.tenantId;
    if (!tid) return { tenant: null, setup: u.role === 'super_admin', can: {} };
    const tn = await tenantRow(tid),
      on = canteenLive(tn),
      admin = u.role !== 'provider'; // campus and super admins can do everything
    const row = u.role === 'provider' ? await one('SELECT kind, perms, also FROM canteen_managers WHERE tenant_id=? AND user_id=?', tid, u.id) : null,
      job = row ? row.kind || 'manager' : null;
    const list = admin ? FKEYS : permsOf(row),
      can = Object.fromEntries(FKEYS.map(f => [f, on && list.includes(f)]));
    const any = p => FKEYS.some(f => f.startsWith(p) && can[f]);
    return {
      tenant: tn,
      setup: u.role === 'super_admin',
      can,
      job,
      also: alsoOf(row),
      roles: rolesOf(can),
      admin,
      manage: any('menu_'),
      manager: job === 'manager',
      kitchen: can.kitchen,
      counter: can.pos || can.orders,
      reports: can.reports,
      rename: any('settings_'),
      inventory: any('inv_'),
      req_admin: u.role === 'tenant_admin' && on,
      cook: job === 'kitchen',
      cashier: job === 'counter',
      owner: job === 'owner' && on,
      storekeeper: job === 'inventory' && on,
    };
  }
  // the route needs one of these features
  const needCan = async (req, ...feats) => {
    const a = await access(req);
    if (!a.tenant) throw bad('Pick a campus first');
    if (!feats.some(f => a.can[f]))
      throw new HttpErr(
        403,
        'FORBIDDEN',
        canteenLive(a.tenant)
          ? 'Your canteen job does not include this. Ask the super admin to give you access.'
          : 'The canteen is switched off for this campus',
      );
    return a;
  };
  const needKitchen = req => needCan(req, 'kitchen');
  const INV = FWITH('inv_'),
    MENU_ANY = [...FWITH('menu_'), ...FWITH('settings_')];
  // a menu item change: deal fields need Deals, a sold-out mark alone needs Stock (or Items), anything else needs Items
  const DEAL_KEYS = ['deal_pct', 'deal_kind', 'deal_minutes', 'deal_until'];
  const needItem = async (req, create) => {
    const b = req.body || {},
      keys = Object.keys(b).filter(k => b[k] !== undefined),
      deal = keys.some(k => DEAL_KEYS.includes(k) && (!create || b[k])),
      rest = keys.filter(k => !DEAL_KEYS.includes(k));
    if (deal) await needCan(req, 'menu_deals');
    if (!create && rest.length && rest.every(k => ['sold_out', 'available'].includes(k))) return needCan(req, 'stock', 'menu_items');
    if (!create && rest.length && rest.every(k => ['emoji', 'show_photo'].includes(k))) return needCan(req, 'menu_photos', 'menu_items'); // how the item looks: photo or emoji
    return create || rest.length || !deal ? needCan(req, 'menu_items') : needCan(req, 'menu_deals');
  };

  // combos of a campus: their parts (in order) and whether they can be made: a part missing, off the menu or sold out makes the combo sold out,
  // a part switched to unavailable makes it unavailable
  const combosOf = async (tid, ids) => {
    const out = {};
    if (!ids.length) return out;
    const parts = await all(
      `SELECT p.combo_id, p.item_id, p.qty, i.name, i.active, i.sold_out, i.available, i.price_paise, i.deal_pct, i.deal_kind, i.deal_until FROM canteen_combo_parts p LEFT JOIN canteen_items i ON i.id=p.item_id AND i.tenant_id=?
      WHERE p.combo_id = ANY(?::text[]) ORDER BY p.sort_order, i.name`,
      tid,
      ids,
    );
    for (const id of ids) {
      const ps = parts.filter(p => p.combo_id === id);
      out[id] = {
        parts: ps.filter(p => p.name).map(p => ({ id: p.item_id, name: p.name, qty: p.qty })),
        sold_out: !ps.length || ps.some(p => !p.name || !p.active || p.sold_out),
        unavailable: ps.some(p => p.name && p.available === 0),
        worth: ps.reduce((a, p) => a + (p.name ? priceNow(p) * p.qty : 0), 0),
      };
    }
    return out;
  };
  // a time menu that has just started puts its items back in stock (marked sold out by hand earlier; the store's own marks stay), once per run
  const menuTick = async tn => {
    const t = timedOf(tn);
    if (!t.now.length) return;
    const today = dayOf(tn.timezone),
      keys = t.now.map(m => `${toMin(m.from) > t.min ? addDays(today, -1) : today}:${m.id}`), // after midnight, a menu that began last night
      prevRaw = (await one('SELECT canteen_menu_marks m FROM tenants WHERE id=?', tn.id))?.m || '', // fresh, not the cached campus
      prev = (() => {
        try {
          return JSON.parse(prevRaw || '[]');
        } catch {
          return [];
        }
      })(),
      fresh = t.now.filter((m, i) => !prev.includes(keys[i]));
    if (!fresh.length) return;
    // claim the start: only the request that moves the marks puts the items back, so two at once cannot undo a mark made just after
    const claimed = await one(
      "UPDATE tenants SET canteen_menu_marks=? WHERE id=? AND coalesce(canteen_menu_marks, '')=? RETURNING id",
      JSON.stringify([...prev, ...keys.filter(k => !prev.includes(k))].slice(-30)),
      tn.id,
      prevRaw,
    );
    if (!claimed) return;
    const ids = [...new Set(t.menus.filter(m => fresh.some(f => f.id === m.id)).flatMap(m => m.items))];
    if (ids.length)
      await run(
        "UPDATE canteen_items SET sold_out=0, sold_out_by=NULL WHERE tenant_id=? AND id = ANY(?::text[]) AND sold_out=1 AND coalesce(sold_out_by, '')<>'stock'",
        tn.id,
        ids,
      );
  };
  // why an item cannot be ordered now: its time menus are not running
  const offNow = (it, t) => {
    const ms = t.menus.filter(m => m.items.includes(it.id));
    return `${it.name} is on the ${ms.map(m => `${m.name} menu (${m.from}–${m.to})`).join(' / ')}, not on sale right now. Please remove it.`;
  };
  // students and the counter see only what is on sale now (all_ = the managers' full list, each item with its time menus)
  const menuOf = async (tid, all_ = false, tn = null) => {
    const cats = await all('SELECT id, name, sort_order FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order, name', tid);
    const items = (
      await all(
        `SELECT id, category_id, name, description, emoji, show_photo, price_paise, is_veg, sold_out, sold_out_by, coalesce(available, 1) available, active, sort_order, image_key, is_combo, deal_pct, deal_kind, deal_until FROM canteen_items WHERE tenant_id=? ${all_ ? '' : 'AND active=1'} ORDER BY sort_order, name`,
        tid,
      )
    ).map(({ deal_pct, deal_kind, deal_until, image_key, ...i }) => {
      const deal = dealOf({ deal_pct, deal_kind, deal_until });
      return { ...i, img: imgUrl(image_key), deal, price_now: deal ? priceNow({ ...i, deal_pct, deal_kind, deal_until }) : i.price_paise };
    });
    if (tn) {
      const t = timedOf(tn);
      for (let k = items.length - 1; k >= 0; k--) {
        const i = items[k];
        i.menus = t.of(i.id);
        if (t.off(i.id)) {
          if (all_) i.off_now = true;
          else items.splice(k, 1);
        }
      }
    }
    const cmb = await combosOf(
      tid,
      items.filter(i => i.is_combo).map(i => i.id),
    );
    for (const i of items) {
      i.is_combo = !!i.is_combo;
      if (!i.is_combo) continue;
      const c = cmb[i.id];
      Object.assign(i, {
        parts: c.parts,
        saves_paise: Math.max(0, c.worth - i.price_now),
        sold_out: i.sold_out || (c.sold_out ? 1 : 0),
        ...(c.sold_out && !i.sold_out ? { sold_out_by: 'part' } : {}),
        ...(c.unavailable && i.available ? { available: 0, unavailable_by: 'part' } : {}),
      });
    }
    return {
      categories: cats.map(c => ({ ...c, items: items.filter(i => i.category_id === c.id) })).filter(c => all_ || c.items.length),
      uncategorised: items.filter(i => !i.category_id || !cats.some(c => c.id === i.category_id)),
    };
  };
  const pub = o => ({
    id: o.id,
    token: tokenLabel(o.token_no),
    token_no: o.token_no,
    day: o.day,
    status: o.status,
    status_text: STATUS[o.status],
    reject_reason: o.reject_reason,
    rated: !!o.rated_at,
    items: JSON.parse(o.items),
    total_paise: o.total_paise,
    total: rupees(o.total_paise),
    name: o.name,
    note: o.note,
    created_at: o.created_at,
    accepted_at: o.accepted_at,
    ready_at: o.ready_at,
    collected_at: o.collected_at,
    out_at: o.out_at,
    kot_started_at: o.kot_started_at,
    has_booked: !!o.has_booked,
    channel: o.channel || 'online',
    cash_tendered_paise: o.cash_tendered_paise,
    bill_prints: o.bill_prints || 0,
    kot_prints: o.kot_prints || 0,
    bill_no: o.bill_no,
    service: o.service || (o.fulfil === 'delivery' ? 'delivery' : o.channel === 'counter' ? 'takeaway' : 'pickup'),
    table_no: o.table_no,
    cashier: o.cashier_name || null,
    pay_mode: o.pay_mode || 'cash',
    pay_status: o.pay_status || 'unpaid',
    upi_ref: o.upi_ref,
    paid_at: o.paid_at,
    fulfil: o.fulfil || 'pickup',
    deliver_to: o.deliver_to,
    deliver_addr: (() => {
      try {
        return JSON.parse(o.deliver_addr || 'null');
      } catch {
        return null;
      }
    })(),
    delivery_fee_paise: o.delivery_fee_paise || 0,
    status_text:
      o.status === 'placed'
        ? o.pay_mode === 'upi'
          ? o.pay_status === 'claimed'
            ? 'Payment being checked'
            : 'Waiting for UPI payment'
          : 'Pay at the counter'
        : o.status === 'accepted'
          ? o.kot_started_at
            ? 'Being cooked'
            : 'Sent to the kitchen'
          : o.status === 'collected' && o.fulfil === 'delivery'
            ? 'Delivered'
            : STATUS[o.status],
  });
  const deviceOf = async (tid, token) => {
    if (!token || typeof token !== 'string' || token.length > 100) return null;
    const r = await one('SELECT * FROM canteen_devices WHERE token_hash=? AND tenant_id=?', sha(token), tid);
    if (!r || Date.parse(r.created_at) < Date.now() - DEVICE_DAYS * 864e5) return null;
    return r;
  };
  const mail = async (tn, to, key, subject, lines, link, label = 'Open my order') => {
    if (!to) return; // a walk-in at the counter left no email
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2937;max-width:520px">${lines.map(l => `<p>${l}</p>`).join('')}${link ? `<p><a href="${esc(link)}" style="display:inline-block;background:#1E4B8F;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none">${esc(label)}</a></p>` : ''}<p style="color:#6b7280;font-size:13px">${esc(canteenName(tn))} · ONE Desk</p></div>`;
    const text = lines.map(l => l.replace(/<[^>]+>/g, '')).join('\n\n') + (link ? `\n\n${link}` : '');
    try {
      await sendMail(tn.id, [to], key, subject, html, text);
    } catch (e) {
      console.error('canteen mail', e.message);
    }
  };
  // typical minutes from accepted to ready over the last week (for "about N min")
  // where the canteen delivers: the manager's own list, else every Block the campus's ticket forms already use
  const blocksOf = async tn => {
    const own = payOf(tn).delivery_blocks;
    if (own?.length) return own;
    const set = new Set();
    for (const r of await all('SELECT form_schema FROM services WHERE tenant_id=? AND is_active=1', tn.id)) {
      try {
        (JSON.parse(r.form_schema || '{}').lists?.block || []).forEach(b => b && set.add(String(b).trim()));
      } catch {
        /* skip */
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  };
  // a delivery address: Block (from the campus list, or typed when the campus has none / "Other"), floor, room, landmark → { addr, deliverTo }
  const addrOf = async (tn, a) => {
    const blocks = await blocksOf(tn);
    const addr = { block: str(a.block, 60), floor: str(a.floor, 30), room: str(a.room, 40), landmark: str(a.landmark, 80) };
    if (!addr.block) throw bad('Please pick the block / building');
    if (blocks.length && !blocks.includes(addr.block) && !a.other) throw bad('We do not deliver to that block. Please pick one from the list.');
    if (!addr.room) throw bad('Please enter the room or class number');
    return { addr, deliverTo: [addr.block, addr.floor, 'Room ' + addr.room, addr.landmark && `near ${addr.landmark}`].filter(Boolean).join(', ') };
  };
  // unpaid orders past the payment window are cancelled (an order with a UPI reference waits for staff to check it)
  const expire = async tn => {
    const p = payOf(tn),
      cut = new Date(Date.now() - p.pay_window_min * 6e4).toISOString();
    await run(
      `UPDATE canteen_orders SET status='cancelled', closed_at=?, reject_reason='Not paid in time' WHERE tenant_id=? AND status='placed' AND coalesce(pay_status,'unpaid')='unpaid' AND created_at < ?`,
      now(),
      tn.id,
      cut,
    );
  };
  // the next bill number for the canteen (a race on the unique index just takes the next one)
  const giveBill = async (tid, id) => {
    const has = (await one('SELECT bill_no FROM canteen_orders WHERE id=?', id))?.bill_no;
    if (has != null) return has;
    for (let i = 0; i < 6; i++) {
      try {
        const n = await nextNo(tid, 'bill', 'SELECT coalesce(max(bill_no),0) FROM canteen_orders WHERE tenant_id=?', tid);
        const r = await one('UPDATE canteen_orders SET bill_no=? WHERE id=? AND bill_no IS NULL RETURNING bill_no', n, id);
        return r?.bill_no ?? (await one('SELECT bill_no FROM canteen_orders WHERE id=?', id)).bill_no;
      } catch (e) {
        if (e.code !== '23505') throw e;
      }
    }
    throw new HttpErr(503, 'BUSY', 'Busy, please try again');
  };
  const withCashier = async rows => {
    const ids = [...new Set(rows.map(o => o.paid_by).filter(Boolean))],
      n = ids.length ? Object.fromEntries((await all('SELECT id, name FROM users WHERE id = ANY(?::text[])', ids)).map(u => [u.id, u.name])) : {};
    return rows.map(o => ({ ...o, cashier_name: n[o.paid_by] || null }));
  };
  const prepMin = async tid => {
    const r = await one(
      `SELECT avg(EXTRACT(EPOCH FROM (ready_at::timestamptz - accepted_at::timestamptz)) / 60) m FROM canteen_orders WHERE tenant_id=? AND ready_at IS NOT NULL AND accepted_at IS NOT NULL AND created_at > ?`,
      tid,
      new Date(Date.now() - 7 * 864e5).toISOString(),
    );
    return r?.m == null ? null : Math.max(1, Math.round(r.m));
  };
  const shortLink = tn => `${base()}/${tn.slug}/cafeteria`;
  const orderLink = (tn, o, rate) => `${base()}/#/d/${tn.slug}/canteen/o/${o.id}?k=${o.view_key}${rate ? '&rate=1' : ''}`;
  const RATE_DAYS = 7; // feedback is taken for a week after the food was collected
  const canRate = o => o.status === 'collected' && !!o.collected_at && Date.parse(o.collected_at) > Date.now() - RATE_DAYS * 864e5;

  // ================= short link + QR =================
  // https://<site>/<campus>/cafeteria opens the canteen menu (the link printed under the QR code at the counter)
  {
    app.get(['/:slug/cafeteria', '/desk/:slug/cafeteria'], async (req, res) => {
      const slug = String(req.params.slug).toLowerCase(),
        tn = await one('SELECT slug FROM tenants WHERE slug=? AND is_active=1', slug).catch(() => null);
      res.redirect(302, tn ? `${req.path.startsWith('/desk/') ? '/desk' : ''}/#/d/${tn.slug}/canteen` : '/');
    });
    app.get('/api/canteen-qr/:slug.svg', async (req, res, next) => {
      try {
        const tn = await one('SELECT slug FROM tenants WHERE slug=? AND is_active=1', String(req.params.slug).toLowerCase());
        if (!tn) throw notFound();
        const svg = await qrSvg(shortLink(tn));
        res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' }).send(svg);
      } catch (e) {
        next(e);
      }
    });
  }
  // ================= student (public, no login to browse) =================
  P.get(
    '/:slug/canteen',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug);
      if (!canteenLive(tn)) return { on: false, campus: tn.name, name: canteenName(tn) };
      await expire(tn);
      await menuTick(tn);
      const st = stateOf(tn),
        since = addDays(dayOf(tn.timezone), -6),
        pop = {},
        pay = payOf(tn);
      for (const o of await all(`SELECT items FROM canteen_orders WHERE tenant_id=? AND day>=? AND status='collected'`, tn.id, since))
        for (const it of JSON.parse(o.items)) pop[it.id] = (pop[it.id] || 0) + it.qty;
      // fast moving: the items ordered most today (at least 5 each), up to 5
      const fastQ = {};
      for (const o of await all(
        `SELECT items FROM canteen_orders WHERE tenant_id=? AND day=? AND status NOT IN ('cancelled','rejected')`,
        tn.id,
        dayOf(tn.timezone),
      ))
        for (const it of JSON.parse(o.items)) fastQ[it.id] = (fastQ[it.id] || 0) + it.qty;
      const fast = Object.entries(fastQ)
        .filter(x => x[1] >= 5)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(x => x[0]);
      const busy = (
        await one(`SELECT count(*) n FROM canteen_orders WHERE tenant_id=? AND day=? AND status IN ('placed','accepted')`, tn.id, dayOf(tn.timezone))
      ).n;
      return {
        on: true,
        open: st.accepting,
        state: st,
        busy,
        pay: {
          // cash is only for buying at the counter: an order placed online (pickup or delivery) is paid by UPI
          cash: false,
          upi: !!pay.upi_id,
          delivery: pay.delivery && !!pay.upi_id,
          delivery_cash: false,
          blocks: pay.delivery ? await blocksOf(tn) : [],
          floors: FLOORS,
          delivery_fee_paise: Math.round(pay.delivery_fee * 100),
          delivery_note: pay.delivery_note,
          pay_window_min: pay.pay_window_min,
        },
        wait_min: await prepMin(tn.id),
        popular: Object.entries(pop)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .filter(x => x[1] >= 2)
          .map(x => x[0]),
        fast,
        campus: tn.name,
        name: canteenName(tn),
        day: dayOf(tn.timezone),
        time_menus: (({ now, next }) => ({ now, next }))(timedOf(tn)),
        ...(await menuOf(tn.id, false, tn)),
      };
    }),
  );
  // step 1 of the first order on a device: email a six-digit code
  P.post(
    '/:slug/canteen/otp',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug);
      if (!canteenLive(tn)) throw notFound();
      const email = str(req.body.email, 120).toLowerCase();
      if (!EMAIL.test(email)) throw bad('Please enter a valid email address');
      limit('cotp-ip:' + req.ip, 1500);
      limit('cotp:' + tn.id + email, 5); // a hostel or campus Wi-Fi shares one address: per address generous, per email strict
      const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
      await run('UPDATE canteen_otps SET used_at=? WHERE tenant_id=? AND email=? AND used_at IS NULL', now(), tn.id, email);
      await run(
        'INSERT INTO canteen_otps (id, tenant_id, email, code_hash, expires_at, created_at) VALUES (?,?,?,?,?,?)',
        uid(),
        tn.id,
        email,
        otpHash(tn.id, email, code),
        new Date(Date.now() + OTP_MIN * 6e4).toISOString(),
        now(),
      );
      await mail(tn, email, 'canteen_otp', `Your canteen code: ${code}`, [
        `Your code to order from ${esc(canteenName(tn))} is <b style="font-size:22px;letter-spacing:4px">${code}</b>`,
        `It works for ${OTP_MIN} minutes. If you did not ask for it, ignore this email.`,
      ]);
      return { sent: true, minutes: OTP_MIN };
    }),
  );
  // step 2: check the code; this device is remembered (a device key kept in the browser), so later orders need no code
  P.post(
    '/:slug/canteen/verify',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug);
      if (!canteenLive(tn)) throw notFound();
      const email = str(req.body.email, 120).toLowerCase(),
        code = str(req.body.code, 10);
      limit('cver-ip:' + req.ip, 3000);
      const o = await one('SELECT * FROM canteen_otps WHERE tenant_id=? AND email=? AND used_at IS NULL ORDER BY created_at DESC LIMIT 1', tn.id, email);
      if (!o || o.expires_at < now()) throw bad('That code has expired. Please ask for a new one.');
      // every try is counted before the code is looked at, in one step: many tries sent at once cannot all be checked
      // against the same count (5 tries is 5 tries, however fast they come)
      const counted = await one('UPDATE canteen_otps SET attempts=attempts+1 WHERE id=? AND attempts<5 RETURNING attempts', o.id);
      if (!counted) throw bad('Too many wrong tries. Please ask for a new code.');
      const want = otpHash(tn.id, email, code);
      if (!/^\d{6}$/.test(code) || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(o.code_hash)))
        throw bad('That code is not right. Please check the email and try again.');
      // …and a code verifies one device: of two right tries at once, one wins
      if (!(await one('UPDATE canteen_otps SET used_at=? WHERE id=? AND used_at IS NULL RETURNING id', now(), o.id)))
        throw bad('That code has expired. Please ask for a new one.');
      const device = crypto.randomBytes(24).toString('base64url');
      await run(
        'INSERT INTO canteen_devices (token_hash, tenant_id, email, created_at, last_used_at) VALUES (?,?,?,?,?)',
        sha(device),
        tn.id,
        email,
        now(),
        now(),
      );
      return { device, email };
    }),
  );
  P.post(
    '/:slug/canteen/device',
    wrap(async req => {
      // is this device still verified?
      const tn = await tenantBySlug(req.params.slug),
        dv = await deviceOf(tn.id, req.body.device);
      return dv ? { ok: true, email: dv.email } : { ok: false };
    }),
  );
  P.post(
    '/:slug/canteen/orders',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug),
        b = req.body;
      if (!canteenLive(tn)) throw notFound();
      const st = stateOf(tn);
      if (!st.accepting)
        throw bad(
          st.why === 'later'
            ? `The canteen opens at ${st.opens_at}.`
            : st.why === 'last_orders_done'
              ? `Last orders are over for today (closes at ${st.closes_at}).`
              : 'The canteen is not taking orders right now.',
        );
      const dv = await deviceOf(tn.id, b.device);
      if (!dv) throw new HttpErr(401, 'VERIFY', 'Please verify your email first');
      limit('cord:' + dv.token_hash, 40); // orders per phone per hour
      const name = str(b.name, 80);
      if (!name) throw bad('Please enter your name');
      const lines = Array.isArray(b.items) ? b.items.slice(0, MAX_LINES + 1) : [];
      if (!lines.length) throw bad('Your cart is empty');
      if (lines.length > MAX_LINES) throw bad('Too many different items in one order');
      const pay = payOf(tn),
        mode = 'upi', // online orders are paid by UPI; cash only for buying at the counter
        fulfil = b.fulfil === 'delivery' ? 'delivery' : 'pickup';
      if (b.pay_mode === 'cash') throw bad('Online orders are paid by UPI. To pay cash, buy at the canteen counter.');
      if (!pay.upi_id) throw bad("Online orders are paid by UPI, and this canteen hasn't set up UPI yet. Please buy at the canteen counter.");
      if (fulfil === 'delivery' && !pay.delivery) throw bad('Delivery is not available. Please choose pickup.');
      // delivery address: Block (from the campus list, or typed when the campus has none / "Other"), floor, room, landmark
      let deliverTo = null,
        addr = null;
      if (fulfil === 'delivery') {
        const a = b.addr && typeof b.addr === 'object' ? b.addr : null;
        if (a) ({ addr, deliverTo } = await addrOf(tn, a));
        else {
          deliverTo = str(b.deliver_to, 120);
          if (deliverTo.length < 3) throw bad('Please say where to deliver (block, floor, room)');
        }
      }
      if (fulfil === 'delivery' && !str(b.phone, 20)) throw bad('Please give a phone number so the delivery person can reach you');
      await expire(tn);
      await menuTick(tn);
      const open = await one(`SELECT count(*) n FROM canteen_orders WHERE device_hash=? AND status IN ${LIVE}`, dv.token_hash);
      if (open.n >= MAX_OPEN_PER_DEVICE) throw bad(`You already have ${open.n} orders in progress. Please collect them first.`);
      const ids = [...new Set(lines.map(l => String(l.id)))];
      const rows = await all(`SELECT * FROM canteen_items WHERE tenant_id=? AND id = ANY(?::text[])`, tn.id, ids);
      const out = [],
        cats = await all('SELECT id, name FROM canteen_categories WHERE tenant_id=?', tn.id),
        cmb = await combosOf(
          tn.id,
          rows.filter(r => r.is_combo).map(r => r.id),
        );
      for (const r of rows) if (r.is_combo && cmb[r.id].sold_out) r.sold_out = 1; // a combo is sold out when a part is
      for (const r of rows) if (r.is_combo && cmb[r.id].unavailable) r.available = 0; // and unavailable when a part is
      const tt = timedOf(tn);
      for (const l of lines) {
        const it = rows.find(r => r.id === String(l.id)),
          qty = Math.floor(Number(l.qty));
        if (!it || !it.active) throw bad('Something in your cart is no longer on the menu. Please refresh.');
        if (tt.off(it.id)) throw bad(offNow(it, tt));
        if (it.available === 0) throw bad(`${it.name} is unavailable right now. Please remove it from your cart.`);
        // out of stock: still bookable; the manager confirms it can be made before the order goes to the kitchen
        if (!(qty >= 1 && qty <= MAX_QTY)) throw bad(`Quantity for ${it.name} must be 1 to ${MAX_QTY}`);
        const prev = out.find(x => x.id === it.id);
        if (prev) {
          prev.qty = Math.min(MAX_QTY, prev.qty + qty);
          continue;
        }
        const d = dealOf(it),
          cat = cats.find(c => c.id === it.category_id)?.name || null;
        out.push({
          id: it.id,
          name: it.name,
          price_paise: priceNow(it),
          qty,
          ...(it.image_key ? { img: imgUrl(it.image_key) } : {}),
          ...(d ? { mrp_paise: it.price_paise, deal: d.kind, pct: d.pct } : {}),
          ...(cat ? { category: cat } : {}),
          ...(it.sold_out ? { booked: true } : {}),
          ...(it.is_combo ? { parts: cmb[it.id].parts } : {}),
        });
      }
      const fee = fulfil === 'delivery' ? Math.round(pay.delivery_fee * 100) : 0,
        total = out.reduce((s, x) => s + x.price_paise * x.qty, 0) + fee,
        day = dayOf(tn.timezone);
      // the student saw a total; if a deal ended or a price changed meanwhile, say so instead of charging a different amount
      if (b.expect_paise != null && Number(b.expect_paise) !== total)
        throw new HttpErr(
          409,
          'PRICE_CHANGED',
          `Prices changed while you were ordering. The total is now ${rupees(total)}. Please check your cart and order again.`,
        );
      await run('UPDATE canteen_devices SET last_used_at=? WHERE token_hash=?', now(), dv.token_hash);
      for (let i = 0; i < 5; i++) {
        // the next token of the day; a race on the unique index just takes the next one
        const n = await nextToken(tn.id, day);
        const o = {
          id: uid(),
          tenant_id: tn.id,
          day,
          token_no: n,
          view_key: crypto.randomBytes(12).toString('base64url'),
          device_hash: dv.token_hash,
          email: dv.email,
          name,
          phone: str(b.phone, 20) || null,
          note: str(b.note, 200) || null,
          items: JSON.stringify(out),
          total_paise: total,
          status: 'placed',
          created_at: now(),
          pay_mode: mode,
          pay_status: 'unpaid',
          fulfil,
          has_booked: out.some(x => x.booked) ? 1 : 0,
          deliver_to: deliverTo,
          deliver_addr: addr ? JSON.stringify(addr) : null,
          delivery_fee_paise: fee,
        };
        try {
          await run(
            `INSERT INTO canteen_orders (${Object.keys(o).join(',')}) VALUES (${Object.keys(o)
              .map(() => '?')
              .join(',')})`,
            ...Object.values(o),
          );
          return { ...pub(o), key: o.view_key };
        } catch (e) {
          if (e.code !== '23505') throw e;
        }
      }
      throw new HttpErr(503, 'BUSY', 'The canteen is busy, please try again');
    }),
  );
  const orderByKey = async req => {
    const tn = await tenantBySlug(req.params.slug);
    if (!canteenLive(tn)) throw notFound();
    const o = await one('SELECT * FROM canteen_orders WHERE id=? AND tenant_id=?', req.params.id, tn.id);
    const k = String(req.query.k || req.body?.k || '');
    if (!o || Buffer.byteLength(k) !== Buffer.byteLength(o.view_key) || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(o.view_key))) throw notFound();
    return { tn, o };
  };
  P.get(
    '/:slug/canteen/orders/:id',
    wrap(async req => {
      let { tn, o } = await orderByKey(req);
      if (o.status === 'placed') {
        await expire(tn);
        o = await one('SELECT * FROM canteen_orders WHERE id=?', o.id);
      }
      const pay = payOf(tn),
        upi = o.status === 'placed' && o.pay_mode === 'upi' && pay.upi_id ? { link: upiLink(pay, o), id: pay.upi_id, name: pay.upi_name } : null;
      const pay_by = o.status === 'placed' && o.pay_status === 'unpaid' ? new Date(Date.parse(o.created_at) + pay.pay_window_min * 6e4).toISOString() : null;
      const ahead = ['placed', 'accepted'].includes(o.status)
        ? (await one(`SELECT count(*) n FROM canteen_orders WHERE tenant_id=? AND day=? AND token_no<? AND status='accepted'`, tn.id, o.day, o.token_no)).n
        : 0;
      const ratings = o.status === 'collected' ? await all('SELECT item_id, stars, comment FROM canteen_ratings WHERE order_id=?', o.id) : [];
      return {
        ...pub(o),
        canteen: canteenName(tn),
        can_rate: canRate(o),
        rated: !!o.rated_at,
        ratings,
        feedback_note: o.feedback_note || '',
        ahead,
        wait_min: await prepMin(tn.id),
        upi,
        pay_by,
        server_time: now(),
        check: o.pay_status === 'paid' ? { ...dayCheck(tn.id, dayOf(tn.timezone)), code: checkCode(o) } : null,
      };
    }),
  );
  // the student paid by UPI: they send the reference number (UTR) from their UPI app; staff check it and send the order to the kitchen
  P.post(
    '/:slug/canteen/orders/:id/upi-ref',
    wrap(async req => {
      const { tn } = await orderByKey(req);
      await expire(tn);
      const o = await one('SELECT * FROM canteen_orders WHERE id=?', req.params.id); // past the pay time: already cancelled
      limit('cupi:' + o.id, 10);
      const ref = str(req.body.ref, 40).replace(/\s/g, '');
      if (!UTR.test(ref)) throw bad('Enter the UPI reference number (UTR) from your UPI app: 6 to 30 letters or digits');
      if (o.status !== 'placed' || o.pay_mode !== 'upi') throw bad('This order is not waiting for a UPI payment');
      if (await utrTaken(ref, o.id)) throw bad('That reference number is already used on another order. Check the UTR in your UPI app.');
      const ru = await run(
        `UPDATE canteen_orders SET upi_ref=?, pay_status='claimed' WHERE id=? AND status='placed' AND coalesce(pay_status,'unpaid')<>'paid'`,
        ref,
        o.id,
      );
      if (!ru.changes) throw bad('This order is no longer waiting for payment. Please refresh.');
      return { ok: true, pay_status: 'claimed' };
    }),
  );
  // feedback on a collected / delivered order: stars (1-5) for each item taken, an optional comment each, a note. Sent again it replaces the earlier one.
  P.post(
    '/:slug/canteen/orders/:id/feedback',
    wrap(async req => {
      const { tn, o } = await orderByKey(req);
      limit('crate:' + o.id, 20);
      if (o.status !== 'collected') throw bad('You can rate your food once you have it');
      if (!canRate(o)) throw bad(`Feedback is open for ${RATE_DAYS} days after the order`);
      const taken = JSON.parse(o.items),
        got = Array.isArray(req.body.items) ? req.body.items : [],
        rows = [];
      for (const it of taken) {
        const g = got.find(x => x && String(x.id) === it.id);
        if (!g || g.stars == null || g.stars === '') continue;
        const st = Math.round(Number(g.stars));
        if (!(st >= 1 && st <= 5)) throw bad('Stars are 1 to 5');
        if (!rows.some(r => r.id === it.id)) rows.push({ id: it.id, name: it.name, stars: st, comment: str(g.comment, 300) || null });
      }
      if (!rows.length) throw bad('Tap the stars for at least one item');
      await tx(async () => {
        await run('DELETE FROM canteen_ratings WHERE order_id=?', o.id);
        for (const r of rows)
          await run(
            'INSERT INTO canteen_ratings (tenant_id, order_id, item_id, item_name, stars, comment, day, created_at) VALUES (?,?,?,?,?,?,?,?)',
            tn.id,
            o.id,
            r.id,
            r.name,
            r.stars,
            r.comment,
            o.day,
            now(),
          );
        await run('UPDATE canteen_orders SET rated_at=?, feedback_note=? WHERE id=?', now(), str(req.body.note, 500) || null, o.id);
      });
      return { ok: true, rated: rows.length };
    }),
  );
  // while the student types the UTR: is it already used on another order (any campus)? Only for their own order (its key)
  P.get(
    '/:slug/canteen/orders/:id/utr-check',
    wrap(async req => {
      const { o } = await orderByKey(req);
      limit('cutr:' + o.id, 120);
      const ref = str(req.query.ref, 40).replace(/\s/g, '');
      return { taken: UTR.test(ref) ? await utrTaken(ref, o.id) : false };
    }),
  );
  // the same UPI payment as a QR code (for paying from another phone or a laptop screen)
  P.get('/:slug/canteen/orders/:id/upi.svg', async (req, res, next) => {
    try {
      const { tn, o } = await orderByKey(req),
        pay = payOf(tn);
      if (!pay.upi_id || o.pay_mode !== 'upi') throw notFound();
      res.set('Content-Type', 'image/svg+xml').send(await qrSvg(upiLink(pay, o)));
    } catch (e) {
      next(e);
    }
  });
  P.post(
    '/:slug/canteen/orders/:id/cancel',
    wrap(async req => {
      const { o } = await orderByKey(req);
      if (o.pay_status === 'claimed') throw bad('You sent a UPI payment for this order. Please ask at the counter.');
      const r = await run(
        `UPDATE canteen_orders SET status='cancelled', closed_at=? WHERE id=? AND status='placed' AND coalesce(pay_status,'unpaid')='unpaid'`,
        now(),
        o.id,
      );
      if (!r.changes) throw bad('The canteen has already taken this order, so it can no longer be cancelled.');
      return pub({ ...o, status: 'cancelled' });
    }),
  );
  // this device's recent orders (the last 3 days), for "My orders"
  P.post(
    '/:slug/canteen/mine',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug),
        dv = await deviceOf(tn.id, req.body.device);
      if (!dv) return [];
      await expire(tn);
      const rows = await all(
        'SELECT * FROM canteen_orders WHERE device_hash=? AND tenant_id=? AND day>=? ORDER BY created_at DESC LIMIT 20',
        dv.token_hash,
        tn.id,
        addDays(dayOf(tn.timezone), -2),
      );
      return rows.map(o => ({ ...pub(o), key: o.view_key }));
    }),
  );

  // ================= canteen desk (signed in) =================
  S.get(
    '/canteen/access',
    wrap(async req => {
      const a = await access(req);
      // canteen-only staff (a canteen job, no ticket team) open straight on the canteen; anyone in a desk team still sees their team's tickets
      const desk = req.user.role !== 'provider' || !a.job || !!(await one('SELECT 1 FROM service_members WHERE user_id=? LIMIT 1', req.user.id));
      return {
        desk,
        can: a.can || {},
        job: a.job || null,
        also: a.also || [],
        roles: a.roles || [],
        setup: a.setup,
        manage: !!a.manage,
        manager: !!a.manager,
        kitchen: !!a.kitchen,
        cook: !!a.cook,
        counter: !!a.counter,
        cashier: !!a.cashier,
        owner: !!a.owner,
        storekeeper: !!a.storekeeper,
        reports: !!a.reports,
        inventory: !!a.inventory,
        rename: !!a.rename,
        on: canteenLive(a.tenant),
        open: a.tenant ? isOpen(a.tenant) : false,
        name: a.tenant ? canteenName(a.tenant) : null,
      };
    }),
  );
  // super admin: switch on for the campus, pick 1–2 desk providers as managers
  S.get(
    '/canteen/setup',
    wrap(async req => {
      if (req.user.role !== 'super_admin') throw forbid();
      if (!req.tenantId) throw bad('Pick a campus first');
      const tn = await tenantRow(req.tenantId);
      return {
        on: !!tn.canteen_on,
        slug: tn.slug,
        name: tn.canteen_name || '',
        default_name: `${tn.name} Canteen`,
        managers: (await all(`SELECT user_id FROM canteen_managers WHERE tenant_id=? AND coalesce(kind,'manager')='manager'`, req.tenantId)).map(
          r => r.user_id,
        ),
        kitchen: (await all(`SELECT user_id FROM canteen_managers WHERE tenant_id=? AND kind='kitchen'`, req.tenantId)).map(r => r.user_id),
        owner: (await all(`SELECT user_id FROM canteen_managers WHERE tenant_id=? AND kind='owner'`, req.tenantId)).map(r => r.user_id),
        counter: (await all(`SELECT user_id FROM canteen_managers WHERE tenant_id=? AND kind='counter'`, req.tenantId)).map(r => r.user_id),
        max_kitchen: MAX_KITCHEN,
        inventory: (await all(`SELECT user_id FROM canteen_managers WHERE tenant_id=? AND kind='inventory'`, req.tenantId)).map(r => r.user_id),
        perms: Object.fromEntries(
          (await all('SELECT user_id, kind, perms, also FROM canteen_managers WHERE tenant_id=?', req.tenantId)).map(r => [r.user_id, permsOf(r)]),
        ),
        also: Object.fromEntries(
          (await all('SELECT user_id, kind, also FROM canteen_managers WHERE tenant_id=? AND also IS NOT NULL', req.tenantId))
            .map(r => [r.user_id, alsoOf(r)])
            .filter(([, l]) => l.length),
        ),
        custom: (await all('SELECT user_id FROM canteen_managers WHERE tenant_id=? AND perms IS NOT NULL', req.tenantId)).map(r => r.user_id),
        features: FEATURES,
        jobs: JOBS,
        providers: await all(
          `SELECT id, name, email FROM users WHERE ${SAME_ORG('tenant_id')} AND role='provider' AND is_active=1 ORDER BY name`,
          req.tenantId,
        ),
        max: MAX_MANAGERS,
      };
    }),
  );
  S.put(
    '/canteen/setup',
    wrap(async req => {
      if (req.user.role !== 'super_admin') throw forbid();
      if (!req.tenantId) throw bad('Pick a campus first');
      const on = !!req.body.on,
        ids = [...new Set((req.body.managers || []).map(String))];
      if (ids.length > MAX_MANAGERS) throw bad(`Pick at most ${MAX_MANAGERS} canteen managers`);
      if (on && !ids.length) throw bad('Pick at least one desk provider as canteen manager');
      const ok = await all(
        `SELECT id FROM users WHERE ${SAME_ORG('tenant_id')} AND role='provider' AND is_active=1 AND id = ANY(?::text[])`,
        req.tenantId,
        ids,
      );
      if (ok.length !== ids.length) throw bad('Canteen managers must be active service providers on this campus');
      // kitchen and counter staff: sent together with the managers (leaving one out keeps that list as it is)
      const list = k => (req.body[k] === undefined ? null : [...new Set((req.body[k] || []).map(String))]);
      const kit = list('kitchen'),
        ctr = list('counter'),
        own = list('owner'),
        inv = list('inventory');
      for (const [l, what] of [
        [kit, 'kitchen staff'],
        [ctr, 'counter staff'],
        [own, 'owners'],
        [inv, 'inventory staff'],
      ])
        if (l) {
          if (l.length > MAX_KITCHEN) throw bad(`Pick at most ${MAX_KITCHEN} ${what}`);
          const ok2 = await all(
            `SELECT id FROM users WHERE ${SAME_ORG('tenant_id')} AND role='provider' AND is_active=1 AND id = ANY(?::text[])`,
            req.tenantId,
            l,
          );
          if (ok2.length !== l.length) throw bad(`${what[0].toUpperCase() + what.slice(1)} must be active service providers on this campus`);
        }
      const all3 = [...ids, ...(kit || []), ...(ctr || []), ...(own || []), ...(inv || [])];
      if (new Set(all3).size !== all3.length) throw bad('A person can have one canteen job: manager, kitchen staff or counter staff, not both');
      if (!on) {
        const live = (await one(`SELECT count(*) n FROM canteen_orders WHERE tenant_id=? AND status IN ${LIVE}`, req.tenantId)).n; // checked before anything is saved
        if (live)
          throw bad(
            `${live} order${live === 1 ? ' is' : 's are'} still in progress (waiting for payment, in the kitchen or on the way). Finish or reject ${live === 1 ? 'it' : 'them'} first, then switch the canteen off.`,
          );
      }
      const kinds = ['manager', ...(kit ? ['kitchen'] : []), ...(ctr ? ['counter'] : []), ...(own ? ['owner'] : []), ...(inv ? ['inventory'] : [])];
      // a person's own permissions: sent as { userId: [features] }, null = back to the job's defaults; not sent = kept (when the job stays the same)
      const before = Object.fromEntries(
        (await all('SELECT user_id, kind, perms, also FROM canteen_managers WHERE tenant_id=?', req.tenantId)).map(r => [r.user_id, r]),
      );
      const sent = req.body.perms && typeof req.body.perms === 'object' ? req.body.perms : {};
      // other jobs a person also works: sent as { userId: [jobs] }; not sent = kept (when the main job stays the same)
      const alsoSent = req.body.also && typeof req.body.also === 'object' && !Array.isArray(req.body.also) ? req.body.also : {};
      for (const l of Object.values(alsoSent)) {
        if (l !== null && !Array.isArray(l)) throw bad('Send the other jobs as a list');
        const bad1 = (l || []).find(j => !JOBK.includes(j));
        if (bad1 !== undefined) throw bad(`Unknown canteen job: ${String(bad1).slice(0, 30)}. Pick from ${JOBK.join(', ')}`);
      }
      const alsoFor = (id, kind) =>
        Object.hasOwn(alsoSent, id)
          ? [...new Set((alsoSent[id] || []).filter(j => j !== kind))]
          : before[id] && (before[id].kind || 'manager') === kind
            ? alsoOf(before[id])
            : [];
      const permsFor = (id, kind, also = []) => {
        if (Object.hasOwn(sent, id)) {
          const l = Array.isArray(sent[id]) ? [...new Set(sent[id].filter(f => FKEYS.includes(f)))] : null;
          if (!l) return null;
          if (!l.length) throw bad('Give each person at least one feature, or remove their canteen job');
          // every feature must have a screen to use it on
          const has = (...f) => f.some(x => l.includes(x)),
            menuTab = l.some(f => MENU_ANY.includes(f));
          if (!has('pos', 'orders', 'kitchen', 'reports', ...INV) && !menuTab)
            throw bad('Give at least one screen too: Counter, Orders, Kitchen, Inventory, Menu or Reports');
          if (has('pay', 'reject') && !has('orders')) throw bad('Confirming payments and rejecting are on the Orders screen: give Orders too');
          if (has('ready') && !has('orders', 'kitchen')) throw bad('Mark ready is on the Orders and Kitchen screens: give one of them too');
          if (has('handover') && !has('orders', 'pos')) throw bad('Handing over is on the Orders screen: give Orders (or Counter) too');
          if (has('print_bill') && !has('pos', 'orders')) throw bad('Bills are printed from the Counter and Orders screens: give one of them too');
          if (has('openclose') && !has('orders', 'pos')) throw bad('Open / close is on the Orders and Counter screens: give one of them too');
          if (has('stock') && !has('pos', 'kitchen', 'menu_items'))
            throw bad('Sold out is marked on the Counter, Kitchen or Menu screens: give Counter, Kitchen or Menu items too');
          if (has('reports_csv') && !has('reports')) throw bad('The orders CSV is on the Reports screen: give Reports too');
          return sameSet(l, defaultsOf([kind, ...also])) ? null : JSON.stringify({ v: 2, f: l });
        }
        // a new main job or other jobs: back to the defaults of the jobs they now have
        return before[id] && (before[id].kind || 'manager') === kind && sameSet(alsoOf(before[id]), also) ? before[id].perms : null;
      };
      const rowsIn = [
        [ids, 'manager'],
        [kit || [], 'kitchen'],
        [ctr || [], 'counter'],
        [own || [], 'owner'],
        [inv || [], 'inventory'],
      ].flatMap(([l, k]) =>
        l.map(id => {
          const al = alsoFor(id, k);
          return [id, k, permsFor(id, k, al), al];
        }),
      ); // checked before anything is changed
      // people whose job list was not sent keep their job; their other jobs (and features) can still change
      const kept = Object.values(before)
        .filter(r => !kinds.includes(r.kind || 'manager') && !all3.includes(r.user_id))
        .map(r => {
          const k = r.kind || 'manager',
            touch = Object.hasOwn(alsoSent, r.user_id) || Object.hasOwn(sent, r.user_id),
            al = alsoFor(r.user_id, k);
          return [r.user_id, k, touch ? permsFor(r.user_id, k, al) : r.perms, al, touch];
        });
      const hasJob = new Set([...rowsIn, ...kept].map(r => r[0]));
      for (const [id, l] of Object.entries(alsoSent))
        if ((l || []).length && !hasJob.has(id)) throw bad('Give a person a main canteen job before other jobs they also work');
      // anyone who works as a manager, or has every feature, counts as a manager
      const fullSets = [...rowsIn, ...kept].filter(
        ([, k, pp, al]) => k === 'manager' || al.includes('manager') || FKEYS.every(f => (permList(pp) || defaultsOf([k, ...al])).includes(f)),
      ).length;
      if (fullSets > MAX_MANAGERS) throw bad(`At most ${MAX_MANAGERS} people can have every canteen feature (managers)`);
      await tx(async () => {
        // all or nothing
        await run('UPDATE tenants SET canteen_on=?, canteen_name=? WHERE id=?', on ? 1 : 0, str(req.body.name, 60) || null, req.tenantId);
        if (!on) await run('UPDATE tenants SET canteen_open_day=NULL WHERE id=?', req.tenantId); // switched off: closed too
        await run(`DELETE FROM canteen_managers WHERE tenant_id=? AND coalesce(kind,'manager') = ANY(?::text[])`, req.tenantId, kinds);
        await run('DELETE FROM canteen_managers WHERE tenant_id=? AND user_id = ANY(?::text[])', req.tenantId, all3); // one job each: a new job replaces the old
        const alsoTxt = l => (l.length ? JSON.stringify(l) : null);
        for (const [id, k, pp, al] of rowsIn)
          await run(
            'INSERT INTO canteen_managers (tenant_id, user_id, created_at, kind, perms, also) VALUES (?,?,?,?,?,?)',
            req.tenantId,
            id,
            now(),
            k,
            pp,
            alsoTxt(al),
          );
        for (const [id, , pp, al, touch] of kept)
          if (touch) await run('UPDATE canteen_managers SET perms=?, also=? WHERE tenant_id=? AND user_id=?', pp, alsoTxt(al), req.tenantId, id);
      });
      return {
        on,
        managers: ids,
        kitchen: kit,
        counter: ctr,
        owner: own,
        inventory: inv,
        also: Object.fromEntries([...rowsIn, ...kept].filter(r => r[3].length).map(r => [r[0], r[3]])),
      };
    }),
  );

  // rename: the super admin, the canteen managers and the campus admin (not other providers)
  S.put(
    '/canteen/name',
    wrap(async req => {
      const a = await needCan(req, 'settings_name');
      const name = str(req.body.name, 60);
      if (name && name.length < 2) throw bad('The name is too short');
      await run('UPDATE tenants SET canteen_name=? WHERE id=?', name || null, req.tenantId);
      return { name: canteenName({ ...a.tenant, canteen_name: name || null }) };
    }),
  );
  S.put(
    '/canteen/hours',
    wrap(async req => {
      await needCan(req, 'settings_hours');
      const b = req.body;
      if (b.clear) {
        await run('UPDATE tenants SET canteen_hours=NULL WHERE id=?', req.tenantId);
        return { hours: null };
      }
      if (!HM.test(b.open || '') || !HM.test(b.close || '')) throw bad('Enter opening and closing times');
      if (toMin(b.close) <= toMin(b.open)) throw bad('Closing time must be after opening time');
      const days = [...new Set((b.days || []).map(Number))].filter(d => d >= 0 && d <= 6).sort();
      if (!days.length) throw bad('Pick at least one day');
      const last = Math.max(0, Math.min(120, Math.floor(Number(b.last_order_min) || 0)));
      if (last >= toMin(b.close) - toMin(b.open)) throw bad('The last-order cut-off is longer than the opening hours');
      const h = { open: b.open, close: b.close, days, last_order_min: last };
      await run('UPDATE tenants SET canteen_hours=? WHERE id=?', JSON.stringify(h), req.tenantId);
      return { hours: h };
    }),
  );
  // time menus (Morning, Night …): their times and items. Managers of the timings or of the menu items set them.
  S.put(
    '/canteen/time-menus',
    wrap(async req => {
      const a = await needCan(req, 'settings_hours', 'menu_items'),
        list = Array.isArray(req.body?.menus) ? req.body.menus : null;
      if (!list) throw bad('Send the list of time menus');
      if (list.length > MAX_MENUS) throw bad(`At most ${MAX_MENUS} time menus`);
      const known = new Set((await all('SELECT id FROM canteen_items WHERE tenant_id=?', req.tenantId)).map(r => r.id)),
        old = menusOf(a.tenant),
        names = new Set(),
        out = [];
      for (const m of list) {
        const name = str(m?.name, 30);
        if (!name) throw bad('Give each time menu a name, like Morning or Night');
        if (names.has(name.toLowerCase())) throw bad(`Two time menus are called ${name}`);
        names.add(name.toLowerCase());
        if (!HM.test(m.from || '') || !HM.test(m.to || '')) throw bad(`Enter the start and end time of the ${name} menu`);
        if (m.from === m.to) throw bad(`The ${name} menu starts and ends at the same time`);
        const items = [...new Set((Array.isArray(m.items) ? m.items : []).map(String))].filter(id => known.has(id));
        if (!items.length) throw bad(`Pick at least one item for the ${name} menu`);
        out.push({ id: old.some(o => o.id === m.id) ? String(m.id) : uid(), name, from: m.from, to: m.to, items });
      }
      const tn = { ...a.tenant, canteen_menus: JSON.stringify(out) },
        t = timedOf(tn),
        today = dayOf(tn.timezone);
      // a menu running as it is saved counts as started: saving does not put sold-out items back
      let marks;
      try {
        marks = JSON.parse(a.tenant.canteen_menu_marks || '[]');
      } catch {
        marks = [];
      }
      for (const m of t.now) marks.push(`${toMin(m.from) > t.min ? addDays(today, -1) : today}:${m.id}`);
      await run(
        'UPDATE tenants SET canteen_menus=?, canteen_menu_marks=? WHERE id=?',
        out.length ? JSON.stringify(out) : null,
        JSON.stringify([...new Set(marks)].slice(-30)),
        req.tenantId,
      );
      return { menus: out, now: t.now };
    }),
  );
  // payments and delivery (same people as the name and timings)
  S.put(
    '/canteen/payments',
    wrap(async req => {
      await needCan(req, 'settings_payments');
      const b = req.body,
        p = {
          cash: true, // cash is always taken at the counter (and only there)
          upi_id: str(b.upi_id, 100),
          upi_name: str(b.upi_name, 60),
          delivery: !!b.delivery,
          delivery_fee: Number(b.delivery_fee) || 0,
          delivery_note: str(b.delivery_note, 120),
          pay_window_min: Math.floor(Number(b.pay_window_min) || 20),
          delivery_blocks: [
            ...new Set(
              (Array.isArray(b.delivery_blocks) ? b.delivery_blocks : String(b.delivery_blocks || '').split('\n')).map(x => str(x, 60)).filter(Boolean),
            ),
          ].slice(0, 100),
          tagline: str(b.tagline, 80),
          delivery_cash: false,
          kot_at_counter: b.kot_at_counter === undefined ? true : !!b.kot_at_counter,
          prep_sla_min: Math.floor(Number(b.prep_sla_min) || 15),
          delivery_sla_min: Math.floor(Number(b.delivery_sla_min) || 20),
          paper: b.paper === '58' ? '58' : '80',
          auto_kot: !!b.auto_kot && !b.kot_at_counter,
          /* KOTs print in one place */ auto_bill: b.auto_bill === undefined ? true : !!b.auto_bill,
          bill_footer: b.bill_footer === undefined ? PAY_DEFAULT.bill_footer : str(b.bill_footer, 120),
        };
      if (p.upi_id && !UPI_ID.test(p.upi_id)) throw bad('Enter a UPI ID like canteen@okhdfcbank');
      if (p.prep_sla_min < 1 || p.prep_sla_min > 180) throw bad('Kitchen target must be 1 to 180 minutes');
      if (p.delivery_sla_min < 1 || p.delivery_sla_min > 180) throw bad('Delivery target must be 1 to 180 minutes');
      if (p.delivery && !p.upi_id) throw bad('Delivery orders are paid by UPI: add the canteen UPI ID first');
      if (p.delivery_fee < 0 || p.delivery_fee > 500) throw bad('Delivery charge must be ₹0 to ₹500');
      if (p.pay_window_min < 5 || p.pay_window_min > 120) throw bad('Time to pay must be 5 to 120 minutes');
      await run('UPDATE tenants SET canteen_pay=? WHERE id=?', JSON.stringify(p), req.tenantId);
      return p;
    }),
  );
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
  // menu changes that count or match (imports, Add item, Add category) run one at a time per campus, so two at once can't pass a cap together
  const menuLock = tid => one("SELECT pg_advisory_xact_lock(hashtext('canteen-menu:' || ?::text))", tid);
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
      const sets = [],
        args = [];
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
  const itemFields = async (req, partial) => {
    const b = req.body,
      { f, error } = itemRules(b, partial);
    if (error) throw bad(error);
    if (b.category_id !== undefined) {
      f.category_id = b.category_id || null;
      if (f.category_id && !(await one('SELECT 1 FROM canteen_categories WHERE id=? AND tenant_id=?', f.category_id, req.tenantId)))
        throw bad('Pick a category');
    }
    return f;
  };
  // another active item with the same name (nameKey), oldest first; called under menuLock so two changes can't both pass
  const nameTaken = async (tid, name, exceptId) => {
    const k = nameKey(name);
    return (await all('SELECT id, name FROM canteen_items WHERE tenant_id=? AND active=1 ORDER BY created_at, id', tid)).find(
      i => i.id !== exceptId && nameKey(i.name) === k,
    );
  };
  const onMenu = i => bad(`"${i.name}" is already on the menu`);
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
  // a new name, or bringing a removed item back, must not repeat a name on the menu; the item's own name (any case) and a price-only
  // change never trip it, so a name that was on the menu twice before the rule can still be edited
  // combos: name, price, category, emoji, and the items in it (1 to 10 menu items of this campus, each 1 to 20; no combo inside a combo)
  const comboParts = async (req, parts) => {
    const list = Array.isArray(parts) ? parts : [];
    const by = new Map();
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
    for (const p of parts)
      await run('INSERT INTO canteen_combo_parts (combo_id, item_id, qty, sort_order) VALUES (?,?,?,?)', id, p.item_id, p.qty, p.sort_order);
  };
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
      const by = new Map();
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

  // ---- menu upload (CSV or Excel): read the file, then preview (dry run) and import the mapped rows ----
  // the template and the sample: UTF-8 with a BOM so Excel shows ₹ and Telugu; the sample is the file the tests import
  const csvOut = (res, name, body) =>
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` }).send(body);
  const xlsxOut = (res, name, buf) =>
    res
      .set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"` })
      .send(buf);
  const book = async spec => {
    try {
      return await xlsxBook(spec);
    } catch (e) {
      if (e?.code === 'ERR_MODULE_NOT_FOUND')
        throw new HttpErr(503, 'XLSX_MISSING', 'The Excel template needs the fflate package. Run npm ci on the server, or use the CSV sample');
      throw e;
    }
  };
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
      const first = new Set(),
        keys = new Set();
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
      const seen = new Set(),
        cats = [];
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
  // read-excel-file is loaded only for an .xlsx (as qrcode is for QR codes): if it is missing, CSV uploads still work
  let xlsxOk = null;
  const tooWide = (n, noun = 'menu') =>
    bad(
      `Too many columns: the file has ${n >= 1000 ? 'over 1,000' : n || `more than ${MAX_UPLOAD_COLS}`}, a ${noun} needs at most ${MAX_UPLOAD_COLS}. Delete the extra columns and save again`,
    );
  const tooLarge = () => bad(`This sheet is too large or not readable: keep it under ${MAX_UPLOAD_ROWS} rows and ${MAX_UPLOAD_COLS} columns`);
  const unreadable = () => bad('Could not read this Excel file. Save it as .xlsx or .csv and try again');
  const tooMany = () => bad(`Up to ${MAX_UPLOAD_ROWS} rows in one file`);
  const busy = () => new HttpErr(429, 'BUSY', 'The server is busy reading another file. Try again in a moment.');
  // one .xlsx is read at a time (a worker costs real memory on a 1 GB server); two more may wait a few seconds, the rest are told to retry
  let xlsxBusy = false;
  const xlsxWaiting = [];
  const xlsxSlot = () =>
    new Promise((resolve, reject) => {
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
      const w = new Worker(new URL('../../lib/xlsx-worker.js', import.meta.url), {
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
  const readUpload = async (req, body, { noun = 'menu', key = 'menu-xlsx:' } = {}) => {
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
    if (buf.includes(0) || buf.subarray(0, 2).toString('latin1') === 'PK')
      throw bad("This doesn't look like a CSV file. Save it as .csv or .xlsx and try again");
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
          catId = new Map();
        for (const c of cats) if (!catId.has(nameKey(c.name))) catId.set(nameKey(c.name), c.id);
        const have = new Map(),
          twice = new Map(); // name key → the oldest active item; the names on the menu more than once
        for (const i of await all(
          'SELECT i.id, i.name, c.name cat, i.deal_pct, i.deal_kind, i.deal_until, i.is_combo FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id AND c.tenant_id=i.tenant_id WHERE i.tenant_id=? AND i.active=1 ORDER BY i.created_at, i.id',
          tid,
        )) {
          const k = nameKey(i.name);
          if (!have.has(k)) have.set(k, i);
          else if (!twice.has(k)) twice.set(k, have.get(k).name);
        }
        const newCats = new Map(),
          seen = new Map(),
          rejected = [],
          adds = [],
          updates = [];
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

  // ---- open / close for the day ----
  S.post(
    '/canteen/open',
    wrap(async req => {
      const a = await needCan(req, 'openclose'),
        day = dayOf(a.tenant.timezone);
      if (a.tenant.canteen_stock_day !== day) {
        await run('UPDATE canteen_items SET sold_out=0, sold_out_by=NULL WHERE tenant_id=?', req.tenantId);
        await syncSoldOut(req.tenantId);
      } // a fresh day: everything back in stock (reopening the same day keeps the marks)
      await run('UPDATE tenants SET canteen_open_day=?, canteen_stock_day=? WHERE id=?', day, day, req.tenantId);
      return { open: true, day };
    }),
  );
  S.post(
    '/canteen/close',
    wrap(async req => {
      await needCan(req, 'openclose');
      await run('UPDATE tenants SET canteen_open_day=NULL WHERE id=?', req.tenantId);
      const p = await one(`SELECT count(*) n FROM canteen_orders WHERE tenant_id=? AND status IN ${LIVE}`, req.tenantId);
      return { open: false, pending: p.n };
    }),
  );

  // ---- orders ----
  S.get(
    '/canteen/orders',
    wrap(async req => {
      const a0 = await needCan(req, 'orders');
      await expire(a0.tenant);
      const a = a0,
        day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day || '') ? req.query.day : dayOf(a.tenant.timezone);
      const rows = await all(
        `SELECT * FROM canteen_orders WHERE tenant_id=? AND (day=? OR (day<? AND status IN ${LIVE})) ORDER BY day DESC, token_no DESC`,
        req.tenantId,
        day,
        day,
      );
      const pr = payOf(a.tenant);
      return {
        sla: { prep: pr.prep_sla_min, delivery: pr.delivery_sla_min },
        print: printCfg(pr, a.tenant),
        upi: pr.upi_id ? { id: pr.upi_id } : null,
        day,
        open: isOpen(a.tenant),
        state: stateOf(a.tenant),
        name: canteenName(a.tenant),
        today_check: dayCheck(req.tenantId, day),
        orders: (await withCashier(rows)).map(o => ({ ...pub(o), check_code: checkCode(o), email: o.email, phone: o.phone, earlier: o.day !== day })),
      };
    }),
  );
  S.post(
    '/canteen/orders/:id/:to(accepted|rejected|ready|out|collected)',
    wrap(async req => {
      const to = req.params.to,
        a = await needCan(
          req,
          ...{ accepted: ['pay'], rejected: ['reject'], ready: ['ready', 'kitchen'], out: ['handover'], collected: ['handover', 'pos'] }[to],
        ),
        o = await one('SELECT * FROM canteen_orders WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!o) throw notFound();
      if (!(NEXT[o.status] || []).includes(to)) throw bad(`This order is ${STATUS[o.status].toLowerCase()}; it can't be marked ${to}.`);
      const reason = str(req.body.reason, 200);
      if (to === 'rejected' && reason.length < 3) throw bad('Please give the student a reason for rejecting');
      if (to === 'out' && o.fulfil !== 'delivery') throw bad('This order is for pickup at the counter');
      if (to === 'accepted') {
        // payment confirmed by staff: cash taken at the counter, or the UPI payment seen in the canteen's UPI app
        // how it was paid, as the counter saw it: cash, or UPI (the student's UTR, or one the cashier reads in the canteen's UPI app; it may be left empty)
        const pm = req.body.pay_mode === 'upi' || req.body.pay_mode === 'cash' ? req.body.pay_mode : o.pay_mode || 'cash';
        // an online order is paid by UPI; only one placed as cash before that rule may still be closed as cash
        if (pm === 'cash' && (o.channel || 'online') !== 'counter' && o.pay_mode !== 'cash')
          throw bad('Online orders are paid by UPI. Cash is only for buying at the counter.');
        let ref = pm === 'upi' ? o.upi_ref || null : null;
        if (pm === 'upi') {
          if (!payOf(a.tenant).upi_id && o.pay_mode !== 'upi') throw bad('UPI is not set up for this canteen');
          if (req.body.upi_ref !== undefined) {
            const r = str(req.body.upi_ref, 40).replace(/\s/g, '');
            if (r && !UTR.test(r)) throw bad('A UPI reference number (UTR) is 6 to 30 letters or digits');
            ref = r || null;
          }
          if (ref && (await utrTaken(ref, o.id))) throw bad('That UPI reference is already used on another order');
        }
        let r0;
        try {
          r0 = await run(
            `UPDATE canteen_orders SET pay_status='paid', pay_mode=?, upi_ref=?, paid_at=?, paid_by=?, status='accepted', accepted_at=?, handled_by=? WHERE id=? AND status='placed'`,
            pm,
            ref,
            now(),
            req.user.id,
            now(),
            req.user.id,
            o.id,
          );
        } catch (e) {
          if (e.code === '23505') throw bad('That UPI reference is already used on another order');
          throw e;
        }
        if (!r0.changes) throw bad('Someone else just updated this order. Please refresh.');
        Object.assign(o, { pay_mode: pm, upi_ref: ref });
        o.bill_no = await giveBill(req.tenantId, o.id);
        Object.assign(o, { pay_status: 'paid', paid_at: now(), paid_by: req.user.id, cashier_name: req.user.name, status: 'accepted', accepted_at: now() });
        await stockOut(req.tenantId, o, req.user);
        await kotsSafe(req.tenantId, o);
      }
      const col = { accepted: 'accepted_at', ready: 'ready_at', out: 'out_at', collected: 'collected_at', rejected: 'closed_at' }[to];
      const r =
        to === 'accepted'
          ? { changes: 1 }
          : await run(
              `UPDATE canteen_orders SET status=?, ${col}=?, ${to === 'collected' ? 'closed_at=?,' : ''} reject_reason=?, handled_by=? WHERE id=? AND status=?`,
              to,
              now(),
              ...(to === 'collected' ? [now()] : []),
              to === 'rejected' ? reason : o.reject_reason,
              req.user.id,
              o.id,
              o.status,
            );
      if (!r.changes) throw bad('Someone else just updated this order. Please refresh.');
      if (to === 'rejected' && o.stock_out === 1 && o.status === 'accepted' && !o.kot_started_at) await stockBack(req.tenantId, o, req.user); // not cooked yet: the stock goes back (ready / out / not collected was cooked: it stays used)
      const n = { ...o, status: to, reject_reason: to === 'rejected' ? reason : o.reject_reason },
        tk = tokenLabel(o.token_no);
      if (to === 'ready' && o.fulfil !== 'delivery')
        await mail(
          a.tenant,
          o.email,
          'canteen_ready',
          `Order ${tk} is ready to collect`,
          [`Hi ${esc(o.name)},`, `Your order <b>${tk}</b> is ready. Show the token at the counter to collect it.`],
          orderLink(a.tenant, o),
        );
      if (to === 'collected')
        await mail(
          a.tenant,
          o.email,
          'canteen_feedback',
          `How was your food? Order ${tk}`,
          [
            `Hi ${esc(o.name)},`,
            `Your order <b>${tk}</b> was ${o.fulfil === 'delivery' ? 'delivered' : 'collected'}. Enjoy your food!`,
            `How was it? Rate ${JSON.parse(o.items).length === 1 ? 'the item' : 'each item'} you took: it takes a few seconds and helps the canteen get better.`,
          ],
          orderLink(a.tenant, o, true),
          'Rate my food',
        );
      if (to === 'out')
        await mail(
          a.tenant,
          o.email,
          'canteen_out',
          `Order ${tk} is on its way`,
          [`Hi ${esc(o.name)},`, `Your order <b>${tk}</b> is out for delivery to ${esc(o.deliver_to)}.`],
          orderLink(a.tenant, o),
        );
      if (to === 'rejected')
        await mail(
          a.tenant,
          o.email,
          'canteen_rejected',
          `Order ${tk} could not be accepted`,
          [
            `Hi ${esc(o.name)},`,
            `Sorry, the canteen could not take your order <b>${tk}</b>.`,
            `Reason: ${esc(reason)}`,
            ...(o.pay_status === 'paid' || o.pay_status === 'claimed'
              ? [`If you already paid ${rupees(o.total_paise)}, please collect your refund at the counter with this token.`]
              : []),
          ],
          orderLink(a.tenant, o),
        );
      return pub(n);
    }),
  );

  // ---- the counter (POS): a customer pays in person (walk-in, or a delivery taken at the counter / by phone), the order goes straight to the kitchen ----
  // a walk-in paying by UPI: a QR for the exact bill, shown on the counter screen; the order is made only after the cashier sees the money
  S.get('/canteen/pos/upi.svg', async (req, res, next) => {
    try {
      const a = await needCan(req, 'pos', 'pay'),
        p = payOf(a.tenant),
        amt = Math.round(Number(req.query.amount));
      if (!p.upi_id) throw bad('UPI is not set up for this canteen');
      if (!(amt > 0 && amt <= 10000000)) throw bad('Amount needed');
      const link = `upi://pay?${new URLSearchParams({ pa: p.upi_id, pn: p.upi_name || canteenName(a.tenant), am: (amt / 100).toFixed(2), cu: 'INR', tn: `${canteenName(a.tenant)} counter bill` })}`;
      res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }).send(await qrSvg(link));
    } catch (e) {
      next(e);
    }
  });
  S.get(
    '/canteen/pos',
    wrap(async req => {
      const a = await needCan(req, 'pos'),
        p = payOf(a.tenant);
      await menuTick(a.tenant);
      return {
        name: canteenName(a.tenant),
        open: isOpen(a.tenant),
        upi: true,
        upi_id: p.upi_id,
        cash: true,
        blocks: await blocksOf(a.tenant),
        floors: FLOORS,
        delivery_fee_paise: Math.round(p.delivery_fee * 100),
        print: printCfg(p, a.tenant),
        left: await portionsLeft(req.tenantId),
        menus_now: timedOf(a.tenant).now,
        ...(await menuOf(req.tenantId, false, a.tenant)),
      };
    }),
  );
  S.post(
    '/canteen/pos',
    wrap(async req => {
      const a = await needCan(req, 'pos'),
        tn = a.tenant,
        b = req.body;
      if (!isOpen(tn)) throw bad('Open the canteen for the day first');
      await menuTick(tn);
      const mode = b.pay_mode === 'upi' ? 'upi' : 'cash',
        lines = Array.isArray(b.items) ? b.items.slice(0, MAX_LINES + 1) : [];
      if (!lines.length) throw bad('Add at least one item');
      if (lines.length > MAX_LINES) throw bad('Too many different items in one bill');
      // walk-in (takeaway / dine in): no address. Delivery (e.g. a phone order): the address and a phone number for the delivery person
      const service = ['dine_in', 'delivery'].includes(b.service) ? b.service : 'takeaway',
        del = service === 'delivery';
      let addr = null,
        deliverTo = null;
      if (del) {
        ({ addr, deliverTo } = await addrOf(tn, b.addr && typeof b.addr === 'object' ? b.addr : {}));
        if (!str(b.name, 80)) throw bad("Enter the customer's name for the delivery");
        if (!str(b.phone, 20)) throw bad('Enter a phone number so the delivery person can reach the customer');
      }
      const rows = await all(`SELECT * FROM canteen_items WHERE tenant_id=? AND id = ANY(?::text[])`, tn.id, [...new Set(lines.map(l => String(l.id)))]),
        cats = await all('SELECT id, name FROM canteen_categories WHERE tenant_id=?', tn.id),
        out = [];
      const cmb = await combosOf(
        tn.id,
        rows.filter(r => r.is_combo).map(r => r.id),
      );
      for (const r of rows) if (r.is_combo && cmb[r.id].sold_out) r.sold_out = 1; // a combo is sold out when a part is
      for (const r of rows) if (r.is_combo && cmb[r.id].unavailable) r.available = 0; // and unavailable when a part is
      const tt = timedOf(tn);
      for (const l of lines) {
        const it = rows.find(r => r.id === String(l.id)),
          qty = Math.floor(Number(l.qty));
        if (!it || !it.active) throw bad('An item is no longer on the menu. Please refresh.');
        if (tt.off(it.id)) throw bad(offNow(it, tt));
        if (it.available === 0) throw bad(`${it.name} is switched to unavailable. Remove it, or make it available again (Stock button on this screen).`);
        if (it.sold_out) throw bad(`${it.name} is marked sold out. Remove it, or mark it back in stock (Stock button on this screen).`);
        if (!(qty >= 1 && qty <= 99)) throw bad(`Quantity for ${it.name} must be 1 to 99`);
        const prev = out.find(x => x.id === it.id);
        if (prev) {
          prev.qty = Math.min(99, prev.qty + qty);
          continue;
        }
        const d = dealOf(it),
          cat = cats.find(c => c.id === it.category_id)?.name || null;
        out.push({
          id: it.id,
          name: it.name,
          price_paise: priceNow(it),
          qty,
          ...(it.image_key ? { img: imgUrl(it.image_key) } : {}),
          ...(d ? { mrp_paise: it.price_paise, deal: d.kind, pct: d.pct } : {}),
          ...(cat ? { category: cat } : {}),
          ...(it.is_combo ? { parts: cmb[it.id].parts } : {}),
        });
      }
      const fee = del ? Math.round(payOf(tn).delivery_fee * 100) : 0,
        total = out.reduce((s, x) => s + x.price_paise * x.qty, 0) + fee;
      if (b.expect_paise != null && Number(b.expect_paise) !== total)
        throw new HttpErr(
          409,
          'PRICE_CHANGED',
          `Prices changed (a deal ended or a price was edited). The bill is now ${rupees(total)}: check it with the customer and charge again.`,
        );
      if (!b.force_stock) {
        const need = await needsOf(tn.id, out),
          short = [];
        for (const [inv, e] of need) {
          const it = await one('SELECT name, unit, qty FROM canteen_inv_items WHERE id=? AND active=1', inv);
          if (it && it.qty + 1e-9 < e.qty) short.push(`${it.name}: ${r3(it.qty)} ${it.unit} left, ${e.for.join(', ')} needs ${e.qty}`);
        }
        if (short.length)
          throw new HttpErr(
            409,
            'LOW_STOCK',
            `The inventory shows too little stock: ${short.join('; ')}. Sell anyway if the stock is really there (then count it).`,
          );
      }
      if (b.dry) return { ok: true, total_paise: total }; // checked before the customer pays by UPI: menu, prices and stock are fine
      let tendered = null,
        ref = null;
      if (mode === 'cash') {
        tendered = Math.round(Number(b.tendered) * 100);
        if (!Number.isFinite(tendered) || b.tendered === '' || b.tendered == null) tendered = total; // nothing typed: exact amount
        if (tendered < total) throw bad(`Cash received (${rupees(tendered)}) is less than the bill (${rupees(total)})`);
        if (tendered > total + 200000) throw bad('That cash amount looks wrong');
      } else {
        ref = str(b.upi_ref, 40).replace(/\s/g, '') || null;
        if (ref && !UTR.test(ref)) throw bad('A UPI reference number is 6 to 30 letters or digits');
        if (ref && (await utrTaken(ref))) throw bad('That UPI reference is already used on another order');
      }
      const day = dayOf(tn.timezone),
        t = now();
      for (let i = 0; i < 5; i++) {
        const n = await nextToken(tn.id, day);
        const o = {
          id: uid(),
          tenant_id: tn.id,
          day,
          token_no: n,
          view_key: crypto.randomBytes(12).toString('base64url'),
          device_hash: null,
          email: '',
          name: str(b.name, 80) || 'Walk-in',
          phone: str(b.phone, 20) || null,
          note: str(b.note, 200) || null,
          items: JSON.stringify(out),
          total_paise: total,
          status: 'accepted',
          created_at: t,
          accepted_at: t,
          pay_mode: mode,
          pay_status: 'paid',
          paid_at: t,
          paid_by: req.user.id,
          upi_ref: ref,
          fulfil: del ? 'delivery' : 'pickup',
          channel: 'counter',
          cash_tendered_paise: tendered,
          handled_by: req.user.id,
          service,
          table_no: service === 'dine_in' ? str(b.table_no, 10) || null : null,
          deliver_to: deliverTo,
          deliver_addr: addr ? JSON.stringify(addr) : null,
          delivery_fee_paise: fee,
        };
        try {
          await run(
            `INSERT INTO canteen_orders (${Object.keys(o).join(',')}) VALUES (${Object.keys(o)
              .map(() => '?')
              .join(',')})`,
            ...Object.values(o),
          );
        } catch (e) {
          if (e.code !== '23505') throw e;
          if (/upi/.test(e.constraint || '')) throw bad('That UPI reference is already used on another order');
          continue;
        }
        o.bill_no = await giveBill(tn.id, o.id);
        await stockOut(tn.id, o, req.user);
        await kotsSafe(tn.id, o);
        return { ...pub({ ...o, cashier_name: req.user.name }), change_paise: tendered != null ? tendered - total : 0 };
      }
      throw new HttpErr(503, 'BUSY', 'Busy, please try again');
    }),
  );
  // a bill or KOT was printed: counts reprints, so a second copy says DUPLICATE
  // a bill or KOT print. Counts reprints, so a second copy says DUPLICATE.
  //  claim: a print station takes a job (only once, so two stations never print the same new order twice)
  //  route: a screen that is not the printer: sent to the station when one is on (a hand print is asked for there), else printed on this screen
  S.post(
    '/canteen/orders/:id/printed',
    wrap(async req => {
      const kind = req.body.kind === 'kot' ? 'kot' : 'bill',
        a = await needCan(req, 'print_bill', ...(kind === 'kot' ? ['kitchen'] : []));
      const o = await one('SELECT status, pay_status, bill_prints, kot_prints FROM canteen_orders WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!o) throw notFound();
      if (kind === 'bill' && o.pay_status !== 'paid') throw bad('A bill is printed once the order is paid');
      if (req.body.route) {
        const pr = payOf(a.tenant),
          to = kind === 'bill' ? 'counter' : kotRole(pr, req.tenantId);
        if (stationOn(req.tenantId, to)) {
          if (req.body.hand) await run(`UPDATE canteen_orders SET ${kind}_ask=1 WHERE id=?`, req.params.id);
          return { routed: to };
        }
      }
      const r = await one(
        `UPDATE canteen_orders SET ${kind}_prints = coalesce(${kind}_prints,0) + 1, ${kind}_ask=0 WHERE id=?${req.body.claim ? ` AND (coalesce(${kind}_prints,0)=0 OR ${kind}_ask=1)` : ''} RETURNING ${kind}_prints n`,
        req.params.id,
      );
      if (!r) return { skip: true };
      return { prints: r.n, duplicate: r.n > 1 };
    }),
  );
  // staff typing a UTR (counter UPI sale, confirming a student's payment): already used on another order, on any campus?
  S.get(
    '/canteen/utr-check',
    wrap(async req => {
      await needCan(req, 'pos', 'pay');
      limit('cutr-s:' + req.user.id, 600);
      const ref = str(req.query.ref, 40).replace(/\s/g, '');
      return { taken: UTR.test(ref) ? await utrTaken(ref, str(req.query.order, 60)) : false };
    }),
  );
  // ---- kitchen sections and their network printers (Set up → Printers), and the print helper's job queue ----
  const PRINT_RETRY_MS = Number(process.env.PRINT_RETRY_MS) || 10000,
    PRINT_CLAIM_MS = Number(process.env.PRINT_CLAIM_MS) || 120000,
    PRINT_TRIES = 4; // the first send and 3 retries
  const HELPER_ONLINE_MS = 60000;
  // a kitchen printer is on the campus network: a private IPv4 address (10.x, 172.16-31.x, 192.168.x, 169.254.x, 127.x) or a local
  // name (one word, or ending .local / .lan / .internal / .home.arpa). Slips carry names and notes: they never go to an internet address.
  const ipOk = v => {
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(v)) {
      const [a, b] = v.split('.').map(Number);
      if (v.split('.').some(n => +n > 255)) return false;
      return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
    }
    return (
      /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(v) ||
      /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.(local|lan|internal|home\.arpa)$/i.test(v)
    );
  };
  const secFields = (b, partial) => {
    const f = {};
    if (!partial || b.name !== undefined) {
      f.name = str(b.name, 40).replace(/\s+/g, ' ');
      if (!f.name) throw bad('Section name required, e.g. Biryani');
    }
    if (b.printer_ip !== undefined) {
      const ip = str(b.printer_ip, 120);
      if (ip && !ipOk(ip))
        throw bad(
          "Printer address: the printer's IP on the campus network, like 192.168.1.50 (or its local name, e.g. kitchen-printer.local). Internet addresses are not used: slips carry names and notes.",
        );
      f.printer_ip = ip || null;
    }
    if (b.printer_port !== undefined) {
      const pt = b.printer_port === '' || b.printer_port == null ? 9100 : Math.floor(Number(b.printer_port));
      if (!(pt >= 1 && pt <= 65535)) throw bad('Printer port: 1 to 65535 (usually 9100)');
      f.printer_port = pt;
    }
    if (b.paper !== undefined) {
      if (!['58', '80'].includes(String(b.paper))) throw bad('Paper: 58 or 80 mm');
      f.paper = String(b.paper);
    }
    if (b.active !== undefined) f.active = b.active ? 1 : 0;
    if (Number.isInteger(b.sort_order)) f.sort_order = b.sort_order;
    return f;
  };
  const insert = async (table, row) => {
    await run(
      `INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row)
        .map(() => '?')
        .join(',')})`,
      ...Object.values(row),
    );
    return row;
  };
  const sectionsOf = tid => all('SELECT * FROM canteen_sections WHERE tenant_id=? ORDER BY is_default DESC, sort_order, name', tid);
  const secIn = async (req, id) => {
    const x = await one('SELECT * FROM canteen_sections WHERE id=? AND tenant_id=?', id, req.tenantId);
    if (!x) throw notFound();
    return x;
  };
  // where a section's slips print: its own printer, else the default section's (a section is never dropped)
  const printerFor = (secs, id) => {
    const s = secs.find(x => x.id === id),
      d = secs.find(x => x.is_default);
    return s && s.active && s.printer_ip ? s : d && d.active && d.printer_ip ? d : null;
  };
  const queueJob = (tid, j) =>
    insert('canteen_print_jobs', {
      id: uid(),
      tenant_id: tid,
      status: 'queued',
      tries: 0,
      prints: 0,
      reprint: 0,
      created_at: now(),
      ...j,
      lines: JSON.stringify(j.lines),
    });
  S.get(
    '/canteen/printers',
    wrap(async req => {
      const a = await needCan(req, 'settings_print'),
        t = a.tenant;
      const secs = await sectionsOf(req.tenantId),
        cats = await all('SELECT id, name, section_id FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order, name', req.tenantId);
      // per section: slips waiting, and slips still failed (the latest slip of an order for that section; one printed on a reprint is done)
      const counts = await all(
        `SELECT section_id, count(*) FILTER (WHERE status IN ('queued','sent'))::int waiting, count(*) FILTER (WHERE status='failed')::int failed
      FROM (SELECT DISTINCT ON (coalesce(order_id, id), section_id) section_id, status FROM canteen_print_jobs WHERE tenant_id=? ORDER BY coalesce(order_id, id), section_id, created_at DESC) last GROUP BY section_id`,
        req.tenantId,
      );
      return {
        on: !!t.canteen_kot_sections,
        has_key: !!t.canteen_print_key_hash,
        helper: { seen_at: t.canteen_print_seen, online: !!t.canteen_print_seen && Date.now() - Date.parse(t.canteen_print_seen) < HELPER_ONLINE_MS },
        sections: secs.map(x => ({
          ...x,
          is_default: !!x.is_default,
          active: !!x.active,
          ...(counts.find(c => c.section_id === x.id) || { waiting: 0, failed: 0 }),
        })),
        categories: cats,
      };
    }),
  );
  S.post(
    '/canteen/sections',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const f = secFields(req.body || {}, false);
      if ((await one('SELECT count(*)::int n FROM canteen_sections WHERE tenant_id=?', req.tenantId)).n >= 20) throw bad('Up to 20 sections');
      if (await one('SELECT 1 FROM canteen_sections WHERE tenant_id=? AND lower(name)=lower(?)', req.tenantId, f.name))
        throw new HttpErr(409, 'CONFLICT', `There is already a ${f.name} section`);
      const first = !(await one('SELECT 1 FROM canteen_sections WHERE tenant_id=?', req.tenantId));
      return await insert('canteen_sections', {
        id: uid(),
        tenant_id: req.tenantId,
        printer_port: 9100,
        paper: '80',
        active: 1,
        ...f,
        is_default: first ? 1 : 0,
        created_at: now(),
      });
    }),
  );
  S.patch(
    '/canteen/sections/:id',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const x = await secIn(req, req.params.id),
        b = req.body || {},
        f = secFields(b, true);
      if (f.name && (await one('SELECT 1 FROM canteen_sections WHERE tenant_id=? AND lower(name)=lower(?) AND id<>?', req.tenantId, f.name, x.id)))
        throw new HttpErr(409, 'CONFLICT', `There is already a ${f.name} section`);
      if (b.is_default) f.is_default = 1;
      const t = (await one('SELECT canteen_kot_sections FROM tenants WHERE id=?', req.tenantId)).canteen_kot_sections;
      if (t && x.is_default && (f.printer_ip === null || f.active === 0))
        throw bad('Section printers are on: the default section needs its printer. Make another section the default first, or switch section printers off.');
      if (t && f.is_default && !x.is_default && (!(f.printer_ip ?? x.printer_ip) || (f.active ?? x.active) === 0))
        throw bad('Give this section its printer first (the default section prints whatever has no printer)');
      await tx(async () => {
        if (f.is_default) await run('UPDATE canteen_sections SET is_default=0 WHERE tenant_id=?', req.tenantId);
        if (Object.keys(f).length)
          await run(
            `UPDATE canteen_sections SET ${Object.keys(f)
              .map(k => k + '=?')
              .join(',')} WHERE id=?`,
            ...Object.values(f),
            x.id,
          );
      });
      return await one('SELECT * FROM canteen_sections WHERE id=?', x.id);
    }),
  );
  S.delete(
    '/canteen/sections/:id',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const x = await secIn(req, req.params.id);
      const t = (await one('SELECT canteen_kot_sections FROM tenants WHERE id=?', req.tenantId)).canteen_kot_sections,
        rest = (await sectionsOf(req.tenantId)).filter(s => s.id !== x.id);
      if (x.is_default && t && !rest.some(s => s.printer_ip)) throw bad('Section printers are on: switch them off first, or give another section a printer');
      await tx(async () => {
        await run('UPDATE canteen_categories SET section_id=NULL WHERE tenant_id=? AND section_id=?', req.tenantId, x.id);
        await run('DELETE FROM canteen_sections WHERE id=?', x.id);
        if (x.is_default && rest.length) {
          const next = rest.find(s => s.printer_ip) || rest[0];
          await run('UPDATE canteen_sections SET is_default=1 WHERE id=?', next.id);
        }
      });
      return { ok: true };
    }),
  );
  S.put(
    '/canteen/categories/:id/section',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const c = await one('SELECT id FROM canteen_categories WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!c) throw notFound();
      const sid = req.body?.section_id || null;
      if (sid) await secIn(req, sid);
      await run('UPDATE canteen_categories SET section_id=? WHERE id=?', sid, c.id);
      return { ok: true };
    }),
  );
  // section printers on: KOTs print as section slips through the helper (and no longer at the print stations)
  S.put(
    '/canteen/printers',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const on = !!req.body?.on;
      if (on && !(await one("SELECT 1 FROM canteen_sections WHERE tenant_id=? AND is_default=1 AND active=1 AND coalesce(printer_ip,'')<>''", req.tenantId)))
        throw bad('Give the default section its printer first: it prints the items of any section without one');
      await run('UPDATE tenants SET canteen_kot_sections=? WHERE id=?', on ? 1 : 0, req.tenantId);
      return { on };
    }),
  );
  // the helper's key: shown once, kept only as a hash; making a new one stops the old one
  S.post(
    '/canteen/printers/key',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const key = crypto.randomBytes(24).toString('base64url');
      await run('UPDATE tenants SET canteen_print_key_hash=? WHERE id=?', sha(key), req.tenantId);
      return { key };
    }),
  );
  S.post(
    '/canteen/sections/:id/test',
    wrap(async req => {
      const a = await needCan(req, 'settings_print');
      const x = await secIn(req, req.params.id);
      if (!printerFor(await sectionsOf(req.tenantId), x.id)) throw bad('Give this section (or the default section) a printer first');
      const at = new Date().toLocaleString('en-IN', { timeZone: a.tenant.timezone || 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
      await queueJob(req.tenantId, {
        section_id: x.id,
        kind: 'test',
        title: `Test print · ${x.name}`,
        lines: [
          { t: 'Test print', big: true, center: true },
          { t: `${canteenName(a.tenant)} · ${x.name}`, center: true },
          { hr: true },
          { t: at },
          { t: 'If you can read this, the printer works.' },
        ],
      });
      return { ok: true };
    }),
  );
  // the print helper (no sign-in: the campus print key). It takes up to 10 jobs at a time; one taken but not reported in 2 minutes is given out again
  // only wrong keys are counted (a helper polls all day long; a key guesser is stopped after 60 tries an hour from one address)
  const helperTenant = async req => {
    const k = String(req.headers['x-print-key'] || '');
    const t = k.length >= 20 ? await one('SELECT * FROM tenants WHERE canteen_print_key_hash=?', sha(k)) : null;
    if (!t) {
      limit('cprint-bad:' + req.ip, 60);
      throw new HttpErr(401, 'UNAUTHORIZED', 'Unknown print key');
    }
    await run('UPDATE tenants SET canteen_print_seen=? WHERE id=?', now(), t.id);
    return t;
  };
  app.get(
    '/api/canteen-print/jobs',
    wrap(async req => {
      const t = await helperTenant(req),
        n = now(),
        stale = new Date(Date.now() - PRINT_CLAIM_MS).toISOString();
      const jobs = await all(
        `UPDATE canteen_print_jobs SET status='sent', claimed_at=?, tries=tries+1, reprint=CASE WHEN status='sent' THEN 1 ELSE reprint END
      WHERE id IN (SELECT id FROM canteen_print_jobs WHERE tenant_id=? AND ((status='queued' AND (next_at IS NULL OR next_at<=?)) OR (status='sent' AND claimed_at<?)) ORDER BY created_at LIMIT 10 FOR UPDATE SKIP LOCKED)
      RETURNING *`,
        n,
        t.id,
        n,
        stale,
      );
      if (!jobs.length) return [];
      const secs = await sectionsOf(t.id),
        out = [];
      for (const j of jobs.sort((x, y) => x.created_at.localeCompare(y.created_at))) {
        const p = printerFor(secs, j.section_id);
        if (!p) {
          await run("UPDATE canteen_print_jobs SET status='failed', error=? WHERE id=?", 'No printer for this section or the default section', j.id);
          continue;
        }
        out.push({
          id: j.id,
          title: j.title,
          ip: p.printer_ip,
          port: p.printer_port || 9100,
          paper: p.paper || '80',
          lines: JSON.parse(j.lines),
          reprint: !!(j.reprint || j.prints > 0),
        });
      }
      return out;
    }),
  );
  app.post(
    '/api/canteen-print/jobs/:id',
    wrap(async req => {
      const t = await helperTenant(req),
        j = await one('SELECT * FROM canteen_print_jobs WHERE id=? AND tenant_id=?', req.params.id, t.id);
      if (!j) throw notFound();
      const okd = !!req.body?.ok,
        err = str(req.body?.error, 300) || 'Could not print',
        n = now();
      // only a job still out with a helper takes a report (a late one, after it was given out again and printed, changes nothing)
      if (j.status !== 'sent' && !(okd && j.status !== 'printed')) return { ok: true, stale: true };
      if (okd) await run("UPDATE canteen_print_jobs SET status='printed', prints=prints+1, printed_at=?, error=NULL WHERE id=?", n, j.id);
      else if (j.tries < PRINT_TRIES)
        await run(
          "UPDATE canteen_print_jobs SET status='queued', error=?, next_at=? WHERE id=? AND status='sent'",
          err,
          new Date(Date.now() + PRINT_RETRY_MS).toISOString(),
          j.id,
        );
      else await run("UPDATE canteen_print_jobs SET status='failed', error=? WHERE id=? AND status='sent'", err, j.id);
      if (j.section_id)
        await run('UPDATE canteen_sections SET last_status=?, last_error=?, last_at=? WHERE id=?', okd ? 'ok' : 'error', okd ? null : err, n, j.section_id);
      return { ok: true };
    }),
  );
  // A paid order's KOT as one slip per kitchen section (its category's section; none: the default section). A combo prints as its
  // parts, each on its own section's slip. Slips are kept with their lines, so a category moved later does not change them.
  async function queueKots(tid, o, { reprint = false, only = null } = {}) {
    // only: a Set of section ids to (re)send
    const tn = await tenantRow(tid);
    if (!tn?.canteen_kot_sections) return 0;
    const secs = await sectionsOf(tid),
      def = secs.find(x => x.is_default);
    if (!def) return 0;
    const lines = [];
    for (const l of typeof o.items === 'string' ? JSON.parse(o.items) : o.items || []) {
      if (Array.isArray(l.parts) && l.parts.length)
        for (const p of l.parts) lines.push({ id: p.id, name: p.name, qty: p.qty * l.qty, of: l.name, booked: l.booked });
      else lines.push({ id: l.id, name: l.name, qty: l.qty, booked: l.booked });
    }
    if (!lines.length) return 0;
    const where = Object.fromEntries(
      (
        await all(
          'SELECT i.id, c.section_id FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.id = ANY(?::text[])',
          tid,
          [...new Set(lines.map(l => String(l.id)))],
        )
      ).map(r => [r.id, secs.some(x => x.id === r.section_id) ? r.section_id : def.id]),
    );
    const groups = new Map();
    for (const l of lines) {
      const sid = where[l.id] || def.id;
      groups.set(sid, [...(groups.get(sid) || []), l]);
    }
    const at = new Date(o.accepted_at || o.paid_at || Date.now()).toLocaleTimeString('en-IN', {
      timeZone: tn.timezone || 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
    });
    const how =
      o.fulfil === 'delivery'
        ? `Delivery: ${o.deliver_to || ''}`
        : o.service === 'dine_in'
          ? `Dine in${o.table_no ? ` · table ${o.table_no}` : ''}`
          : o.channel === 'counter'
            ? 'Takeaway'
            : 'Pickup';
    for (const [sid, ls] of groups) {
      const x = secs.find(s => s.id === sid);
      if (only && !only.has(sid)) continue;
      await queueJob(tid, {
        order_id: o.id,
        section_id: sid,
        kind: 'kot',
        reprint: reprint ? 1 : 0,
        title: `KOT ${tokenLabel(o.token_no)} · ${x.name}`,
        lines: [
          { t: x.name, center: true, bold: true },
          { t: `KOT ${tokenLabel(o.token_no)}`, big: true, center: true },
          { t: `${at} · ${how}`, center: true },
          { hr: true },
          ...ls.map(l => ({ t: `${l.qty} x ${l.name}${l.of ? ` (${l.of})` : ''}${l.booked ? ' - was out of stock' : ''}`, bold: true })),
          ...(o.note ? [{ hr: true }, { t: `Note: ${o.note}` }] : []),
          { hr: true },
          { t: o.name || '' },
        ],
      });
    }
    return only ? [...groups.keys()].filter(k => only.has(k)).length : groups.size;
  }
  // after a payment is saved, its slips never turn it into an error (the sale stands; the Kitchen screen can print again)
  const kotsSafe = async (tid, o) => {
    try {
      await queueKots(tid, o);
    } catch (e) {
      console.error('canteen KOT slips', o.id, e.message);
    }
  };
  // the Kitchen screen: how each order's slips went (latest per section)
  const slipsOf = async (tid, ids) => {
    if (!ids.length) return {};
    const secs = await sectionsOf(tid),
      m = {};
    for (const j of await all(
      'SELECT DISTINCT ON (order_id, section_id) order_id, section_id, status, error FROM canteen_print_jobs WHERE tenant_id=? AND order_id = ANY(?::text[]) ORDER BY order_id, section_id, created_at DESC',
      tid,
      ids,
    ))
      (m[j.order_id] ||= []).push({ section: secs.find(x => x.id === j.section_id)?.name || 'Kitchen', status: j.status, error: j.error });
    return m;
  };
  // Print KOT again (Kitchen screen): with section printers on, the order's section slips go again, marked REPRINT
  S.post(
    '/canteen/orders/:id/kot',
    wrap(async req => {
      const a = await needCan(req, 'kitchen', 'print_bill');
      const o = await one('SELECT * FROM canteen_orders WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!o) throw notFound();
      if (!a.tenant.canteen_kot_sections) throw bad('Section printers are off: print the KOT from this screen');
      if (o.pay_status !== 'paid') throw bad('A KOT is printed once the order is paid');
      // after a printer failed: only the failed slips again (the cooks of the sections that printed are not asked twice); else every slip
      const failed = new Set(
        (await all('SELECT DISTINCT ON (section_id) section_id, status FROM canteen_print_jobs WHERE order_id=? ORDER BY section_id, created_at DESC', o.id))
          .filter(j => j.status === 'failed')
          .map(j => j.section_id),
      );
      return { slips: await queueKots(req.tenantId, o, { reprint: true, only: failed.size ? failed : null }) };
    }),
  );
  // a print station's queue: the bills and KOTs this computer should print now. role = counter or kitchen; since = when it became a station
  S.get(
    '/canteen/print/queue',
    wrap(async req => {
      const role = req.query.role === 'kitchen' ? 'kitchen' : 'counter',
        a = await needCan(req, ...(role === 'kitchen' ? ['kitchen', 'print_bill'] : ['print_bill']));
      stations.set(req.tenantId + ':' + role, Date.now());
      const pr = payOf(a.tenant),
        kr = kotRole(pr, req.tenantId),
        day = dayOf(a.tenant.timezone);
      const since = new Date(Math.max(Date.parse(req.query.since) || Date.now(), Date.now() - 6 * 3600e3)).toISOString(); // a station prints what came after it was switched on (by the server's clock; never more than 6 hours back)
      const bills =
        role === 'counter'
          ? await all(
              `SELECT * FROM canteen_orders WHERE tenant_id=? AND pay_status='paid' AND status NOT IN ('rejected','cancelled') AND (bill_ask=1 OR (? AND coalesce(bill_prints,0)=0 AND paid_at >= ?)) ORDER BY paid_at LIMIT 10`,
              req.tenantId,
              !!pr.auto_bill,
              since,
            )
          : [];
      const autoKot = role === 'kitchen' ? pr.auto_kot : pr.kot_at_counter && !pr.auto_kot;
      const kots =
        !a.tenant.canteen_kot_sections && (kr === role || autoKot)
          ? await all(
              `SELECT * FROM canteen_orders WHERE tenant_id=? AND status IN ('accepted','ready','out','collected') AND ((kot_ask=1 AND ?) OR (? AND status='accepted' AND coalesce(kot_prints,0)=0 AND accepted_at >= ?)) ORDER BY accepted_at LIMIT 10`,
              req.tenantId,
              kr === role,
              !!autoKot,
              since,
            )
          : [];
      const withC = await withCashier([...bills, ...kots]);
      return {
        name: canteenName(a.tenant),
        print: printCfg(pr, a.tenant),
        day,
        jobs: [...bills.map(o => ({ kind: 'bill', order: pub(withC.find(x => x.id === o.id) || o) })), ...kots.map(o => ({ kind: 'kot', order: pub(o) }))],
        since,
        other: { counter: stationOn(req.tenantId, 'counter'), kitchen: stationOn(req.tenantId, 'kitchen') },
        kot_to: pr.auto_kot ? 'kitchen' : pr.kot_at_counter ? 'counter' : 'none',
      };
    }),
  );
  // the cashier's shift: what this person took today (cash drawer check)
  S.get(
    '/canteen/shift',
    wrap(async req => {
      const a = await needCan(req, 'pos', 'pay'),
        day = dayOf(a.tenant.timezone);
      const rows = (
        await all(
          `SELECT * FROM canteen_orders WHERE tenant_id=? AND paid_by=? AND pay_status='paid' AND paid_at > ?`,
          req.tenantId,
          req.user.id,
          new Date(Date.now() - 40 * 3600e3).toISOString(),
        )
      ).filter(o => dayOf(a.tenant.timezone, new Date(o.paid_at)) === day); // paid today, whatever day it was ordered
      const keep = rows.filter(o => o.status !== 'rejected'),
        refunds = rows.filter(o => o.status === 'rejected');
      return {
        day,
        orders: keep.length,
        cash_paise: keep.filter(o => o.pay_mode !== 'upi').reduce((s, o) => s + o.total_paise, 0),
        upi_paise: keep.filter(o => o.pay_mode === 'upi').reduce((s, o) => s + o.total_paise, 0),
        counter_orders: keep.filter(o => o.channel === 'counter').length,
        refunds_paise: refunds.reduce((s, o) => s + o.total_paise, 0),
      };
    }),
  );

  // ---- kitchen: KOTs (paid orders) ----
  S.get(
    '/canteen/kitchen',
    wrap(async req => {
      const a = await needKitchen(req);
      const rows = await all(
        `SELECT * FROM canteen_orders WHERE tenant_id=? AND (status='accepted' OR (status IN ('ready','out','collected') AND ready_at > ?)) ORDER BY accepted_at`,
        req.tenantId,
        new Date(Date.now() - 2 * 3600e3).toISOString(),
      );
      const pr = payOf(a.tenant);
      const inv = await all(
          'SELECT id, name, unit, qty, min_qty, category FROM canteen_inv_items WHERE tenant_id=? AND active=1 ORDER BY lower(name)',
          req.tenantId,
        ),
        inRec = new Set((await all('SELECT DISTINCT inv_id FROM canteen_recipes WHERE tenant_id=?', req.tenantId)).map(r => r.inv_id));
      return {
        sla: { prep: pr.prep_sla_min },
        print: printCfg(pr, a.tenant),
        name: canteenName(a.tenant),
        cook: !!a.cook,
        low: inv.filter(i => i.qty <= i.min_qty).map(i => ({ ...i, out: i.qty <= 0 })),
        take: a.can.kitchen_out ? inv.map(i => ({ ...i, recipe: inRec.has(i.id) })) : null,
        kots: await (async () => {
          const ks = rows.filter(o => o.status === 'accepted'),
            sl = await slipsOf(
              req.tenantId,
              ks.map(o => o.id),
            );
          return ks.map(o => ({ ...pub(o), print: sl[o.id] || [] }));
        })(),
        sections_on: !!a.tenant.canteen_kot_sections,
        done: rows
          .filter(o => o.status !== 'accepted')
          .reverse()
          .slice(0, 20)
          .map(pub),
      };
    }),
  );
  S.post(
    '/canteen/kitchen/:id/start',
    wrap(async req => {
      await needKitchen(req);
      const r = await run(
        `UPDATE canteen_orders SET kot_started_at=?, kot_by=? WHERE id=? AND tenant_id=? AND status='accepted' AND kot_started_at IS NULL`,
        now(),
        req.user.id,
        req.params.id,
        req.tenantId,
      );
      if (!r.changes) throw bad('This KOT was already started or is no longer in the kitchen. Please refresh.');
      return { ok: true };
    }),
  );

  // ---- inventory: raw stock (rice, oil, milk, gas …), every change kept with who and why ----
  const UNITS = INV_UNITS;
  const num = (v, what, min = 0) => {
    if (v === undefined || v === null || String(v).trim() === '') throw bad(`Enter the ${what}`);
    const n = Number(String(v).replace(/,/g, ''));
    if (!Number.isFinite(n) || n < min || n > 1e7) throw bad(`Enter a valid ${what}`);
    return Math.round(n * 1000) / 1000;
  };
  const invRow = r => ({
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
  S.get(
    '/canteen/inventory',
    wrap(async req => {
      await needCan(req, ...INV);
      const items = (await all('SELECT * FROM canteen_inv_items WHERE tenant_id=? ORDER BY active DESC, category NULLS LAST, name', req.tenantId)).map(invRow),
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
  const invFields = async (req, b, partial) => {
    const f = {};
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
  const invCat = async (tid, name) => {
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
        back = { day: 0, week: 6, month: 29 }[req.query.range] ?? 6;
      const from = addDays(today, -back),
        tz = a.tenant.timezone || 'Asia/Kolkata';
      const moves = (
        await all(
          `SELECT m.*, i.name item, i.unit, i.category FROM canteen_inv_moves m JOIN canteen_inv_items i ON i.id=m.item_id WHERE m.tenant_id=? AND m.created_at > ? ORDER BY m.created_at`,
          req.tenantId,
          new Date(Date.parse(from + 'T00:00:00Z') - 86400e3).toISOString(),
        )
      ).filter(m => dayOf(tz, new Date(m.created_at)) >= from);
      const by = {};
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
      const rows = Object.values(by).sort((x, y) => y.bought_paise - x.bought_paise || x.item.localeCompare(y.item));
      const by_category = Object.values(
        rows.reduce((m, r) => {
          const e = (m[r.category] ||= { category: r.category, bought_paise: 0, waste_paise: 0, items: 0 });
          e.bought_paise += r.bought_paise;
          e.waste_paise += r.waste_paise;
          e.items++;
          return m;
        }, {}),
      ).sort((x, y) => y.bought_paise - x.bought_paise);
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
          }, {}),
        ),
      };
    }),
  );
  // ---- inventory spreadsheets ----
  // every stock change as a spreadsheet: one row per change, oldest first, in the campus's own time; optional ?from=&to= (campus days), all time by default.
  // Quantity is signed (+ in, − used / wasted, a count is the difference it made); numbers stay numbers. The newest 20,000 changes at most.
  const INV_CSV_MAX = 20000,
    KIND_LABEL = { in: 'Stock in', use: 'Used', waste: 'Wasted', count: 'Count', return: 'Put back' },
    isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !Number.isNaN(Date.parse(v));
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
  // the stock as it is now: one row per item, in category order then name; its first six columns are the upload's, so it can be edited and uploaded back
  const statusOf = i => (i.qty <= 0 ? 'Out' : i.qty <= i.min_qty ? 'Low' : 'OK');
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
  // the reference files: an Excel template with dropdowns (units, this campus's categories and the usual ones) and the same rows as a CSV
  const invCatNames = async tid => {
    const seen = new Set(),
      out = [];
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
    const col = {};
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
      have = new Map();
    for (const i of items) if (!have.has(nameKey(i.name))) have.set(nameKey(i.name), i);
    const nAll = (await one('SELECT count(*)::int n FROM canteen_inv_items WHERE tenant_id=?', tid)).n;
    const seen = new Map(),
      newCats = new Map(),
      out = [],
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
      const ch = [],
        set = {};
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
          catId = new Map();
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
  S.post('/canteen/inventory/upload/preview', invUpload(true));
  S.post('/canteen/inventory/upload/import', invUpload(false));

  // ---- reports: collected orders ----
  S.get(
    '/canteen/report',
    wrap(async req => {
      const a = await needCan(req, 'reports'),
        today = dayOf(a.tenant.timezone);
      const back = { day: 0, week: 6, month: 29 }[req.query.range]; // a range is worked out on the campus's own calendar
      const from = back != null ? addDays(today, -back) : /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : addDays(today, -6),
        to = back != null ? today : /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : today;
      const rows = await all('SELECT * FROM canteen_orders WHERE tenant_id=? AND day>=? AND day<=? ORDER BY day, token_no', req.tenantId, from, to);
      const rt = await all(
        'SELECT r.*, o.token_no, o.name FROM canteen_ratings r JOIN canteen_orders o ON o.id=r.order_id WHERE r.tenant_id=? AND r.day>=? AND r.day<=? ORDER BY r.created_at DESC',
        req.tenantId,
        from,
        to,
      );
      const byItem = {};
      for (const r of rt) {
        const e = (byItem[r.item_name] ||= { name: r.item_name, n: 0, sum: 0, low: 0 });
        e.n++;
        e.sum += r.stars;
        if (r.stars <= 2) e.low++;
      }
      const feedback = {
        count: rt.length,
        orders: new Set(rt.map(r => r.order_id)).size,
        avg: rt.length ? Math.round((rt.reduce((x, r) => x + r.stars, 0) / rt.length) * 10) / 10 : null,
        items: Object.values(byItem)
          .map(e => ({ name: e.name, ratings: e.n, avg: Math.round((e.sum / e.n) * 10) / 10, low: e.low }))
          .sort((x, y) => x.avg - y.avg || y.ratings - x.ratings),
        comments: rt
          .filter(r => r.comment)
          .slice(0, 20)
          .map(r => ({ item: r.item_name, stars: r.stars, comment: r.comment, token: tokenLabel(r.token_no), name: r.name, day: r.day })),
        notes: rows
          .filter(o => o.feedback_note)
          .sort((x, y) => (y.rated_at || '').localeCompare(x.rated_at || ''))
          .slice(0, 20)
          .map(o => ({ note: o.feedback_note, token: tokenLabel(o.token_no), name: o.name, day: o.day })),
      };
      const done = rows.filter(o => o.status === 'collected'),
        items = {},
        cats = {},
        hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, orders: 0, paise: 0 })),
        kinds = {};
      const catNow = Object.fromEntries(
        (await all('SELECT i.id, c.name FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=?', req.tenantId)).map(
          r => [r.id, r.name],
        ),
      );
      const hourOf = iso =>
        +new Intl.DateTimeFormat('en-GB', { timeZone: a.tenant.timezone || 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
      let discount = 0;
      for (const o of done) {
        const h = hours[hourOf(o.created_at)];
        h.orders++;
        h.paise += o.total_paise;
        for (const it of JSON.parse(o.items)) {
          const e = (items[it.name] ||= { name: it.name, category: it.category || catNow[it.id] || 'No category', qty: 0, paise: 0, discount_paise: 0 });
          e.qty += it.qty;
          e.paise += it.qty * it.price_paise;
          const c = (cats[e.category] ||= { category: e.category, qty: 0, paise: 0 });
          c.qty += it.qty;
          c.paise += it.qty * it.price_paise;
          if (it.mrp_paise) {
            const off = (it.mrp_paise - it.price_paise) * it.qty;
            discount += off;
            e.discount_paise += off;
            const k = (kinds[it.deal] ||= { kind: it.deal, name: DEAL_KINDS[it.deal] || it.deal, qty: 0, paise: 0, discount_paise: 0 });
            k.qty += it.qty;
            k.paise += it.qty * it.price_paise;
            k.discount_paise += off;
          }
        }
      }
      const per = {};
      for (const o of done) if (o.email) per[o.email] = (per[o.email] || 0) + 1;
      const days = [];
      for (let d = from; d <= to && days.length < 92; d = addDays(d, 1)) {
        const x = done.filter(o => o.day === d);
        days.push({
          day: d,
          orders: x.length,
          paise: x.reduce((s, o) => s + o.total_paise, 0),
          rejected: rows.filter(o => o.day === d && o.status === 'rejected').length,
        });
      }
      const prep = done.filter(o => o.accepted_at && o.ready_at).map(o => (Date.parse(o.ready_at) - Date.parse(o.accepted_at)) / 6e4);
      const revenue = done.reduce((s, o) => s + o.total_paise, 0),
        taken = rows.filter(o => o.pay_status === 'paid' && !['rejected', 'cancelled'].includes(o.status));
      return {
        tz: a.tenant.timezone || 'Asia/Kolkata',
        today,
        from,
        to,
        feedback,
        collected: done.length,
        revenue_paise: revenue,
        aov_paise: done.length ? Math.round(revenue / done.length) : 0,
        discount_paise: discount,
        customers: Object.keys(per).length,
        repeat_customers: Object.values(per).filter(n => n > 1).length,
        pickups: done.filter(o => o.fulfil !== 'delivery').length,
        delivery_fee_paise: done.reduce((s, o) => s + (o.delivery_fee_paise || 0), 0),
        hours: hours.filter(h => h.orders),
        categories: Object.values(cats).sort((x, y) => y.paise - x.paise),
        items_all: Object.values(items).sort((x, y) => y.paise - x.paise),
        deals: Object.values(kinds),
        rejected: rows.filter(o => o.status === 'rejected').length,
        cancelled: rows.filter(o => o.status === 'cancelled').length,
        sla: (() => {
          const pr = payOf(a.tenant),
            dl = done.filter(o => o.fulfil === 'delivery' && o.out_at && o.collected_at).map(o => (Date.parse(o.collected_at) - Date.parse(o.out_at)) / 6e4);
          return {
            prep_target: pr.prep_sla_min,
            delivery_target: pr.delivery_sla_min,
            prep_total: prep.length,
            prep_on_time: prep.filter(m => m <= pr.prep_sla_min).length,
            delivery_total: dl.length,
            delivery_on_time: dl.filter(m => m <= pr.delivery_sla_min).length,
            avg_delivery_min: dl.length ? Math.round(dl.reduce((x, y) => x + y, 0) / dl.length) : null,
          };
        })(),
        avg_prep_min: prep.length ? Math.round(prep.reduce((x, y) => x + y, 0) / prep.length) : null,
        reasons: Object.entries(rows.filter(o => o.status === 'rejected').reduce((m, o) => ((m[o.reject_reason] = (m[o.reject_reason] || 0) + 1), m), {}))
          .map(([reason, count]) => ({ reason, count }))
          .sort((x, y) => y.count - x.count)
          .slice(0, 8),
        top: Object.values(items)
          .sort((x, y) => y.qty - x.qty)
          .slice(0, 15),
        days,
        cash_paise: taken.filter(o => (o.pay_mode || 'cash') === 'cash').reduce((s, o) => s + o.total_paise, 0),
        upi_paise: taken.filter(o => o.pay_mode === 'upi').reduce((s, o) => s + o.total_paise, 0), // money taken: paid and not refunded, like the cash drawer
        deliveries: done.filter(o => o.fulfil === 'delivery').length,
        not_paid: rows.filter(o => o.reject_reason === 'Not paid in time').length,
        refunds: rows
          .filter(o => o.status === 'rejected' && ['paid', 'claimed'].includes(o.pay_status))
          .map(o => ({ token: tokenLabel(o.token_no), day: o.day, name: o.name, paise: o.total_paise, mode: o.pay_mode, ref: o.upi_ref })),
        channels: ['online', 'counter'].map(c => {
          const x = done.filter(o => (o.channel || 'online') === c);
          return { channel: c, orders: x.length, paise: x.reduce((s, o) => s + o.total_paise, 0) };
        }),
        staff: await (async () => {
          const paid = rows.filter(o => o.pay_status === 'paid' && o.paid_by && o.status !== 'rejected'),
            by = {};
          for (const o of paid) {
            const e = (by[o.paid_by] ||= { id: o.paid_by, orders: 0, cash_paise: 0, upi_paise: 0, counter: 0 });
            e.orders++;
            e[o.pay_mode === 'upi' ? 'upi_paise' : 'cash_paise'] += o.total_paise;
            if (o.channel === 'counter') e.counter++;
          }
          const names = Object.fromEntries((await all('SELECT id, name FROM users WHERE id = ANY(?::text[])', Object.keys(by))).map(u => [u.id, u.name]));
          return Object.values(by)
            .map(e => ({ ...e, name: names[e.id] || 'Someone' }))
            .sort((x, y) => y.cash_paise + y.upi_paise - (x.cash_paise + x.upi_paise));
        })(),
        reprints: rows.reduce((s, o) => s + Math.max(0, (o.bill_prints || 0) - 1), 0),
      };
    }),
  );
  // every order in the period as a spreadsheet (one row per order)
  S.get('/canteen/orders.csv', async (req, res, next) => {
    try {
      const a = await needCan(req, 'reports_csv'),
        today = dayOf(a.tenant.timezone);
      const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : addDays(today, -6),
        to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : today;
      const rows = await all('SELECT * FROM canteen_orders WHERE tenant_id=? AND day>=? AND day<=? ORDER BY day, token_no', req.tenantId, from, to);
      const q = v => {
        const t = String(v ?? '');
        return /[",\n]/.test(t) || /^[=+\-@]/.test(t) ? `"${t.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : t;
      };
      const ist = iso => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: a.tenant.timezone || 'Asia/Kolkata' }) : '');
      const head = [
        'Day',
        'Order',
        'Status',
        'Name',
        'Email',
        'Phone',
        'Items',
        'Qty',
        'Discount (₹)',
        'Delivery fee (₹)',
        'Total (₹)',
        'Payment',
        'Paid',
        'UTR',
        'Pickup / delivery',
        'Deliver to',
        'Placed',
        'Paid at',
        'Ready',
        'Done',
        'Reason',
      ];
      const lines = rows.map(o => {
        const it = JSON.parse(o.items),
          sh = pub(o);
        return [
          o.day,
          tokenLabel(o.token_no),
          sh.status_text,
          o.name,
          o.email,
          o.phone,
          it.map(i => `${i.qty} x ${i.name}`).join('; '),
          it.reduce((n, i) => n + i.qty, 0),
          (it.reduce((n, i) => n + ((i.mrp_paise || i.price_paise) - i.price_paise) * i.qty, 0) / 100).toFixed(2),
          ((o.delivery_fee_paise || 0) / 100).toFixed(2),
          (o.total_paise / 100).toFixed(2),
          o.pay_mode === 'upi' ? 'UPI' : 'Cash',
          o.pay_status === 'paid' ? 'Yes' : 'No',
          o.upi_ref,
          o.fulfil === 'delivery' ? 'Delivery' : 'Pickup',
          o.deliver_to,
          ist(o.created_at),
          ist(o.paid_at),
          ist(o.ready_at),
          ist(o.collected_at || o.closed_at),
          o.reject_reason,
        ]
          .map(q)
          .join(',');
      });
      res
        .set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="canteen-orders-${from}-to-${to}.csv"` })
        .send('\ufeff' + [head.join(','), ...lines].join('\r\n'));
    } catch (e) {
      next(e);
    }
  });
}
