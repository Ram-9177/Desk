import { one, all, SAME_ORG, uid, now, insert, hashPw, run, checkPw } from '../db.ts';
import { ADMIN_FEATURE_KEYS, isEmail } from '../../public/shared.js';
import { dropCaller } from '../modules/leads/leads.ts';
import { may, needTenant, tempPw, workOf } from '../core/auth.ts';
import { S } from '../core/sign-in.ts';
import { HttpErr, audit, bad, forbid, notFound, oneLine, req_, wrap } from '../core/http.ts';
import { notify, staffVars } from '../core/notify.ts';

// everything below is tenant scoped
S.use(needTenant);
S.get(
  '/users',
  may('people'),
  wrap(
    async req =>
      await all(
        `SELECT u.id,u.name,u.email,u.phone,u.role,u.is_active,u.last_login_at,u.must_change_pw,u.perm_off,
    (SELECT string_agg(s.name, ', ' ORDER BY s.name) FROM service_members m JOIN services s ON s.id=m.service_id WHERE m.user_id=u.id AND m.tenant_id=?) services,
    (SELECT code FROM tenants h WHERE h.id=u.tenant_id) home_code
    FROM users u WHERE ${SAME_ORG('u.tenant_id')} AND (u.role='provider' OR u.tenant_id=?) ORDER BY u.is_active DESC, u.role DESC, u.name`,
        req.tenantId,
        req.tenantId,
        req.tenantId,
      ).then(async rows => {
        const codes = Object.fromEntries((await all('SELECT id, code FROM tenants')).map(t => [t.id, t.code]));
        for (const r of rows) {
          r.campuses = (await workOf({ id: r.id, tenant_id: (await one('SELECT tenant_id FROM users WHERE id=?', r.id)).tenant_id })).map(id => codes[id]);
          r.shared = r.campuses.length > 1;
        }
        return rows;
      }),
  ),
);
// A staff phone number is shown to requesters (not to students): digits, spaces and hyphens, with an optional + in front
const staffPhone = v => {
  const p = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  if (!/^\+?[0-9][0-9 -]{5,17}[0-9]$/.test(p)) throw bad('Phone: 7 to 15 digits (spaces and hyphens are fine), e.g. 98765 43210');
  return p;
};
// a tenant admin manages providers (and edits themselves); only the super admin manages tenant admins
async function managed(req) {
  const u = await one(
    `SELECT * FROM users WHERE id=? AND ${SAME_ORG('tenant_id')} AND (role='provider' OR tenant_id=?)`,
    req.params.id,
    req.tenantId,
    req.tenantId,
  );
  if (!u) throw notFound();
  if (req.user.role !== 'super_admin' && u.role !== 'provider' && u.id !== req.user.id) throw forbid();
  return u;
}
// a provider who also works on other campuses of the tenant: only the super admin switches them off, resets their password
// or changes their email or role (a campus admin takes them off their own campus's teams instead)
const notShared = async (req, u) => {
  if (req.user.role === 'super_admin' || u.id === req.user.id) return;
  if ((await workOf(u)).some(id => id !== req.tenantId))
    throw new HttpErr(
      403,
      'FORBIDDEN',
      `${u.name} also works on other campuses. Ask the super admin to change this; you can take them off your campus's teams.`,
    );
};
S.post(
  '/users',
  may('people'),
  wrap(async req => {
    const b = req.body;
    req_(b.name, 'Name required');
    req_(b.email, 'Email required');
    if (typeof b.name !== 'string' || typeof b.email !== 'string') throw bad('Name and email must be text');
    b.name = oneLine(b.name, 120);
    req_(b.name, 'Name required');
    b.phone = b.phone !== undefined && b.phone !== null && b.phone !== '' ? staffPhone(b.phone) : null;
    b.email = String(b.email).trim();
    if (!isEmail(b.email)) throw bad('Enter a valid email (one address)'); // the sign-in details go to this address
    const r = b.role === 'tenant_admin' ? 'tenant_admin' : 'provider';
    if (r === 'tenant_admin' && req.user.role !== 'super_admin') throw forbid();
    if (await one('SELECT 1 FROM users WHERE lower(email)=lower(?)', b.email)) throw new HttpErr(409, 'CONFLICT', 'Email already in use');
    const svcs: any[] = [];
    for (const id of new Set(Array.isArray(b.service_ids) ? b.service_ids : [])) {
      const s = await one('SELECT id, name FROM services WHERE id=? AND tenant_id=? AND is_active=1', id, req.tenantId);
      if (!s) throw bad('Unknown service');
      svcs.push(s.id);
    }
    const pw = tempPw();
    const off = r === 'tenant_admin' && Array.isArray(b.features_off) ? [...new Set(b.features_off.map(String))] : [];
    if (off.some((k: string) => !ADMIN_FEATURE_KEYS.includes(k))) throw bad('Unknown feature');
    const u = await insert('users', {
      id: uid(),
      tenant_id: req.tenantId,
      name: b.name,
      email: String(b.email).trim(),
      phone: b.phone,
      role: r,
      password_hash: await hashPw(pw),
      is_active: 1,
      must_change_pw: 1,
      pw_issued_at: now(),
      perm_off: off.length ? JSON.stringify(off) : null,
    });
    for (const sid of svcs) await insert('service_members', { id: uid(), tenant_id: req.tenantId, service_id: sid, user_id: u.id, created_at: now() });
    await notify({ tenant_id: req.tenantId }, [u.email], 'invite', await staffVars(u, pw));
    await audit(req, 'user.create', 'user', u.id, { email: u.email, role: r });
    return { id: u.id, temp_password: pw };
  }),
);
S.patch(
  '/users/:id',
  may('people'),
  wrap(async req => {
    const u = await managed(req),
      b = req.body;
    // on or off, as 1 or 0 (false or "0" used to slip past the checks below); a name is text; a new phone number looks like one
    if (b.is_active !== undefined) {
      if (![0, 1, true, false].includes(b.is_active)) throw bad('is_active must be 1 (active) or 0 (inactive)');
      b.is_active = b.is_active ? 1 : 0;
    }
    if (b.name !== undefined && (typeof b.name !== 'string' || !b.name.trim())) throw bad('Name required');
    if (b.name !== undefined) b.name = oneLine(b.name, 120);
    if (b.phone !== undefined && b.phone !== null && b.phone !== '' && String(b.phone).trim() !== String(u.phone || '').trim()) b.phone = staffPhone(b.phone);
    if (b.is_active === 0 && u.id === req.user.id) throw bad("You can't deactivate yourself");
    if (b.role && b.role !== u.role) {
      if (req.user.role !== 'super_admin' || !['provider', 'tenant_admin'].includes(b.role)) throw forbid();
    }
    const email = b.email ? String(b.email).trim() : u.email,
      emailChanged = email.toLowerCase() !== u.email.toLowerCase();
    if ((b.is_active !== undefined && b.is_active !== u.is_active) || (b.role && b.role !== u.role) || emailChanged) await notShared(req, u);
    // the email is how an account signs in and gets a new password: a session left open must not move it to another inbox
    if (emailChanged && u.id === req.user.id && !(await checkPw(String(b.current_password || ''), req.user.password_hash)))
      throw bad('Enter your current password to change your email');
    if (b.email && !isEmail(email)) throw bad('Enter a valid email (one address)');
    if (emailChanged && (await one('SELECT 1 FROM users WHERE lower(email)=lower(?)', email))) throw new HttpErr(409, 'CONFLICT', 'Email already in use');
    await run(
      'UPDATE users SET name=?, email=?, phone=?, role=?, is_active=? WHERE id=?',
      String(b.name ?? u.name).trim() || u.name,
      email,
      b.phone ?? u.phone,
      b.role || u.role,
      b.is_active ?? u.is_active,
      u.id,
    );
    if (b.is_active === 0) {
      await run('DELETE FROM service_members WHERE user_id=?', u.id);
      await run('UPDATE users SET token_v=coalesce(token_v,0)+1 WHERE id=?', u.id);
    } // …and their sessions end for good
    if (b.is_active === 0 || (b.role && b.role !== 'provider')) await run('DELETE FROM canteen_managers WHERE user_id=?', u.id); // a canteen job ends with the account or when they stop being a provider
    // features of a campus admin: only the super admin sets them (a campus admin can't widen or narrow their own)
    if (b.features_off !== undefined) {
      if (req.user.role !== 'super_admin') throw new HttpErr(403, 'FORBIDDEN', 'Only the super admin changes what a campus admin can see');
      if ((b.role || u.role) !== 'tenant_admin') throw bad('Features are only for campus admins');
      const off = [...new Set((Array.isArray(b.features_off) ? b.features_off : []).map(String))];
      if (off.some((k: string) => !ADMIN_FEATURE_KEYS.includes(k))) throw bad('Unknown feature');
      await run('UPDATE users SET perm_off=? WHERE id=?', off.length ? JSON.stringify(off) : null, u.id);
    }
    if (b.role === 'provider' && u.role === 'tenant_admin') await run('UPDATE users SET perm_off=NULL WHERE id=?', u.id); // back to provider: nothing to keep
    if (emailChanged) {
      // a forgot-password email already sent stops working, and the old address is told (it may be the real owner)
      await run('UPDATE users SET temp_pw_hash=NULL, temp_pw_expires=NULL WHERE id=?', u.id);
      await notify({ tenant_id: req.tenantId }, [u.email], 'email_changed', { ...(await staffVars(u)), new_email: email, changed_by: req.user.name });
    }
    if (b.role === 'tenant_admin' && u.role !== 'tenant_admin' && u.tenant_id !== req.tenantId)
      await run('UPDATE users SET tenant_id=? WHERE id=?', req.tenantId, u.id); // made campus admin of this campus
    if (b.is_active === 0 || (b.role && b.role !== 'provider'))
      await dropCaller(u.id, b.is_active === 0 ? 'account switched off' : 'no longer a service provider'); // so does a tele-caller's: their open leads go to the others
    const { current_password, ...logged } = b; // never a password in the audit log
    await audit(req, 'user.update', 'user', u.id, logged);
    return { ok: true };
  }),
);
S.post(
  '/users/:id/reset-password',
  may('people'),
  wrap(async req => {
    const u = await managed(req);
    await notShared(req, u);
    if (u.id === req.user.id) throw bad('Change your own password from Profile');
    if (!u.is_active) throw bad('Activate this account first');
    const pw = tempPw();
    await run(
      'UPDATE users SET password_hash=?, must_change_pw=1, pw_issued_at=?, temp_pw_hash=NULL, temp_pw_expires=NULL, token_v=coalesce(token_v,0)+1 WHERE id=?',
      await hashPw(pw),
      now(),
      u.id,
    );
    await notify({ tenant_id: req.tenantId }, [u.email], 'password_reset', await staffVars(u, pw));
    await audit(req, 'user.reset_password', 'user', u.id, { email: u.email });
    return { temp_password: pw };
  }),
);
