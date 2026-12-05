// The Accounts screens in headless Chrome (called at the end of 35-accounts.mjs): every tab opens with no script errors,
// a voucher is written on the paper form and saved, the people matrix and vendors show, and a phone needs no sideways scrolling.
// ACC_SHOTS=/some/folder saves a picture of each screen there (to look at the design).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP, check, sec, sleep } from './core.mjs';

export async function accountsUi(tok, tenant) {
  const CHROME =
    process.env.CHROME ||
    ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium'].find(p =>
      fs.existsSync(p),
    );
  if (!CHROME) return console.log('\n== Accounts screens skipped (no Chrome found; set CHROME=/path/to/chrome)');
  sec('Accounts: the screens in headless Chrome');
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-acc-')),
    port = 9460 + Math.floor(Math.random() * 100),
    shots = process.env.ACC_SHOTS;
  const chrome = spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--mute-audio', 'about:blank'],
    {
      stdio: 'ignore',
    },
  );
  try {
    let page;
    for (let i = 0; i < 50 && !page; i++) {
      await sleep(200);
      page = await fetch(`http://127.0.0.1:${port}/json`)
        .then(r => r.json())
        .then(l => l.find(t => t.type === 'page'))
        .catch(() => null);
    }
    if (!page) return check('Chrome started', false);
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise(r => (ws.onopen = r));
    let seq = 0;
    const pend = new Map(),
      errors = [];
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) {
        pend.get(m.id)(m);
        pend.delete(m.id);
      } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value || a.description).join(' '));
    };
    const send = (method, params = {}) =>
      new Promise((res, rej) => {
        const i = ++seq;
        pend.set(i, m => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    const js = async src => (await send('Runtime.evaluate', { expression: `(async()=>{${src}})()`, awaitPromise: true, returnByValue: true })).result.value;
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: "document.addEventListener('securitypolicyviolation', e => console.error('CSP blocked ' + e.violatedDirective + ' ' + e.blockedURI))",
    });
    const size = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
    const shot = async name => {
      if (!shots) return;
      fs.mkdirSync(shots, { recursive: true });
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(data, 'base64'));
    };
    const wait = async (probe, n = 32) => {
      for (let i = 0; i < n; i++) {
        if (await js(`return !!document.querySelector(${JSON.stringify(probe)})`).catch(() => false)) return true;
        await sleep(250);
      }
      return false;
    };
    await size(1280, 900);
    await send('Page.navigate', { url: APP + '/' });
    await sleep(500);
    const open = async (token, tab) => {
      await js(
        `localStorage.clear(); sessionStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(token)}); localStorage.setItem('tid', ${JSON.stringify(tenant)});`,
      );
      errors.length = 0;
      await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/accounts${tab ? '/' + tab : ''}` });
    };
    // typing into a React field: the value is set the way the browser does it, so React sees the change
    const type = (sel, v) =>
      js(`const el = document.querySelector(${JSON.stringify(sel)}); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true }));`);
    const clean = name => check(`${name}: no script errors`, !errors.length, errors.join(' | ').slice(0, 300));
    const fits = async () => js('return document.documentElement.scrollWidth <= innerWidth + 1');

    // a clerk with no ticket team: Accounts is their desk
    await open(tok.clerk);
    check('a clerk opens on the voucher list', await wait('.acx-rows .acx-row:not(.acx-rh)'));
    check(
      '…Accounts is their only screen (no ticket Home)',
      await js(
        `return location.hash === '#/c/accounts' && document.querySelector('nav.bnav').hidden && ![...document.querySelectorAll('a[href="#/c/new"]')].some(a => a.offsetParent)`,
      ),
    );
    await shot('01-clerk-list');
    clean('clerk list');
    await js(`document.querySelector('nav[aria-label=Accounts] a[href$="new"]').click()`);
    check('the new voucher form is the paper voucher', await wait('.acx-paper .acx-types [data-ty=debit]'));
    check('…and the address says so (Back and bookmarks work)', await js(`return location.hash === '#/c/accounts/new'`));
    await js(`document.querySelector('[data-ty=debit]').click()`);
    await type('#acf [name=head]', 'Electrical');
    await type('#acf [name=paid_to]', 'Screen Test Traders');
    await type('#acf [name=towards]', 'Bulbs for the library');
    await type('#acf [name=amount]', '1234.5');
    check(
      '…the amount is written in words as it is typed',
      await js(`return document.querySelector('#acw').textContent === 'One Thousand Two Hundred Thirty Four Rupees and Fifty Paise Only'`),
    );
    await shot('02-new-voucher');
    await js(`document.querySelector('#acf button[value=save]').click()`);
    check('…saving shows the voucher number and Next voucher', await wait('[data-testid=voucher-saved] [data-testid=next-voucher]'));
    await js(`document.querySelector('[data-testid=next-voucher]').click()`);
    await wait('.acx-paper');
    await js(`document.querySelector('[data-ty=onaccount]').click()`);
    check('…On account asks for the receiver’s phone', await wait('.acx-paper-onaccount [name=recipient_phone]'));
    await js(`document.querySelector('[data-ty=credit]').click()`);
    check('…Credit asks who it was received from', await wait('.acx-paper-credit [name=received_from]'));
    clean('new voucher');

    // the admin: every tab
    for (const [t, probe] of [
      ['vouchers', '.acx-row:not(.acx-rh) .acx-c-act'],
      ['dashboard', '.acx-months, .acx-kpis'],
      ['cashbook', '.acx-cbs table'],
      ['vendors', '.acx-vcard, .acx-vgrid, .empty'],
      ['masters', '.acx-add'],
      ['people', '.acx-matrix tbody tr[data-u]'],
      ['setup', '#stf [name=voucher_code]'],
      ['history', '.acx-hist li'],
    ]) {
      await open(tok.admin, t);
      check(`the admin’s ${t} tab`, await wait(probe));
      await sleep(300);
      await shot(`10-admin-${t}`);
      clean(`admin ${t}`);
    }
    await open(tok.admin, 'vendors');
    await wait('.acx-vcard');
    await js(`document.querySelector('.acx-vcard').click()`);
    check('a vendor opens with its ledger', await wait('[data-testid=vendor-page] .rtable'));
    await shot('11-admin-vendor');
    clean('vendor page');

    // a phone
    await size(390, 844);
    for (const [who, t, probe] of [
      ['clerk', 'vouchers', '.acx-row:not(.acx-rh)'],
      ['clerk', 'new', '.acx-paper'],
      ['admin', 'dashboard', '.acx-kpis'],
      ['admin', 'people', '.acx-matrix'],
    ]) {
      await open(tok[who], t);
      await wait(probe);
      await sleep(300);
      check(`on a phone, the ${who}’s ${t} tab fits (no sideways scrolling)`, await fits());
      await shot(`20-phone-${who}-${t}`);
    }
    await size(1280, 900);
  } finally {
    chrome.kill();
  }
}
