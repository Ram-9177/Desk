import crypto from 'node:crypto';
import { hashPw, run, now, one, checkPw, all, SAME_ORG } from '../db.ts';
import { needsRehash } from './passwords.ts';
import express from 'express';
import { app } from './app.ts';
import { HttpErr, audit, bad, oneEmail, wrap } from './http.ts';
import { OWNER, auth, limit, strike, tempPw, tokenFor, tooMany, workOf } from './auth.ts';
import { TEMP_PW_DAYS, notify, staffVars, tempPwDead } from './notify.ts';
import { tenantOut } from '../desk/domain.ts';

// ---------- auth ----------
const NO_ACCOUNT = await hashPw(crypto.randomBytes(12).toString('hex')); // checked when no account matches, so a wrong email takes as long as a wrong password
// An account that becomes a super admin belongs to no campus: it leaves its teams and escalation roles (tickets escalated to it go back in line)
export async function leaveTeams(userId) {
  await run('DELETE FROM service_members WHERE user_id=?', userId);
  await run('DELETE FROM service_escalations WHERE user_id=?', userId);
  await run('UPDATE services SET escalation_user_id=NULL WHERE escalation_user_id=?', userId);
  await run("UPDATE tickets SET escalated_at=NULL, escalated_to=NULL WHERE escalated_to=? AND status IN ('open','in_progress','hold')", userId);
}
// wrong passwords for one account from all addresses together, per hour (each address also gets 10 per 15 minutes)
const LOGIN_ACCOUNT_TRIES = Number(process.env.LOGIN_ACCOUNT_TRIES) || 50;
app.post(
  '/api/auth/login',
  wrap(async req => {
    // a whole campus often shares one address: the count per address is generous, and wrong tries are counted per account
    limit('login:' + req.ip, 300, 900e3);
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '',
      pw = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '';
    const tries = `login-bad:${req.ip}:${email}`,
      acct = `login-acct:${email}`; // the same account guessed from many addresses at once
    if (tooMany(tries, 10)) throw new HttpErr(429, 'RATE_LIMIT', 'Too many wrong tries for this account. Wait 15 minutes, or tap “Forgot password?”.');
    if (tooMany(acct, LOGIN_ACCOUNT_TRIES, 3600e3))
      throw new HttpErr(429, 'RATE_LIMIT', 'Too many wrong tries for this account. Wait an hour, or tap “Forgot password?”.');
    const u = email ? await one('SELECT * FROM users WHERE lower(email)=? AND is_active=1', email) : null;
    const own = (await checkPw(pw, u ? u.password_hash : NO_ACCOUNT)) && !!u; // the same work whether or not the account exists
    const temp = !!u && !own && !!u.temp_pw_hash && u.temp_pw_expires > now() && (await checkPw(pw, u.temp_pw_hash));
    if (!own && !temp) {
      strike(tries);
      strike(acct);
      throw new HttpErr(401, 'UNAUTHORIZED', 'Wrong email or password');
    }
    // the temporary password an admin issued (new account, reset) works for TEMP_PW_DAYS days
    if (own && u.must_change_pw && tempPwDead(u.pw_issued_at))
      throw new HttpErr(
        401,
        'TEMP_EXPIRED',
        `This temporary password has run out (it works for ${TEMP_PW_DAYS} days). Tap “Forgot password?” to get a new one by email, or ask your admin to reset it.`,
      );
    // signed in with the emailed temporary password: they must choose a new one now
    if (temp) await run('UPDATE users SET must_change_pw=1 WHERE id=?', u.id);
    if (OWNER && u.email.toLowerCase() === OWNER && (u.role !== 'super_admin' || u.tenant_id)) {
      await run("UPDATE users SET role='super_admin', tenant_id=NULL WHERE id=?", u.id);
      await leaveTeams(u.id);
    } // the owner signs in as super admin
    await run('UPDATE users SET last_login_at=? WHERE id=?', now(), u.id);
    if (own && needsRehash(u.password_hash)) await run('UPDATE users SET password_hash=? WHERE id=?', await hashPw(pw), u.id); // an old (scrypt) hash: saved again as bcrypt
    return { token: tokenFor(await one('SELECT * FROM users WHERE id=?', u.id)) };
  }),
);

