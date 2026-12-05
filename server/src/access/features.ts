/**
 * Campus features (super admin → Tenants → Features) and campus-admin features (People → Edit → Features), the same
 * lists and rules as ONE Desk's public/shared.js.
 */
export const CAMPUS_OPT_IN = ['mail', 'appointments', 'accounts'];
const list = (v: unknown): string[] => {
  try {
    const x = JSON.parse(String(v ?? '[]'));
    return Array.isArray(x) ? x.map(String) : [];
  } catch {
    return [];
  }
};
export const campusOn = (tn: { features_off?: string | null; features_on?: string | null } | undefined, key: string) => {
  if (!tn) return false;
  const off = list(tn.features_off),
    on = list(tn.features_on);
  return !off.includes(key) && (!CAMPUS_OPT_IN.includes(key) || on.includes(key));
};
export const canUse = (u: { role: string; perm_off?: string | null }, key: string) =>
  u.role === 'super_admin' || (u.role === 'tenant_admin' && !list(u.perm_off).includes(key));
