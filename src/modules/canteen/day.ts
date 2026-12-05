import { one, run } from '../../db.ts';
import { LIVE, dayOf, syncSoldOut } from './core.ts';
import { S, wrap } from './ctx.ts';
import { needCan } from './access.ts';
import { freeAll } from './tables.ts';

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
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
      await freeAll(req.tenantId); // closing for the day frees every table
      const p = await one(`SELECT count(*) n FROM canteen_orders WHERE tenant_id=? AND status IN ${LIVE}`, req.tenantId);
      return { open: false, pending: p.n };
    }),
  );
}
