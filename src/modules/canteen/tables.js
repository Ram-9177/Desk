import { all, now, one, run, uid } from '../../db.js';
import { str, tokenLabel } from './core.js';
import { HttpErr, S, bad, wrap } from './ctx.js';
import { needCan } from './access.js';

// ---- dine-in tables ----
// A table is set up once (name, seats, area). It is occupied from the moment a dine-in order is placed on it until staff free
// it (or the canteen closes for the day). Seating is one statement that only succeeds on a free table, so two orders can never
// take the same table at once; a party ordering more joins its own table on purpose (staff only). A table whose orders were
// all rejected or cancelled is free again by itself (after a short hold, so an order being placed right now keeps it).
export const MAX_TABLES = 200;
const HOLD_MS = 2 * 60e3; // a table just taken stays taken while its first order is being saved
// an order holds its table when the canteen stands behind it (paid, or accepted by staff, or from the counter), or while it
// is new (UNCONFIRMED_MS): a student's order with an unchecked or made-up UPI reference cannot keep a table for ever
const UNCONFIRMED_MS = 15 * 60e3;
const LIVE_SINCE = `EXISTS (SELECT 1 FROM canteen_orders o WHERE o.table_id=t.id AND o.created_at>=t.occupied_since AND o.status NOT IN ('rejected','cancelled')
  AND (o.pay_status='paid' OR o.channel='counter' OR o.status<>'placed' OR o.created_at > ?))`;
// occupied: taken a moment ago, or there is an order on it since it was taken
const OCCUPIED = `(t.occupied_since IS NOT NULL AND (t.occupied_since > ? OR ${LIVE_SINCE}))`;
const holdEdge = () => new Date(Date.now() - HOLD_MS).toISOString();
const newEdge = () => new Date(Date.now() - UNCONFIRMED_MS).toISOString();

// every table of a campus with whether it is free; with orders = the open bill of each occupied table
export async function tablesOf(tenantId, { orders = false, activeOnly = false } = {}) {
  const rows = await all(
    `SELECT t.*, ${OCCUPIED} AS busy FROM canteen_tables t WHERE t.tenant_id=? ${activeOnly ? 'AND t.active=1' : ''} ORDER BY t.sort_order, t.area NULLS FIRST, t.name`,
    holdEdge(),
    newEdge(),
    tenantId,
  );
  const bills = {};
  if (orders) {
    const busy = rows.filter(t => t.busy);
    if (busy.length)
      for (const o of await all(
        `SELECT o.id, o.table_id, o.token_no, o.status, o.total_paise, o.pay_status, o.channel, o.name, o.created_at FROM canteen_orders o JOIN canteen_tables t ON t.id=o.table_id
          WHERE t.tenant_id=? AND t.occupied_since IS NOT NULL AND o.created_at>=t.occupied_since AND o.status NOT IN ('rejected','cancelled') ORDER BY o.created_at`,
        tenantId,
      ))
        (bills[o.table_id] ||= []).push({ ...o, token: tokenLabel(o.token_no) });
  }
  return rows.map(t => ({
    id: t.id,
    name: t.name,
    seats: t.seats,
    area: t.area || '',
    active: !!t.active,
    status: !t.active ? 'off' : t.busy ? 'occupied' : 'free',
    since: t.busy ? t.occupied_since : null,
    ...(orders
      ? {
          orders: bills[t.id] || [],
          total_paise: (bills[t.id] || []).reduce((s, o) => s + o.total_paise, 0),
          serving: (bills[t.id] || []).some(o => ['placed', 'accepted', 'ready'].includes(o.status)),
        }
      : {}),
  }));
}
// take a table for a new dine-in order. join = the same party orders more (staff only): the table must already be theirs.
// Returns { table, took } — took is the time it was taken, to give it back if the order then fails.
export async function seatTable(tenantId, tableId, { join = false } = {}) {
  const t = await one('SELECT * FROM canteen_tables WHERE id=? AND tenant_id=?', String(tableId || ''), tenantId);
  if (!t) throw bad('Pick a table from the list');
  if (!t.active) throw bad(`Table ${t.name} is not in use right now. Pick another table.`);
  const at = now();
  const took = await one(
    `UPDATE canteen_tables t SET occupied_since=? WHERE t.id=? AND t.tenant_id=? AND t.active=1 AND NOT ${OCCUPIED} RETURNING t.*`,
    at,
    t.id,
    tenantId,
    holdEdge(),
    newEdge(),
  );
  if (took) return { table: took, took: at };
  if (join) return { table: t, took: null }; // occupied, and staff say it is the same party
  throw new HttpErr(409, 'TABLE_TAKEN', `Table ${t.name} is occupied. Pick a free table, or free it first if the guests have left.`);
}
// the order could not be saved after all: give the table back (only if nothing else has happened on it since)
export const unseat = (tableId, took) =>
  took ? run('UPDATE canteen_tables SET occupied_since=NULL WHERE id=? AND occupied_since=?', tableId, took).catch(() => {}) : null;
