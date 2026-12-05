import type { NextFunction, Request, Response } from 'express';
import type { Knex } from 'knex';
import { HttpErr, forbid } from '../http.js';
import type { Tokens } from './tokens.js';

export interface User {
  id: string;
  tenant_id: string | null;
  name: string;
  email: string;
  role: 'super_admin' | 'tenant_admin' | 'provider';
  is_active: number;
  must_change_pw: number;
  token_v: number | null;
  perm_off: string | null;
  password_hash: string | null;
  temp_pw_hash: string | null;
  temp_pw_expires: string | null;
  pw_issued_at: string | null;
}
declare module 'express-serve-static-core' {
  interface Request {
    user: User;
    tenantId: string | null;
  }
}
const MUST_CHANGE_OK = new Set(['GET /api/me', 'POST /api/me/password']);
/** The same tenants as `tenants` of ONE Desk: the campuses of one organisation. */
export const sameOrg = (db: Knex, a: string, b: string) =>
  db('tenants as x').join('tenants as y', 'x.org_id', 'y.org_id').where({ 'x.id': a, 'y.id': b }).first('x.id');

/**
 * Who is calling, and on which campus: the rules of ONE Desk. A super admin picks any campus (X-Tenant-Id); a campus admin
 * works on their own; a provider on any active campus of their organisation. A pass ends when the password changes or the
 * account is switched off (token_v), and a temporary password opens only "who am I" and "choose my password".
 */
export function signedIn(db: Knex, tokens: Tokens) {
  return (req: Request, _res: Response, next: NextFunction) => {
    (async () => {
      const p = tokens.verify((req.headers.authorization ?? '').replace(/^Bearer /, ''));
      if (!p) throw new HttpErr(401, 'UNAUTHORIZED', 'Please sign in');
      const u = (await db('users').where({ id: p.sub, is_active: 1 }).first()) as User | undefined;
      if (!u || (p.v ?? 0) !== (u.token_v ?? 0)) throw new HttpErr(401, 'UNAUTHORIZED', 'Please sign in');
      if (u.must_change_pw && !MUST_CHANGE_OK.has(`${req.method} ${req.baseUrl}${req.path}`.replace(/\/$/, '')))
        throw new HttpErr(403, 'PASSWORD_CHANGE_REQUIRED', 'Choose your own password first.');
      req.user = u;
      const hdr = typeof req.headers['x-tenant-id'] === 'string' ? req.headers['x-tenant-id'] : '';
      if (u.role === 'super_admin') req.tenantId = hdr || null;
      else if (hdr && hdr !== u.tenant_id) {
        const live = await db('tenants').where({ id: hdr, is_active: 1 }).first('id');
        if (u.role !== 'provider' || !live || !u.tenant_id || !(await sameOrg(db, hdr, u.tenant_id))) throw forbid();
        req.tenantId = hdr;
      } else req.tenantId = u.tenant_id;
    })().then(() => next(), next);
  };
}
