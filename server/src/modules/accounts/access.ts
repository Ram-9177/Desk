import type { Request } from 'express';
import type { Knex } from 'knex';
import { campusOn, canUse } from '../../access/features.js';
import { HttpErr, bad, forbid } from '../../http.js';
import { PKEYS, permsOf, type Perm } from './core.js';

export interface Tenant {
  id: string;
  code: string;
  name: string;
  accounts_code: string | null;
  features_off: string | null;
  features_on: string | null;
}
export interface Access {
  tenant: Tenant;
  on: boolean;
  admin: boolean;
  staff: boolean;
  use: boolean;
  can: Record<Perm, boolean>;
}

/**
 * Who may do what in Accounts. On for a campus only when the super admin turned it on. Super admins, and campus admins
 * whose Accounts feature is on, can do everything; a provider what the campus admin gave them in Accounts → Staff.
 */
export async function accessOf(db: Knex, req: Request): Promise<Access | null> {
  if (!req.tenantId) return null;
  const tenant = (await db('tenants').where({ id: req.tenantId }).first()) as Tenant | undefined;
  if (!tenant) return null;
  const u = req.user,
    on = campusOn(tenant, 'accounts'),
    admin = u.role === 'super_admin' || (u.role === 'tenant_admin' && canUse(u, 'accounts'));
  const row = u.role === 'provider' ? await db('acc_staff').where({ tenant_id: tenant.id, user_id: u.id }).first('perms') : undefined;
  const list = admin ? PKEYS : permsOf(row);
  const can = Object.fromEntries(PKEYS.map((k) => [k, on && list.includes(k)])) as Record<Perm, boolean>;
  return { tenant, on, admin: admin && on, staff: !!row, can, use: on && (admin || !!row) };
}
export async function need(db: Knex, req: Request, ...perms: Perm[]): Promise<Access> {
  const a = await accessOf(db, req);
  if (!a) throw bad('Pick a campus first');
  if (!a.on) throw forbid('Accounts is switched off for this campus. The super admin turns it on in Tenants → Features.');
  if (!a.use) throw forbid('You are not on the Accounts staff of this campus. Ask the campus admin.');
  if (perms.length && !perms.some((p) => a.can[p])) throw forbid('Your Accounts access does not include this. Ask the campus admin.');
  return a;
}
export async function needAdmin(db: Knex, req: Request): Promise<Access> {
  const a = await accessOf(db, req);
  if (!a) throw bad('Pick a campus first');
  if (!a.admin) throw new HttpErr(403, 'FORBIDDEN', 'Only the campus admin can do this');
  return a;
}
/** Without "See every voucher": their own vouchers and the on-account ones. */
export const seeScope = (q: Knex.QueryBuilder, req: Request, a: Access) =>
  a.can.view_all_vouchers ? q : q.andWhere((w) => void w.where('created_by', req.user.id).orWhere('type', 'onaccount'));
