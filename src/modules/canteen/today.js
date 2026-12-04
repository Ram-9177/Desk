import { one } from '../../db.js';
import { tablesOf } from './tables.js';
import { LIVE, dayOf, isOpen } from './core.js';
import { S, wrap } from './ctx.js';
import { access } from './access.js';

// ---- today at a glance (the Home strip and the top of the canteen screen) ----
// One small answer with only what this person may see: a cashier gets the queue, not the money; the owner gets the money;
// a storekeeper gets the low stock; whoever looks after tables gets the floor. Nothing here is a list of orders or people.
export function register() {
  S.get(
    '/canteen/today',
    wrap(async req => {
      const a = await access(req),
        can = a.can || {};
      if (!a.tenant || !Object.values(can).some(Boolean)) return { on: false };
      const tn = a.tenant,
        day = dayOf(tn.timezone),
        out = { on: true, open: isOpen(tn), day };
      if (can.orders || can.pos || can.kitchen) {
        const q = await one(
          `SELECT count(*) FILTER (WHERE status='placed') waiting, count(*) FILTER (WHERE status='accepted') cooking,
                  count(*) FILTER (WHERE status='ready') ready, count(*) FILTER (WHERE status='out') out
             FROM canteen_orders WHERE tenant_id=? AND status IN ${LIVE}`,
          tn.id,
        );
        out.queue = { waiting: q.waiting, cooking: q.cooking, ready: q.ready, out: q.out };
      }
      if (can.reports) {
        const s = await one(
          `SELECT count(*) n, coalesce(sum(total_paise),0) paise FROM canteen_orders
            WHERE tenant_id=? AND day=? AND pay_status='paid' AND status NOT IN ('rejected','cancelled')`,
          tn.id,
          day,
        );
        out.sales = { orders: s.n, paise: s.paise };
      }
      if (Object.keys(can).some(k => k.startsWith('inv_') && can[k])) {
        const l = await one('SELECT count(*) n FROM canteen_inv_items WHERE tenant_id=? AND active=1 AND qty<=min_qty', tn.id);
        out.low_stock = l.n;
      }
      if (can.tables || can.settings_tables) {
        const t = await tablesOf(tn.id, { activeOnly: true });
        if (t.length) out.tables = { total: t.length, busy: t.filter(x => x.status === 'occupied').length };
      }
      return out;
    }),
  );
}
