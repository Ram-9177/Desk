import { PERMS, ROLES, ROLE_KEYS, codeOf, json, norm, permsOf, settingsOf, str, type Perm } from './core.ts';
import { knex, now, uid } from './db.ts';
import { ctx } from './ctx.ts';
import { ROLE_NAMES, access, audit, forbid, memberOut, need, type Ready } from './access.ts';
import { masterIn, memberIn, permList, read, setupIn } from './schemas.ts';
import type { Settings } from './types.ts';

export const LOGOS = { smgg: "St. Mary's Group (Guntur)", smwec: "St. Mary's Women's Engineering College", none: 'No logo' };
export const settingsOut = (s: Settings) => ({
  voucher_code: s.voucher_code || '',
  inst_name: s.inst_name || '',
  inst_lines: s.inst_lines || '',
  logo: s.logo || 'smgg',
  sign_place: s.sign_place || '',
  last_no: s.last_no,
});
// the people of this campus who may be given a role: providers of the tenant (any of its campuses), this campus's admins
const eligible = (tid: string) =>
  knex('users')
    .where('is_active', 1)
    .where(q =>
      q
        .where(w =>
          w
            .where('role', 'provider')
            .whereIn('tenant_id', knex('tenants as o2').select('o2.id').where('o2.org_id', knex('tenants as o3').select('o3.org_id').where('o3.id', tid))),
        )
        .orWhere(w => w.where('role', 'tenant_admin').where('tenant_id', tid)),
    );

