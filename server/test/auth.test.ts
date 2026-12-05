import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isBcrypt } from '../src/auth/passwords.js';
import { freshOffice, type Office } from './support.js';

let o: Office;
beforeAll(async () => {
  o = await freshOffice();
});
afterAll(async () => o.close());

describe('sign-in: the same accounts and passwords as the old Desk', () => {
  it('a person signs in with the password they have today, and gets an RS256 pass', async () => {
    const t = await o.login('asha');
    expect(jwt.decode(t, { complete: true })?.header.alg).toBe('RS256');
    const me = await o.as(t).get('/me');
    expect(me.body.data.user).toMatchObject({ id: 'asha', role: 'tenant_admin' });
    expect(JSON.stringify(me.body)).not.toMatch(/password_hash|token_v/);
  });

  it('a wrong password, a pass signed another way, "none", and no pass are each refused', async () => {
    expect((await request(o.app).post('/api/auth/login').send({ email: 'asha@example.com', password: 'nope1234' })).status).toBe(401);
    const forged = jwt.sign({ sub: 'asha', role: 'tenant_admin', tid: 't-a', v: 0 }, 'a-shared-secret', { algorithm: 'HS256' });
    const none = jwt.sign({ sub: 'asha', role: 'tenant_admin', tid: 't-a', v: 0 }, '', { algorithm: 'none' });
    for (const t of [forged, none, '']) expect((await o.as(t).get('/me')).status).toBe(401);
  });

  it('ten wrong tries rest the account for 15 minutes', async () => {
    for (let i = 0; i < 10; i++) await request(o.app).post('/api/auth/login').send({ email: 'mohan@example.com', password: 'wrong' + i });
    const r = await request(o.app).post('/api/auth/login').send({ email: 'mohan@example.com', password: o.PW });
    expect(r.status).toBe(429);
  });

  it('changing the password ends other passes; while the old Desk runs it stays in the old format', async () => {
    const t1 = await o.login('kavya');
    const r = await o.as(t1).post('/me/password', { current: o.PW, password: 'NewPass2026' });
    expect(r.status).toBe(200);
    expect((await o.as(t1).get('/me')).status).toBe(401);
    expect((await o.as(r.body.data.token).get('/me')).status).toBe(200);
    expect(isBcrypt((await o.db('users').where({ id: 'kavya' }).first()).password_hash)).toBe(false);
  });

  it('a provider cannot act on a campus of another group', async () => {
    expect((await o.as(await o.login('xavi'), 't-a').get('/me')).status).toBe(403);
  });
});

describe('at switch-over (PASSWORD_FORMAT=bcrypt)', () => {
  it('an old password becomes bcrypt at its next sign-in, and still works after', async () => {
    const b = await freshOffice('bcrypt');
    try {
      await b.login('asha');
      expect(isBcrypt((await b.db('users').where({ id: 'asha' }).first()).password_hash)).toBe(true);
      expect(await b.login('asha')).toBeTruthy();
    } finally {
      await b.close();
    }
  });
});
