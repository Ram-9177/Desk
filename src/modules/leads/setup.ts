// Set up (campus admins): Leads on or off, the tele-callers, the timings, the bot's key, a sample check, old leads from a
// CSV and sharing out the leads nobody has. Also /leads/access, which every signed-in person asks.
import { knex, now, sameOrg } from '../../lib/knex.ts';
import {
  MAX_CALLERS,
  MAX_IMPORT,
  callersOf,
  cfgOf,
  event,
  intake,
  isOpen,
  itemsOf,
  moveLeadsOf,
  normPhone,
  parseCsv,
  parseItem,
  phoneText,
  pickCaller,
} from './core.ts';
import { ctx } from './ctx.ts';
import { access, linkOf, needAdmin, newKey } from './access.ts';
import { importIn, read, setupIn } from './schemas.ts';
import type { Person } from './types.ts';

const userIds = async (q: Promise<{ user_id: string }[]>) => (await q).map(r => r.user_id);

// Runs once at start, in order with the other leads files (see leads.ts).
export function register() {
  const { S, wrap, bad } = ctx;
  S.get(
    '/leads/access',
    wrap(async req => {
      const a = await access(req);
      // tele-callers with no ticket team open straight on Leads; anyone in a desk team still sees their team's tickets
      const desk = req.user.role !== 'provider' || !a.caller || !a.on || !!(await knex('service_members').where({ user_id: req.user.id }).first('user_id'));
      const mine = a.use
        ? await knex('leads')
            .where({ tenant_id: req.tenantId })
            .whereRaw(...isOpen())
            .modify(q => (a.admin ? q : q.where({ assigned_to: req.user.id })))
            .first(
              knex.raw(`count(*) FILTER (WHERE status='new' OR next_call_at < ?)::int AS due`, [now()]),
              knex.raw('count(*) FILTER (WHERE unread=1)::int AS unread'),
            )
        : null;
      return { on: !!a.on, admin: !!a.admin, caller: !!a.caller, use: !!a.use, setup: !!a.admin, desk, due: mine?.due || 0, unread: mine?.unread || 0 };
    }),
  );

  S.get(
    '/leads/setup',
    wrap(async req => {
      const a = await needAdmin(req),
        tn = a.tenant,
        cfg = cfgOf(tn);
      const team = new Set(await userIds(knex('service_members').distinct('user_id').where({ tenant_id: tn.id })));
      const counts = await knex('leads')
        .where({ tenant_id: tn.id })
        .first(
          knex.raw(`count(*) FILTER (WHERE status IN ('new','trying','callback','interested'))::int AS open`),
          knex.raw(`count(*) FILTER (WHERE status IN ('new','trying','callback','interested') AND assigned_to IS NULL)::int AS unassigned`),
          knex.raw('count(*)::int AS total'),
        );
      const providers = await knex('users')
        .whereRaw(...sameOrg('tenant_id', tn.id))
        .where({ role: 'provider', is_active: 1 })
        .orderBy('name')
        .select('id', 'name', 'email');
      return {
        on: !!tn.leads_on,
        link: linkOf(tn),
        key: tn.leads_key || null,
        callers: await userIds(knex('lead_callers').where({ tenant_id: tn.id }).select('user_id')),
        providers: providers.map(p => ({ ...p, team: team.has(p.id) })),
        cfg: { first_call_min: cfg.first_call_min, retry_min: cfg.retry_min, country_code: cfg.country_code, has_app_secret: !!cfg.app_secret },
        counts,
        max_callers: MAX_CALLERS,
      };
    }),
  );
  S.put(
    '/leads/setup',
    wrap(async req => {
      const a = await needAdmin(req),
        tn = a.tenant,
        b = read(setupIn, req.body, bad),
        cfg = cfgOf(tn);
      const ids = b.callers ?? null;
      if (ids) {
        if (ids.length > MAX_CALLERS) throw bad(`Pick at most ${MAX_CALLERS} tele-callers`);
        const ok = ids.length
          ? await knex('users')
              .whereRaw(...sameOrg('tenant_id', tn.id))
              .where({ role: 'provider', is_active: 1 })
              .whereIn('id', ids)
              .select('id')
          : [];
        if (ok.length !== ids.length) throw bad('Tele-callers must be active service providers on this campus');
      }
      const on = b.on ?? !!tn.leads_on;
      if (on && !(ids ?? (await userIds(knex('lead_callers').where({ tenant_id: tn.id }).select('user_id')))).length)
        throw bad('Pick at least one tele-caller');
      const next = {
        ...cfg,
        ...(b.first_call_min !== undefined && { first_call_min: b.first_call_min }),
        ...(b.retry_min !== undefined && { retry_min: b.retry_min }),
        ...(b.country_code !== undefined && { country_code: b.country_code }),
        ...(b.app_secret !== undefined && { app_secret: b.app_secret }),
      };
      let moved = 0;
      await knex.transaction(async trx => {
        await trx('tenants')
          .where({ id: tn.id })
          .update({ leads_on: on ? 1 : 0, leads_cfg: JSON.stringify(next), leads_key: trx.raw('coalesce(leads_key, ?)', [newKey()]) });
        if (!ids) return;
        const before = await userIds(trx('lead_callers').where({ tenant_id: tn.id }).select('user_id'));
        await trx('lead_callers').where({ tenant_id: tn.id }).whereNotIn('user_id', ids).delete();
        if (ids.length)
          await trx('lead_callers')
            .insert(ids.map(user_id => ({ tenant_id: tn.id, user_id, created_at: now() })))
            .onConflict(['tenant_id', 'user_id'])
            .ignore();
        for (const gone of before.filter(x => !ids.includes(x))) moved += await moveLeadsOf(trx, tn.id, gone, 'removed from the tele-callers');
      });
      return { on, moved };
    }),
  );
  S.post(
    '/leads/setup/key',
    wrap(async req => {
      const a = await needAdmin(req),
        key = newKey();
      await knex('tenants').where({ id: a.tenant.id }).update({ leads_key: key });
      return { key };
    }),
  );
  // try a sample from the bot: what ONE Desk reads from it (nothing is saved)
  S.post(
    '/leads/parse',
    wrap(async req => {
      const a = await needAdmin(req),
        cfg = cfgOf(a.tenant);
      let body: unknown = req.body?.sample;
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch {
          throw bad('That is not JSON. Paste exactly what your bot sends, starting with { or [');
        }
      }
      return {
        leads: itemsOf(body)
          .slice(0, 50)
          .map(it => {
            const p = normPhone(it.phone, cfg.country_code);
            return { ...it, phone: p, phone_text: phoneText(p), ok: !!p };
          }),
      };
    }),
  );
  // old leads from a spreadsheet (CSV): the same reading as the bot's; the same number joins its lead; all or nothing
  S.post(
    '/leads/import',
    wrap(async req => {
      const a = await needAdmin(req),
        tn = a.tenant;
      if (!tn.leads_on) throw bad('Switch Leads on first');
      const b = read(importIn, req.body, bad);
      const { head, rows } = parseCsv(b.csv);
      if (!rows.length) throw bad('The file has no rows under the headings');
      if (rows.length > MAX_IMPORT) throw bad(`At most ${MAX_IMPORT} rows at a time. Split the file into parts.`);
      const items = rows.map(r => parseItem(r)),
        cc = cfgOf(tn).country_code;
      if (!items.some(it => normPhone(it.phone, cc)))
        throw bad(`No phone numbers found. Name the column with the number "Phone" (the headings found: ${head.slice(0, 8).join(', ')}).`);
      // spread: each new lead goes to the tele-caller with the fewest open leads, counted as the import goes
      const callers: (Person & { n: number })[] =
        b.mode === 'spread'
          ? await callersOf(knex, tn.id)
              .where('u.role', 'provider')
              .orderBy('u.name')
              .select(
                'u.id',
                'u.name',
                knex.raw(
                  `(SELECT count(*)::int FROM leads l WHERE l.tenant_id=c.tenant_id AND l.assigned_to=u.id AND l.status IN ('new','trying','callback','interested')) AS n`,
                ),
              )
          : [];
      const out = { rows: rows.length, created: 0, merged: 0, duplicate: 0, skipped: 0, skipped_rows: [] as { row: number; why: string }[] },
        actor = { id: req.user.id, name: req.user.name };
      await knex.transaction(async trx => {
        for (let i = 0; i < items.length; i++) {
          const c = callers.length ? callers.reduce((m, x) => (x.n < m.n ? x : m)) : null;
          const r = await intake(trx, tn, items[i], { source: 'import', caller: c && { id: c.id, name: c.name }, actor });
          if (r.result === 'created' && c) c.n++;
          if (r.result === 'skipped') {
            out.skipped++;
            if (out.skipped_rows.length < 20) out.skipped_rows.push({ row: i + 2, why: r.why });
          } else out[r.result === 'created' ? 'created' : r.result === 'duplicate' ? 'duplicate' : 'merged']++;
        }
      });
      return out;
    }),
  );
  // leads nobody has (no tele-caller when they came in, or kept in the pool): shared out now
  S.post(
    '/leads/spread',
    wrap(async req => {
      const a = await needAdmin(req);
      if (!a.on) throw bad('Switch Leads on first');
      const rows = await knex('leads')
        .where({ tenant_id: a.tenant.id })
        .whereNull('assigned_to')
        .whereRaw(...isOpen())
        .orderBy('created_at');
      let n = 0;
      for (const l of rows) {
        const c = await pickCaller(knex, a.tenant.id);
        if (!c) break;
        await knex('leads').where({ id: l.id }).whereNull('assigned_to').update({ assigned_to: c.id, assigned_at: now(), updated_at: now() });
        await event(knex, l, 'assigned', { body: `Given to ${c.name}`, actor: req.user });
        n++;
      }
      if (rows.length && !n) throw bad('Pick tele-callers first (Set up)');
      return { given: n };
    }),
  );
}
