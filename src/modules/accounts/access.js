import { all, insert, now, one, uid } from '../../db.js';
import { campusOn } from '../../../public/shared.js';
import { PERM_KEYS, ROLES, json, permsOf } from './core.js';
import { HttpErr, bad, tenantRow } from './ctx.js';

export const forbid = (m = 'Your Accounts role does not allow this. Ask your Accounts admin.') => new HttpErr(403, 'FORBIDDEN', m);

// ---------- who may do what ----------
// The super admin is an Accounts admin on every campus that has Accounts on. Everyone else needs a role on the campus
// (Accounts → People); a campus admin too, as vouchers are money and not every campus admin should see them.
export async function access(req) {
  const u = req.user,
    tid = req.tenantId;
  if (!tid) return { tenant: null, on: false, can: {}, perms: [] };
  const tn = await tenantRow(tid);
  const on = !!tn && campusOn(tn, 'accounts');
  const m = u.role === 'super_admin' ? null : await one('SELECT * FROM accounts_members WHERE tenant_id=? AND user_id=?', tid, u.id);
  const perms = !on ? [] : u.role === 'super_admin' ? PERM_KEYS : permsOf(m);
  return {
    tenant: tn,
    on,
    member: m || null,
    role: u.role === 'super_admin' ? 'admin' : m?.role || null,
    perms,
    can: Object.fromEntries(PERM_KEYS.map(k => [k, perms.includes(k)])),
    use: on && perms.length > 0,
  };
}
// a route for anyone with a role on this campus (and, when given, this permission)
export const need = async (req, perm) => {
  const a = await access(req);
  if (!a.tenant) throw bad('Pick a campus first');
  if (!a.on) throw forbid('Accounts is not turned on for this campus. The super admin turns it on in Tenants → Features.');
  if (!a.use) throw forbid('You have no Accounts role on this campus. Ask your Accounts admin.');
  if (perm && !(Array.isArray(perm) ? perm.some(p => a.can[p]) : a.can[perm])) throw forbid();
  return a;
};
export const ROLE_NAMES = Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.name]));
export const namesOf = async ids => {
  ids = [...new Set(ids.filter(Boolean))];
  return ids.length ? Object.fromEntries((await all('SELECT id, name FROM users WHERE id = ANY(?::text[])', ids)).map(u => [u.id, u.name])) : {};
};
// a member as the People tab shows them
export const memberOut = (m, u) => ({
  user_id: m.user_id,
  name: u?.name || '',
  email: u?.email || '',
  active: !!u?.is_active,
  desk_role: u?.role || '',
  role: m.role,
  role_text: ROLE_NAMES[m.role],
  add: json(m.add_perms),
  remove: json(m.remove_perms),
  perms: permsOf(m),
});
// one line in ONE Desk's audit log (Audit page, and Accounts → History); legacy rows keep their old actor's name
export const audit = (req, action, entity, entity_id, meta = {}) =>
  insert('audit_logs', {
    id: uid(),
    tenant_id: req.tenantId || null,
    actor_id: req.user?.id || null,
    action: 'accounts.' + action,
    entity: 'accounts_' + entity,
    entity_id: entity_id == null ? null : String(entity_id),
    meta: JSON.stringify({ by: req.user?.name, ...meta }),
    created_at: now(),
  });
