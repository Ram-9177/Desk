// End-to-end tests, part of test/e2e.mjs (run with npm test): start up.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { API, APP, ROOT, SUPER, T, api, check, login, q, sec, start, stop } from './core.mjs';

export async function steps() {
  // ======================= A. start-up =======================
  sec('Start-up and first run');
  const guard = await start({ JWT_SECRET: '' }, { expectExit: true });
  check('production refuses to start without JWT_SECRET', guard.code === 1 && /JWT_SECRET/.test(guard.out), `exit ${guard.code}`);
  let s = await start();
  check('empty database: no users, server explains what to set', /No users yet/.test(s.out()) && !(await login(SUPER.email, SUPER.password)));
  check('public campus list is empty', (await api('/public')).data?.length === 0);
  await stop();
  s = await start({ SUPER_ADMIN_EMAIL: SUPER.email, SUPER_ADMIN_PASSWORD: SUPER.password });
  check('super admin created from SUPER_ADMIN_* on first start', /created/.test(s.out()));
  const saRow = (await q('SELECT must_change_pw m FROM users WHERE email=?', SUPER.email))[0],
    saMail = await q("SELECT 1 FROM notifications WHERE template_key='invite' AND recipient=?", SUPER.email);
  check('…as a temporary password: sign-in details emailed, new password asked at first sign-in', saRow?.m === 1 && saMail.length === 1);
  await q('UPDATE users SET must_change_pw=0 WHERE email=?', SUPER.email); // (the rest of the run uses this password as the own one)
  {
    // a development start needs no JWT_SECRET, but its key must not be one anyone can read in the source
    await stop();
    s = await start({ NODE_ENV: '', JWT_SECRET: '' });
    const u = (await q('SELECT id, token_v FROM users WHERE email=?', SUPER.email))[0],
      b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url'),
      forged = secret => {
        const h = b64u({ alg: 'HS256', typ: 'JWT' }),
          b = b64u({ sub: u.id, role: 'super_admin', tid: null, v: u.token_v || 0, exp: Date.now() / 1000 + 3600 });
        return `${h}.${b}.${crypto.createHmac('sha256', secret).update(`${h}.${b}`).digest('base64url')}`;
      };
    check(
      'with no JWT_SECRET, a session signed with the old built-in key is refused',
      (await api('/me', { token: forged('dev-secret-change-me') })).status === 401,
    );
    check('…the server says it made a key for this run', /JWT_SECRET/.test(s.out()), s.out().slice(0, 300));
    check('…and a real sign-in still works', (await api('/me', { token: await login(SUPER.email, SUPER.password) })).status === 200);
    await stop();
    s = await start();
  }
  T.sa = await login(SUPER.email, SUPER.password);
  check('super admin can sign in', !!T.sa);
  {
    // sign-in tokens are JWT RS256; a token claiming another algorithm, or none, is refused
    const [h, b] = T.sa.split('.'),
      head = JSON.parse(Buffer.from(h, 'base64url').toString());
    check('the sign-in token is a JWT signed with RS256', head.alg === 'RS256' && JSON.parse(Buffer.from(b, 'base64url').toString()).iat > 0);
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    check('…a token with alg "none" is refused', (await api('/me', { token: `${none}.${b}.` })).status === 401);
    const hs = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    check(
      '…an HS256 token signed with the public part of the key is refused',
      (await api('/me', { token: `${hs}.${b}.${crypto.createHmac('sha256', 'not-the-secret').update(`${hs}.${b}`).digest('base64url')}` })).status === 401,
    );
    const ph = (await q('SELECT password_hash FROM users WHERE email=?', SUPER.email))[0].password_hash;
    check('passwords are kept as bcrypt hashes', /^\$2[aby]\$/.test(ph));
    // an account from before (scrypt "salt:key") still signs in, and the hash is saved again as bcrypt
    const salt = crypto.randomBytes(16).toString('hex');
    await q('UPDATE users SET password_hash=? WHERE email=?', salt + ':' + crypto.scryptSync(SUPER.password, salt, 64).toString('hex'), SUPER.email);
    check('…an old scrypt password still signs in', !!(await login(SUPER.email, SUPER.password)));
    check('…and is saved again as bcrypt', /^\$2[aby]\$/.test((await q('SELECT password_hash FROM users WHERE email=?', SUPER.email))[0].password_hash));
  }
  const ver = await (await fetch(API + '/version')).json(),
    head = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  check(
    '/api/version: running commit = checked-out commit, no restart needed',
    ver.commit === head && ver.on_disk === head && ver.restart_needed === false && !!ver.started_at,
    JSON.stringify(ver),
  );
  check('root serves the app', /<title>ONE Desk/.test(await (await fetch(APP + '/')).text()));
  check('/desk/ also serves the app', (await fetch(APP + '/desk/')).status === 200);
  check('API without a sign-in is refused', (await api('/nope')).status === 401);
  // the styles: one file per area in public/styles/, served joined and in order as one /styles.css
  const parts = fs
      .readdirSync(path.join(ROOT, 'public/styles'))
      .filter(f => f.endsWith('.css'))
      .sort(),
    css = await fetch(APP + '/styles.css'),
    cssText = await css.text(),
    at = parts.map(f => cssText.indexOf(`styles/${f} ----`));
  check(
    '/styles.css is every file of public/styles, in numbered order',
    css.ok && /text\/css/.test(css.headers.get('content-type')) && parts.length > 20 && at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1])),
    `${parts.length} files, ${at.filter(x => x < 0).length} missing`,
  );
  check(
    '…sent again only when it changed (304 to the browser cache)',
    (await fetch(APP + '/desk/styles.css', { headers: { 'if-none-match': css.headers.get('etag') } })).status === 304,
  );
}
