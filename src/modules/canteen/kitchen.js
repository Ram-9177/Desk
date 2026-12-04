import { all, now, run } from '../../db.js';
import { canteenName, payOf, printCfg } from './core.js';
import { S, bad, wrap } from './ctx.js';
import { needKitchen } from './access.js';
import { pub } from './kit.js';
import { slipsOf } from './printers.js';

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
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
}
