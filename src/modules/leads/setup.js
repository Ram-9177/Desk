import { SAME_ORG, all, now, one, run, tx } from '../../db.js';
import {
  MAX_CALLERS,
  MAX_IMPORT,
  OPEN_SQL,
  cfgOf,
  event,
  intake,
  itemsOf,
  moveLeadsOf,
  normPhone,
  parseCsv,
  parseItem,
  phoneText,
  pickCaller,
  str,
} from './core.js';
import { S, bad, wrap } from './ctx.js';
import { access, linkOf, needAdmin, newKey } from './access.js';

// Runs once at start, in order with the other leads files (see leads.js).
export function register() {
  // ================= the desk (signed in) =================
  S.get(
    '/leads/access',
    wrap(async req => {
      const a = await access(req);
      // tele-callers with no ticket team open straight on Leads; anyone in a desk team still sees their team's tickets
      const desk = req.user.role !== 'provider' || !a.caller || !a.on || !!(await one('SELECT 1 FROM service_members WHERE user_id=? LIMIT 1', req.user.id));
      const mine = a.use
        ? await one(
            `SELECT count(*) FILTER (WHERE status='new' OR next_call_at < ?)::int due, count(*) FILTER (WHERE unread=1)::int unread FROM leads WHERE tenant_id=? AND status IN ${OPEN_SQL} AND ${a.admin ? 'true' : 'assigned_to=?'}`,
            now(),
            req.tenantId,
            ...(a.admin ? [] : [req.user.id]),
          )
        : null;
      return { on: !!a.on, admin: !!a.admin, caller: !!a.caller, use: !!a.use, setup: !!a.admin, desk, due: mine?.due || 0, unread: mine?.unread || 0 };
    }),
  );

  // ---------- set up (campus admins) ----------
  S.get(
    '/leads/setup',
    wrap(async req => {
      const a = await needAdmin(req),
        tn = a.tenant,
        cfg = cfgOf(tn);
      const team = new Set((await all('SELECT DISTINCT user_id FROM service_members WHERE tenant_id=?', tn.id)).map(r => r.user_id));
      const counts = await one(
        `SELECT count(*) FILTER (WHERE status IN ${OPEN_SQL})::int open, count(*) FILTER (WHERE status IN ${OPEN_SQL} AND assigned_to IS NULL)::int unassigned, count(*)::int total FROM leads WHERE tenant_id=?`,
        tn.id,
      );
      return {
        on: !!tn.leads_on,
        link: linkOf(tn),
        key: tn.leads_key || null,
        callers: (await all('SELECT user_id FROM lead_callers WHERE tenant_id=?', tn.id)).map(r => r.user_id),
        providers: (await all(`SELECT id, name, email FROM users WHERE ${SAME_ORG('tenant_id')} AND role='provider' AND is_active=1 ORDER BY name`, tn.id)).map(
          p => ({ ...p, team: team.has(p.id) }),
        ),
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
        b = req.body,
        cfg = cfgOf(tn);
      const ids = b.callers === undefined ? null : [...new Set((Array.isArray(b.callers) ? b.callers : []).map(String))];
      if (ids) {
        if (ids.length > MAX_CALLERS) throw bad(`Pick at most ${MAX_CALLERS} tele-callers`);
        const ok = await all(`SELECT id FROM users WHERE ${SAME_ORG('tenant_id')} AND role='provider' AND is_active=1 AND id = ANY(?::text[])`, tn.id, ids);
        if (ok.length !== ids.length) throw bad('Tele-callers must be active service providers on this campus');
      }
      const on = b.on === undefined ? !!tn.leads_on : !!b.on;
      if (on && !(ids ?? (await all('SELECT user_id FROM lead_callers WHERE tenant_id=?', tn.id))).length) throw bad('Pick at least one tele-caller');
      const num = (v, lo, hi, what) => {
        if (v === undefined || v === '') return undefined;
        const n = Math.round(Number(v));
        if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${what}: ${lo} to ${hi} minutes`);
        return n;
      };
      const next = { ...cfg };
      const f1 = num(b.first_call_min, 5, 2880, 'First call within'),
        f2 = num(b.retry_min, 10, 2880, 'Try again after');
      if (f1 !== undefined) next.first_call_min = f1;
      if (f2 !== undefined) next.retry_min = f2;
      if (b.country_code !== undefined) {
        const cc = String(b.country_code).replace(/\D/g, '');
        if (!/^\d{1,4}$/.test(cc)) throw bad('Country code: 1 to 4 digits, e.g. 91');
        next.country_code = cc;
      }
      if (b.app_secret !== undefined && b.app_secret !== null) next.app_secret = str(b.app_secret, 200);
      await run('UPDATE tenants SET leads_on=?, leads_cfg=?, leads_key=coalesce(leads_key, ?) WHERE id=?', on ? 1 : 0, JSON.stringify(next), newKey(), tn.id);
      let moved = 0;
      if (ids) {
        const before = (await all('SELECT user_id FROM lead_callers WHERE tenant_id=?', tn.id)).map(r => r.user_id);
        await run('DELETE FROM lead_callers WHERE tenant_id=? AND NOT (user_id = ANY(?::text[]))', tn.id, ids);
        for (const id of ids) await run('INSERT INTO lead_callers (tenant_id, user_id, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING', tn.id, id, now());
        for (const gone of before.filter(x => !ids.includes(x))) moved += await moveLeadsOf(tn.id, gone, 'removed from the tele-callers');
      }
      return { on, moved };
    }),
  );
  S.post(
    '/leads/setup/key',
    wrap(async req => {
      const a = await needAdmin(req),
        key = newKey();
      await run('UPDATE tenants SET leads_key=? WHERE id=?', key, a.tenant.id);
      return { key };
    }),
  );
  // try a sample from the bot: what ONE Desk reads from it (nothing is saved)
  S.post(
    '/leads/parse',
    wrap(async req => {
      const a = await needAdmin(req),
        cfg = cfgOf(a.tenant);
      let body = req.body.sample;
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch {
          throw bad('That is not JSON. Paste exactly what your bot sends, starting with { or [');
        }
      }
      const items = itemsOf(body).slice(0, 50);
      return {
        leads: items.map(it => {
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
      const csv = String(req.body.csv || '');
      if (!csv.trim()) throw bad('Choose a CSV file first');
      if (csv.length > 8e6) throw bad('The file is too big (8 MB at most). Split it into parts.');
      const { head, rows } = parseCsv(csv);
      if (!rows.length) throw bad('The file has no rows under the headings');
      if (rows.length > MAX_IMPORT) throw bad(`At most ${MAX_IMPORT} rows at a time. Split the file into parts.`);
      const items = rows.map(r => parseItem(r));
      if (!items.some(it => normPhone(it.phone, cfgOf(tn).country_code)))
        throw bad(`No phone numbers found. Name the column with the number "Phone" (the headings found: ${head.slice(0, 8).join(', ')}).`);
      const spread = req.body.mode !== 'pool';
      const callers = spread
        ? await all(
            `SELECT u.id, u.name, (SELECT count(*)::int FROM leads l WHERE l.tenant_id=c.tenant_id AND l.assigned_to=u.id AND l.status IN ${OPEN_SQL}) n
      FROM lead_callers c JOIN users u ON u.id=c.user_id AND u.is_active=1 AND u.role='provider' WHERE c.tenant_id=? ORDER BY u.name`,
            tn.id,
          )
        : [];
      const out = { rows: rows.length, created: 0, merged: 0, duplicate: 0, skipped: 0, skipped_rows: [] },
        actor = { id: req.user.id, name: req.user.name };
      await tx(async () => {
        for (let i = 0; i < items.length; i++) {
          const c = callers.length ? callers.reduce((m, x) => (x.n < m.n ? x : m)) : null;
          const r = await intake(tn, items[i], { source: 'import', caller: c, actor });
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
      const rows = await all(`SELECT * FROM leads WHERE tenant_id=? AND assigned_to IS NULL AND status IN ${OPEN_SQL} ORDER BY created_at`, a.tenant.id);
      let n = 0;
      for (const l of rows) {
        const c = await pickCaller(a.tenant.id);
        if (!c) break;
        await run('UPDATE leads SET assigned_to=?, assigned_at=?, updated_at=? WHERE id=? AND assigned_to IS NULL', c.id, now(), now(), l.id);
        await event(l, 'assigned', { body: `Given to ${c.name}`, actor: req.user });
        n++;
      }
      if (rows.length && !n) throw bad('Pick tele-callers first (Set up)');
      return { given: n };
    }),
  );
}
