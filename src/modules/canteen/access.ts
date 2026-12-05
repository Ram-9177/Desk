import { one } from '../../db.ts';
import { FKEYS, alsoOf, canteenLive, permsOf, rolesOf } from './core.ts';
import { HttpErr, bad, tenantRow } from './ctx.ts';

// ---------- who may do what ----------
export async function access(req): Promise<Obj> {
  const u = req.user,
    tid = req.tenantId;
  if (!tid) return { tenant: null, setup: u.role === 'super_admin', can: {} };
  const tn = await tenantRow(tid),
    on = canteenLive(tn),
    admin = u.role !== 'provider'; // campus and super admins can do everything
  const row = u.role === 'provider' ? await one('SELECT kind, perms, also FROM canteen_managers WHERE tenant_id=? AND user_id=?', tid, u.id) : null,
    job = row ? row.kind || 'manager' : null;
  const list = admin ? FKEYS : permsOf(row),
    can: Obj = Object.fromEntries(FKEYS.map(f => [f, on && list.includes(f)]));
  const any = p => FKEYS.some(f => f.startsWith(p) && can[f]);
  return {
    tenant: tn,
    setup: u.role === 'super_admin',
    can,
    job,
    also: alsoOf(row),
    roles: rolesOf(can),
    admin,
    manage: any('menu_'),
    manager: job === 'manager',
    kitchen: can.kitchen,
    counter: can.pos || can.orders,
    reports: can.reports,
    rename: any('settings_'),
    inventory: any('inv_'),
    req_admin: u.role === 'tenant_admin' && on,
    cook: job === 'kitchen',
    cashier: job === 'counter',
    owner: job === 'owner' && on,
    storekeeper: job === 'inventory' && on,
  };
}
// the route needs one of these features
export const needCan = async (req, ...feats) => {
  const a = await access(req);
  if (!a.tenant) throw bad('Pick a campus first');
  if (!feats.some(f => a.can[f]))
    throw new HttpErr(
      403,
      'FORBIDDEN',
      canteenLive(a.tenant) ? 'Your canteen job does not include this. Ask the super admin to give you access.' : 'The canteen is switched off for this campus',
    );
  return a;
};
export const needKitchen = req => needCan(req, 'kitchen');
