import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { APP, FAKE_TTS, GMAIL, HEIC_FILE, PNG, ROOT, TMP, UPLOADS, api, check, keyOf, q, run, sec, sleep, waitFor } from './core.mjs';

// ---------- screens in headless Chrome ----------
export async function uiSmoke(tok, id) {
  const CHROME =
    process.env.CHROME ||
    ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium'].find(p =>
      fs.existsSync(p),
    );
  if (!CHROME) {
    console.log('\n== UI smoke test skipped (no Chrome found; set CHROME=/path/to/chrome)');
    return;
  }
  sec('Screens in headless Chrome');
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-ui-')),
    port = 9350 + Math.floor(Math.random() * 100);
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${prof}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--mute-audio',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  try {
    let page;
    for (let i = 0; i < 50 && !page; i++) {
      await sleep(200);
      try {
        page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
      } catch {
        /* starting */
      }
    }
    if (!page) {
      check('Chrome started', false, 'debugging port not reachable');
      return;
    }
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
    await send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_TTS }); // the guide's voice is the stand-in
    // anything the site's Content-Security-Policy blocks (a script, a handler, a picture, a frame) counts as an error on that screen
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: "document.addEventListener('securitypolicyviolation', e => console.error('CSP blocked ' + e.violatedDirective + ' ' + e.blockedURI))",
    });
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: APP + '/' });
    await sleep(600);
    const pwa =
      await js(`const sw = await Promise.race([navigator.serviceWorker.ready.then(r => !!r.active), new Promise(z => setTimeout(() => z(false), 6000))]);
      const m = await (await fetch('manifest.webmanifest')).json(); return { sw, name: m.short_name, display: m.display, icons: m.icons.length };`);
    check(
      'installable app: service worker active, manifest with icons',
      pwa.sw && pwa.name === 'ONE Desk' && pwa.display === 'standalone' && pwa.icons >= 2,
      JSON.stringify(pwa),
    );
    await send('Network.enable');
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await send('Page.navigate', { url: APP + '/' });
    await sleep(1200);
    check('app opens without a connection (from the offline cache)', await js(`return document.title === 'ONE Desk' && !!document.querySelector('#app')`));
    await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    let shot = 0;
    const visit = async (name, route, token, probe, who = 'student') => {
      await js(`localStorage.clear(); sessionStorage.clear(); ${token ? `localStorage.setItem('tok', ${JSON.stringify(token)});` : ''}`);
      errors.length = 0;
      await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#${route}` });
      let found = false; // wait for the screen to render (up to 6 s), then give late script errors a moment to arrive
      for (let i = 0; i < 24 && !found; i++) {
        await sleep(250);
        found = await js(`return !!document.querySelector(${JSON.stringify(probe)});`).catch(() => false);
        if (!found && probe !== '#wf') await js(`const c = document.querySelector('#wf [value=${who}]'); if (c) c.click();`).catch(() => {});
      } // a team picked: "I'm" comes first
      await sleep(400);
      if (process.env.UI_SHOTS && found) {
        // UI_SHOTS=/some/folder saves a picture of each screen visited (to look at the design)
        const { data } = await send('Page.captureScreenshot', { format: 'png' });
        fs.mkdirSync(process.env.UI_SHOTS, { recursive: true });
        fs.writeFileSync(
          `${process.env.UI_SHOTS}/${String(++shot).padStart(3, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}.png`,
          Buffer.from(data, 'base64'),
        );
      }
      const tags = found ? await js(`return (document.body.innerText.match(/\\((optional|required)\\)/gi) || []).join(' ')`) : '';
      check(`${name}`, found && !errors.length && !tags, !found ? `missing ${probe}` : tags ? `shows ${tags}` : errors.join(' | ').slice(0, 200));
    };
    await visit('campus picker', '/', null, 'a.svc');
    await visit('campus intro, with the first-visit guide card', '/d/alpha', null, '.guidecard a[href="guide/requestor.html"]');
    await visit('service list', '/d/alpha/raise', null, 'a.svc[href*="ELEC"]');
    await visit('raise form (location type)', '/d/alpha/raise/ELEC', null, '#f [name=fd_loc_block]');
    const badPat = await js(
      `return [...document.querySelectorAll('[pattern]')].filter(i => { try { new RegExp(i.pattern, 'v'); return false; } catch { return true; } }).map(i => i.name + ': ' + i.pattern);`,
    );
    check('every pattern attribute is a regular expression the browser accepts (else it is silently ignored)', !badPat.length, badPat.join(' | '));
    check(
      'other teams open straight into the problem form: no suggestion choice (that is Food only)',
      await js(
        `return !document.querySelector('.kindcard') && !document.querySelector('.kindsw:not([hidden])') && !/suggestion/i.test(document.querySelector('.wrap').innerText.replace(/\\s+/g, ' ').split('Your name')[0]) && /Raise ticket/.test(document.querySelector('#raiseBtn').textContent)`,
      ),
    );
    await visit('raise form (student type)', '/d/alpha/raise/EXAM', null, '#f [name=fd_stu_id]');
    await visit('track page', '/d/alpha/track', null, '#f [name=no]');
    check(
      '…a number with the wrong email opens nothing, and says so',
      await js(`document.querySelector('#f [name=no]').value = '0001'; document.querySelector('#f [name=c]').value = 'nobody@example.com'; document.querySelector('#f').requestSubmit();
      for (let i = 0; i < 30 && !document.querySelector('#err').textContent; i++) await new Promise(r => setTimeout(r, 200));
      return /No ticket with that number and that email or phone/.test(document.querySelector('#err').textContent) && /track/.test(location.hash)`),
    );
    check(
      '…the number with the email it was raised with opens the ticket page, key in the address',
      await js(`document.querySelector('#f [name=c]').value = 'r1@example.com'; document.querySelector('#f').requestSubmit();
      for (let i = 0; i < 40 && !document.querySelector('.stamps li'); i++) await new Promise(r => setTimeout(r, 200));
      return /#\\/d\\/alpha\\/t\\/0001\\?k=/.test(location.hash) && !!document.querySelector('.stamps li')`),
    );
    await visit('requestor ticket page', `/d/alpha/t/0001?k=${await keyOf('alpha', '0001')}`, null, '.stamps li');
    await visit("a joiner's own ticket page", `/d/alpha/t/${id.joinerNo}?k=${await keyOf('alpha', id.joinerNo)}`, null, '.mine');
    await visit('staff login', '/login', null, '#f [name=password]');
    await visit('provider home with ticket cards', '/c', tok.pavan, '.tcard');
    check('staff screens offer no guide card (the guide is for requestors)', !(await js("return !!document.querySelector('.guidecard')")));
    await visit('provider ticket workspace', '/c/t/' + id.t1, tok.pavan, '#act #to');
    await visit('workspace: requesters with their own numbers', '/c/t/' + id.sharedId, tok.pavan, '.rqrow [data-split]');
    await visit('workspace: a closed shared ticket lists the numbers', '/c/t/' + id.closedId, tok.pavan, '.rqrow .mono');
    check('…and offers no Split out on a closed ticket', await js("return !document.querySelector('[data-split]')"));
    await visit('workspace: Join ticket dialog', '/c/t/' + id.sharedId, tok.pavan, '#joinbtn');
    await js("document.querySelector('#joinbtn').click()");
    check('…opens with a number field', await js("return !!document.querySelector('dialog[open] input[name=ticket_no]')"));
    await visit('workspace: Split out dialog', '/c/t/' + id.sharedId, tok.pavan, '.rqrow [data-split]');
    await js("document.querySelector('.rqrow [data-split]').click()");
    check('…asks for confirmation', await js("return !!document.querySelector('dialog[open]')"));
    await visit('I1: workspace of a joined ticket shows the banner', '/c/t/' + id.joinedId, tok.pavan, '.joinedto');
    check(
      'I1: …and no update form, Join or Transfer',
      await js(
        "return document.querySelector('#act').hidden && document.querySelector('#updOpen').hidden && !document.querySelector('#joinbtn') && !document.querySelector('#tr')",
      ),
    );
    await visit('new ticket form', '/c/new', tok.pavan, '#f [name=channel]');
    await visit('provider profile', '/c/me', tok.pavan, '.profile');
    await visit('admin services', '/c/services', tok.asha, 'div.svc [data-e]');
    await visit('admin people', '/c/users', tok.asha, '.trow .uact');
    await visit('admin SLA & points', '/c/sla', tok.asha, '#sf [name=esc_days]');
    await visit('admin attention', '/c/attention', tok.asha, '#main .attp .att');
    await visit('a campus admin typing #/c/tenants is sent Home', '/c/tenants', tok.asha, '#main');
    check('…the address is #/c and there is no New tenant button', await js(`return location.hash === '#/c' && !/New tenant/.test(document.body.innerText);`));
    await visit('a provider typing #/c/users is sent Home', '/c/users', tok.pavan, '.tcard');
    check('…the address is #/c', await js(`return location.hash === '#/c';`));
    await visit('admin reports', '/c/reports', tok.asha, '.kpi2');
    await visit('admin audit', '/c/audit', tok.asha, '#main .au-list .au-row');
    await visit('super admin email page', '/c/email', tok.sa, '#cf [name=url]');
    await js(`document.querySelector('[data-tab=events]').click();`);
    await sleep(1200); // the "Emails sent" tab lists every event
    check(
      'email page lists joined_into and split_out',
      await js(`return !!document.querySelector('[data-ev=joined_into]') && !!document.querySelector('[data-ev=split_out]');`),
    );
    await visit('campus admin: the Email page has the morning brief card and its “send now” button', '/c/email', tok.asha, '#briefNow');
    // a staff link from an email (it carries the campus) opens the ticket for a super admin who had another campus selected
    await js(
      `localStorage.clear(); sessionStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(tok.sa)}); localStorage.setItem('tid', ${JSON.stringify(id.beta)});`,
    );
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/t/${id.t1}?c=${id.alpha}` });
    let opened = false;
    for (let i = 0; i < 24 && !opened; i++) {
      await sleep(250);
      opened = await js(`return !!document.querySelector('#act #to') && localStorage.getItem('tid') === ${JSON.stringify(id.alpha)};`).catch(() => false);
    }
    check('a super admin with another campus selected: the ticket link from an email switches to the ticket’s campus and opens it', opened);
    await visit('super admin tenants', '/c/tenants', tok.sa, '#main table');
    // Tenants → Features: the Mail desk switch (off until turned on); turned on, the Mail tab shows and Mail → Settings has the Microsoft 365 card
    {
      await js(`localStorage.setItem('tid', ${JSON.stringify(id.alpha)});`);
      errors.length = 0;
      await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/tenants` });
      let ready = false;
      for (let i = 0; i < 24 && !ready; i++) {
        await sleep(250);
        ready = await js(`return !!document.querySelector('[data-feat="${id.alpha}"]');`).catch(() => false);
      }
      check(
        'Tenants: while the Mail desk is off, the super admin still has AI Mail (to turn it on there)',
        ready && (await js(`return !!document.querySelector('a[href="#/c/mail"]');`)),
      );
      await js(`document.querySelector('[data-feat="${id.alpha}"]').click();`);
      await sleep(300);
      const mf = await js(
        `const i = document.querySelector('dialog[open] [name=cf][value=mail]'); return i ? { on: i.checked, text: i.closest('label').innerText } : null;`,
      );
      check(
        '…Features lists the Mail desk switch, off, with its hint',
        mf &&
          !mf.on &&
          /Mail desk/.test(mf.text) &&
          /Shared mailboxes \(reach@, hr@ …\) — connect Microsoft 365 in Mail → Settings after turning on/.test(mf.text),
        JSON.stringify(mf),
      );
      await js(`document.querySelector('dialog[open] [name=cf][value=mail]').click(); document.querySelector('dialog[open] button[value=ok]').click();`);
      let tab = false;
      for (let i = 0; i < 24 && !tab; i++) {
        await sleep(250);
        tab = await js(`return !document.querySelector('dialog[open]') && !!document.querySelector('a[href="#/c/mail"]');`).catch(() => false);
      }
      check('…turned on: the Mail tab shows at once, with no reload or restart', tab && !errors.length, errors.join(' | ').slice(0, 200));
      await js(`document.querySelector('a[href="#/c/mail"]').click();`);
      let inMail = false;
      for (let i = 0; i < 24 && !inMail; i++) {
        await sleep(250);
        inMail = await js(`return !!document.querySelector('a.tab[href="#/c/mail/settings"]');`).catch(() => false);
      }
      check('…Mail opens, with a Settings tab', inMail);
      await js(`document.querySelector('a.tab[href="#/c/mail/settings"]').click();`);
      let card = false;
      for (let i = 0; i < 24 && !card; i++) {
        await sleep(250);
        card = await js(`return !!document.querySelector('#c365 #f365 [name=tenant_id]') && !!document.querySelector('#f365 [name=client_secret]');`).catch(
          () => false,
        );
      }
      check('…Mail → Settings: the Microsoft 365 card to connect it (super admin)', card && !errors.length, errors.join(' | ').slice(0, 200));
      await visit('…the campus admin sees the Mail tab and opens Mail → Settings', '/c/mail/settings', tok.asha, 'a.tab.on[href="#/c/mail/settings"]');
      check(
        '…with the mailboxes and Connections cards',
        await js(`return !!document.querySelector('a[href="#/c/mail"]') && /Connections/.test(document.querySelector('#main').innerText);`),
      );
      await api(`/tenants/${id.alpha}`, { token: tok.sa, method: 'PATCH', body: { features_off: ['mail'] } });
      await visit('…turned off again: the campus admin is back to the desk without a Mail tab', '/c', tok.asha, '#main');
      check('…no Mail tab', await js(`return !document.querySelector('a[href="#/c/mail"]');`));
    }
    // the guide inside the app: Voice on/off, a close button back to the app, and Start opens step 1 with room around the outline
    errors.length = 0;
    await send('Page.navigate', { url: `${APP}/guide/requestor.html` });
    let gok = false;
    for (let i = 0; i < 24 && !gok; i++) {
      await sleep(250);
      gok = await js(`return !!document.querySelector('.card[data-id="start"] [data-voice="on"]') && !!document.querySelector('a.closeg[href="../"]');`).catch(
        () => false,
      );
    }
    const g1 =
      gok &&
      (await js(`document.querySelector('[data-voice="off"]').click(); document.querySelector('.card[data-id="start"] .big').click(); await new Promise(r => setTimeout(r, 700));
      const c = document.querySelector('.card[data-id="open"]'), h = c.querySelector('.hl'), img = c.querySelector('.frame img').getBoundingClientRect(), b = h.getBoundingClientRect();
      const shot = { shown: !c.hidden, on: h.classList.contains('on'), roomy: b.height > img.height * 0.22 + 8 };
      return shot;`));
    check(
      'guide in the app opens; Start shows step 1 with the outline clear of the words',
      gok && g1?.shown && g1.on && g1.roomy && !errors.length,
      JSON.stringify(g1) + errors.join(' | ').slice(0, 200),
    );
    // every kind of email button, opened the way Gmail opens it: the address travels encoded in a redirect link
    const mails = await q('SELECT recipient, html FROM notifications ORDER BY created_at, id'),
      hrefsOf = h => [...String(h || '').matchAll(/href="([^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&'));
    const hrefs = [...new Set(mails.flatMap(n => hrefsOf(n.html)))],
      big = Math.max(...mails.map(n => String(n.html || '').length));
    const ours = h => h.startsWith(APP + '/') || h === 'https://claude.ai/artifact/XwZ2wYi78wQ7t8PcCMpHhv'; // the provider guide is a shared claude.ai page
    check(
      'every link in every email is a full address of this site (or the provider guide)',
      hrefs.length > 0 && hrefs.every(ours),
      hrefs
        .filter(h => !ours(h))
        .slice(0, 3)
        .join(' '),
    );
    check("every email stays under Gmail's 102 KB clipping limit", big < 100000, big);
    const find = re => hrefs.find(h => re.test(h)),
      mine = mails
        .filter(n => n.recipient === 'pavan@example.com')
        .flatMap(n => hrefsOf(n.html))
        .find(h => /#\/c\/t\//.test(h));
    const open = async (href, probe, token) => {
      await js(`localStorage.clear(); sessionStorage.clear(); ${token ? `localStorage.setItem('tok', ${JSON.stringify(token)});` : ''}`);
      errors.length = 0;
      await send('Page.navigate', { url: GMAIL(href) });
      for (let i = 0; i < 24; i++) {
        await sleep(250);
        if (await js(`return !!document.querySelector(${JSON.stringify(probe)});`).catch(() => false)) return !errors.length;
      }
      return false;
    };
    // links of the active campus (the other one is switched off earlier, so its links rightly stop opening)
    const tk = find(/#\/d\/alpha\/t\/[^?]+\?k=/),
      pt = find(/#\/d\/alpha$/),
      gd = find(/\/guide\/\w+\.html$/),
      lg = find(/#\/login$/);
    check('Gmail click: "View your ticket" opens the requestor\'s ticket', !!tk && (await open(tk, '.stamps li')), tk);
    check('Gmail click: "Raise a new ticket" opens the campus page', !!pt && (await open(pt, 'a.svc[href*="raise"]')), pt);
    check('Gmail click: the guide button opens the guide', !!gd && (await open(gd, '.card[data-id="start"]')), gd);
    check(
      'Gmail click: "Sign in" opens sign-in, or the desk when already signed in',
      !!lg && (await open(lg, '#f [name=password]')) && (await open(lg, '.home .greet', tok.pavan)),
      lg,
    );
    check('Gmail click: "Open the ticket" opens it for a signed-in provider', !!mine && (await open(mine, '#act #to', tok.pavan)), mine);
    const via =
      !!mine &&
      (await open(mine, '#f [name=password]')) &&
      (await js(`const f = document.querySelector('#f'); f.email.value = 'pavan@example.com'; f.password.value = 'Pavan2026ok'; f.requestSubmit();
      for (let i = 0; i < 40 && !document.querySelector('#act #to'); i++) await new Promise(r => setTimeout(r, 150));
      return !!document.querySelector('#act #to') && location.hash === ${JSON.stringify(mine.slice(mine.indexOf('#')))};`));
    check('Gmail click: "Open the ticket" when signed out → sign in → that ticket, not Home', via, mine);
    // the guide talks by itself in English, in step with the screens (?tts=ok = arriving from the app with a tap)
    await js('localStorage.clear(); sessionStorage.clear();');
    errors.length = 0;
    await send('Page.navigate', { url: `${APP}/guide/requestor.html?tts=ok` });
    let talk = null;
    for (let i = 0; i < 60 && !talk?.done; i++) {
      await sleep(250);
      talk = await js(`const s = window.__said || [];
      return { first: s[0]?.t, openSubs: s.filter(x => x.at === '#open').map(x => x.sub), open: [...document.querySelectorAll('.card[data-id="open"] [data-line]')].map(b => b.textContent),
        cards: [...new Set(s.map(x => x.at))].length, list: [...new Set(s.map(x => x.at))].join(' '), done: s.at(-1)?.at === '#done' && !speechSynthesis.speaking };`).catch(
        () => null,
      );
    }
    check(
      'the guide starts talking on its own: the opening line, then step 1',
      /^Raise and track a ticket\./.test(talk?.first || '') && talk.openSubs.length === talk.open.length,
      JSON.stringify(talk)?.slice(0, 300),
    );
    check(
      'each sentence is read while its own line shows; the steps move on with the voice to the end',
      !!talk?.done && JSON.stringify(talk.openSubs) === JSON.stringify(talk.open) && talk.cards >= 15 && !errors.length,
      JSON.stringify({
        list: talk?.list,
        done: talk?.done,
        cards: talk?.cards,
        subs: talk?.openSubs?.length,
        lines: talk?.open?.length,
        same: JSON.stringify(talk?.openSubs) === JSON.stringify(talk?.open),
        errors,
      }).slice(0, 400),
    );
    // in Telugu: a Telugu voice reads the Telugu text, its English words said the Telugu way (Tenglish), in step line by line
    await js("localStorage.clear(); localStorage.setItem('guide-lang', 'te');");
    errors.length = 0;
    await send('Page.navigate', { url: `${APP}/guide/requestor.html?tts=ok` });
    let te = null;
    for (let i = 0; i < 60 && !te?.done; i++) {
      await sleep(250);
      te = await js(`const s = window.__said || [];
      return { first: s[0]?.t, open: s.filter(x => x.at === '#open'), lines: [...document.querySelectorAll('.card[data-id="open"] [data-line]')].map(b => b.textContent),
        done: s.at(-1)?.at === '#done' && !speechSynthesis.speaking };`).catch(() => null);
    }
    const latin = (te?.open || []).filter(x => /[A-Za-z]/.test(x.t));
    check(
      'in Telugu the guide talks in Telugu, its English words said the Telugu way',
      !!te?.done && /[\u0C00-\u0C7F]/.test(te.first || '') && te.open.length === te.lines.length && !latin.length && te.open.some(x => x.t.includes('వన్ డెస్క్')),
      JSON.stringify({ first: te?.first, latin: latin.map(x => x.t).slice(0, 2) }),
    );
    check(
      'each Telugu sentence is read while its own line shows',
      !!te && JSON.stringify(te.open.map(x => x.sub)) === JSON.stringify(te.lines) && !errors.length,
      JSON.stringify(te?.open?.map(x => x.sub))?.slice(0, 200),
    );
    // a phone without a Telugu voice: a note says how to add one (or listen in English), and nothing is read
    await send('Page.navigate', { url: `${APP}/guide/requestor.html?tts=ok&te=none` });
    await sleep(2500);
    const nov =
      await js(`const r = { note: document.querySelector('.vnote')?.textContent || '', said: window.__said.length, listen: !document.querySelector('#listen').hidden };
      localStorage.removeItem('guide-lang'); return r;`);
    check(
      'no Telugu voice on the phone: a note explains, and nothing is read',
      /తెలుగు వాయిస్ లేదు/.test(nov.note) && nov.said === 0 && nov.listen,
      JSON.stringify(nov),
    );
    // where sound needs a tap first (iPhone, a page opened from an email): the guide waits, and one tap starts the voice
    await send('Page.navigate', { url: `${APP}/guide/requestor.html` });
    await sleep(3200);
    const wait1 = await js(`const t = document.querySelector('#tapvoice'); return { pill: !!t && !t.hidden, said: window.__said.length, at: location.hash };`);
    const [px, py] = await js(`const r = document.querySelector('#tapvoice').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2];`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: px, y: py, button: 'left', clickCount: 1 });
    await sleep(700);
    const wait2 = await js(`return { pill: !document.querySelector('#tapvoice').hidden, said: window.__said.length };`);
    check(
      'if sound needs a tap first: a "Tap to hear the guide" button, and the guide waits',
      wait1.pill && wait1.said === 0 && wait1.at === '#start',
      JSON.stringify(wait1),
    );
    check('one tap on it starts the voice', !wait2.pill && wait2.said > 0, JSON.stringify(wait2));
    await send('Page.navigate', { url: `${APP}/guide/` });
    let gi = false;
    for (let i = 0; i < 20 && !gi; i++) {
      await sleep(250);
      gi = await js(`return location.pathname.endsWith('/guide/requestor.html') && !!document.querySelector('.card[data-id="start"]');`).catch(() => false);
    }
    check('/guide/ opens the requestor guide', gi);
    // the bot window: on the campus page, a tap on a quick choice gets an answer
    await visit('campus page with the bot button', '/d/alpha', null, '#botbtn');
    const chat = await js(`document.querySelector('#botbtn').click();
      for (let i = 0; i < 20 && !document.querySelector('.bchips [data-q]'); i++) await new Promise(r => setTimeout(r, 150));
      document.querySelector('.bchips [data-q="How to raise a ticket"]').click();
      for (let i = 0; i < 20 && !/To raise a ticket/.test(document.querySelector('#botlog').textContent); i++) await new Promise(r => setTimeout(r, 150));
      return { open: !document.querySelector('#botp').hidden, answered: /To raise a ticket/.test(document.querySelector('#botlog').textContent) };`);
    check('the bot opens and answers a quick choice', chat.open && chat.answered, JSON.stringify(chat));
    await visit('staff desk with the bot', '/c', tok.pavan, '#botbtn');
    check(
      'staff get their own bot (queue questions)',
      await js(`document.querySelector('#botbtn').click();
      for (let i = 0; i < 20 && !document.querySelector('.bchips [data-q]'); i++) await new Promise(r => setTimeout(r, 150));
      return !!document.querySelector('.bchips [data-q="Overdue"]');`),
    );
    // a merged ticket: the requestor sees the known-issue note; the provider sees every requestor
    const mt = (await q("SELECT id, ticket_no, affected_count FROM tickets WHERE location_key='hostel block:203' AND problem_key='fan'"))[0];
    await visit('requestor ticket page of a merged ticket', `/d/alpha/t/${mt.ticket_no}?k=${await keyOf('alpha', mt.ticket_no)}`, null, '.stamps li');
    check(
      'it says how many others reported it',
      await js(`return /Known issue: ${mt.affected_count - 1} others reported this too/.test(document.querySelector('.knownissue')?.textContent || '')`),
    );
    await visit('provider workspace of a merged ticket', '/c/t/' + mt.id, tok.pavan, '#act #to');
    check(
      'the provider sees every requestor, and a "close earlier" choice when closing',
      await js(`document.querySelector('#to').value = 'closed'; document.querySelector('#to').dispatchEvent(new Event('change'));
      return document.querySelectorAll('.rqrow').length === ${mt.affected_count} && !document.querySelector('#earlyrow').hidden;`),
    );
    // photos: a converted HEIC shows as a picture on the ticket page; photos picked in the form are shrunk on the phone
    const ht = (
      await q("SELECT t.ticket_no, t.tracking_token FROM tickets t JOIN attachments a ON a.ticket_id=t.id WHERE a.file_name='IMG20261029145618.jpg'")
    )[0];
    await visit('requestor ticket page with photos', `/d/alpha/t/${ht.ticket_no}?k=${ht.tracking_token}`, null, '.thumbs img');
    await sleep(500);
    check(
      'photos show as pictures on the ticket (no broken images)',
      await js(
        `const i = [...document.querySelectorAll('.thumbs img')]; return i.length >= 2 && i.every(x => x.complete && x.naturalWidth > 0) && !document.querySelector('.thumbs .fchip');`,
      ),
    );
    const bigW = 3000,
      bigH = 2250,
      pix = Buffer.alloc(bigW * bigH * 4);
    for (let i = 0; i < pix.length; i += 4) {
      const n = (i * 2654435761) >>> 24;
      pix[i] = n;
      pix[i + 1] = (n * 7) & 255;
      pix[i + 2] = (n * 13) & 255;
      pix[i + 3] = 255;
    }
    const bigFile = path.join(TMP, 'phone-photo.jpg');
    fs.writeFileSync(bigFile, jpeg.encode({ data: pix, width: bigW, height: bigH }, 92).data);
    // food screens
    await visit('food: the service list says "Rate meals or report a problem"', '/d/alpha/raise', null, 'a.svc[href*="FOODX"]');
    check('food card subtitle', await js(`return /Rate meals or report a problem/.test(document.querySelector('a.svc[href*="FOODX"]').textContent)`));
    await visit('food: one screen with two stacked cards', '/d/alpha/raise/FOODX', null, '.foodkind');
    check(
      '"Feedback / suggestion" first and open (its form below), "Report a complaint" stacked under it',
      await js(`const c = [...document.querySelectorAll('.foodkind label')];
      return c.length === 2 && /Share feedback/.test(c[0].textContent) && /Report a problem/.test(c[1].textContent) && c[1].getBoundingClientRect().top > c[0].getBoundingClientRect().bottom - 1
        && document.querySelector('[name=fkind]:checked').value === 'rate' && !!document.querySelector('#f .stars')`),
    );
    check(
      'tapping Report a complaint opens the complaint form on the same screen',
      await js(`document.querySelector('[name=fkind][value=report]').click(); await new Promise(r => setTimeout(r, 1500));
      return !!document.querySelector('#f .fcats') && document.querySelector('[name=fkind]:checked').value === 'report' && /optional/i.test(document.querySelector('#f').textContent)`),
    );
    await visit('food: rate your meal', '/d/alpha/raise/FOODX?flow=rate', null, '.stars');
    check(
      'the meal defaults to the one by the time of day',
      await js(`const m = await import('/shared.js'); const f = await (await fetch('/api/public/alpha/food')).json();
      const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
      return document.querySelector('#fmeal').value === f.data.meal_now && document.querySelector('[name=dayk]:checked').value === f.data.day_now`),
    );
    await visit('food: report a serious problem', '/d/alpha/raise/FOODX?flow=report', null, '.fcats');
    check(
      '"Something else" shows the feedback-instead hint with Switch to feedback, carrying the text',
      await js(`const f = document.querySelector('#f'); const hidden = document.querySelector('#else').hidden;
      f.querySelector('[name=category][value=other]').click(); f.description.value = 'Too salty today';
      const shown = !document.querySelector('#else').hidden; document.querySelector('#toRate').click(); await new Promise(r => setTimeout(r, 1200));
      return hidden && shown && document.querySelector('[name=fkind]:checked')?.value === 'rate' && !!document.querySelector('#f .stars') && document.querySelector('[name=comment]').value === 'Too salty today'`),
    );
    const foodPng = path.join(TMP, 'food.png');
    fs.writeFileSync(foodPng, Buffer.from(PNG.split(',')[1], 'base64'));
    await visit('food: Report a complaint form', '/d/alpha/raise/FOODX?flow=report', null, '.fcats');
    {
      const { root: r0 } = await send('DOM.getDocument'),
        { nodeId: n0 } = await send('DOM.querySelector', { nodeId: r0.nodeId, selector: 'input.f-food[data-source="gallery"]' });
      await send('DOM.setFileInputFiles', { nodeId: n0, files: [foodPng] });
    }
    check(
      'Report a complaint raises a ticket straight away (same flow as other services, no "send as feedback" detour)',
      await js(`const f = document.querySelector('#f');
      f.location_id.value = f.location_id.options[1].value; f.querySelector('[name=category][value=spoiled]').click(); f.description.value = 'Curd smelled bad ticket';
      f.name.value = 'Ui ticket'; f.email.value = 'ui-ticket@food.example.com'; f.phone.value = '9000055555';
      f.querySelector('button.primary').click(); await new Promise(r => setTimeout(r, 2500));
      return !document.querySelector('dialog.sheet') && document.querySelector('h1').textContent === 'Ticket raised' && !!document.querySelector('.stub .no')`),
    );
    check('the complaint is a ticket', (await q("SELECT count(*)::int n FROM tickets WHERE description LIKE 'Curd smelled bad%'"))[0].n === 1);
    await visit('kitchen dashboard: Feedback & Scores', '/c/food', tok.pavan, '.fsplit .fov');
    check(
      'dashboard: overall + one card per meal, complaints apart, line chart, bars, and the Complaints tab',
      await js(`const ok = document.querySelectorAll('.fsplit .fmeal').length >= 3 && !!document.querySelector('.fcomp .fc-n') && !!document.querySelector('svg.fchart polyline') && document.querySelectorAll('.hbar').length >= 4;
      document.querySelector('.fmeal[data-meal]').click(); await new Promise(r => setTimeout(r, 1500)); const mv = !!document.querySelector('.mv-h') && !!document.querySelector('.mv-sum .sdist') && document.querySelectorAll('.mv-row').length >= 1;
      document.querySelector('#mvb').click(); await new Promise(r => setTimeout(r, 1500)); const backOk = !!document.querySelector('.fsplit');
      document.querySelector('[data-t=complaints]').click(); await new Promise(r => setTimeout(r, 1500)); return ok && mv && backOk && document.querySelectorAll('.tcard').length >= 1`),
    );
    await visit('admin: food settings', '/c/food', tok.asha, '.fsplit');
    check(
      'admin edits the feedback tags: add, remove, reorder, save; the form shows them',
      await js(`document.querySelector('[data-t=settings]').click(); await new Promise(r => setTimeout(r, 1500));
      const before = [...document.querySelectorAll('#tags .tagc')].map(x => x.dataset.tag);
      document.querySelector('#tagnew').value = 'Too spicy'; document.querySelector('#tagaddb').click();
      document.querySelector('#tags .tagc [data-x]').click(); // remove the first
      const last = [...document.querySelectorAll('#tags .tagc')].at(-1); last.querySelector('[data-l]').click(); // Too spicy one step left
      const want = [...document.querySelectorAll('#tags .tagc')].map(x => x.dataset.tag);
      document.querySelector('#fset button.primary').click(); await new Promise(r => setTimeout(r, 1500));
      const got = (await (await fetch('/api/public/alpha/food')).json()).data.chips;
      await fetch('/api/food/settings', { method: 'PUT', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + localStorage.getItem('tok') }, body: JSON.stringify({ chips: before }) });
      return before.length > 2 && want.includes('Too spicy') && !want.includes(before[0]) && want.at(-2) === 'Too spicy' && JSON.stringify(got) === JSON.stringify(want)`),
    );
    await visit('raise form for photo upload', '/d/alpha/raise/ELEC', null, '#f [name=fd_loc_block]');
    const { root } = await send('DOM.getDocument'),
      { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input.f-raise[data-source="gallery"]' });
    await send('DOM.setFileInputFiles', { nodeId, files: [bigFile, HEIC_FILE] });
    await js(`const f = document.querySelector('#f');
      for (let pass = 0; pass < 2; pass++) for (const el of f.querySelectorAll('input[required], select[required], textarea[required]')) {
        if (el.offsetParent === null || el.type === 'file') continue;
        if (el.tagName === 'SELECT') { if (!el.value) { el.value = [...el.options].find(o => o.value && !/^other/i.test(o.value))?.value || ''; el.dispatchEvent(new Event('change', { bubbles: true })); } }
        else if (!el.value) el.value = el.type === 'email' ? 'shrink@example.com' : el.name === 'phone' ? '9000077777' : 'Test value';
      }
      f.requestSubmit();`);
    let raised = false;
    for (let i = 0; i < 60 && !raised; i++) {
      await sleep(250);
      raised = await js(`return !!document.querySelector('.stub .no');`).catch(() => false);
    }
    const up = await q(
      "SELECT a.* FROM attachments a JOIN tickets t ON t.id=a.ticket_id JOIN requestors r ON r.id=t.requestor_id WHERE r.email='shrink@example.com' ORDER BY a.file_name",
    );
    const bigUp = up.find(a => a.file_name === 'phone-photo.jpg'),
      dims = bigUp && jpeg.decode(fs.readFileSync(path.join(UPLOADS, bigUp.storage_key)), { useTArray: true });
    check(
      `a ${(fs.statSync(bigFile).size / 1048576).toFixed(1)} MB phone photo goes up shrunk: JPEG, at most 1920 px, under 1.5 MB`,
      raised && bigUp?.mime_type === 'image/jpeg' && Math.max(dims.width, dims.height) <= 1920 && bigUp.size_bytes < 1.5e6,
      JSON.stringify({ raised, bigUp: bigUp && { size: bigUp.size_bytes, w: dims.width, h: dims.height } }) + errors.join(' | ').slice(0, 200),
    );
    check(
      'a HEIC picked in Chrome goes up as it is and comes back a JPEG',
      up.some(a => a.file_name === 'photo.jpg' && a.mime_type === 'image/jpeg'),
      JSON.stringify(up.map(a => [a.file_name, a.mime_type])),
    );
    // notice board: the card on the campus page, and the team's notice before a ticket
    const examId = (await q("SELECT id FROM services WHERE code='EXAM' AND tenant_id=(SELECT id FROM tenants WHERE slug='alpha')"))[0].id;
    const uiN = (
      await api('/notices', {
        token: tok.asha,
        method: 'POST',
        body: {
          service_id: examId,
          title: 'Hall tickets from Monday',
          body: 'Collect them at the exam cell from Monday.',
          important: true,
          status: 'published',
        },
      })
    ).data;
    await visit('campus page with the notice board', '/d/alpha', null, '.nboard .ntrow');
    check(
      'the notice board shows the notice, important on top, with its team',
      await js(
        `const r = document.querySelector('.nboard .ntrow'); return r.classList.contains('imp') && /Hall tickets from Monday/.test(r.textContent) && /Examination/i.test(r.textContent)`,
      ),
    );
    await api('/notices', {
      token: tok.asha,
      method: 'POST',
      body: { service_id: examId, title: 'Faculty duty roster', body: 'Invigilation duties are out.', audience: 'faculty', status: 'published' },
    });
    await visit('a team picked: "I\'m" is asked first', '/d/alpha/raise/EXAM', null, '#wf');
    check(
      'the "I\'m" step: five choices, no form yet',
      await js(`return document.querySelectorAll('#wf [name=requestor_type]').length === 5 && !document.querySelector('#f')`),
    );
    await visit('a faculty member sees the faculty notice', '/d/alpha/raise/EXAM', null, 'dialog.ngate', 'faculty');
    check(
      'faculty: both notices',
      await js(`const t = document.querySelector('dialog.ngate').textContent; return /Faculty duty roster/.test(t) && /Hall tickets/.test(t)`),
    );
    check(
      'the form opens with "I\'m" already Faculty',
      await js(`document.querySelector('dialog.ngate [data-a=raise]').click(); await new Promise(r => setTimeout(r, 1500));
      return document.querySelector('#f [name=requestor_type]:checked')?.value === 'faculty'`),
    );
    await visit('raising for that team: its notice pops up first', '/d/alpha/raise/EXAM', null, 'dialog.ngate');
    check(
      'the pop-up: the notice, “This answers my question” and “I still need to raise a ticket”',
      await js(`const d = document.querySelector('dialog.ngate');
      return /Hall tickets from Monday/.test(d.textContent) && !/Faculty duty roster/.test(d.textContent) && !!d.querySelector('[data-a=answered]') && !!d.querySelector('[data-a=raise]') && !document.querySelector('#f')`),
    );
    check(
      '“I still need to raise a ticket” opens the form',
      await js(`document.querySelector('dialog.ngate [data-a=raise]').click(); await new Promise(r => setTimeout(r, 1500));
      return !document.querySelector('dialog.ngate') && !!document.querySelector('#f [name=fd_stu_id]')`),
    );
    await js(`const f = document.querySelector('#f');
      for (let pass = 0; pass < 2; pass++) for (const el of f.querySelectorAll('input[required], select[required], textarea[required]')) {
        if (el.offsetParent === null || el.type === 'file') continue;
        if (el.tagName === 'SELECT') { if (!el.value) { el.value = [...el.options].find(o => o.value && !/^other/i.test(o.value))?.value || ''; el.dispatchEvent(new Event('change', { bubbles: true })); } }
        else if (!el.value) el.value = el.type === 'email' ? 'notice-ui@example.com' : el.name === 'phone' ? '9000066001' : 'Notice test';
      }
      f.requestSubmit();`);
    let raisedN = false;
    for (let i = 0; i < 60 && !raisedN; i++) {
      await sleep(250);
      raisedN = await js(`return !!document.querySelector('.stub .no');`).catch(() => false);
    }
    const seenEv = await q(
      "SELECT e.body, e.is_internal FROM ticket_events e JOIN tickets t ON t.id=e.ticket_id JOIN requestors r ON r.id=t.requestor_id WHERE r.email='notice-ui@example.com' AND e.event_type='notice_seen'",
    );
    check(
      'the ticket records that the requester read the notice (staff only), and the notice counts it',
      raisedN &&
        seenEv.length === 1 &&
        seenEv[0].is_internal === 1 &&
        /Hall tickets from Monday/.test(seenEv[0].body) &&
        (await q('SELECT views, raised FROM notices WHERE id=?', uiN.id))[0].raised === 1,
      JSON.stringify({ raisedN, seenEv }) + errors.join(' | ').slice(0, 200),
    );
    await visit('staff Notices page', '/c/notices', tok.pavan, '#main .tabs');
    check(
      'a provider outside the team sees no notices of that team and can post for their own',
      await js(`return !/Hall tickets from Monday/.test(document.querySelector('#main').textContent) && !!document.querySelector('#ntNew')`),
    );
    // canteen screens (the canteen was switched on and opened in the API section)
    await visit('student: canteen menu, no login', '/d/alpha/canteen', null, '.cn-item [data-inc]');
    check(
      'adding an item shows the cart bar',
      await js(
        `document.querySelector('.cn-item [data-inc]').click(); await new Promise(r => setTimeout(r, 200)); const b = document.querySelector('#cnbar'); return !b.hidden && /1 item/.test(b.textContent)`,
      ),
    );
    check(
      'student: the cart asks to verify the email first',
      await js(
        `document.querySelector('#cnbar a').click(); for (let i = 0; i < 30 && !document.querySelector('#cnf [name=email]'); i++) await new Promise(r => setTimeout(r, 200)); return !!document.querySelector('#cnf [name=email]') && /Place order/.test(document.querySelector('#cnf').textContent)`,
      ),
    );
    const co = (await q('SELECT id, view_key FROM canteen_orders ORDER BY created_at LIMIT 1'))[0];
    await visit('student: order page shows the token', `/d/alpha/canteen/o/${co.id}?k=${co.view_key}`, null, '.cn-token b');
    const rcx = (await q("SELECT id, view_key FROM canteen_orders WHERE name='Receipt' ORDER BY created_at DESC LIMIT 1"))[0];
    if (rcx) {
      await visit('student: the live receipt', `/d/alpha/canteen/o/${rcx.id}?k=${rcx.view_key}`, null, '.cn-rc');
      check(
        '…ticking clock, check code, the canteen name in the colour band and the COLLECTED stamp',
        await js(`await new Promise(r => setTimeout(r, 1300)); const t1 = document.querySelector('#rcclock').textContent; await new Promise(r => setTimeout(r, 1100));
        return /^\\d{2}:\\d{2}:\\d{2}$/.test(t1) && document.querySelector('#rcclock').textContent !== t1 && /^\\d{4}$/.test(document.querySelector('.cn-rcbig .mono').textContent) && /Hilltop/.test(document.querySelector('.cn-rcband b').textContent) && !!document.querySelector('.cn-rcstamp')`),
      );
    }
    await visit('student: menu shows category, price and description', '/d/alpha/canteen', null, '.cn-cat h2');
    check(
      '…with dropdown filters: price low→high and high→low list every item in one sorted list',
      await js(`const d = document.querySelector('.cn-item .cn-price'), set = (k, v) => { const f = document.querySelector('#cnf [data-k=' + k + ']'); f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); };
      const all = document.querySelectorAll('.cn-item').length; set('sort', 'lh');
      const lh = [...document.querySelectorAll('.cn-flat > .cn-item:not([hidden])')].map(r => +r.dataset.price); set('sort', 'hl');
      const hl = [...document.querySelectorAll('.cn-flat > .cn-item:not([hidden])')].map(r => +r.dataset.price); set('sort', '');
      const back = document.querySelectorAll('.cn-cat .cn-item').length === all && document.querySelector('.cn-flat').hidden;
      return !!d && /₹/.test(d.textContent) && lh.length === all && lh.every((x, i) => !i || lh[i - 1] <= x) && hl.every((x, i) => !i || hl[i - 1] >= x) && back`),
    );
    const fcv = JSON.parse(
      await js(`const set = (k, v) => { const f = document.querySelector('#cnf [data-k=' + k + ']'); f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); };
      const rows = () => [...document.querySelectorAll('.cn-item:not([hidden])')], all = rows().length;
      set('type', 'veg'); const veg = rows(); set('price', 'custom'); const custom = !document.querySelector('.cn-frange').hidden;
      set('max', '60'); const cheapVeg = rows(); set('q', 'zzzz-nothing'); const none = rows().length === 0 && !document.getElementById('cnnone').hidden;
      const chips = document.querySelectorAll('#cnf .cn-chip').length; document.querySelector('#cnf [data-x="*"]').click();
      return JSON.stringify([veg.every(r => r.dataset.veg === '1'), custom, cheapVeg.every(r => r.dataset.veg === '1' && +r.dataset.price <= 6000), cheapVeg.length <= veg.length, none, chips, rows().length, all])`),
    );
    check(
      '…filters combine: veg + a price range + search narrow together, chips show them, Clear all brings every item back',
      fcv.slice(0, 5).every(Boolean) && fcv[5] === 3 && fcv[6] === fcv[7],
      JSON.stringify(fcv),
    );
    await visit('canteen desk: order board', '/c/canteen', tok.pavan, '.cn-board');
    await api('/canteen/items/' + (await q("SELECT id FROM canteen_items WHERE name='Masala dosa'"))[0].id, {
      token: tok.pavan,
      method: 'PATCH',
      body: { deal_pct: 25, deal_kind: 'flash', deal_minutes: 30 },
    });
    await visit('student: a flash sale pops up with its badge and price', '/d/alpha/canteen', null, '.cn-popup');
    check(
      '…the badge and the struck-out price are on the item',
      await js(`return !!document.querySelector('.cn-deal.flash') && !!document.querySelector('.cn-price s')`),
    );
    await api('/canteen/deals', { token: tok.pavan, method: 'DELETE' });
    await visit('canteen desk again', '/c/canteen', tok.pavan, '[data-t=report]');
    check(
      'canteen reports show the dashboard: KPIs, trend, donuts, bars, and the item-wise table',
      await js(`document.querySelector('[data-t=report]').click(); for (let i = 0; i < 30 && !document.querySelector('.cn-donut'); i++) await new Promise(r => setTimeout(r, 200));
      const ok = document.querySelectorAll('.cn-donut svg').length >= 3 && document.querySelectorAll('.cn-chart .cn-hb').length >= 1 && !!document.querySelector('.cn-bars em') && !!document.querySelector('.cn-line path.l') && document.querySelectorAll('.cn-kpi').length === 6;
      document.querySelector('[data-view=items]').click(); for (let i = 0; i < 30 && !document.querySelector('#ritb tr'); i++) await new Promise(r => setTimeout(r, 200));
      const rows = document.querySelectorAll('#ritb tr').length; document.querySelector('[data-view=overview]').click(); await new Promise(r => setTimeout(r, 600));
      document.querySelector('[data-t=orders]').click(); return ok && rows >= 1`),
    );
    await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(tok.kavya)});`);
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/canteen` });
    let posOk = false;
    for (let i = 0; i < 60 && !posOk; i++) {
      await sleep(250);
      posOk = await js(`return !!document.querySelector('.cn-posg')`).catch(() => false);
    }
    check('counter staff land on the Counter (POS)', posOk, await js(`return document.querySelector('#main')?.innerHTML.slice(0, 900)`).catch(e => String(e)));
    const kotBefore = (await q('SELECT coalesce(sum(kot_prints),0)::int n FROM canteen_orders'))[0].n;
    check(
      'a walk-in sale from the screen: tap item, cash, charge → token, change, KOT',
      await js(`window.print = () => {}; HTMLIFrameElement.prototype.focus = () => {};
      document.querySelector('.cn-pb[data-add]').click(); await new Promise(r => setTimeout(r, 100));
      const f = document.querySelector('#posf'); f.tendered.value = '500'; f.tendered.dispatchEvent(new Event('input', { bubbles: true })); const change = /Give change/.test(document.querySelector('#posch').textContent);
      f.requestSubmit(); for (let i = 0; i < 30 && !/token/.test(document.querySelector('#toast').textContent); i++) await new Promise(r => setTimeout(r, 200));
      return change && /sent to the kitchen/.test(document.querySelector('#toast').textContent)`),
    );
    check(
      '…the bill and the KOT both print at the counter',
      !!(await waitFor(async () => (await q('SELECT coalesce(sum(kot_prints),0)::int n FROM canteen_orders'))[0].n > kotBefore, 6000)),
    );
    await visit('super admin: canteen Set up', '/c/canteen', tok.sa, '[data-t]');
    check(
      '…the Set up tab lists staff with one job each, no error',
      await js(`document.querySelector('[data-t=setup]').click(); for (let i = 0; i < 30 && !document.querySelector('#cnset'); i++) await new Promise(r => setTimeout(r, 200));
      return !!document.querySelector('#cnset select[name=job]') && !document.querySelector('#main .err:not(:empty), #main .cn-warn')`),
      await js(`return document.querySelector('#main').innerHTML.slice(0, 700)`),
    );
    for (const t of ['orders', 'counter', 'kitchen', 'tables', 'menu', 'report'])
      check(
        `…super admin's ${t} tab opens without an error`,
        await js(
          `document.querySelector('[data-t=${t}]').click(); await new Promise(r => setTimeout(r, 1500)); return !document.querySelector('#main p.err, #main .cn-warn')`,
        ),
      );
    await js(`localStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(tok.kavya)});`);
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/canteen` });
    for (let i = 0; i < 40 && !(await js(`return !!document.querySelector('.cn-pb[data-add]')`).catch(() => false)); i++) await sleep(250);
    check(
      'counter: categories on the left, items split into Veg and Non-veg',
      await js(`const cats = [...document.querySelectorAll('.cn-poscats [data-cat]')].map(b => b.textContent);
      const snack = document.querySelector('.cn-poscats [data-cat]:not([data-cat=all])'); snack.click(); await new Promise(r => setTimeout(r, 100));
      const heads = [...document.querySelectorAll('#posgrid .cn-pss h3')].map(h => h.className); const veg = [...document.querySelectorAll('#posgrid .cn-pss h3.v + .cn-posg .cn-pb')].every(b => b.classList.contains('v'));
      document.querySelector('.cn-poscats [data-cat=all]').click(); return cats.length >= 2 && /All items/.test(cats[0]) && heads.includes('v') && veg`),
    );
    const ordersBefore = (await q('SELECT count(*)::int n FROM canteen_orders'))[0].n;
    check(
      'walk-in UPI on screen: Charge shows the QR; Cancel makes no order',
      (await js(`window.print = () => {}; window.confirm = () => true;
      document.querySelector('.cn-pb[data-add]').click(); document.querySelector('#posf [name=pm][value=upi]').click(); document.querySelector('#posf').dispatchEvent(new Event('change'));
      document.querySelector('#posf').requestSubmit(); for (let i = 0; i < 30 && !document.querySelector('.cn-upid #upiimg[src^="blob:"]'); i++) await new Promise(r => setTimeout(r, 200));
      const shown = !!document.querySelector('.cn-upid #upiimg[src^="blob:"]'); document.querySelector('.cn-upid button[value=no]').click(); await new Promise(r => setTimeout(r, 600)); return shown && !document.querySelector('.cn-upid')`)) &&
        (await q('SELECT count(*)::int n FROM canteen_orders'))[0].n === ordersBefore,
    );
    check(
      '…Payment received with the UTR: billed, KOT to the kitchen',
      (await js(`document.querySelector('#posf').requestSubmit(); for (let i = 0; i < 30 && !document.querySelector('.cn-upid #upiimg[src^="blob:"]'); i++) await new Promise(r => setTimeout(r, 200));
      document.querySelector('.cn-upid [name=ref]').value = 'WALKIN7788'; document.querySelector('.cn-upid button[value=yes]').click();
      for (let i = 0; i < 30 && !/token/.test(document.querySelector('#toast').textContent); i++) await new Promise(r => setTimeout(r, 200)); return /sent to the kitchen/.test(document.querySelector('#toast').textContent)`)) &&
        (await q("SELECT pay_mode, pay_status, status, bill_no FROM canteen_orders WHERE upi_ref='WALKIN7788'")).some(
          r => r.pay_mode === 'upi' && r.pay_status === 'paid' && r.status === 'accepted' && r.bill_no,
        ),
    );
    // a counter person without "confirm payments": the order shows on the board, but with no Cash received / UPI verified button
    await run(
      `UPDATE canteen_managers SET perms='{"v":2,"f":["pos","print_bill","orders","reject","ready","handover","openclose","stock"]}' WHERE user_id='u-cashier'`,
    );
    const npU = (await api('/public/alpha/canteen/orders', { method: 'POST', body: { device: id.device, name: 'No pay UI', items: [{ id: id.tea, qty: 1 }] } }))
      .data;
    await js(
      `localStorage.clear(); sessionStorage.clear(); sessionStorage.setItem('canteen-go', 'orders'); localStorage.setItem('tok', ${JSON.stringify(tok.kavya)});`,
    );
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/canteen` });
    let npOk = false;
    for (let i = 0; i < 40 && !npOk; i++) {
      await sleep(250);
      npOk = await js(`return !!document.querySelector('.cn-om[data-tk="${npU?.token_no}"]')`).catch(() => false);
    }
    check(
      '…without "confirm payments" the order shows with no Cash received / UPI verified button (Reject stays)',
      npOk &&
        true ===
          (await js(
            `document.querySelector('.cn-om[data-tk="${npU?.token_no}"]').click(); const c = document.querySelector('dialog.cn-odlg .cn-oc'); const r = !!c && !c.querySelector('[data-a=accepted]') && !!c.querySelector('[data-a=rejected]'); document.querySelector('dialog.cn-odlg')?.close(); return r`,
          )),
    );
    await run(`UPDATE canteen_managers SET perms=NULL WHERE user_id='u-cashier'`);
    if (npU?.id) await api(`/canteen/orders/${npU.id}/rejected`, { token: tok.pavan, method: 'POST', body: { reason: 'UI test order' } });
    await js(`localStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(tok.owner)});`);
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/canteen` });
    let ownOk = false;
    for (let i = 0; i < 40 && !ownOk; i++) {
      await sleep(250);
      ownOk = await js(`return !!document.querySelector('.cn-donut') && !document.querySelector('[data-t=counter], [data-t=orders], [data-t=menu]')`).catch(
        () => false,
      );
    }
    check('the owner lands on the reports, with no counter, orders or menu tabs', ownOk);
    await js(`localStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(tok.store)});`);
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/inventory` });
    let invOk = false;
    for (let i = 0; i < 40 && !invOk; i++) {
      await sleep(250);
      invOk = await js(`return !!document.querySelector('.cn-inv') && !document.querySelector('[data-t]')`).catch(() => false);
    }
    check('#/c/inventory: inventory staff see only the inventory', invOk);
    check(
      '…searching finds rice',
      await js(
        `const q = document.querySelector('#invq'); q.value = 'rice'; q.dispatchEvent(new Event('input')); return [...document.querySelectorAll('.cn-inv')].filter(r => !r.hidden).length === 1`,
      ),
    );
    check(
      'stock is grouped by category, and the Categories window lists them',
      await js(`const q = document.querySelector('#invq'); q.value = ''; q.dispatchEvent(new Event('input'));
      const groups = [...document.querySelectorAll('.cn-invg summary b')].map(b => b.textContent); document.querySelector('#invcats').click(); await new Promise(r => setTimeout(r, 300));
      const rows = document.querySelectorAll('dialog .cn-icr').length; document.querySelector('dialog')?.close(); return groups.includes('Grains') && rows >= 1`),
    );
    check(
      'inventory: Upload stock and a Download window with the stock list, history, Excel template and sample',
      true ===
        (await js(`const dl = document.querySelector('#invdl'), up = document.querySelector('#invup'); if (!dl || !up) return 'no buttons';
      dl.click(); await new Promise(r => setTimeout(r, 300)); let d = document.querySelector('dialog[open]'); const ks = [...d.querySelectorAll('[data-ivdl]')].map(b => b.dataset.ivdl).join(), dates = !!d.querySelector('input[type=date][name=from]'); d.close();
      up.click(); await new Promise(r => setTimeout(r, 300)); d = document.querySelector('dialog[open]'); const file = !!d?.querySelector('input[type=file][accept*=".xlsx"]') && !!d.querySelector('[data-iudl=template]') && /can't hold dropdowns/.test(d.textContent);
      const csv = 'Category,Item,Unit,Stock now,Minimum level,Cost per unit (₹)\\nGrains,Rice,kg,1,10,50\\nGrains,Rice,kg,1,10,50\\n', dt = new DataTransfer(); dt.items.add(new File([csv], 's.csv', { type: 'text/csv' }));
      const inp = d.querySelector('input[type=file]'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 30 && !d.querySelector('.iu-tab'); i++) await new Promise(r => setTimeout(r, 200));
      const rows = [...d.querySelectorAll('.iu-tab tbody tr')].map(r => r.className).join(); d.close();
      return ks === 'stock,history,template,sample' && dates && file && rows === 'iu-update,iu-refused' ? true : ks + ' ' + dates + ' ' + file + ' ' + rows`)),
    );
    // a phone (390 px; with mobile on, innerWidth grows with anything too wide, so compare with 390): no sideways scroll
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    check(
      'on a phone: the Download window (dates included) and the upload preview fit, no sideways scroll',
      true ===
        (await js(`await new Promise(r => setTimeout(r, 300));
      const fits = d => [...d.querySelectorAll('input, button, table')].every(x => x.getBoundingClientRect().right <= d.getBoundingClientRect().right + 1);
      document.querySelector('#invdl').click(); await new Promise(r => setTimeout(r, 300)); let d = document.querySelector('dialog[open]'); const dl = fits(d); d.close();
      document.querySelector('#invup').click(); await new Promise(r => setTimeout(r, 300)); d = document.querySelector('dialog[open]');
      const csv = 'Category,Item,Unit,Stock now,Minimum level,Cost per unit (₹)\\nGrains,Rice,kg,1,10,50\\nGrains,Rice,kg,1,10,50\\n', dt = new DataTransfer(); dt.items.add(new File([csv], 's.csv', { type: 'text/csv' }));
      const inp = d.querySelector('input[type=file]'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 30 && !d.querySelector('.iu-tab'); i++) await new Promise(r => setTimeout(r, 200));
      const up = !!d.querySelector('.iu-tab') && fits(d) && d.scrollWidth <= d.clientWidth + 1; d.close();
      const page = document.documentElement.scrollWidth <= 390 && innerWidth <= 390; return dl && up && page ? true : { dl, up, page, sw: document.documentElement.scrollWidth }`)),
    );
    await visit('super admin: Tenants on a phone', '/c/tenants', tok.sa, '[data-feat]');
    check(
      '…each campus shows with its Features button (the table is not hidden on a phone), no sideways scroll',
      await js(
        `const b = document.querySelector('[data-feat]'); return !!b.offsetParent && b.getBoundingClientRect().height >= 44 && document.documentElement.scrollWidth <= 390 && innerWidth <= 390`,
      ),
    );
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await visit('super admin: Set up with search and features', '/c/canteen', tok.sa, '[data-t]');
    check(
      "…searching people and opening a person's features",
      await js(`document.querySelector('[data-t=setup]').click(); for (let i = 0; i < 30 && !document.querySelector('#stq'); i++) await new Promise(r => setTimeout(r, 200));
      const q = document.querySelector('#stq'); q.value = 'kavya'; q.dispatchEvent(new Event('input')); const shown = [...document.querySelectorAll('[data-row]')].filter(r => !r.hidden);
      return shown.length === 1 && shown[0].querySelectorAll('.cn-feat [data-f]').length === 31`),
    );
    check(
      "…the Features are in groups with headings, and a group's All tick ticks its boxes",
      true ===
        (await js(`const row = [...document.querySelectorAll('[data-row]')].find(r => !r.hidden); row.querySelector('.cn-feat').open = true;
      const heads = [...row.querySelectorAll('.cn-fgh b')].map(b => b.textContent), g = row.querySelector('[data-grp=Inventory]'), all = g.querySelector('[data-fall]');
      all.checked = true; all.dispatchEvent(new Event('change')); const on = [...g.querySelectorAll('[data-f]')].every(c => c.checked), sum = row.querySelector('[data-fsum]').textContent;
      all.checked = false; all.dispatchEvent(new Event('change')); const off = [...g.querySelectorAll('[data-f]')].every(c => !c.checked);
      row.querySelector('[data-reset]').click(); const back = row.querySelector('[data-fsum]').textContent;
      return ['Counter', 'Orders', 'Kitchen', 'Menu', 'Settings', 'Reports', 'Inventory'].every(h => heads.includes(h)) && on && off && /custom · \\d+ of 31/.test(sum) && back === "the job's defaults"`)),
    );
    await visit('kitchen staff land straight on the KOT screen', '/c/canteen', tok.lata, '.cn-kh');
    check('…with no other canteen tabs', await js(`return !document.querySelector('[data-t=orders]') && !document.querySelector('[data-t=menu]')`));
    check('…and no role switcher for a one-role person', await js(`return !document.querySelector('.cn-roles, [data-role]')`));
    await visit('Kitchen + Inventory: a role switcher', '/c/canteen', tok.mira, '.cn-roles [data-role]');
    check(
      '…with exactly Kitchen and Inventory, Kitchen first and pressed, its KOT screen shown',
      await js(
        `const b = [...document.querySelectorAll('[data-role]')]; return b.map(x => x.dataset.role).join() === 'kitchen,inventory' && b[0].getAttribute('aria-pressed') === 'true' && b[0].offsetHeight >= 44 && !!document.querySelector('.cn-kh')`,
      ),
    );
    check(
      '…Inventory shows the inventory and hides the kitchen',
      true ===
        (await js(`document.querySelector('[data-role=inventory]').click(); for (let i = 0; i < 30 && !document.querySelector('.cn-inv, .cn-invg, .card.empty'); i++) await new Promise(r => setTimeout(r, 200));
      return !!document.querySelector('.cn-inv, .card.empty') && !document.querySelector('.cn-kh') && document.querySelector('[data-role=inventory]').getAttribute('aria-pressed') === 'true'`)),
    );
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/canteen` });
    let keep = false;
    for (let i = 0; i < 40 && !keep; i++) {
      await sleep(250);
      keep = await js(
        `return !!document.querySelector('.cn-inv') && !document.querySelector('.cn-kh') && document.querySelector('[data-role=inventory]')?.getAttribute('aria-pressed') === 'true'`,
      ).catch(() => false);
    }
    check('…a reload keeps Inventory', keep && !errors.length, errors.join(' | ').slice(0, 200));
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 800, deviceScaleFactor: 1, mobile: true });
    check(
      '…the switcher fits a phone (no sideways scroll)',
      await js(
        `await new Promise(r => setTimeout(r, 300)); return document.documentElement.scrollWidth <= window.innerWidth && document.querySelector('.cn-roles').getBoundingClientRect().right <= window.innerWidth`,
      ),
    );
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await visit('counter staff: no role switcher', '/c/canteen', tok.kavya, '[data-t=counter]');
    check('…none', await js(`return !document.querySelector('.cn-roles')`));
    await visit('super admin: Set up shows "Also works as"', '/c/canteen', tok.sa, '[data-t]');
    check(
      "…ticks under a person's job (Inventory ticked for Mira, her own job hidden), Kitchen + Inventory in her line; ticking resets her features",
      true ===
        (await js(`document.querySelector('[data-t=setup]').click(); for (let i = 0; i < 30 && !document.querySelector('#stq'); i++) await new Promise(r => setTimeout(r, 200));
      const row = document.querySelector('[data-row=u-chef]'), al = row.querySelector('.cn-also'), inv = al.querySelector('[data-also=inventory]'), kit = al.querySelector('[data-also=kitchen]');
      const ok1 = !al.hidden && inv.checked && kit.closest('label').hidden && al.querySelectorAll('[data-also]').length === 5 && row.querySelector('[data-rsum]').textContent === 'Kitchen + Inventory';
      inv.checked = false; inv.dispatchEvent(new Event('change')); const off = !row.querySelector('[data-f=inv_use]').checked && row.querySelector('[data-f=kitchen]').checked && row.querySelector('[data-rsum]').textContent === '';
      inv.checked = true; inv.dispatchEvent(new Event('change')); const on = row.querySelector('[data-f=inv_use]').checked && row.querySelector('[data-fsum]').textContent === "the job's defaults";
      document.querySelector('[data-sf=inventory]').click(); const filt = !row.hidden; document.querySelector('[data-sf=""]').click();
      const none = [...document.querySelectorAll('[data-row]')].find(r => !r.querySelector('[name=job]').value);
      return ok1 && off && on && filt && (!none || none.querySelector('.cn-also').hidden)`)),
    );
    check(
      'the Kitchen (KOT) tab opens for the manager',
      await js(
        `document.querySelector('[data-t=kitchen]').click(); for (let i = 0; i < 20 && !document.querySelector('.cn-kh'); i++) await new Promise(r => setTimeout(r, 200)); const ok = !!document.querySelector('.cn-kh'); document.querySelector('[data-t=orders]')?.click(); return ok`,
      ),
    );
    // menu upload in the real dialog: choose the sample → columns guessed → preview → Import (last of the canteen screens: it adds 29 items to Alpha). `true ===`: a script that throws comes back as {}
    await visit('canteen desk for the menu upload', '/c/canteen', tok.pavan, '[data-t=menu]');
    const sampleCsv = fs.readFileSync(path.join(ROOT, 'test/fixtures/canteen-menu-sample.csv'), 'utf8');
    check(
      'the Menu tab shows Upload menu for the manager',
      true ===
        (await js(
          `document.querySelector('[data-t=menu]').click(); for (let i = 0; i < 30 && !document.querySelector('#upmenu'); i++) await new Promise(r => setTimeout(r, 200)); return !!document.querySelector('#upmenu')`,
        )),
    );
    check(
      '…the dialog opens with a file picker and the three downloads',
      true ===
        (await js(`document.querySelector('#upmenu').click(); await new Promise(r => setTimeout(r, 300)); const d = document.querySelector('dialog[open]');
      return !!d?.querySelector('input[type=file][accept*=".xlsx"]') && !!d.querySelector('[data-dl=template]') && !!d.querySelector('[data-dl=sample]') && /current menu/i.test(d.querySelector('[data-dl=current]')?.textContent || '')`)),
    );
    const uiNames = (await q("SELECT i.name FROM canteen_items i JOIN tenants t ON t.id=i.tenant_id WHERE t.slug='alpha' AND i.active=1")).map(r =>
      r.name.trim().replace(/\s+/g, ' ').toLowerCase(),
    );
    const uiSame = [
        ...new Set(
          sampleCsv
            .replace(/^\ufeff/, '')
            .trim()
            .split(/\r?\n/)
            .slice(1)
            .map(l => l.split(',')[1].toLowerCase()),
        ),
      ].filter(n => uiNames.includes(n)).length,
      uiAdd = 29 - uiSame; // names already on Alpha's menu are updates
    check(
      '…choosing the sample shows the mapping step with name and price guessed',
      true ===
        (await js(`const inp = document.querySelector('dialog[open] input[type=file]'), dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(sampleCsv)}], 'canteen-menu-sample.csv', { type: 'text/csv' })); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 30 && !document.querySelector('dialog[open] select[data-map=name]'); i++) await new Promise(r => setTimeout(r, 200));
      const s = f => document.querySelector('dialog[open] select[data-map=' + f + ']'); return !!s('name') && s('name').selectedOptions[0].textContent.trim() === 'name' && s('price').selectedOptions[0].textContent.trim() === 'price'`)),
    );
    check(
      '…Preview counts what will happen, nothing saved yet',
      true ===
        (await js(`document.querySelector('dialog[open] #mugo').click(); for (let i = 0; i < 30 && !document.querySelector('dialog[open] .mu-sum'); i++) await new Promise(r => setTimeout(r, 200));
      const t = document.querySelector('dialog[open] .mu-sum')?.textContent || ''; return new RegExp('${uiAdd}\\\\s*to add', 'i').test(t) && new RegExp('${uiSame}\\\\s*to update', 'i').test(t)`)) &&
        !(await q("SELECT 1 FROM canteen_items i JOIN tenants t ON t.id=i.tenant_id WHERE t.slug='alpha' AND i.name='Gulab Jamun (2 pcs)'")).length,
    );
    check(
      '…Import adds the items to the list',
      true ===
        (await js(`document.querySelector('dialog[open] #mugo').click(); for (let i = 0; i < 40 && !/Gulab Jamun/.test(document.querySelector('#main').textContent); i++) await new Promise(r => setTimeout(r, 200));
      return !document.querySelector('dialog[open]') && /Gulab Jamun/.test(document.querySelector('#main').textContent) && /Added ${uiAdd}, updated ${uiSame}/.test(document.querySelector('#toast').textContent)`)) &&
        (await q("SELECT count(*)::int n FROM canteen_items i JOIN tenants t ON t.id=i.tenant_id WHERE t.slug='alpha' AND i.name='Gulab Jamun (2 pcs)'"))[0]
          .n === 1,
    );
    check('the Canteen tab is in the desk header', await js(`return !!document.querySelector('header nav a[href="#/c/canteen"]')`));
    // Leads: a tele-caller lands on To call, opens a lead, logs a call; the admin's team view, set up, reports, search; a phone
    await visit('a tele-caller (no ticket team) lands straight on Leads: To call', '/c', tok.ravi, '.ld-card');
    check(
      '…only Leads in the header, no ticket tabs or tab bar',
      await js(
        `const n = [...document.querySelectorAll('header nav a')].map(a => a.getAttribute('href')); return n.length === 1 && n[0] === '#/c/leads' && document.querySelector('.bnav').hidden`,
      ),
    );
    check(
      '…a lead opens with Call, WhatsApp and the six ways a call can go',
      await js(`document.querySelector('.ld-card .ld-sub').click(); for (let i = 0; i < 20 && !document.querySelector('dialog .ld-oc'); i++) await new Promise(r => setTimeout(r, 200));
      const d = document.querySelector('dialog'), ok = !!d?.querySelector('a[href^="tel:+91"]') && !!d.querySelector('a[href^="https://wa.me/91"]') && d.querySelectorAll('[name=outcome]').length === 6; d?.close(); return ok`),
    );
    check(
      '…"Asked to call back" with a quick time, saved from the screen',
      (await js(`await new Promise(r => setTimeout(r, 300)); document.querySelector('.ld-card [data-log]').click(); for (let i = 0; i < 20 && !document.querySelector('dialog .ld-oc'); i++) await new Promise(r => setTimeout(r, 200));
      const d = document.querySelector('dialog'); d.querySelector('[name=outcome][value=callback]').click(); d.querySelector('[data-qk]').click(); d.querySelector('#ldnote').value = 'from the screen'; d.querySelector('button[value=ok]').click();
      for (let i = 0; i < 25 && document.querySelector('dialog'); i++) await new Promise(r => setTimeout(r, 200)); return !document.querySelector('dialog') && /Call saved/.test(document.querySelector('#toast').textContent)`)) &&
        (await q("SELECT count(*)::int n FROM lead_events WHERE kind='call' AND body='from the screen'"))[0].n === 1,
    );
    check('…no script errors on the Leads screens', !errors.length, errors.join(' | ').slice(0, 200));
    await visit('campus admin: Leads with every tele-caller', '/c/leads', tok.asha, '.ld-bar #ldcf');
    check('…Leads is in the desk header while it is on', await js(`return !!document.querySelector('header nav a[href="#/c/leads"]')`));
    // Appointments (OAMS): off until the campus turns it on; then in the header for a campus admin, unless their feature is off
    check('…no Appointments in the header while the campus has it off', await js(`return !document.querySelector('header nav a[href="#/c/appointments"]')`));
    const apOn = (await q("SELECT features_on FROM tenants WHERE slug='alpha'"))[0].features_on,
      ashaOff = (await q("SELECT perm_off FROM users WHERE email='asha@example.com'"))[0].perm_off;
    await q("UPDATE tenants SET features_on=? WHERE slug='alpha'", JSON.stringify([...JSON.parse(apOn || '[]'), 'appointments']));
    await visit('campus admin: Appointments opens the OAMS app', '/c/appointments', tok.asha, '#oamsCopy');
    check(
      '…Appointments is in the desk header and opens OAMS in a new tab',
      await js(`const a = document.querySelector('#main a.btn.primary');
      return !!document.querySelector('header nav a[href="#/c/appointments"]') && a?.href === 'https://stmarys-oams.supercxo.ai/login' && a.target === '_blank' && a.rel === 'noopener'`),
    );
    await visit('provider: no Appointments, a typed link goes Home', '/c/appointments', tok.pavan, '.tcard');
    check('…provider is sent Home without the item', await js(`return location.hash === '#/c' && !document.querySelector('a[href="#/c/appointments"]')`));
    await q("UPDATE users SET perm_off=? WHERE email='asha@example.com'", JSON.stringify([...JSON.parse(ashaOff || '[]'), 'appointments']));
    await visit('campus admin with Appointments turned off', '/c/appointments', tok.asha, 'header nav');
    check('…is sent Home without the Appointments item', await js(`return location.hash === '#/c' && !document.querySelector('a[href="#/c/appointments"]')`));
    await q("UPDATE users SET perm_off=? WHERE email='asha@example.com'", ashaOff);
    await q("UPDATE tenants SET features_on=? WHERE slug='alpha'", apOn);
    check(
      '…Set up shows the link, the key (hidden until Show), the tele-callers and the CSV import',
      await js(`document.querySelector('[data-t=setup]').click(); for (let i = 0; i < 25 && !document.querySelector('#ldimp'); i++) await new Promise(r => setTimeout(r, 200));
      return /\\/api\\/leads\\/in\\/alpha$/.test(document.querySelector('#ldlink')?.textContent || '') && document.querySelector('#ldkey').classList.contains('ld-mask') && !!document.querySelector('#ldset [name=caller]:checked')`),
    );
    check(
      '…the key is not shown in plain in the example command or the Meta link, but Copy copies it whole',
      await js(`const k = document.querySelector('#ldkey').textContent, c = document.querySelector('#ldcurl'), m = document.querySelector('#ldmeta');
      return k.length > 20 && !c.textContent.includes(k) && !m.textContent.includes(k) && c.dataset.full.includes(k) && m.dataset.full.endsWith(k)`),
    );
    check(
      '…the sample checker reads a bot delivery',
      await js(`document.querySelector('#ldsample').value = '{"waId":"919811111111","senderName":"Screen Test","text":"hi"}'; document.querySelector('#ldparse').click();
      for (let i = 0; i < 20 && !document.querySelector('#ldparsed table'); i++) await new Promise(r => setTimeout(r, 200)); return /\\+91 98111 11111/.test(document.querySelector('#ldparsed').textContent)`),
    );
    check(
      '…Reports show the numbers and a row per tele-caller',
      await js(
        `document.querySelector('[data-t=report]').click(); for (let i = 0; i < 25 && !document.querySelector('.ld-tab'); i++) await new Promise(r => setTimeout(r, 200)); return !!document.querySelector('.kpis2 .kpi2') && !!document.querySelector('.ld-tab .rtable tbody tr')`,
      ),
    );
    check(
      '…All leads lists and searches',
      await js(`document.querySelector('[data-t=all]').click(); for (let i = 0; i < 25 && !document.querySelector('.ld-row'); i++) await new Promise(r => setTimeout(r, 200));
      const s = document.querySelector('#ldq'); s.value = 'Rao'; s.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 1200)); return document.querySelectorAll('.ld-row').length === 1`),
    );
    check('…no script errors on the admin Leads screens', !errors.length, errors.join(' | ').slice(0, 200));
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await visit('a tele-caller on a phone', '/c/leads', tok.ravi, '.ld-card');
    check('…the list fits the phone (no sideways scrolling)', await js(`return document.documentElement.scrollWidth <= innerWidth + 1`));
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await api('/notices/' + uiN.id, { token: tok.asha, method: 'DELETE' });
    ws.close();
  } finally {
    chrome.kill();
    await sleep(400);
    fs.rmSync(prof, { recursive: true, force: true });
  }
}
