// The desk's side of Accounts: Settings → Accounts access, and Open Accounts without a second password.
//
// RBAC: each desk person can be given an Accounts role (User, Admin, Head) and its permissions, ticked in a matrix,
//   with the voucher system's own names and defaults (rbac.js). Accounts checks them on every request as before (voucher.js).
// ABAC: what a desk admin may give depends on who they are and where:
//   - the super admin: anyone, any role, any permission, any college; and which Accounts college each desk campus is;
//   - a campus admin (when Accounts access is on for them, People → Features): the providers of their own campus only,
//     only that campus's college, never the Head role or the Administration permissions, and never anyone who holds more.
// A desk person given access gets an Accounts login linked to them (users.desk_user_id). It has no password of its own:
// they open it from the desk. Switched off on the desk (here, or the person deactivated), it stops at once.
import crypto from 'node:crypto';
import { DB, query } from './d1.js';
import { onRequest as voucherApi } from './voucher.js';
import { PERMISSIONS, PERMISSION_KEYS, ROLES, SUPER_ONLY_PERMISSIONS, SUPER_ONLY_ROLES, scoped } from './rbac.js';

const SESSION_DAYS = 14; // as the voucher system's own sign-in
const USERNAME_RE = /^[a-z0-9._@-]{1,64}$/;
const DEFAULT_COLLEGES = [ // the voucher system's own (colleges.js); added here too, so the matrix has them before anyone opens Accounts
  ['smgg', "St. Mary's Group Of Institutions Guntur For Women", 'Guntur'],
  ['smwec', "St. Mary's Women's Engineering College", 'Budampadu'],
  ['smhyd', "St. Mary's Engineering College, Hyderabad", 'Hyderabad']];
const nowIso = () => new Date().toISOString();
const csv = v => String(v || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);

// a desk campus → its Accounts college: the one the super admin chose, else the one whose place is in the campus's name
const PLACE = { smgg: ['chebrolu', 'guntur'] };
const guess = (t, cols) => { const s = `${t.name} ${t.code} ${t.slug || ''}`.toLowerCase();
  return cols.find(c => [String(c.location || '').toLowerCase(), ...(PLACE[c.code] || [])].some(w => w && s.includes(w)))?.code || null; };
// the same answer for other screens (Settings → Roles & access)
export async function campusCollegeOf(t) {
  const set = (await query('SELECT college FROM desk_campus_college WHERE tenant_id=$1', [t.id])).rows[0]?.college;
  if (set) return { college: set, chosen: true };
  const cols = (await query("SELECT code, location FROM colleges WHERE status='active'")).rows;
  return { college: guess(t, cols.length ? cols : DEFAULT_COLLEGES.map(([code, , location]) => ({ code, location }))), chosen: false };
}