export function register() {
  const { S, wrap, bad, notFound } = ctx;
  // what this person may do here (the screens ask first, and draw only what is allowed)
  S.get(
    '/accounts/access',
    wrap(async req => {
      const a = await access(req);
      // a provider in no ticket team whose work here is Accounts opens straight on it (as tele-callers do on Leads)
      const other = async () =>
        !!(await knex('service_members').where('user_id', req.user.id).first()) ||
        !!(await knex
          .raw('SELECT 1 FROM lead_callers WHERE user_id=? UNION SELECT 1 FROM canteen_managers WHERE user_id=? LIMIT 1', [req.user.id, req.user.id])
          .then(r => r.rows.length)
          .catch(() => 0));
      const desk = req.user.role !== 'provider' || !a.use || (await other());
      return { on: a.on, use: a.use, role: a.role, role_text: a.role ? ROLE_NAMES[a.role] : null, can: a.can, desk };
    }),
  );
  // what the voucher form needs: heads, blocks, the vendors to pick from, the print header
  S.get(
    '/accounts/boot',
    wrap(async req => {
      const a = await need(req),
        tid = a.tenant.id;
      const s = await settingsOf(a.tenant);
      return {
        heads: await knex('accounts_heads').select('id', 'name', 'type').where({ tenant_id: tid, active: 1 }).orderBy('name'),
        blocks: await knex('accounts_blocks').select('id', 'name').where({ tenant_id: tid, active: 1 }).orderBy('name'),
        vendors:
          a.can.create || a.can.vendors_view
            ? await knex('accounts_vendors')
                .select('vendor_code', knex.raw("coalesce(nullif(company_name,''), contact_name, vendor_code) as name"))
                .where({ tenant_id: tid })
                .whereNull('deleted_at')
                .whereNull('closed')
                .orderBy('vendor_code')
            : [],
        // the phones of people given an advance before (on-account vouchers), offered as the form's suggestions
        phones: a.can.create
          ? await knex('accounts_vouchers')
              .select('recipient_phone as phone', knex.raw('max(paid_to) as name'))
              .where({ tenant_id: tid, type: 'onaccount' })
              .whereNull('deleted_at')
              .whereRaw("coalesce(recipient_phone,'') <> ''")
              .groupBy('recipient_phone')
              .orderByRaw('max(date) DESC')
              .limit(300)
          : [],
        settings: settingsOut(s),
        campus: { id: a.tenant.id, code: a.tenant.code, name: a.tenant.name },
        people: a.can.view_all
          ? await knex('accounts_vouchers')
              .distinct(knex.raw("coalesce(created_by,'') as id"), 'created_by_name as name')
              .where({ tenant_id: tid })
              .whereNotNull('created_by_name')
              .orderBy('name')
          : [],
      };
    }),
  );

  // ---------- set up: the voucher header and numbering ----------
  S.get(
    '/accounts/setup',
    wrap(async req => {
      const a = await need(req, 'setup');
      return { settings: settingsOut(await settingsOf(a.tenant)), logos: LOGOS };
    }),
  );
  S.put(
    '/accounts/setup',
    wrap(async req => {
      const a = await need(req, 'setup'),
        b = read(setupIn, req.body, bad);
      const s = await settingsOf(a.tenant);
      const lines =
        b.inst_lines === undefined
          ? s.inst_lines
          : b.inst_lines
              .split('\n')
              .map(l => str(l, 160))
              .filter(Boolean)
              .slice(0, 4)
              .join('\n');
      const code = b.voucher_code === undefined ? s.voucher_code : codeOf(b.voucher_code);
      await knex('accounts_settings')
        .where({ tenant_id: a.tenant.id })
        .update({
          voucher_code: code,
          inst_name: b.inst_name === undefined ? s.inst_name : b.inst_name || a.tenant.name,
          inst_lines: lines,
          logo: b.logo ?? s.logo,
          sign_place: b.sign_place ?? s.sign_place,
          updated_at: now(),
        });
      await audit(req, 'setup', 'settings', a.tenant.id, { voucher_code: code });
      return { settings: settingsOut(await settingsOf(a.tenant)) };
    }),
  );

  // ---------- people: roles and the permission matrix ----------
  // a non-admin may only hand out what they have themselves, and may not change someone who has more than they do
  const assertCanGive = (a: Ready, perms: Perm[]) => {
    if (a.role === 'admin') return;
    const extra = perms.filter(p => !a.perms.includes(p));
    if (extra.length) throw forbid(`You cannot give permissions you do not have yourself: ${extra.map(k => PERMS.find(p => p[0] === k)![1]).join(', ')}`);
  };
  S.get(
    '/accounts/people',
    wrap(async req => {
      const a = await need(req, 'people'),
        tid = a.tenant.id;
      const members = await knex('accounts_members as m')
        .join('users as u', 'u.id', 'm.user_id')
        .select('m.*', 'u.name', 'u.email', 'u.is_active', 'u.role as urole')
        .where('m.tenant_id', tid)
        .orderBy('u.name');
      const candidates = await eligible(tid)
        .select('id', 'name', 'email', 'role')
        .whereNotIn('id', knex('accounts_members').select('user_id').where('tenant_id', tid))
        .orderBy('name');
      return {
        members: members.map(m => memberOut(m, { name: m.name, email: m.email, is_active: m.is_active, role: m.urole })),
        candidates,
        roles: ROLE_KEYS.map(k => ({ key: k, name: ROLES[k].name, perms: ROLES[k].perms })),
        perms: PERMS.map(([key, label]) => ({ key, label })),
        me: req.user.id,
      };
    }),
  );
  S.put(
    '/accounts/people/:userId',
    wrap(async req => {
      const a = await need(req, 'people'),
        tid = a.tenant.id;
      if (req.params.userId === req.user.id && req.user.role !== 'super_admin')
        throw forbid('You cannot change your own Accounts role. Ask another Accounts admin.');
      const b = read(memberIn, req.body, bad),
        role = b.role as keyof typeof ROLES;
      const u = await eligible(tid).where('id', req.params.userId).first();
      if (!u) throw bad('Pick an active person of this campus (a service provider of the tenant, or this campus’s admin)');
      const add = permList(b.add).filter(k => !ROLES[role].perms.includes(k as Perm)),
        remove = permList(b.remove).filter(k => ROLES[role].perms.includes(k as Perm));
      const was = await knex('accounts_members').where({ tenant_id: tid, user_id: u.id }).first();
      if (was) assertCanGive(a, permsOf(was));
      const next = { role, add_perms: JSON.stringify(add), remove_perms: JSON.stringify(remove) };
      assertCanGive(a, permsOf(next));
      await knex('accounts_members')
        .insert({ tenant_id: tid, user_id: u.id, ...next, created_at: now(), created_by: req.user.id, updated_at: now() })
        .onConflict(['tenant_id', 'user_id'])
        .merge(['role', 'add_perms', 'remove_perms', 'updated_at']);
      await audit(req, was ? 'people.change' : 'people.add', 'member', u.id, { name: u.name, role, add, remove });
      return memberOut({ ...next, user_id: u.id }, u);
    }),
  );
  S.delete(
    '/accounts/people/:userId',
    wrap(async req => {
      const a = await need(req, 'people');
      if (req.params.userId === req.user.id && req.user.role !== 'super_admin') throw forbid('You cannot take away your own Accounts role.');
      const m = await knex('accounts_members as m')
        .join('users as u', 'u.id', 'm.user_id')
        .select('m.*', 'u.name')
        .where({ 'm.tenant_id': a.tenant.id, 'm.user_id': req.params.userId })
        .first();
      if (!m) throw notFound();
      assertCanGive(a, permsOf(m));
      await knex('accounts_members').where({ tenant_id: a.tenant.id, user_id: m.user_id }).del();
      await audit(req, 'people.remove', 'member', m.user_id, { name: m.name, role: m.role });
      return { ok: true };
    }),
  );

  // ---------- account heads and blocks (the lists the voucher form offers) ----------
  for (const [kind, table, typed] of [
    ['heads', 'accounts_heads', true],
    ['blocks', 'accounts_blocks', false],
  ] as const) {
    const what = kind === 'heads' ? 'account head' : 'block';
    S.get(
      `/accounts/${kind}`,
      wrap(async req => {
        const a = await need(req);
        return knex(table)
          .select(['id', 'name', ...(typed ? ['type'] : []), 'active', 'created_by_name', 'created_at'])
          .where('tenant_id', a.tenant.id)
          .orderBy([{ column: 'active', order: 'desc' }, 'name']);
      }),
    );
    S.post(
      `/accounts/${kind}`,
      wrap(async req => {
        const a = await need(req, 'masters'),
          b = read(masterIn, req.body, m => bad(m === 'Type the name' ? `Type the ${what}’s name` : m));
        const type = typed ? (['debit', 'onaccount', 'credit', 'common'].includes(String(b.type)) ? b.type : 'common') : undefined;
        const row = await knex.transaction(async trx => {
          const ex = await trx(table)
            .where({ tenant_id: a.tenant.id, name_norm: norm(b.name) })
            .first();
          if (ex) {
            if (ex.active) throw bad(`That ${what} is already in the list`);
            await trx(table).where('id', ex.id).update({ active: 1, name: b.name });
            return { ...ex, name: b.name, active: 1 };
          }
          const r = {
            id: uid(),
            tenant_id: a.tenant.id,
            name: b.name,
            name_norm: norm(b.name),
            ...(typed ? { type } : {}),
            active: 1,
            created_by_name: req.user.name,
            created_at: now(),
          };
          await trx(table).insert(r);
          return r;
        });
        await audit(req, `${kind}.add`, kind, row.id, { name: b.name });
        return { id: row.id, name: row.name, type: row.type ?? null, active: 1 };
      }),
    );
    // taken off the list (old vouchers keep the name they were saved with)
    S.delete(
      `/accounts/${kind}/:id`,
      wrap(async req => {
        const a = await need(req, 'masters');
        const [r] = await knex(table).where({ id: req.params.id, tenant_id: a.tenant.id }).update({ active: 0 }).returning('name');
        if (!r) throw notFound();
        await audit(req, `${kind}.remove`, kind, String(req.params.id), { name: r.name });
        return { ok: true };
      }),
    );
  }

  // ---------- history (who did what in Accounts) ----------
  S.get(
    '/accounts/audit',
    wrap(async req => {
      const a = await need(req, 'audit');
      const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200)),
        before = typeof req.query.before === 'string' ? req.query.before : '9999';
      const rows = await knex('audit_logs as l')
        .leftJoin('users as u', 'u.id', 'l.actor_id')
        .select('l.id', 'l.action', 'l.entity_id', 'l.meta', 'l.created_at', 'u.name as actor')
        .where('l.tenant_id', a.tenant.id)
        .where('l.action', 'like', 'accounts.%')
        .where('l.created_at', '<', before)
        .orderBy('l.created_at', 'desc')
        .limit(limit);
      return rows.map(r => {
        const meta = json<Record<string, any>>(r.meta, {});
        return {
          id: r.id,
          action: r.action.slice(9),
          entity_id: r.entity_id,
          actor: r.actor || meta.by || meta.legacy_actor || '',
          meta,
          created_at: r.created_at,
        };
      });
    }),
  );
}
