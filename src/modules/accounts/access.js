import { one } from '../../db.js';
import { campusOn, canUse } from '../../../public/shared.js';
import { PKEYS, permsOf } from './core.js';
import { HttpErr, bad, tenantRow } from './ctx.js';

// ---------- who may do what ----------
// Accounts is on for a campus when the super admin turned it on (Tenants → Features → Accounts). Super admins, and campus
// admins whose Accounts feature is on (People → Edit → Features), can do everything there; a provider can do what the
// admin gave them in Accounts → Staff, and nothing when they are not on the staff list.
export async function access(req) {
  const u = req.user,
    tid = req.tenantId;
  if (!tid) return { tenant: null, can: {} };
  const tn = await tenantRow(tid),
    on = campusOn(tn, 'accounts'),
    admin = u.role === 'super_admin' || (u.role === 'tenant_admin' && canUse(u, 'accounts'));
  const row = u.role === 'provider' ? await one('SELECT perms FROM acc_staff WHERE tenant_id=? AND user_id=?', tid, u.id) : null;
  const list = admin ? PKEYS : permsOf(row);
  const can = Object.fromEntries(PKEYS.map(k => [k, on && list.includes(k)]));
  return { tenant: tn, on, admin: admin && on, staff: !!row, can, use: on && (admin || !!row) };
}
export const forbid = m => new HttpErr(403, 'FORBIDDEN', m);
export const need = async (req, ...perms) => {
  const a = await access(req);
  if (!a.tenant) throw bad('Pick a campus first');
  if (!a.on) throw forbid('Accounts is switched off for this campus. The super admin turns it on in Tenants → Features.');
  if (!a.use) throw forbid('You are not on the Accounts staff of this campus. Ask the campus admin.');
  if (perms.length && !perms.some(p => a.can[p])) throw forbid('Your Accounts access does not include this. Ask the campus admin.');
  return a;
};
export const needAdmin = async req => {
  const a = await access(req);
  if (!a.tenant) throw bad('Pick a campus first');
  if (!a.admin) throw forbid('Only the campus admin can do this');
  return a;
};