export function accountsDesk({ S, wrap, may, bad, forbid, notFound, HttpErr, one, all, audit }) {
  const colleges = async () => {
    for (const [code, name, location] of DEFAULT_COLLEGES)
      await query("INSERT INTO colleges (code,name,location,logo_url,status,created_by,created_at,updated_at) VALUES ($1,$2,$3,'','active','system',$4,$4) ON CONFLICT DO NOTHING", [code, name, location, nowIso()]);
    return (await query('SELECT code, name, location, status FROM colleges ORDER BY name')).rows;
  };
  const campusMap = async (tenants, cols) => {
    const set = Object.fromEntries((await query('SELECT tenant_id, college FROM desk_campus_college')).rows.map(r => [r.tenant_id, r.college]));
    return Object.fromEntries(tenants.map(t => [t.id, set[t.id] ? { college: set[t.id], chosen: true } : { college: guess(t, cols), chosen: false }]));
  };
  const linked = async id => (await query('SELECT * FROM users WHERE desk_user_id=$1', [id])).rows[0] || null;
  const accessOf = r => r && { username: r.username, status: r.status, role: r.custom_role === 'head' ? 'head' : r.role,
    permissions: r.role === 'admin' && !r.permissions ? [] : csv(r.permissions), college: r.college, colleges: csv(r.college_access || r.college) };
  const isSa = u => u.role === 'super_admin';

  // What this admin may give (ABAC): roles, permissions, colleges
  async function limitsOf(actor) {
    const cols = (await colleges()).filter(c => c.status === 'active');
    if (isSa(actor)) return { roles: ROLES.map(r => r[0]), permissions: PERMISSION_KEYS, colleges: cols.map(c => c.code) };
    const t = await one('SELECT * FROM tenants WHERE id=?', actor.tenant_id), m = t ? (await campusMap([t], cols))[t.id] : null;
    return { roles: ROLES.map(r => r[0]).filter(r => !SUPER_ONLY_ROLES.includes(r)), permissions: PERMISSION_KEYS.filter(p => !SUPER_ONLY_PERMISSIONS.includes(p)),
      colleges: m?.college && cols.some(c => c.code === m.college) ? [m.college] : [] };
  }
  // who this admin may give access to: the super admin anyone; a campus admin the providers of their campus (not themselves)
  const mayManage = (actor, target) => isSa(actor) || (target.tenant_id === actor.tenant_id && target.role === 'provider' && target.id !== actor.id);
  const holdsMore = (lim, acc) => acc && (!lim.roles.includes(acc.role) || acc.permissions.some(p => !lim.permissions.includes(p)) || acc.colleges.some(c => !lim.colleges.includes(c)));

  // ---- every desk person: am I given Accounts? ----
  S.get('/accounts/me', wrap(async req => {
    const a = accessOf(await linked(req.user.id));
    return { on: true, access: a?.status === 'active' ? a : null };
  }));

  // ---- Open Accounts: a fresh Accounts session for the linked login (the page picks it up as after its own sign-in) ----
  S.post('/accounts/sso', wrap(async req => {
    const r = await linked(req.user.id);
    if (!r || r.status !== 'active') throw new HttpErr(403, 'FORBIDDEN', 'You do not have Accounts access yet. Ask your admin (Settings → Accounts access).');
    const token = crypto.randomBytes(32).toString('hex');
    await query('INSERT INTO sessions (token, username, expires_at, created_at) VALUES ($1,$2,$3,$4)', [token, r.username, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), nowIso()]);
    await query('INSERT INTO audit_logs (actor, action, entity_type, entity_id, details, ip, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [r.username, 'login', 'user', r.username, 'Opened from ONE Desk', req.ip || '', nowIso()]);
    // the user as Accounts itself describes it after a sign-in (roles, permissions, colleges), so the page needs nothing new
    const out = await voucherApi({ request: new Request('http://desk.local/api/public/voucher/x', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'validateSession', token }) }), env: { DB } });
    const body = await out.json(); if (!out.ok) throw new HttpErr(out.status, 'FORBIDDEN', body.error || 'Accounts could not be opened');
    return { token, user: body.user };
  }));

  // ---- Settings → Accounts access ----
  S.get('/accounts/access', may('accounts'), wrap(async req => {
    const actor = req.user, cols = await colleges(), lim = await limitsOf(actor);
    const tenants = isSa(actor) ? await all('SELECT id, name, code, slug FROM tenants ORDER BY name') : await all('SELECT id, name, code, slug FROM tenants WHERE id=?', actor.tenant_id);
    const map = await campusMap(tenants, cols);
    const tid = isSa(actor) ? req.tenantId : actor.tenant_id;
    const people = [...(tid ? await all('SELECT id, name, email, role, is_active, tenant_id FROM users WHERE tenant_id=? ORDER BY is_active DESC, role DESC, name', tid) : []),
      ...(isSa(actor) ? await all("SELECT id, name, email, role, is_active, tenant_id FROM users WHERE role='super_admin' ORDER BY name") : [])];
    const links = people.length ? (await query('SELECT * FROM users WHERE desk_user_id = ANY($1)', [people.map(p => p.id)])).rows : [];
    return {
      permissions: PERMISSIONS, roles: ROLES.map(([key, label, hint, defaults, everyCollege]) => ({ key, label, hint, defaults, everyCollege })),
      colleges: cols, campuses: tenants.map(t => ({ id: t.id, name: t.name, code: t.code, ...map[t.id] })), limits: lim, superAdmin: isSa(actor),
      people: people.map(p => { const acc = accessOf(links.find(l => l.desk_user_id === p.id));
        return { ...p, access: acc, canEdit: mayManage(actor, p) && !holdsMore(lim, acc) }; }),
    };
  }));

  S.put('/accounts/access/:id', may('accounts'), wrap(async req => {
    const actor = req.user, b = req.body || {}, lim = await limitsOf(actor);
    const target = await one('SELECT * FROM users WHERE id=?', req.params.id); if (!target) throw notFound();
    if (!mayManage(actor, target)) throw new HttpErr(403, 'FORBIDDEN', target.id === actor.id ? 'Your own Accounts access is given by the super admin.' : 'Only the super admin gives Accounts access to campus admins and to other campuses.');
    const row = await linked(target.id), before = accessOf(row);
    if (holdsMore(lim, before)) throw new HttpErr(403, 'FORBIDDEN', `${target.name} holds Accounts access beyond what you can give. Ask the super admin.`);
    const log = async (action, details) => {
      await audit(req, 'accounts_access', 'user', target.id, { action, ...details });
      await query('INSERT INTO audit_logs (actor, action, entity_type, entity_id, details, ip, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        ['desk:' + String(actor.email).toLowerCase(), action, 'user', row?.username || details.username || '', JSON.stringify(details), req.ip || '', nowIso()]);
    };
    if (!b.on) { // switch off: blocked in Accounts, signed out everywhere (the login and its history stay)
      if (row) { await query("UPDATE users SET status='blocked', updated_at=$1 WHERE username=$2", [nowIso(), row.username]); await query('DELETE FROM sessions WHERE username=$1', [row.username]); await log('desk_access_off', {}); }
      return { access: null };
    }
    const role = String(b.role || '');
    if (!ROLES.some(r => r[0] === role)) throw bad('Pick a role: User, Admin or Head');
    if (!lim.roles.includes(role)) throw new HttpErr(403, 'FORBIDDEN', 'Only the super admin gives the Head role.');
    const asked = Array.isArray(b.permissions) ? b.permissions.map(String) : [];
    const unknown = asked.filter(p => !PERMISSION_KEYS.includes(p)); if (unknown.length) throw bad('Unknown permission: ' + unknown.join(', '));
    const perms = scoped(role === 'user' ? 'user' : 'admin', role === 'head' ? PERMISSION_KEYS : asked);
    const extra = perms.filter(p => !lim.permissions.includes(p));
    if (extra.length) throw new HttpErr(403, 'FORBIDDEN', 'Only the super admin gives: ' + extra.map(p => PERMISSIONS.find(x => x[0] === p)[1]).join(', '));
    const active = (await colleges()).filter(c => c.status === 'active').map(c => c.code);
    let cols = role === 'head' ? active : [...new Set((Array.isArray(b.colleges) ? b.colleges : []).map(c => String(c).toLowerCase()))];
    if (!cols.length) throw bad('Pick at least one college');
    const outside = cols.filter(c => !lim.colleges.includes(c));
    if (outside.length) throw new HttpErr(403, 'FORBIDDEN', lim.colleges.length ? `You can give access to ${lim.colleges.join(', ').toUpperCase()} only.` : 'Your campus is not matched to an Accounts college yet. Ask the super admin.');
    cols = active.filter(c => cols.includes(c)).concat(cols.filter(c => !active.includes(c)));
    const college = cols.includes(String(b.college || '').toLowerCase()) ? String(b.college).toLowerCase() : cols[0];
    const fields = { role: role === 'user' ? 'user' : 'admin', custom_role: role === 'head' ? 'head' : null, permissions: perms.join(','), college,
      college_access: cols.join(','), full_name: target.name, status: 'active', updated_at: nowIso() };
    if (row) {
      await query('UPDATE users SET role=$1, custom_role=$2, permissions=$3, college=$4, college_access=$5, full_name=$6, status=$7, updated_at=$8, must_change_password=0 WHERE username=$9',
        [fields.role, fields.custom_role, fields.permissions, fields.college, fields.college_access, fields.full_name, fields.status, fields.updated_at, row.username]);
      if (before && (before.role !== role || before.permissions.join() !== perms.join() || before.colleges.join() !== cols.join())) await query('DELETE FROM sessions WHERE username=$1', [row.username]); // less (or more) access: open it again
    } else {
      let username = String(target.email || '').trim().toLowerCase();
      if (!USERNAME_RE.test(username)) username = 'desk.' + target.id.replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase();
      if ((await query('SELECT 1 FROM users WHERE username=$1', [username])).rowCount)
        throw new HttpErr(409, 'CONFLICT', `Accounts already has a login named “${username}” (made in Accounts). Remove or rename it there first.`);
      // no password of its own: a random salt and hash no password matches (Accounts admins can still set one there)
      const rnd = n => crypto.randomBytes(n).toString('base64');
      await query(`INSERT INTO users (username, password_salt, password_hash, role, status, college, created_at, updated_at, custom_role, full_name, permissions, college_access, must_change_password, desk_user_id)
        VALUES ($1,$2,$3,$4,'active',$5,$6,$6,$7,$8,$9,$10,0,$11)`, [username, rnd(16), rnd(32), fields.role, college, nowIso(), fields.custom_role, target.name, fields.permissions, fields.college_access, target.id]);
    }
    const after = accessOf(await linked(target.id));
    await log(row ? 'desk_access_changed' : 'desk_access_given', { username: after.username, role, permissions: perms, colleges: cols });
    return { access: after };
  }));

  // the super admin: which Accounts college each desk campus is
  S.put('/accounts/campus-college', may('accounts'), wrap(async req => {
    if (!isSa(req.user)) throw forbid();
    const t = await one('SELECT * FROM tenants WHERE id=?', String(req.body?.tenant_id || '')); if (!t) throw notFound();
    const code = String(req.body?.college || '').toLowerCase();
    if (!code) { await query('DELETE FROM desk_campus_college WHERE tenant_id=$1', [t.id]); return { ok: true }; }
    if (!(await colleges()).some(c => c.code === code)) throw bad('No such college in Accounts');
    await query('INSERT INTO desk_campus_college (tenant_id, college, updated_by, updated_at) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id) DO UPDATE SET college=EXCLUDED.college, updated_by=EXCLUDED.updated_by, updated_at=EXCLUDED.updated_at',
      [t.id, code, req.user.email, nowIso()]);
    await audit({ ...req, tenantId: t.id }, 'accounts_campus_college', 'tenant', t.id, { college: code });
    return { ok: true };
  }));
}

// An Accounts session of a desk person who was switched off on the desk ends at once (checked before each Accounts request).
export async function deskStillActive(token) {
  if (!token) return true;
  const r = (await query(`SELECT u.username FROM sessions s JOIN users u ON u.username=s.username JOIN public.users d ON d.id=u.desk_user_id
    WHERE s.token=$1 AND d.is_active=0`, [token])).rows[0];
  if (!r) return true;
  await query('DELETE FROM sessions WHERE username=$1', [r.username]);
  return false;
}
