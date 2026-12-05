// Canteen: students order food from a campus link and collect it at the counter with a token (#047).
// The super admin switches the canteen on for a campus and picks one or two desk providers as canteen managers.
// Managers build the menu, open the canteen for the day (sold-out per item), accept or reject orders (a reason is
// required), mark them ready and then collected; collected orders feed the canteen reports.
// Students browse without logging in; the first order on a device verifies their email with a one-time code.
// This file: the canteen's tables and its rules (prices, stock, tokens, payments, printing). The routes are in the
// other files of this folder; canteen.js wires them in, from server.js, with one call.
import crypto from 'node:crypto';
import { campusOn, ITEM_EMOJIS } from '../../../public/shared.js';
// qrcode is loaded only when a QR code is asked for: if the package is missing (npm ci not run after a deploy),
// only the QR image fails, with a clear message, and the rest of ONE Desk keeps running
let qrLib = null;
export const qrSvg = async text => {
  if (!qrLib) {
    try {
      qrLib = (await import('qrcode')).default;
    } catch {
      console.error('QR code: the "qrcode" package is not installed. Run: npm ci --omit=dev');
      const e: Obj = new Error('QR codes need the qrcode package. Run npm ci on the server.');
      e.status = 503;
      e.code = 'QR_MISSING';
      throw e;
    }
  }
  return qrLib.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0F172A', light: '#FFFFFF' } });
};
import { pool, one, all, run, uid, now, tx } from '../../db.ts';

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
-- dine-in tables: occupied_since is set when a dine-in order takes the table and cleared when staff free it (see tables.js)
CREATE TABLE IF NOT EXISTS canteen_tables (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, seats INT DEFAULT 4,
  area TEXT, active INT DEFAULT 1, sort_order INT DEFAULT 0, occupied_since TEXT, created_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS ctab_name ON canteen_tables (tenant_id, lower(name));
ALTER TABLE canteen_orders ADD COLUMN IF NOT EXISTS table_id TEXT;
CREATE INDEX IF NOT EXISTS cord_table ON canteen_orders (table_id, created_at) WHERE table_id IS NOT NULL;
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
export const NEXT = {
  placed: ['accepted', 'rejected'],
  accepted: ['ready', 'rejected'],
  ready: ['collected', 'out', 'rejected'],
  out: ['collected', 'rejected'],
}; // ready/out → rejected: never collected
export const LIVE = "('placed','accepted','ready','out')";
// Payments and delivery, per campus. Defaults: cash only, pickup only, 20 minutes to pay.
export const PAY_DEFAULT = {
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
export const FLOORS = ['Ground floor', '1st floor', '2nd floor', '3rd floor', '4th floor', '5th floor', '6th floor'];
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
export const stations = new Map<any, any>(),
  STATION_MS = 25000;
export const stationOn = (tid, role) => Date.now() - (stations.get(tid + ':' + role) || 0) < STATION_MS;
// a KOT asked for by hand goes to the kitchen printer, unless the campus prints KOTs at the counter
export const kotRole = (pr, tid) => (pr.auto_kot ? 'kitchen' : pr.kot_at_counter ? 'counter' : stationOn(tid, 'kitchen') ? 'kitchen' : 'counter');
// the next number of a series; the first one of a series starts after what the orders already have
export const nextNo = async (tid, k, seedSql, ...seed) =>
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
export const again = async fn => {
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
export const r3 = n => Math.round(n * 1000) / 1000;
// what an order takes from the store: per stock item, the recipe quantity times the plates
export const needsOf = async (tid, items0) => {
  const items = items0.flatMap(i => (Array.isArray(i.parts) && i.parts.length ? i.parts.map(p => ({ id: p.id, name: p.name, qty: p.qty * i.qty })) : [i])); // a combo: its parts' recipes
  const ids = [...new Set(items.map(i => String(i.id)))],
    m = new Map<any, any>();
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
export const portionsLeft = async tid => {
  const m: Obj = {};
  for (const r of await all(
    'SELECT r.item_id, r.qty need, i.qty have FROM canteen_recipes r JOIN canteen_inv_items i ON i.id=r.inv_id AND i.active=1 WHERE r.tenant_id=?',
    tid,
  ))
    m[r.item_id] = Math.min(m[r.item_id] ?? Infinity, Math.max(0, Math.floor((r.have + 1e-9) / r.need)));
  return m;
};
export const UPI_ID = /^[\w.\-]{2,60}@[A-Za-z][\w.\-]{1,40}$/,
  UTR = /^[A-Za-z0-9]{6,30}$/;
export const upiLink = (p, o) =>
  `upi://pay?${new URLSearchParams({ pa: p.upi_id, pn: p.upi_name || 'Canteen', am: (o.total_paise / 100).toFixed(2), cu: 'INR', tn: `Canteen order ${tokenLabel(o.token_no)}` })}`;
export const DEAL_KINDS = { discount: 'Discount', flash: 'Flash sale', eod: 'End-of-day sale' };
// an item's live deal and the price a student pays now
export const dealOf = it =>
  it.deal_pct > 0 && it.deal_kind && (!it.deal_until || it.deal_until > new Date().toISOString())
    ? { pct: it.deal_pct, kind: it.deal_kind, until: it.deal_until }
    : null;
export const priceNow = it => {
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
  ['tables', 'Dine-in tables: see who sits where, free a table', 'Tables'],
  ['menu_items', 'Add, edit and remove items and prices', 'Menu'],
  ['menu_photos', 'Item photos & emoji', 'Menu'],
  ['menu_categories', 'Menu categories', 'Menu'],
  ['menu_deals', 'Deals: item deals, sale on everything, end deals', 'Menu'],
  ['menu_upload', 'Upload / download the menu file', 'Menu'],
  ['settings_name', 'Canteen name', 'Settings'],
  ['settings_hours', 'Canteen timings', 'Settings'],
  ['settings_payments', 'Payments, delivery and printing', 'Settings'],
  ['settings_print', 'Kitchen sections and printers', 'Settings'],
  ['settings_tables', 'Set up dine-in tables (add, rename, seats, switch off)', 'Settings'],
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
export const FKEYS = FEATURES.map(f => f[0]),
  FWITH = p => FKEYS.filter(f => f.startsWith(p));
export const JOBS = {
  manager: FKEYS,
  counter: ['pos', 'print_bill', 'orders', 'pay', 'reject', 'ready', 'handover', 'openclose', 'stock', 'tables'],
  kitchen: ['kitchen', 'kitchen_out', 'stock', 'ready'],
  owner: ['reports', 'reports_csv', 'inv_reports'],
  inventory: FWITH('inv_'),
};
// settings saved before the fine features (a plain list of the 9 old keys) open up to the actions each old key covered
const OLD = {
  pos: ['pos', 'print_bill', 'tables'],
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
export const permList = s => {
  try {
    const p = JSON.parse(s || 'null');
    if (Array.isArray(p)) return [...new Set(p.flatMap(f => OLD[f] || []))];
    if (p && Array.isArray(p.f)) return p.f.filter(f => FKEYS.includes(f));
  } catch {
    /* default */
  }
  return null;
};
export const JOBK = Object.keys(JOBS),
  sameSet = (a, b) => [...a].sort().join() === [...b].sort().join();
// the extra jobs a person works besides their main one
export const alsoOf = row => {
  try {
    const l = JSON.parse(row?.also || 'null');
    return Array.isArray(l) ? [...new Set(l.filter(j => JOBK.includes(j) && j !== (row.kind || 'manager')))] : [];
  } catch {
    return [];
  }
};
const jobsOf = row => (row ? [row.kind || 'manager', ...alsoOf(row)] : []);
// a person's default features: everything any of their jobs gives
export const defaultsOf = jobs => FKEYS.filter(f => jobs.some(j => (JOBS[j] || []).includes(f)));
export const permsOf = row => {
  if (!row) return [];
  return permList(row.perms) || defaultsOf(jobsOf(row));
};
// the roles a person can switch between, read from the features they have (so custom ticks count too)
export const rolesOf = can => {
  const inv = FWITH('inv_').filter(f => can[f]);
  return [
    (can.pos || can.orders) && 'counter',
    can.kitchen && 'kitchen',
    inv.length && !(can.reports && inv.every(f => f === 'inv_reports')) && 'inventory',
    can.reports && 'owner',
    [...FWITH('menu_'), ...FWITH('settings_')].some(f => can[f]) && 'manager',
  ].filter(Boolean);
};
export const MAX_KITCHEN = 10,
  MAX_MANAGERS = 2,
  MAX_LINES = 30,
  MAX_QTY = 20,
  MAX_OPEN_PER_DEVICE = 3,
  OTP_MIN = 10,
  DEVICE_DAYS = 180;
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const str = (v, max) =>
  String(v ?? '')
    .trim()
    .slice(0, max);
export const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const rupees = p => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);
export const tokenLabel = n => '#' + String(n).padStart(3, '0');
export const dayOf = (tz, d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Kolkata' }).format(d);
export const canteenName = tn => tn.canteen_name || `${tn.name} Canteen`;
export const canteenLive = tn => !!tn?.canteen_on && campusOn(tn, 'canteen'); // Canteen → Set up on, and the campus has Canteen on (Tenants → Features)
export const isOpen = tn => canteenLive(tn) && tn.canteen_open_day === dayOf(tn.timezone); // opened by a manager today
// Timings: serving hours, days and last-order cut-off set by the managers. No timings saved = no time limit.
export const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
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
export const toMin = hm => +hm.slice(0, 2) * 60 + +hm.slice(3);
const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
// What students see: can they order now, and why not
export function stateOf(tn): Obj {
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
    // each menu: 'auto' (by its times), 'on' (switched on by hand) or 'off' (switched off by hand: its items wait)
    now = menus.filter(m => m.mode === 'on' || (m.mode !== 'off' && inWin(min, m.from, m.to))),
    timed = new Set(menus.flatMap(m => m.items)),
    on = new Set(now.flatMap(m => m.items)),
    later = menus
      .filter(m => !now.includes(m) && m.mode !== 'off')
      .sort((x, y) => ((toMin(x.from) - min + 1440) % 1440) - ((toMin(y.from) - min + 1440) % 1440));
  return {
    menus,
    now: now.map(m => ({ id: m.id, name: m.name, from: m.from, to: m.to, mode: m.mode || 'auto' })),
    next: later[0] ? { id: later[0].id, name: later[0].name, from: later[0].from, to: later[0].to } : null,
    off: id => timed.has(id) && !on.has(id), // on a time menu, and none of its menus is running now
    of: id => menus.filter(m => m.items.includes(id)).map(m => m.name),
    min,
  };
}
// the key of a menu's current run, so its start puts items back in stock once: by its times (a run after midnight began
// yesterday), or one run per day while it is switched on by hand
export const runKey = (m, t, today) => (m.mode === 'on' ? `${today}:${m.id}:on` : `${toMin(m.from) > t.min ? addDays(today, -1) : today}:${m.id}`);
export const MENU_MODES = ['auto', 'on', 'off'];
export const addDays = (ymd, n) => {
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
export const csvCell = (v, text) => {
  let s = String(v ?? '');
  if (text && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export const unq = s => (/^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s);
// minutes left on a running deal as the file writes them (5 to 1440, what the upload accepts)
export const dealMinutesLeft = until => Math.min(1440, Math.max(5, Math.ceil((Date.parse(until) - Date.now()) / 6e4)));
// The rules for an item's own fields, shared by Add / Edit item and the menu upload (no database: the category is checked by the caller).
// Returns { f } with the columns to save, or { error } with the message a manager sees.
export function itemRules(b, partial) {
  const f: Obj = {};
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
export const MAX_UPLOAD_ROWS = 500,
  MAX_UPLOAD_COLS = 50,
  MAX_UPLOAD_BYTES = 5 * 1024 * 1024,
  MAX_ITEMS = 500,
  MAX_CATS = 50;
// an .xlsx is unpacked, counted and read in a small worker, one at a time (xlsx-worker.js): one cell at XFD200000 in a 1.5 KB file would otherwise take all the memory
export const XLSX_WORKER_MB = 48,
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
export function uploadRow(r): Obj {
  const t = k => String(r?.[k] ?? '').trim(),
    b: Obj = { name: unq(t('name')), price: t('price') };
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
export function parseCsv(text) {
  const head = text.slice(0, text.search(/\r|\n|$/)).replace(/"[^"]*"/g, ''),
    delim = [',', ';', '\t'].reduce((a, d) => (head.split(d).length > head.split(a).length ? d : a), ',');
  const recs: any[] = [];
  let row: any[] = [],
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
  const strs: any[] = [],
    sIdx = new Map<any, any>(),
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
  const rowXml = (cells, r, head?) => `<row r="${r}">${cells.map((v, c) => cell(colName(c) + r, v, head ? 1 : style(cols[c] || {}))).join('')}</row>`;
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
export const INV_SYN = {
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
export function invUploadRow(r): Obj {
  const t = k => String(r?.[k] ?? '').trim(),
    name = unq(t('name')).replace(/\s+/g, ' ').slice(0, 80);
  if (!name) return { error: 'Item name is empty' };
  const unit = invUnit(t('unit'));
  if (!t('unit')) return { error: `Unit is empty: use one of ${INV_UNITS.join(', ')}` };
  if (!unit) return { error: `Unit “${t('unit').slice(0, 20)}” is not one we use: pick one of ${INV_UNITS.join(', ')}` };
  const f: Obj = { name, unit, category: unq(t('category')).replace(/\s+/g, ' ').slice(0, 40) };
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
export const plainNum = (n, dp?) => {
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
export const csvLine = cells => cells.map(([v, text]) => csvCell(v, text)).join(',');
