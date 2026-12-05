import { SAME_ORG, all, now, one, run, tx, uid } from '../../db.js';
import { PERMS, PERM_KEYS, ROLES, ROLE_KEYS, codeOf, json, norm, permsOf, settingsOf, str } from './core.js';
import { S, bad, notFound, wrap } from './ctx.js';
import { ROLE_NAMES, access, audit, forbid, memberOut, need } from './access.js';

export const LOGOS = { smgg: "St. Mary's Group (Guntur)", smwec: "St. Mary's Women's Engineering College", none: 'No logo' };
export const settingsOut = s => ({
  voucher_code: s.voucher_code || '',
  inst_name: s.inst_name || '',
  inst_lines: s.inst_lines || '',
  logo: s.logo || 'smgg',
  sign_place: s.sign_place || '',
  last_no: s.last_no,
});

// Runs once at start, in order with the other accounts files (see accounts.js).
export function register() {
  // what this person may do here (the screens ask first, and draw only what is allowed)
  S.get(
    '/accounts/access',
    wrap(async req => {
      const a = await access(req);
      // a provider in no ticket team whose work here is Accounts opens straight on it (as tele-callers do on Leads)
      const desk =
        req.user.role !== 'provider' ||
        !a.use ||
        !!(await one('SELECT 1 FROM service_members WHERE user_id=? LIMIT 1', req.user.id)) ||
        !!(await one('SELECT 1 FROM lead_callers WHERE user_id=? UNION SELECT 1 FROM canteen_managers WHERE user_id=? LIMIT 1', req.user.id, req.user.id).catch(
          () => null,
        ));
      return { on: a.on, use: a.use, role: a.role, role_text: ROLE_NAMES[a.role] || null, can: a.can, desk };
    }),
  );
  // what the voucher form needs: heads, blocks, the vendors to pick from, the print header
  S.get(
    '/accounts/boot',
    wrap(async req => {
      const a = await need(req);
      const s = await settingsOf(a.tenant);
      return {
        heads: await all('SELECT id, name, type FROM accounts_heads WHERE tenant_id=? AND active=1 ORDER BY name', a.tenant.id),
        blocks: await all('SELECT id, name FROM accounts_blocks WHERE tenant_id=? AND active=1 ORDER BY name', a.tenant.id),
        vendors:
          a.can.create || a.can.vendors_view
            ? await all(
                `SELECT vendor_code, coalesce(nullif(company_name,''), contact_name, vendor_code) name FROM accounts_vendors
          WHERE tenant_id=? AND deleted_at IS NULL AND closed IS NULL ORDER BY vendor_code`,
                a.tenant.id,
              )
            : [],
        settings: settingsOut(s),
        campus: { id: a.tenant.id, code: a.tenant.code, name: a.tenant.name },
        people: a.can.view_all
          ? await all(
              `SELECT DISTINCT coalesce(created_by,'') id, created_by_name name FROM accounts_vouchers WHERE tenant_id=? AND created_by_name IS NOT NULL ORDER BY created_by_name`,
              a.tenant.id,
            )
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
        b = req.body || {};
      const s = await settingsOf(a.tenant);
      const code = b.voucher_code === undefined ? s.voucher_code : codeOf(b.voucher_code);
      if (b.voucher_code !== undefined && !/^[A-Za-z0-9]{2,10}$/.test(String(b.voucher_code).trim()))
        throw bad('Voucher code: 2 to 10 letters or numbers, e.g. SMGG');
      const logo = b.logo === undefined ? s.logo : String(b.logo);
      if (!(logo in LOGOS) && logo != null) throw bad('Pick a logo from the list');
      const lines =
        b.inst_lines === undefined
          ? s.inst_lines
          : String(b.inst_lines || '')
              .split('\n')
              .map(l => str(l, 160))
              .filter(Boolean)
              .slice(0, 4)
              .join('\n');
      await run(
        'UPDATE accounts_settings SET voucher_code=?, inst_name=?, inst_lines=?, logo=?, sign_place=?, updated_at=? WHERE tenant_id=?',
        code,
        b.inst_name === undefined ? s.inst_name : str(b.inst_name, 120) || a.tenant.name,
        lines,
        logo,
        b.sign_place === undefined ? s.sign_place : str(b.sign_place, 80),
        now(),
        a.tenant.id,
      );
      await audit(req, 'setup', 'settings', a.tenant.id, { voucher_code: code });
      return { settings: settingsOut(await settingsOf(a.tenant)) };
    }),
  );

  // ---------- people: roles and the permission matrix ----------
  // a non-super-admin may only hand out what they have themselves, and may not change someone who has more than they do
  const assertCanGive = (a, perms) => {
    if (a.role === 'admin') return;
    const extra = perms.filter(p => !a.perms.includes(p));
    if (extra.length) throw forbid(`You cannot give permissions you do not have yourself: ${extra.map(k => PERMS.find(p => p[0] === k)[1]).join(', ')}`);
  };
  S.get(
    '/accounts/people',
    wrap(async req => {
      const a = await need(req, 'people'),
        tid = a.tenant.id;
      const members = await all(
        'SELECT m.*, u.name, u.email, u.is_active, u.role urole FROM accounts_members m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=? ORDER BY u.name',
        tid,
      );
      // who can be given a role: active people of this tenant (providers on any of its campuses; campus admins of this campus)
      const candidates = await all(
        `SELECT id, name, email, role FROM users WHERE is_active=1 AND ((role='provider' AND ${SAME_ORG('tenant_id')}) OR (role='tenant_admin' AND tenant_id=?))
        AND id NOT IN (SELECT user_id FROM accounts_members WHERE tenant_id=?) ORDER BY name`,
        tid,
        tid,
        tid,
      );
      return {
        members: members.map(m => memberOut(m, { name: m.name, email: m.email, is_active: m.is_active, role: m.urole })),
        candidates,
        roles: ROLE_KEYS.map(k => ({ key: k, name: ROLES[k].name, perms: ROLES[k].perms })),
        perms: PERMS.map(([key, label]) => ({ key, label })),
        me: req.user.id,
      };
    }),
  );
  const cleanList = v => [...new Set((Array.isArray(v) ? v : []).map(String))].filter(k => PERM_KEYS.includes(k));
  S.put(
    '/accounts/people/:userId',
    wrap(async req => {
      const a = await need(req, 'people'),
        tid = a.tenant.id,
        b = req.body || {};
      if (req.params.userId === req.user.id && req.user.role !== 'super_admin')
        throw forbid('You cannot change your own Accounts role. Ask another Accounts admin.');
      if (!ROLE_KEYS.includes(b.role)) throw bad('Pick a role: Admin, Accountant, Clerk or Viewer');
      const u = await one(
        `SELECT * FROM users WHERE id=? AND is_active=1 AND ((role='provider' AND ${SAME_ORG('tenant_id')}) OR (role='tenant_admin' AND tenant_id=?))`,
        req.params.userId,
        tid,
        tid,
      );
      if (!u) throw bad('Pick an active person of this campus (a service provider of the tenant, or this campus’s admin)');
      const add = cleanList(b.add).filter(k => !ROLES[b.role].perms.includes(k)),
        remove = cleanList(b.remove).filter(k => ROLES[b.role].perms.includes(k));
      const was = await one('SELECT * FROM accounts_members WHERE tenant_id=? AND user_id=?', tid, u.id);
      if (was) assertCanGive(a, permsOf(was));
      const next = { role: b.role, add_perms: JSON.stringify(add), remove_perms: JSON.stringify(remove) };
      assertCanGive(a, permsOf(next));
      await run(
        `INSERT INTO accounts_members (tenant_id, user_id, role, add_perms, remove_perms, created_at, created_by, updated_at) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT (tenant_id, user_id) DO UPDATE SET role=excluded.role, add_perms=excluded.add_perms, remove_perms=excluded.remove_perms, updated_at=excluded.updated_at`,
        tid,
        u.id,
        b.role,
        next.add_perms,
        next.remove_perms,
        now(),
        req.user.id,
        now(),
      );
      await audit(req, was ? 'people.change' : 'people.add', 'member', u.id, { name: u.name, role: b.role, add, remove });
      return memberOut({ ...next, user_id: u.id }, u);
    }),
  );
  S.delete(
    '/accounts/people/:userId',
    wrap(async req => {
      const a = await need(req, 'people');
      if (req.params.userId === req.user.id && req.user.role !== 'super_admin') throw forbid('You cannot take away your own Accounts role.');
      const m = await one(
        'SELECT m.*, u.name FROM accounts_members m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=? AND m.user_id=?',
        a.tenant.id,
        req.params.userId,
      );
      if (!m) throw notFound();
      assertCanGive(a, permsOf(m));
      await run('DELETE FROM accounts_members WHERE tenant_id=? AND user_id=?', a.tenant.id, m.user_id);
      await audit(req, 'people.remove', 'member', m.user_id, { name: m.name, role: m.role });
      return { ok: true };
    }),
  );

  // ---------- account heads and blocks (the lists the voucher form offers) ----------
  for (const [kind, table, typed] of [
    ['heads', 'accounts_heads', true],
    ['blocks', 'accounts_blocks', false],
  ]) {
    const what = kind === 'heads' ? 'account head' : 'block';
    S.get(
      `/accounts/${kind}`,
      wrap(async req => {
        const a = await need(req);
        return all(
          `SELECT id, name, ${typed ? 'type,' : ''} active, created_by_name, created_at FROM ${table} WHERE tenant_id=? ORDER BY active DESC, name`,
          a.tenant.id,
        );
      }),
    );
    S.post(
      `/accounts/${kind}`,
      wrap(async req => {
        const a = await need(req, 'masters'),
          name = str(req.body?.name, 120);
        if (!name) throw bad(`Type the ${what}’s name`);
        const type = typed ? (['debit', 'onaccount', 'credit', 'common'].includes(req.body?.type) ? req.body.type : 'common') : null;
        const row = await tx(async () => {
          const ex = await one(`SELECT * FROM ${table} WHERE tenant_id=? AND name_norm=?`, a.tenant.id, norm(name));
          if (ex) {
            if (ex.active) throw bad(`That ${what} is already in the list`);
            await run(`UPDATE ${table} SET active=1, name=? WHERE id=?`, name, ex.id);
            return { ...ex, name, active: 1 };
          }
          const id = uid();
          await run(
            `INSERT INTO ${table} (id, tenant_id, name, name_norm, ${typed ? 'type,' : ''} active, created_by_name, created_at) VALUES (?,?,?,?,${typed ? '?,' : ''}1,?,?)`,
            id,
            a.tenant.id,
            name,
            norm(name),
            ...(typed ? [type] : []),
            req.user.name,
            now(),
          );
          return { id, name, type, active: 1 };
        });
        await audit(req, `${kind}.add`, kind, row.id, { name });
        return row;
      }),
    );
    // taken off the list (old vouchers keep the name they were saved with)
    S.delete(
      `/accounts/${kind}/:id`,
      wrap(async req => {
        const a = await need(req, 'masters');
        const r = await one(`UPDATE ${table} SET active=0 WHERE id=? AND tenant_id=? RETURNING name`, req.params.id, a.tenant.id);
        if (!r) throw notFound();
        await audit(req, `${kind}.remove`, kind, req.params.id, { name: r.name });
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
      const rows = await all(
        `SELECT l.id, l.action, l.entity, l.entity_id, l.meta, l.created_at, u.name actor FROM audit_logs l LEFT JOIN users u ON u.id=l.actor_id
        WHERE l.tenant_id=? AND l.action LIKE 'accounts.%' AND l.created_at < ? ORDER BY l.created_at DESC LIMIT ?`,
        a.tenant.id,
        before,
        limit,
      );
      return rows.map(r => {
        const meta = json(r.meta, {});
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