export const freeAll = tenantId => run('UPDATE canteen_tables SET occupied_since=NULL WHERE tenant_id=? AND occupied_since IS NOT NULL', tenantId);

const fields = b => {
  const f = {};
  if (b.name !== undefined) {
    f.name = str(b.name, 20);
    if (!f.name) throw bad('Give the table a name or number, like 4 or T4');
  }
  if (b.seats !== undefined) {
    f.seats = Math.floor(Number(b.seats));
    if (!(f.seats >= 1 && f.seats <= 50)) throw bad('Seats must be 1 to 50');
  }
  if (b.area !== undefined) f.area = str(b.area, 30) || null;
  if (b.active !== undefined) f.active = b.active ? 1 : 0;
  if (b.sort_order !== undefined) f.sort_order = Math.floor(Number(b.sort_order)) || 0;
  return f;
};
const dup = e => {
  if (e.code === '23505') throw bad('There is already a table with that name');
  throw e;
};

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  // the floor: every table, free or occupied, with what is on each occupied table's bill
  S.get(
    '/canteen/tables',
    wrap(async req => {
      await needCan(req, 'tables', 'settings_tables', 'pos', 'orders');
      return { tables: await tablesOf(req.tenantId, { orders: true }) };
    }),
  );
  S.post(
    '/canteen/tables',
    wrap(async req => {
      await needCan(req, 'settings_tables');
      const b = req.body || {},
        many = Math.floor(Number(b.count)) || 0;
      if ((await one('SELECT count(*)::int n FROM canteen_tables WHERE tenant_id=?', req.tenantId)).n + Math.max(1, many) > MAX_TABLES)
        throw bad(`At most ${MAX_TABLES} tables`);
      // quick set up: count tables named 1…n (after the highest number already there)
      if (many) {
        if (many > 100) throw bad('Add at most 100 tables at a time');
        const seats = fields({ seats: b.seats ?? 4 }).seats,
          area = str(b.area, 30) || null,
          names = new Set((await all('SELECT lower(name) n FROM canteen_tables WHERE tenant_id=?', req.tenantId)).map(r => r.n)),
          made = [];
        for (let i = 1; made.length < many; i++)
          if (!names.has(String(i))) {
            const t = { id: uid(), tenant_id: req.tenantId, name: String(i), seats, area, active: 1, sort_order: i, created_at: now() };
            await run(`INSERT INTO canteen_tables (${Object.keys(t).join(',')}) VALUES (${Object.keys(t).map(() => '?')})`, ...Object.values(t)).catch(dup);
            made.push(t.name);
          }
        return { added: made };
      }
      const f = fields({ seats: 4, ...b });
      if (!f.name) throw bad('Give the table a name or number, like 4 or T4');
      const t = { id: uid(), tenant_id: req.tenantId, active: 1, sort_order: 0, created_at: now(), ...f };
      await run(`INSERT INTO canteen_tables (${Object.keys(t).join(',')}) VALUES (${Object.keys(t).map(() => '?')})`, ...Object.values(t)).catch(dup);
      return { table: t };
    }),
  );
  S.patch(
    '/canteen/tables/:id',
    wrap(async req => {
      await needCan(req, 'settings_tables');
      const f = fields(req.body || {});
      if (!Object.keys(f).length) throw bad('Nothing to change');
      const r = await one(
        `UPDATE canteen_tables SET ${Object.keys(f)
          .map(k => k + '=?')
          .join(', ')} WHERE id=? AND tenant_id=? RETURNING id`,
        ...Object.values(f),
        req.params.id,
        req.tenantId,
      ).catch(dup);
      if (!r) throw new HttpErr(404, 'No such table');
      return { ok: true };
    }),
  );
  S.delete(
    '/canteen/tables/:id',
    wrap(async req => {
      await needCan(req, 'settings_tables');
      const t = (await tablesOf(req.tenantId)).find(x => x.id === req.params.id);
      if (!t) throw new HttpErr(404, 'No such table');
      if (t.status === 'occupied') throw bad(`Table ${t.name} is occupied. Free it first.`);
      await run('DELETE FROM canteen_tables WHERE id=? AND tenant_id=?', t.id, req.tenantId); // its past orders keep the table's name
      return { ok: true };
    }),
  );
  // the guests have left: the table is free for the next ones (its orders stay as they are)
  S.post(
    '/canteen/tables/:id/free',
    wrap(async req => {
      await needCan(req, 'tables', 'settings_tables');
      const r = await one('UPDATE canteen_tables SET occupied_since=NULL WHERE id=? AND tenant_id=? RETURNING name', req.params.id, req.tenantId);
      if (!r) throw new HttpErr(404, 'No such table');
      return { ok: true, name: r.name };
    }),
  );
}
