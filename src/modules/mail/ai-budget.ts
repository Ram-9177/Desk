import { all } from '../../db.ts';
import { S, bad, wrap } from './ctx.ts';
import { audit, json, putSet } from './setup.ts';
import { needAdmin } from './access.ts';
import { boxLimit, budget, month, spentMonth } from './ai-spend.ts';

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  // the budget screen (super admin): this month, per mailbox (all campuses: one AI key serves them all), per use
  S.get(
    '/maildesk/ai-budget',
    wrap(async req => {
      await needAdmin(req);
      const b = await budget(),
        m = month();
      const boxes = await all(
        `SELECT c.id, c.address, c.display_name, c.mode, n.code campus FROM mail.channels c JOIN tenants n ON n.id=c.tenant_id ORDER BY n.code, c.address`,
      );
      const rows = await all(
        'SELECT channel_id, purpose, sum(calls)::int calls, sum(cost_usd)::float cost, sum(tokens_in)::bigint tin, sum(tokens_out)::bigint tout FROM mail.ai_spend WHERE month=? GROUP BY channel_id, purpose',
        m,
      );
      const by = (id, p?) => rows.filter(r => r.channel_id === id && (!p || r.purpose === p));
      const providers = (await all("SELECT name, config, active FROM mail.integrations WHERE kind='ai' ORDER BY priority")).map(r => {
        const c = json(r.config, {});
        return { name: r.name, model: c.model, active: !!r.active, priced: c.priceIn != null && c.priceOut != null };
      });
      const avg = p => {
        const x = rows.filter(r => r.purpose === p),
          calls = x.reduce((a, r) => a + r.calls, 0);
        return calls ? x.reduce((a, r) => a + Number(r.cost), 0) / calls : null;
      };
      return {
        ...b,
        month: m,
        spent: await spentMonth(),
        providers,
        avg_cost: { sort: avg('sort'), draft: avg('draft'), check: avg('check') },
        mailboxes: await Promise.all(
          boxes.map(async c => ({
            ...c,
            limit: await boxLimit(b, c.id),
            spent: by(c.id).reduce((a, r) => a + Number(r.cost), 0),
            uses: Object.fromEntries(['sort', 'draft', 'check'].map(p => [p, by(c.id, p).reduce((a, r) => a + r.calls, 0)])),
          })),
        ),
      };
    }),
  );
  S.put(
    '/maildesk/ai-budget',
    wrap(async req => {
      await needAdmin(req);
      const b = req.body || {},
        money = (v, m) => {
          if (v === '' || v == null) return null;
          const n = Number(v);
          if (!(n >= 0 && n <= 100000)) throw bad(m);
          return Math.round(n * 100) / 100;
        };
      const ids = new Set((await all('SELECT id FROM mail.channels')).map(r => r.id)),
        shares: Obj = {};
      for (const [k, v] of Object.entries(b.shares || {})) {
        if (!ids.has(k)) continue;
        const x = money(v, 'Each share: US$ 0 or more');
        if (x !== null) shares[k] = x;
      }
      const total = money(b.monthly_usd, 'Monthly budget: US$ 0 or more (0 = no limit)') || 0,
        warn = Number(b.warn_pct ?? 80);
      if (!(warn >= 10 && warn <= 100)) throw bad('Warn at: 10 to 100 %');
      if (b.split === 'custom' && total > 0 && Object.values(shares).reduce((a, x) => a + x, 0) > total + 0.001)
        throw bad(`The shares add up to more than the monthly budget ($${total})`);
      const v = {
        monthly_usd: total,
        split: b.split === 'custom' ? 'custom' : 'equal',
        shares,
        warn_pct: warn,
        features: { sort: b.features?.sort !== false, draft: b.features?.draft !== false, check: b.features?.check !== false },
      };
      await putSet('ai_budget', JSON.stringify(v));
      audit(req, 'setting_change', 'ai_budget', null, v);
      return v;
    }),
  );
}
