import express from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { now } from '../db/knex.js';
import { HttpErr, bad, parse, wrap } from '../http.js';
import { audit } from '../audit.js';
import type { Limiter } from './limits.js';
import { checkPassword, hashPassword, isBcrypt, passwordProblem } from './passwords.js';
import type { User } from './session.js';
import type { Tokens } from './tokens.js';

const TEMP_PW_DAYS = 14;
const NO_ACCOUNT = 'f1c4b0e7d2a9:' + '0'.repeat(128); // the same work whether or not the account exists
const Login = z.object({
  email: z.string({ message: 'Type your email' }).trim().toLowerCase().max(254),
  password: z.string({ message: 'Type your password' }).max(200),
});

export function signInRoutes(db: Knex, tokens: Tokens, limits: Limiter, format: 'legacy' | 'bcrypt') {
  const r = express.Router();
  const pass = (u: User) => tokens.sign({ sub: u.id, role: u.role, tid: u.tenant_id, v: u.token_v ?? 0 });
  r.post(
    '/auth/login',
    wrap(async (req) => {
      const { email, password } = parse(Login, req.body);
      const tries = `login-bad:${req.ip}:${email}`;
      if ((await limits.count(tries, 900e3)) >= 10)
        throw new HttpErr(429, 'RATE_LIMIT', 'Too many wrong tries for this account. Wait 15 minutes, or tap “Forgot password?”.');
      const u = (email ? await db('users').whereRaw('lower(email)=?', [email]).andWhere({ is_active: 1 }).first() : undefined) as User | undefined;
      const own = (await checkPassword(password, u?.password_hash ?? NO_ACCOUNT)) && !!u;
      const temp = !!u && !own && !!u.temp_pw_hash && (u.temp_pw_expires ?? '') > now() && (await checkPassword(password, u.temp_pw_hash));
      if (!u || (!own && !temp)) {
        await limits.hit(tries, 900e3);
        throw new HttpErr(401, 'UNAUTHORIZED', 'Wrong email or password');
      }
      if (own && u.must_change_pw && u.pw_issued_at && u.pw_issued_at < new Date(Date.now() - TEMP_PW_DAYS * 864e5).toISOString())
        throw new HttpErr(401, 'TEMP_EXPIRED', `This temporary password has run out (it works for ${TEMP_PW_DAYS} days). Ask your admin to reset it.`);
      await limits.clear(tries);
      const set: Record<string, unknown> = { last_login_at: now() };
      if (temp) set.must_change_pw = 1;
      // at switch-over, an old-format password becomes bcrypt at its next sign-in
      if (own && format === 'bcrypt' && !isBcrypt(u.password_hash)) set.password_hash = await hashPassword(password, 'bcrypt');
      await db('users').where({ id: u.id }).update(set);
      return { token: pass({ ...u, ...set } as User) };
    }),
  );
  return r;
}

export function meRoutes(db: Knex, tokens: Tokens, format: 'legacy' | 'bcrypt') {
  const r = express.Router();
  r.get(
    '/me',
    wrap(async (req) => {
      const { password_hash: _a, temp_pw_hash: _b, temp_pw_expires: _c, token_v: _d, pw_issued_at: _e, ...user } = req.user;
      const base = db('tenants as t').leftJoin('orgs as o', 'o.id', 't.org_id').select('t.id', 't.code', 't.name', 't.slug', 't.timezone', 't.is_active', 't.features_off', 't.features_on', 'o.name as org_name');
      const tenants =
        user.role === 'super_admin'
          ? await base.orderBy([{ column: 'o.name' }, { column: 't.name' }])
          : user.role === 'provider'
            ? await base.where('t.org_id', db('tenants').select('org_id').where({ id: user.tenant_id })).andWhere('t.is_active', 1).orderBy('t.name')
            : await base.where('t.id', user.tenant_id);
      return { user, tenants };
    }),
  );
  r.post(
    '/me/password',
    wrap(async (req) => {
      const b = parse(z.object({ current: z.string().max(200).default(''), password: z.string().max(200).default('') }), req.body);
      const u = req.user;
      const viaTemp = !!u.temp_pw_hash && (u.temp_pw_expires ?? '') > now() && (await checkPassword(b.current, u.temp_pw_hash));
      if (!(await checkPassword(b.current, u.password_hash)) && !viaTemp) throw bad(u.must_change_pw ? 'Temporary password is wrong' : 'Current password is wrong');
      const problem = passwordProblem(b.password);
      if (problem) throw bad(problem);
      if (b.password === b.current || (await checkPassword(b.password, u.password_hash))) throw bad('Pick a password different from the current one');
      await db('users')
        .where({ id: u.id })
        .update({ password_hash: await hashPassword(b.password, format), must_change_pw: 0, temp_pw_hash: null, temp_pw_expires: null, pw_issued_at: null, token_v: db.raw('coalesce(token_v,0)+1') });
      await audit(db, req, 'user.password_changed', 'user', u.id);
      const fresh = (await db('users').where({ id: u.id }).first()) as User;
      return { ok: true, token: tokens.sign({ sub: fresh.id, role: fresh.role, tid: fresh.tenant_id, v: fresh.token_v ?? 0 }) };
    }),
  );
  return r;
}