// Forgot password: email a temporary password (valid 1 hour) to that address if it is a ONE Desk account. Their own password
// keeps working until they sign in with the temporary one, so a stranger typing their email can't lock them out.
// The answer is the same either way, so it doesn't reveal who has an account.
app.post(
  '/api/auth/forgot',
  wrap(async req => {
    const email = oneEmail(req.body.email);
    limit('forgot:' + req.ip, 10, 900e3);
    if (!email) throw bad('Enter your email');
    const msg = {
      ok: true,
      message:
        'If this email has a ONE Desk account, a temporary password is on its way. It works for 1 hour. Check your spam folder too. If you asked in the last hour, use the email you already have.',
    };
    const u = await one('SELECT * FROM users WHERE lower(email)=? AND is_active=1', email);
    if (!u) {
      await hashPw('no such account');
      return msg;
    } // …and takes as long
    // one temporary password an hour: asking again (anyone can, with your address) never cancels the one already in your inbox
    if (u.temp_pw_hash && u.temp_pw_expires > now()) {
      await hashPw('already sent');
      return msg;
    }
    try {
      limit('forgot-u:' + u.id, 3, 3600e3);
    } catch {
      return msg;
    } // at most 3 emails an hour per account
    const pw = tempPw(),
      exp = new Date(Date.now() + 3600e3).toISOString();
    await run('UPDATE users SET temp_pw_hash=?, temp_pw_expires=? WHERE id=?', await hashPw(pw), exp, u.id);
    await notify({ tenant_id: u.tenant_id }, [u.email], 'password_forgot', await staffVars(u, pw));
    return msg;
  }),
);

export const S = express.Router();
S.use(auth);
S.get(
  '/me',
  wrap(async req => {
    const { password_hash, temp_pw_hash, temp_pw_expires, token_v, pw_issued_at, ...u } = req.user; // never a password hash, in any form
    const ORGJ = 'SELECT t.*, o.name org_name, o.code org_code FROM tenants t LEFT JOIN orgs o ON o.id=t.org_id';
    // a provider sees every active campus of their tenant (and works on the ones in `work`); a campus admin their own campus
    const tenants =
      u.role === 'super_admin'
        ? await all(`${ORGJ} ORDER BY o.name, t.name`)
        : u.role === 'provider'
          ? await all(`${ORGJ} WHERE (t.is_active=1 AND ${SAME_ORG('t.id')}) OR t.id=? ORDER BY t.name`, u.tenant_id, u.tenant_id)
          : await all(`${ORGJ} WHERE t.id=?`, u.tenant_id);
    return {
      user: u,
      tenants: tenants.map(tenantOut),
      org: u.tenant_id ? (await one('SELECT o.* FROM orgs o JOIN tenants t ON t.org_id=o.id WHERE t.id=?', u.tenant_id)) || null : null,
      work: u.role === 'super_admin' ? [] : await workOf(u),
    };
  }),
);
S.post(
  '/me/password',
  wrap(async req => {
    const pw = String(req.body.password || '');
    // the current password is always required: the temporary one from the email on first sign-in, the own one afterwards
    const cur = String(req.body.current || ''),
      viaTemp = req.user.temp_pw_hash && req.user.temp_pw_expires > now() && (await checkPw(cur, req.user.temp_pw_hash));
    if (!(await checkPw(cur, req.user.password_hash)) && !viaTemp)
      throw bad(req.user.must_change_pw ? 'Temporary password is wrong' : 'Current password is wrong');
    if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw bad('Use at least 8 characters with letters and numbers');
    if (pw === cur || (await checkPw(pw, req.user.password_hash))) throw bad('Pick a password different from the current one');
    await run(
      'UPDATE users SET password_hash=?, must_change_pw=0, temp_pw_hash=NULL, temp_pw_expires=NULL, pw_issued_at=NULL, token_v=coalesce(token_v,0)+1 WHERE id=?',
      await hashPw(pw),
      req.user.id,
    );
    await notify({ tenant_id: req.user.tenant_id }, [req.user.email], 'password_changed', { ...(await staffVars(req.user, pw)), password: pw });
    await audit(req, 'user.password_changed', 'user', req.user.id, {});
    return { ok: true, token: tokenFor(await one('SELECT * FROM users WHERE id=?', req.user.id)) }; // every other session of this account is signed out; this one goes on
  }),
);
