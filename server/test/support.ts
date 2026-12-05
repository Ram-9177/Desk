import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { memoryLimiter } from '../src/auth/limits.js';
import { hashPassword } from '../src/auth/passwords.js';
import { tokens } from '../src/auth/tokens.js';
import { connect } from '../src/db/knex.js';
import { migrate } from '../src/db/migrate.js';

/**
 * A real database for each test file: ONE Desk's own schema (made by the old server's db.js, as on the live server),
 * then this server's migrations, then two campuses of one group and a third of another group, with made-up people.
 */
const ADMIN = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost/postgres';
const ROOT = path.resolve(import.meta.dirname, '../..');

export async function freshOffice(format: 'legacy' | 'bcrypt' = 'legacy') {
  const name = 'desk_ts_' + crypto.randomBytes(4).toString('hex');
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = ADMIN.replace(/\/[^/]*$/, '/' + name);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-ts-'));
  execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', "const m = await import('./src/db.js'); await m.pool.end();"], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: url, UPLOAD_DIR: path.join(tmp, 'u') },
    stdio: 'pipe',
  });
  const db = connect(url, 5);
  await migrate(db);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(path.join(tmp, 'priv.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
  fs.writeFileSync(path.join(tmp, 'pub.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
  const tk = tokens(path.join(tmp, 'priv.pem'), path.join(tmp, 'pub.pem'), 24);
  const app = buildApp({ db, tokens: tk, limits: memoryLimiter(), passwordFormat: format, report: () => {} });

  await db('orgs').insert([
    { id: 'org-sm', code: 'SM', name: "St. Mary's Group", created_at: '2026-12-01' },
    { id: 'org-x', code: 'XO', name: 'Other group', created_at: '2026-12-01' },
  ]);
  await db('tenants').insert([
    { id: 't-a', code: 'SMGG', name: "St. Mary's Guntur", slug: 'smgg', org_id: 'org-sm' },
    { id: 't-b', code: 'SMWEC', name: "St. Mary's Women's Engg", slug: 'smwec', org_id: 'org-sm' },
    { id: 't-x', code: 'XC', name: 'Other campus', slug: 'xc', org_id: 'org-x' },
  ]);
  const PW = 'Desk2026ok';
  const person = async (id: string, name: string, role: string, tenant: string | null) =>
    db('users').insert({ id, name, email: `${id}@example.com`, role, tenant_id: tenant, password_hash: await hashPassword(PW, 'legacy'), is_active: 1 });
  await person('sa', 'Super Admin', 'super_admin', null);
  await person('asha', 'Asha Admin', 'tenant_admin', 't-a');
  await person('bina', 'Bina Admin', 'tenant_admin', 't-b');
  await person('kavya', 'Kavya Clerk', 'provider', 't-a');
  await person('mohan', 'Mohan Clerk', 'provider', 't-a');
  await person('xavi', 'Xavi Outsider', 'provider', 't-x');

  const login = async (id: string) => (await request(app).post('/api/auth/login').send({ email: `${id}@example.com`, password: PW })).body.data.token as string;
  const as = (token: string, tenant?: string) => {
    const go = (t: request.Test) => {
      void t.set('Authorization', `Bearer ${token}`);
      if (tenant) void t.set('X-Tenant-Id', tenant);
      return t;
    };
    return {
      get: (u: string) => go(request(app).get('/api' + u)),
      post: (u: string, b: object = {}) => go(request(app).post('/api' + u).send(b)),
      put: (u: string, b: object = {}) => go(request(app).put('/api' + u).send(b)),
      del: (u: string) => go(request(app).delete('/api' + u)),
    };
  };
  const turnOnAccounts = (tenant: string) => db('tenants').where({ id: tenant }).update({ features_on: JSON.stringify(['accounts']) });
  const close = async () => {
    await db.destroy();
    const a = new pg.Client({ connectionString: ADMIN });
    await a.connect();
    await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await a.end();
  };
  return { db, app, tk, PW, login, as, turnOnAccounts, close };
}
export type Office = Awaited<ReturnType<typeof freshOffice>>;
