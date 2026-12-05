import type { Request } from 'express';
import { campusOn } from '../../../public/shared.js';
import { PERM_KEYS, ROLES, json, permsOf, type Perm } from './core.ts';
import { knex, now, uid } from './db.ts';
import { ctx } from './ctx.ts';
import type { Member, Role, Tenant } from './types.ts';

export const forbid = (m = 'Your Accounts role does not allow this. Ask your Accounts admin.') => new ctx.HttpErr(403, 'FORBIDDEN', m);
export interface Access {
  tenant: Tenant | null;
  on: boolean;
  member: Member | null;
  role: Role | null;
  perms: Perm[];
  can: Record<Perm, boolean>;
  use: boolean;
}
// ---------- who may do what ----------
// The super admin is an Accounts admin on every campus that has Accounts on. Everyone else needs a role on the campus
// (Accounts → People); a campus admin too, as vouchers are money and not every campus admin should see them.
export async function access(req: Request): Promise<Access> {
  const u = req.user,
    tid = req.tenantId;
  const none = Object.fromEntries(PERM_KEYS.map(k => [k, false])) as Record<Perm, boolean>;
  if (!tid) return { tenant: null, on: false, member: null, role: null, perms: [], can: none, use: false };
  const tn = (await ctx.tenantRow(tid)) || null;
  const on = !!tn && campusOn(tn, 'accounts');
  const m: Member | null = u.role === 'super_admin' ? null : ((await knex('accounts_members').where({ tenant_id: tid, user_id: u.id }).first()) ?? null);
  const perms = !on ? [] : u.role === 'super_admin' ? PERM_KEYS : permsOf(m);
  return {
    tenant: tn,
    on,
    member: m,
    role: u.role === 'super_admin' ? 'admin' : m?.role || null,
    perms,
    can: Object.fromEntries(PERM_KEYS.map(k => [k, perms.includes(k)])) as Record<Perm, boolean>,
    use: on && perms.length > 0,
  };
}
export type Ready = Access & { tenant: Tenant };
// a route for anyone with a role on this campus (and, when given, one of these permissions)
export const need = async (req: Request, perm?: Perm | Perm[]): Promise<Ready> => {
  const a = await access(req);
  if (!a.tenant) throw ctx.bad('Pick a campus first');
  if (!a.on) throw forbid('Accounts is not turned on for this campus. The super admin turns it on in Tenants → Features.');
  if (!a.use) throw forbid('You have no Accounts role on this campus. Ask your Accounts admin.');
  if (perm && !(Array.isArray(perm) ? perm.some(p => a.can[p]) : a.can[perm])) throw forbid();
  return a as Ready;
};
export const ROLE_NAMES = Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.name])) as Record<Role, string>;
// a member as the People tab shows them
export const memberOut = (
  m: Pick<Member, 'user_id' | 'role' | 'add_perms' | 'remove_perms'>,
  u: { name?: string; email?: string; is_active?: number; role?: string },
) => ({
  user_id: m.user_id,
  name: u?.name || '',
  email: u?.email || '',
  active: !!u?.is_active,
  desk_role: u?.role || '',
  role: m.role,
  role_text: ROLE_NAMES[m.role],
  add: json<string[]>(m.add_perms),
  remove: json<string[]>(m.remove_perms),
  perms: permsOf(m),
});
// one line in ONE Desk's audit log (Audit page, and Accounts → History)
export const audit = (req: Request, action: string, entity: string, entity_id: string | null, meta: Record<string, unknown> = {}) =>
  knex('audit_logs').insert({
    id: uid(),
    tenant_id: req.tenantId || null,
    actor_id: req.user?.id || null,
    action: 'accounts.' + action,
    entity: 'accounts_' + entity,
    entity_id: entity_id == null ? null : String(entity_id),
    meta: JSON.stringify({ by: req.user?.name, ...meta }),
    created_at: now(),
  });
