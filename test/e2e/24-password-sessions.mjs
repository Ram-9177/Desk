// End-to-end tests, part of test/e2e.mjs (run with npm test): password sessions.
import { API, APP, T, api, check, fails, login, ok, q, sec, start, stop } from './core.mjs';

export async function steps() {
  sec('Forgot password: a temporary password by email');
  {
    const pav = (await q("SELECT email FROM users WHERE email LIKE 'pavan%' LIMIT 1"))[0].email,
      mustChange = async e => (await q('SELECT must_change_pw m FROM users WHERE email=?', e))[0]?.m;
    const r1 = await api('/auth/forgot', { method: 'POST', body: { email: 'nobody-here@example.com' } }),
      r2 = await api('/auth/forgot', { method: 'POST', body: { email: pav.toUpperCase() } });
    check('the same answer for a known and an unknown email', r1.status === 200 && r2.status === 200 && r1.data.message === r2.data.message);
    const fm = await q("SELECT recipient, body FROM notifications WHERE template_key='password_forgot' ORDER BY created_at DESC");
    const tpw = fm[0]?.body.match(/Temporary password: (\S+)/)?.[1];
    check('only the real account gets the email, with a temporary password', fm.length === 1 && fm[0].recipient === pav && !!tpw);
    const lt = await api('/auth/login', { method: 'POST', body: { email: pav, password: tpw } });
    check('the temporary password signs in and asks for a new password', lt.status === 200 && (await mustChange(pav)) === 1);
    await ok('choosing a new password with the temporary one', '/me/password', {
      token: lt.data.token,
      method: 'POST',
      body: { current: tpw, password: 'Pavan#New2026' },
    });
    check(
      'after that the temporary one stops working and the new one works',
      !(await login(pav, tpw)) && !!(await login(pav, 'Pavan#New2026')) && (await mustChange(pav)) === 0,
    );
    check(
      'choosing a new password signs out every other session of the account; this one carries on with a new token',
      (await api('/me', { token: lt.data.token })).status === 401 && (await api('/me', { token: T.pavan })).status === 401,
    );
    await api('/auth/forgot', { method: 'POST', body: { email: pav } });
    const tpw2 = (
      await q("SELECT body FROM notifications WHERE template_key='password_forgot' AND recipient=? ORDER BY created_at DESC LIMIT 1", pav)
    )[0].body.match(/Temporary password: (\S+)/)[1];
    await api('/auth/forgot', { method: 'POST', body: { email: pav } });
    const again = await api('/auth/forgot', { method: 'POST', body: { email: pav } });
    check(
      'asking again within the hour (anyone can, with your address) does not cancel the temporary password already in the inbox',
      again.status === 200 &&
        again.data.message === r1.data.message &&
        (await q("SELECT count(*)::int n FROM notifications WHERE template_key='password_forgot' AND recipient=?", pav))[0].n === 2 &&
        !!(await login(pav, tpw2)),
    );
    const stuck = await login(pav, tpw2);
    check(
      'a session from a temporary password can only choose a new password: the rest of the desk stays shut',
      (await api('/tickets', { token: stuck })).status === 403 &&
        (await api('/me', { token: stuck })).status === 200 &&
        !('temp_pw_hash' in (await api('/me', { token: stuck })).data.user) &&
        !('password_hash' in (await api('/me', { token: stuck })).data.user) &&
        !('token_v' in (await api('/me', { token: stuck })).data.user),
    );
    await fails(
      '…and the new password cannot be the temporary one again',
      '/me/password',
      { token: stuck, method: 'POST', body: { current: tpw2, password: tpw2 } },
      400,
      'different',
    );
    await q('UPDATE users SET must_change_pw=0 WHERE email=?', pav); // (the person did not use it: their own password still stands)
    check('the own password keeps working while a temporary one is out (no lock-out)', !!(await login(pav, 'Pavan#New2026')));
    await q('UPDATE users SET temp_pw_expires=? WHERE email=?', new Date(Date.now() - 1000).toISOString(), pav);
    const last = (
      await q("SELECT body FROM notifications WHERE template_key='password_forgot' AND recipient=? ORDER BY created_at DESC LIMIT 1", pav)
    )[0].body.match(/Temporary password: (\S+)/)[1];
    check('an expired temporary password is refused', !(await login(pav, last)));
    const tk2 = await login(pav, 'Pavan#New2026');
    const bk = await ok('(back to the usual test password)', '/me/password', {
      token: tk2,
      method: 'POST',
      body: { current: 'Pavan#New2026', password: 'Pavan2026ok' },
    });
    check('the answer carries the new session', (await api('/me', { token: bk.token })).status === 200 && (await api('/me', { token: tk2 })).status === 401);
    // wrong tries are counted per account: a few wrong passwords do not lock the whole campus out, ten do stop that account for a while
    for (let i = 0; i < 10; i++) await api('/auth/login', { method: 'POST', body: { email: 'lata@example.com', password: 'wrong-' + i } });
    const locked = await api('/auth/login', { method: 'POST', body: { email: 'lata@example.com', password: 'wrong-again' } });
    check(
      'ten wrong passwords for one account: that account waits 15 minutes; everyone else on the same network still signs in',
      locked.status === 429 && /Forgot password/.test(locked.error.message) && !!(await login(pav, 'Pavan2026ok')),
      `${locked.status} ${locked.error?.message}`,
    );
    check(
      'a password that is not text is simply wrong (it used to answer 500)',
      (await api('/auth/login', { method: 'POST', body: { email: pav, password: 12345678 } })).status === 401,
    );
    await stop();
    await start(); // (fresh counts)
    T.pavan = await login(pav, 'Pavan2026ok');
  }

  sec('Sessions, headers and checks (18 Nov audit)');
  {
    // one account guessed from many addresses: after 50 wrong passwords in an hour it is locked for everyone, other accounts are not
    const bad = i =>
      api('/auth/login', { method: 'POST', ip: `10.88.${i >> 8}.${i & 255}`, body: { email: 'spread-guess@example.com', password: `Wrong${i}x` } });
    for (let i = 0; i < 50; i++) await bad(i);
    const r = await bad(999);
    check('50 wrong passwords for one account from 50 addresses: the next is refused', r.status === 429, r.status);
    const other = await api('/auth/login', { method: 'POST', ip: '10.88.9.9', body: { email: 'someone-else@example.com', password: 'Wrong1x' } });
    check('…another account is not affected', other.status === 401, other.status);
  }
  {
    const page = await fetch(APP + '/'),
      csp = page.headers.get('content-security-policy') || '';
    check(
      'every page carries a Content-Security-Policy: own scripts only, Google Fonts, pictures from the site and https, not framed',
      /script-src 'self'(;| )/.test(csp) &&
        !/script-src[^;]*unsafe-inline/.test(csp) &&
        /fonts\.googleapis\.com/.test(csp) &&
        /fonts\.gstatic\.com/.test(csp) &&
        /img-src 'self' data: blob: https:/.test(csp) &&
        /frame-ancestors 'none'/.test(csp) &&
        /frame-src 'self' blob:/.test(csp),
      csp,
    );
    const idx = await page.text();
    check(
      '…and the app page has no inline script left (the install catcher is boot.js)',
      !/<script>(?!<\/script>)/.test(idx) && idx.includes('src="boot.js"') && (await fetch(APP + '/boot.js')).status === 200,
    );
    check(
      'the guide page keeps its own small script',
      /script-src 'self' 'unsafe-inline'/.test((await fetch(APP + '/guide/requestor.html')).headers.get('content-security-policy') || ''),
    );
    const big = JSON.stringify({ email: 'x@example.com', password: 'y'.repeat(2e6) });
    check(
      'a request without a sign-in takes a small body (no tens of MB posted to sign-in)',
      (await fetch(API + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: big })).status === 413,
    );
    const hostSent = await new Promise(res => {
      const u = new URL(APP + '/');
      import('node:http').then(h =>
        h
          .get({ host: u.hostname, port: u.port, path: '/', headers: { host: 'evil.example.com' } }, r => {
            r.resume();
            res(r.statusCode);
          })
          .on('error', () => res(0)),
      );
    });
    await new Promise(r => setTimeout(r, 300));
    check(
      'a made-up Host header never becomes the address emails link to',
      hostSent === 200 && !(await q("SELECT 1 FROM app_settings WHERE key='public_base_url' AND value LIKE '%evil%'")).length,
      String(hostSent),
    );
    await fails(
      'the public address must be a plain web address',
      '/mail/config',
      { token: T.sa, method: 'PUT', body: { base: 'https://desk.example.edu/"><script>' } },
      400,
      'plain web address',
    );
    // staff details are checked
    await fails(
      'a staff phone must look like one',
      '/users',
      { token: T.asha, method: 'POST', body: { name: 'Odd Phone', email: 'oddphone@example.com', phone: 'call me' } },
      400,
      'Phone',
    );
    await fails('a name must be text', '/users', { token: T.asha, method: 'POST', body: { name: { x: 1 }, email: 'objname@example.com' } }, 400);
    const nu = await ok('a provider is added', '/users', {
      token: T.asha,
      method: 'POST',
      body: { name: 'Sesha Session', email: 'sesha@example.com', phone: '98765 43210' },
    });
    await fails('is_active takes 1 or 0 only', '/users/' + nu.id, { token: T.asha, method: 'PATCH', body: { is_active: 'no' } }, 400, 'is_active');
    const t0 = await login('sesha@example.com', nu.temp_password);
    const ch = await ok('(they choose their own password)', '/me/password', {
      token: t0,
      method: 'POST',
      body: { current: nu.temp_password, password: 'Sesha#Own2026' },
    });
    const s1 = ch.token,
      s2 = await login('sesha@example.com', 'Sesha#Own2026');
    check('(two sessions work)', (await api('/me', { token: s1 })).status === 200 && (await api('/me', { token: s2 })).status === 200);
    await ok('the admin switches the account off', '/users/' + nu.id, { token: T.asha, method: 'PATCH', body: { is_active: 0 } });
    await ok('…and on again', '/users/' + nu.id, { token: T.asha, method: 'PATCH', body: { is_active: true } });
    check(
      'switching an account off ends its sessions for good, even once it is on again',
      (await api('/me', { token: s1 })).status === 401 && (await api('/me', { token: s2 })).status === 401,
    );
    const s3 = await login('sesha@example.com', 'Sesha#Own2026');
    const rp = await ok('the admin resets the password', `/users/${nu.id}/reset-password`, { token: T.asha, method: 'POST' });
    check(
      'a reset ends the sessions too; the new temporary password opens only “choose a password”',
      (await api('/me', { token: s3 })).status === 401 &&
        !(await login('sesha@example.com', 'Sesha#Own2026')) &&
        (await api('/tickets', { token: await login('sesha@example.com', rp.temp_password) })).status === 403,
    );
    // spreadsheet formulas
    const csv = await (await api('/tickets.csv?status=all', { token: T.asha, raw: true })).text();
    check('CSV cells that would start a formula are written as text', !/(^|,)"[=+@]/m.test(csv), csv.slice(0, 200));
  }
}
