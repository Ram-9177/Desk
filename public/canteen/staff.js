import { H, ls, rupees, timer } from './core.js';
import { setStCtx, stButton, startStation } from './print.js';
import { orders } from './tabs/orders.js';
import { counter } from './tabs/counter.js';
import { kitchen } from './tabs/kitchen.js';
import { menu } from './tabs/menu.js';
import { report } from './tabs/report.js';
import { printers } from './tabs/printers.js';
import { setup } from './tabs/setup.js';
import { inventory } from './tabs/inventory.js';
import { tables } from './tabs/tables.js';
import { canteenToday } from '../ui/today.js';

// ================= canteen desk =================
// What the desk screens keep between visits (search, the counter's cart, the open inventory filters)
export const kept = {
  S_find: '',
  kotSeen: null,
  posCart: {},
  posLast: null,
  openDone: false,
  posCat: 'all',
  invQ: '',
  invCat: '',
  invLow: false,
};
let stateFor = null;
export async function canteenPage(main) {
  document.body.classList.add('cn-page'); // canteen-only sizing (styles/25-canteen-devices.css); the shell resets body classes on the next page
  clearInterval(timer); // a poller from another campus or screen stops here
  const tid = localStorage.getItem('tid') || '';
  if (stateFor !== tid) {
    stateFor = tid;
    kept.posCart = {};
    kept.posLast = null;
    kept.kotSeen = null;
    kept.S_find = '';
    kept.openDone = false;
    kept.posCat = 'all';
    kept.invQ = '';
    kept.invCat = '';
    kept.invLow = false;
  }
  const { I, esc, api, toast, dlg } = H,
    acc = await api('/canteen/access');
  const can = acc.can || {},
    anyCan = pre => Object.keys(can).some(k => k.startsWith(pre) && can[k]),
    want = sessionStorage.getItem('canteen-go');
  sessionStorage.removeItem('canteen-go'); // #/c/inventory lands on the Inventory tab
  const allTabs = [
    can.pos && ['counter', 'Counter (POS)'],
    can.orders && ['orders', 'Orders'],
    can.kitchen && ['kitchen', 'Kitchen (KOT)'],
    (can.tables || can.settings_tables) && ['tables', 'Tables'],
    anyCan('inv_') && ['inventory', 'Inventory'],
    (anyCan('menu_') || anyCan('settings_')) && ['menu', 'Menu'],
    can.reports && ['report', 'Reports'],
    can.settings_print && ['printers', 'Printers'],
    acc.setup && ['setup', 'Set up'],
  ].filter(Boolean);
  // several roles (read from what the person can do): a switcher, and each role shows only its own tabs. Admins and managers keep every tab.
  const ROLE = {
    counter: ['Counter', ['counter', 'orders', 'tables']],
    kitchen: ['Kitchen', ['kitchen']],
    inventory: ['Inventory', ['inventory']],
    owner: ['Owner / reports', ['report']],
    manager: ['Menu & settings', ['menu', 'printers', 'tables']],
  };
  const myRoles = acc.job && acc.job !== 'manager' && !(acc.also || []).includes('manager') ? (acc.roles || []).filter(r => ROLE[r]) : [];
  const roleTabs = Object.fromEntries(myRoles.map(r => [r, allTabs.filter(t => ROLE[r][1].includes(t[0]))]));
  const spare = allTabs.filter(t => !myRoles.some(r => roleTabs[r].includes(t))),
    home = myRoles.find(r => r === 'manager') || myRoles.find(r => r === 'owner') || myRoles[0]; // never hide a screen: one no role covers goes with Menu & settings (or Owner, or the first role)
  if (home) roleTabs[home].push(...spare);
  const roleKey = 'canteen-role:' + tid,
    jobRole = { counter: 'counter', kitchen: 'kitchen', inventory: 'inventory', owner: 'owner' }[acc.job];
  let role =
    myRoles.length > 1
      ? [want && myRoles.find(r => roleTabs[r].some(t => t[0] === want)), ls.get(roleKey, null), jobRole].find(
          r => r && myRoles.includes(r) && roleTabs[r].length,
        ) || myRoles.find(r => roleTabs[r].length)
      : null;
  const tabKey = 'canteen-tab' + (role ? '-role-' + role : acc.job && acc.job !== 'manager' ? '-' + acc.job : ''),
    first = { counter: 'counter', owner: 'report', inventory: 'inventory', kitchen: 'kitchen' }[acc.job] || 'orders';
  const st = want || ls.get(tabKey, first),
    hash = '#/c/canteen';
  let tabs = role ? roleTabs[role] : allTabs;
  let tab = tabs.some(t => t[0] === st) ? st : tabs[0]?.[0];
  if (!tab) {
    main.innerHTML =
      '<div class="card empty"><span class="et">Canteen is not set up for you</span><span>The super admin switches the canteen on and gives each person their canteen job and features.</span></div>';
    return;
  }
  // UPI at the counter: a QR for the exact amount on this screen, then the cashier checks the canteen's UPI app and confirms.
  // ref0 = the UTR the student already sent (shown so it can be matched); the UTR box is optional. Resolves { ref } or null.
  const upiCheck = (amount, upiId, ref0 = '', orderId = '') =>
    new Promise(done => {
      const d = document.createElement('dialog');
      d.className = 'cn-upid';
      d.innerHTML = `<form method="dialog"><h3>UPI payment · ${rupees(amount)}</h3>${
        upiId
          ? `<p class="muted small">Turn the screen to the customer. They scan with any UPI app and pay <b>${rupees(amount)}</b> to ${esc(upiId)}.</p>
      <img alt="UPI QR for ${rupees(amount)}" width="240" height="240" class="cn-upiqr" id="upiimg">`
          : ''
      }
      ${ref0 ? `<div class="cn-warn" style="display:block">The student sent UTR <b class="mono">${esc(ref0)}</b>. Find a payment of <b>${rupees(amount)}</b> with this number in the canteen's UPI app.</div>` : ''}
      <ol class="small"><li>Open the canteen's UPI app and find the payment of <b>${rupees(amount)}</b>.</li><li>${ref0 ? 'Check the reference number matches (correct it if the app shows another).' : 'Type its reference number (UTR) below if you can, then confirm.'}</li></ol>
      <label>UTR from the canteen's UPI app <span class="muted small">(optional)</span></label><input name="ref" maxlength="30" autocomplete="off" inputmode="text" value="${esc(ref0)}">
      <div class="err" id="upierr"></div><p class="row"><button class="btn" value="no">Cancel · not paid</button><button class="btn primary" value="yes">${I('check', 16)} Payment received</button></p></form>`;
      document.body.append(d);
      d.showModal();
      if (upiId)
        api(`/canteen/pos/upi.svg?amount=${amount}`, { raw: true })
          .then(async r => {
            if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error?.message || 'QR could not load');
            d.querySelector('#upiimg').src = URL.createObjectURL(await r.blob());
          })
          .catch(e => {
            d.querySelector('#upierr').textContent = e.message;
          });
      // a UTR already used on another order (any campus) is said at once, and Payment received waits until it is changed or cleared
      {
        const inp = d.querySelector('[name=ref]'),
          yesB = d.querySelector('button[value=yes]'),
          er = d.querySelector('#upierr');
        let tm = 0;
        const chk = () => {
          clearTimeout(tm);
          const v = inp.value.trim().replace(/\s/g, '');
          if (!/^[A-Za-z0-9]{6,30}$/.test(v)) {
            yesB.disabled = false;
            if (er.dataset.utr) {
              er.textContent = '';
              delete er.dataset.utr;
            }
            return;
          }
          tm = setTimeout(async () => {
            try {
              const r = await api(`/canteen/utr-check?ref=${encodeURIComponent(v)}&order=${encodeURIComponent(orderId)}`);
              if (inp.value.trim().replace(/\s/g, '') !== v) return;
              yesB.disabled = r.taken;
              er.textContent = r.taken ? `UTR ${v} is already used on another order. Check the number in the canteen's UPI app.` : '';
              if (r.taken) er.dataset.utr = '1';
              else delete er.dataset.utr;
            } catch {
              /* checked again on save */
            }
          }, 300);
        };
        inp.addEventListener('input', chk);
        chk();
      }
      d.querySelector('form').onsubmit = e => {
        const yes = e.submitter?.value === 'yes',
          ref = d.querySelector('[name=ref]').value.trim().replace(/\s/g, '');
        if (yes && ref && !/^[A-Za-z0-9]{6,30}$/.test(ref)) {
          e.preventDefault();
          d.querySelector('#upierr').textContent = 'A UTR is 6 to 30 letters or digits (or leave it empty)';
          return;
        }
        if (yes && !confirm(`Have you seen ${rupees(amount)} arrive in the canteen's UPI app?`)) {
          e.preventDefault();
          return;
        }
        setTimeout(() => d.remove(), 0);
        done(yes ? { ref } : null);
      };
      d.oncancel = () => {
        setTimeout(() => d.remove(), 0);
        done(null);
      };
    });
  const roleBar = () =>
    !role
      ? ''
      : `<div class="cn-roles" role="group" aria-label="Work as">${myRoles
          .filter(r => roleTabs[r].length)
          .map(r => `<button type="button" class="cn-role ${r === role ? 'on' : ''}" data-role="${r}" aria-pressed="${r === role}">${ROLE[r][0]}</button>`)
          .join('')}</div>`;
  const stOk = can.print_bill || can.kitchen,
    stRow = () => (stOk && ['counter', 'orders', 'kitchen'].includes(tab) ? `<div class="cn-strow">${stButton()}</div>` : '');
  const head = () =>
    roleBar() +
    stRow() +
    (tabs.length < 2
      ? ''
      : `<div class="tabs" data-subnav>${tabs.map(([k, l]) => `<button class="tab ${tab === k ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')}</div>`) +
    '<div class="tdy" id="cntoday" hidden aria-label="Today at a glance"></div>';
  let prNow = null,
    nameNow = ''; // the open tab's print settings, for the printer dialog
  // what the tabs (tabs/*.js) read from this page; the values that change are read and set through pg, so they stay live
  const pg = {
    get I() {
      return I;
    },
    get acc() {
      return acc;
    },
    get api() {
      return api;
    },
    get can() {
      return can;
    },
    get dlg() {
      return dlg;
    },
    get draw() {
      return draw;
    },
    get esc() {
      return esc;
    },
    get hash() {
      return hash;
    },
    get head() {
      return head;
    },
    get main() {
      return main;
    },
    get nameNow() {
      return nameNow;
    },
    set nameNow(v) {
      nameNow = v;
    },
    get prNow() {
      return prNow;
    },
    set prNow(v) {
      prNow = v;
    },
    get toast() {
      return toast;
    },
    get upiCheck() {
      return upiCheck;
    },
    get wire() {
      return wire;
    },
  };
  setStCtx({ main, pr: () => prNow, name: () => nameNow, draw: () => draw() });
  if (stOk) startStation();
  const wire = () => {
    main.querySelectorAll('[data-t]').forEach(
      b =>
        (b.onclick = () => {
          tab = b.dataset.t;
          ls.set(role ? 'canteen-tab-role-' + role : tabKey, tab);
          clearInterval(timer);
          draw();
        }),
    );
    const rb = [...main.querySelectorAll('[data-role]')];
    rb.forEach((b, k) => {
      b.onclick = () => {
        if (b.dataset.role === role) return;
        role = b.dataset.role;
        ls.set(roleKey, role);
        tabs = roleTabs[role];
        tab = tabs[0][0];
        ls.set('canteen-tab-role-' + role, tab);
        clearInterval(timer);
        draw().then(() => main.querySelector(`[data-role="${role}"]`)?.focus());
      };
      b.onkeydown = e => {
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!d) return;
        e.preventDefault();
        rb[(k + d + rb.length) % rb.length].focus();
      };
    });
  };
  // a screen that fails: say why in plain words; after an update the usual cause is a server that was not restarted
  const draw = async () => {
    try {
      await { counter, orders, kitchen, tables, inventory, menu, report, printers, setup }[tab](pg);
      const box = main.querySelector('#cntoday');
      if (box)
        canteenToday(box, t => {
          const to = tabs.find(x => x[0] === t);
          if (!to || t === tab) return;
          tab = t;
          ls.set(role ? 'canteen-tab-role-' + role : tabKey, tab);
          clearInterval(timer);
          draw();
        });
    } catch (e) {
      const v = await fetch('/api/version', { cache: 'no-store' })
          .then(r => r.json())
          .catch(() => null),
        stale = v?.restart_needed || e instanceof TypeError;
      main.innerHTML =
        head() +
        (stale
          ? `<div class="card cn-warn" style="display:block"><b>This screen could not load.</b> ${v?.restart_needed ? `The server has new code (${esc(v.on_disk)}) but is still running the old version (${esc(v.commit)}).` : 'The server may be running an older version than this page.'}
      <div style="margin-top:6px">On the server, in the app folder, run <code>npm ci --omit=dev</code> and then <code>pm2 restart one-desk</code>, then reload this page.</div><div class="muted small" style="margin-top:4px">Details: ${esc(e.message)}</div></div>`
          : `<p class="err">${esc(e.message)}</p>`);
      wire();
    }
  };
  await draw();
}
