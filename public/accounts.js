// Accounts screens (#/c/accounts): the campus voucher book. Vouchers (list, search, print, edit, clear an on-account
// advance), New voucher (filled in on a copy of the paper voucher), and, for those whose role allows it: Dashboard,
// Cash book, Vendors and their ledger, Heads & blocks, People (roles and the permission matrix), Set up, History.
// app.js hands in its helpers so this file looks and behaves like the rest of ONE Desk.
import { LOGO, PAPER, dmy, inr, printPage, vouchersPage } from './accounts/print.js';
import { cashBook, dashboard, history, masters, people, setupTab, vendors } from './accounts/more.js';

let H; // { api, esc, toast, I, dlg, app }
export const initAccounts = h => {
  H = h;
};
export const A = { boot: null, bootFor: null, acc: null, filt: { q: '', from: '', to: '', type: '', oa: '', head: '', mode: '', by: '' }, editing: null };
export const ls = {
  get: (k, d) => {
    try {
      return JSON.parse(localStorage.getItem(k)) ?? d;
    } catch {
      return d;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* private mode */
    }
  },
};
export const h = () => H;
export const TYPES = { debit: 'Debit', onaccount: 'On account', credit: 'Credit' };
export const MODES = ['Cash', 'Cheque', 'NEFT', 'RTGS', 'UPI', 'DD', 'PhonePe'];
const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
// Amount in words, as on the paper vouchers (the server says the same when it saves)
const ONES = [
    '',
    'One',
    'Two',
    'Three',
    'Four',
    'Five',
    'Six',
    'Seven',
    'Eight',
    'Nine',
    'Ten',
    'Eleven',
    'Twelve',
    'Thirteen',
    'Fourteen',
    'Fifteen',
    'Sixteen',
    'Seventeen',
    'Eighteen',
    'Nineteen',
  ],
  TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const words = n =>
  n < 20
    ? ONES[n]
    : n < 100
      ? TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '')
      : n < 1000
        ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + words(n % 100) : '')
        : n < 1e5
          ? words(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + words(n % 1000) : '')
          : n < 1e7
            ? words(Math.floor(n / 1e5)) + ' Lakh' + (n % 1e5 ? ' ' + words(n % 1e5) : '')
            : words(Math.floor(n / 1e7)) + ' Crore' + (n % 1e7 ? ' ' + words(n % 1e7) : '');
export const inWords = amount => {
  const a = Math.round(Number(amount || 0) * 100) / 100;
  if (!(a > 0)) return '';
  const rs = Math.floor(a),
    ps = Math.round((a - rs) * 100);
  return `${rs ? words(rs) + ' Rupees' : ''}${rs && ps ? ' and ' : ''}${ps ? words(ps) + ' Paise' : ''} Only`.trim();
};
export const qs = o =>
  Object.entries(o)
    .filter(([, v]) => v !== '' && v != null)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
export const boot = async (force = false) => {
  const tid = localStorage.getItem('tid') || '';
  if (force || !A.boot || A.bootFor !== tid) {
    A.boot = await H.api('/accounts/boot');
    A.bootFor = tid;
  }
  return A.boot;
};
export const typePill = t => `<span class="ac-tp ac-tp-${t}">${TYPES[t]}</span>`;
export const paper = () => ls.get('acc-paper', 'a4_single');
export const printVouchers = async list => printPage(vouchersPage(list, (await boot()).settings, paper()));

// ================= the page =================
export async function accountsPage(main) {
  const { I, esc, api } = H,
    acc = (A.acc = await api('/accounts/access'));
  if (!acc.use) {
    main.innerHTML = `<div class="card empty"><span class="et">${acc.on ? 'You have no Accounts role on this campus' : 'Accounts is not turned on for this campus'}</span><span>${
      acc.on ? 'Your Accounts admin gives people a role in Accounts → People.' : 'The super admin turns it on in Tenants → Features.'
    }</span></div>`;
    return;
  }
  const c = acc.can;
  const tabs = [
    ['vouchers', 'Vouchers', 'list'],
    c.create && ['new', 'New voucher', 'plus'],
    c.dashboard && ['dashboard', 'Dashboard', 'chart'],
    c.cash_book && ['cashbook', 'Cash book', 'book'],
    c.vendors_view && ['vendors', 'Vendors', 'building'],
    c.masters && ['masters', 'Heads & blocks', 'grid'],
    c.people && ['people', 'People', 'users'],
    c.setup && ['setup', 'Set up', 'settings'],
    c.audit && ['history', 'History', 'history'],
  ].filter(Boolean);
  let tab = sessionStorage.getItem('acc-go') || ls.get('acc-tab', 'vouchers');
  sessionStorage.removeItem('acc-go');
  if (!tabs.some(t => t[0] === tab)) tab = 'vouchers';
  const head = () =>
    `<div class="ac-top"><div class="tabs" data-subnav>${tabs.map(([k, l, ic]) => `<button class="tab ${tab === k ? 'on' : ''}" data-t="${k}">${I(ic, 15)} ${l}</button>`).join('')}</div>
    <span class="ac-role" title="Your Accounts role">${I('shield', 14)} ${esc(acc.role_text)}</span></div>`;
  const go = async t => {
    tab = t;
    if (t !== 'new') A.editing = null;
    ls.set('acc-tab', t === 'new' ? 'vouchers' : t);
    await draw();
  };
  const draw = async () => {
    main.innerHTML = head() + '<div id="acbody"><p class="muted">Loading…</p></div>';
    main.querySelectorAll('[data-t]').forEach(b => (b.onclick = () => go(b.dataset.t)));
    const body = main.querySelector('#acbody');
    try {
      await boot();
      await { vouchers: list, new: form, dashboard, cashbook: cashBook, vendors, masters, people, setup: setupTab, history }[tab](body, go);
    } catch (e) {
      body.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  };
  await draw();
}

// ================= Vouchers: the list =================
async function list(body, go) {
  const { I, esc, api, toast, dlg } = H,
    c = A.acc.can,
    b = A.boot,
    f = A.filt;
  let rows = [],
    offset = 0,
    more = false,
    totals = null;
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(l)}</option>`;
  body.innerHTML = `<div class="ac-filters">
      <label class="search">${I('search', 16)}<input id="afq" placeholder="Number, party, purpose, phone, cheque…" value="${esc(f.q)}" aria-label="Search vouchers"></label>
      <label class="ac-d"><span>From</span><input type="date" id="aff" value="${esc(f.from)}"></label><label class="ac-d"><span>To</span><input type="date" id="aft" value="${esc(f.to)}"></label>
      <select id="afty" aria-label="Type">${opt('', 'All types', f.type)}${Object.entries(TYPES)
        .map(([k, l]) => opt(k, l, f.type))
        .join('')}</select>
      <select id="afoa" aria-label="On-account status">${opt('', 'Any status', f.oa)}${opt('pending', 'On account: pending', f.oa)}${opt('cleared', 'On account: cleared', f.oa)}</select>
      <select id="afh" aria-label="Account head">${opt('', 'All heads', f.head)}${b.heads.map(x => opt(x.name, x.name, f.head)).join('')}</select>
      <select id="afm" aria-label="Mode">${opt('', 'All modes', f.mode)}${MODES.map(m => opt(m, m, f.mode)).join('')}</select>
      ${c.view_all && b.people.length ? `<select id="afb" aria-label="Entered by">${opt('', 'Everyone', f.by)}${b.people.map(p => opt(p.id || p.name, p.name, f.by)).join('')}</select>` : ''}
      <span class="ac-fx"><button type="button" class="btn ghost" id="afclr" ${Object.values(f).some(Boolean) ? '' : 'hidden'}>Clear filters</button>
      ${c.export ? `<button type="button" class="btn" id="afx">${I('download', 15)} Excel</button>` : ''}${c.create ? `<button type="button" class="btn primary" id="afnew">${I('plus', 15)} New voucher</button>` : ''}</span>
    </div><div id="acsum"></div><div id="acrows" class="ac-rows"></div><p id="acmore"></p>`;
  const read = () => {
    f.q = body.querySelector('#afq').value.trim();
    f.from = body.querySelector('#aff').value;
    f.to = body.querySelector('#aft').value;
    f.type = body.querySelector('#afty').value;
    f.oa = body.querySelector('#afoa').value;
    f.head = body.querySelector('#afh').value;
    f.mode = body.querySelector('#afm').value;
    f.by = body.querySelector('#afb')?.value || '';
  };
  const row = v => `<div class="ac-row ac-${v.type}" data-id="${v.id}">
      <span class="ac-c-date">${dmy(v.date)}</span>
      <span class="ac-c-no"><b>${esc(v.voucher_no)}</b>${typePill(v.type)}${v.type === 'onaccount' ? `<span class="ac-oa ac-oa-${v.oa_status}">${v.oa_status === 'cleared' ? 'Cleared ' + dmy(v.cleared_on) : 'Pending'}</span>` : ''}</span>
      <span class="ac-c-party"><b>${esc(v.party)}</b><small>${esc(v.towards)}</small></span>
      <span class="ac-c-head">${esc(v.head)}${v.block ? `<small>${esc(v.block)}</small>` : ''}${v.vendor_code ? `<small class="ac-vtag">${esc(v.vendor_code)}</small>` : ''}</span>
      <span class="ac-c-mode">${esc(v.mode)}${v.cheque ? `<small>${esc(v.cheque)}</small>` : ''}</span>
      <span class="ac-c-amt ${v.type === 'credit' ? 'in' : 'out'}">${inr(v.amount)}</span>
      <span class="ac-c-by"><small>${esc(v.created_by_name)}</small></span>
      <span class="ac-c-act">
        ${c.print ? `<button type="button" class="ibtn" data-pr="${v.id}" aria-label="Print ${esc(v.voucher_no)}" title="Print">${I('printer', 17)}</button>` : ''}
        ${v.can_edit ? `<button type="button" class="ibtn" data-ed="${v.id}" aria-label="Edit ${esc(v.voucher_no)}" title="Edit">${I('pencil', 17)}</button>` : ''}
        ${v.can_edit && v.type === 'onaccount' && v.oa_status === 'pending' ? `<button type="button" class="ibtn" data-cl="${v.id}" aria-label="Mark ${esc(v.voucher_no)} cleared" title="Mark cleared">${I('check', 17)}</button>` : ''}
        ${v.can_delete ? `<button type="button" class="ibtn danger" data-del="${v.id}" aria-label="Delete ${esc(v.voucher_no)}" title="Delete">${I('xmark', 17)}</button>` : ''}
      </span></div>`;
  const draw = () => {
    const t = totals;
    body.querySelector('#acsum').innerHTML = t
      ? `<div class="ac-kpis"><div class="ac-k"><span>Vouchers</span><b>${t.n}</b></div><div class="ac-k out"><span>Debit</span><b>${inr(t.debit)}</b></div>
      <div class="ac-k in"><span>Credit</span><b>${inr(t.credit)}</b></div><div class="ac-k oa"><span>On account</span><b>${inr(t.onaccount)}</b></div>
      <div class="ac-k ${t.oa_pending ? 'hot' : ''}"><span>On account pending</span><b>${t.oa_pending}</b></div></div>`
      : '';
    body.querySelector('#acrows').innerHTML = rows.length
      ? `<div class="ac-row ac-rh" aria-hidden="true"><span>Date</span><span>Voucher</span><span>Party / towards</span><span>Head</span><span>Mode</span><span class="ac-c-amt">Amount</span><span>By</span><span></span></div>${rows.map(row).join('')}`
      : `<div class="card empty"><span class="et">No vouchers${Object.values(f).some(Boolean) ? ' match these filters' : ' yet'}</span>${c.create ? '<span>Tap New voucher to write the first one.</span>' : ''}</div>`;
    body.querySelector('#acmore').innerHTML = more ? `<button type="button" class="btn" id="acm">Show more</button>` : '';
    body.querySelector('#acm')?.addEventListener('click', () => load(true));
  };
  const load = async append => {
    offset = append ? rows.length : 0;
    const d = await api(`/accounts/vouchers?${qs({ ...f, offset, limit: 100 })}`);
    rows = append ? rows.concat(d.vouchers) : d.vouchers;
    totals = d.totals;
    more = d.more;
    draw();
  };
  let timer;
  body.querySelector('#afq').oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => (read(), showClear(), load()), 300);
  };
  const showClear = () => (body.querySelector('#afclr').hidden = !Object.values(f).some(Boolean));
  body.querySelectorAll('.ac-filters select, .ac-filters input[type=date]').forEach(el => (el.onchange = () => (read(), showClear(), load())));
  body.querySelector('#afclr').addEventListener('click', () => {
    Object.keys(f).forEach(k => (f[k] = ''));
    list(body, go);
  });
  body.querySelector('#afnew')?.addEventListener('click', () => go('new'));
  body.querySelector('#afx')?.addEventListener('click', async () => {
    try {
      const d = await api(`/accounts/export?${qs(f)}`);
      download(d.vouchers, `vouchers-${d.campus}-${todayIso()}.csv`);
      toast(`${d.vouchers.length} voucher${d.vouchers.length === 1 ? '' : 's'} downloaded`);
    } catch (e) {
      toast(e.message);
    }
  });
  const byId = id => rows.find(r => r.id === id);
  body.querySelector('#acrows').onclick = async e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const { pr, ed, cl, del } = btn.dataset;
    if (pr) printVouchers([byId(pr)]);
    if (ed) {
      A.editing = byId(ed);
      sessionStorage.setItem('acc-go', 'new');
      go('new');
    }
    if (cl) {
      const v = byId(cl);
      dlg(
        `<h2>Mark ${esc(v.voucher_no)} cleared</h2><p class="muted">${esc(v.paid_to)} · ${inr(v.amount)} · given ${dmy(v.date)}</p><label>Cleared on</label><input type="date" name="d" value="${todayIso()}" min="${v.date}" required>`,
        async fm => {
          await api(`/accounts/vouchers/${v.id}/clear`, { method: 'POST', body: { date: fm.d.value } });
          toast('Marked cleared');
          load();
        },
        'Mark cleared',
      );
    }
    if (del) {
      const v = byId(del);
      dlg(
        `<h2>Delete ${esc(v.voucher_no)}?</h2><p>${esc(v.party)} · ${inr(v.amount)} · ${dmy(v.date)}</p><p class="muted small">It is kept in the history; its number is not used again.</p><label>Why</label><input name="r" maxlength="300" placeholder="e.g. Entered twice" required>`,
        async fm => {
          await api(`/accounts/vouchers/${v.id}`, { method: 'DELETE', body: { reason: fm.r.value } });
          toast('Voucher deleted');
          load();
        },
        'Delete',
      );
    }
  };
  await load();
}

// the Excel download: a CSV file Excel opens (with the ₹ and Telugu names kept: UTF-8 with its mark)
export function download(vs, name) {
  const cols = [
    ['Voucher no', 'voucher_no'],
    ['Date', v => dmy(v.date)],
    ['Type', v => TYPES[v.type]],
    ['Head', 'head'],
    ['Paid to / Received from', 'party'],
    ['Towards', 'towards'],
    ['Block', 'block'],
    ['Vendor', 'vendor_code'],
    ['Amount', v => Number(v.amount).toFixed(2)],
    ['Amount in words', 'amt_words'],
    ['Mode', 'mode'],
    ['Cheque / Ref', 'cheque'],
    ['Phone (on account)', 'recipient_phone'],
    ['On account status', v => (v.type === 'onaccount' ? (v.cleared_on ? 'Cleared' : 'Pending') : '')],
    ['Cleared on', v => dmy(v.cleared_on)],
    ['Prepared by', 'prep_by'],
    ['Checked by', 'checked_by'],
    ['Remarks', 'remarks'],
    ['Entered by', 'created_by_name'],
    ['Entered at', v => new Date(v.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })],
  ];
  const cell = x => {
    let s = String(x ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // a cell is never read as a formula
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv =
    '﻿' + [cols.map(c => cell(c[0])).join(','), ...vs.map(v => cols.map(([, k]) => cell(typeof k === 'function' ? k(v) : v[k])).join(','))].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 1000);
}

// ================= New voucher: filled in on a copy of the paper voucher =================
async function form(body, go) {
  const { I, esc, api, toast } = H,
    b = A.boot,
    s = b.settings,
    me = H.me?.() || '';
  const ed = A.editing;
  let type = ed?.type || ls.get('acc-type', 'debit');
  const v = ed || { date: todayIso(), mode: 'Cash', prep_by: ls.get('acc-prep', '') || me };
  const dl = (id, items) => `<datalist id="${id}">${items.map(x => `<option value="${esc(x.name)}">`).join('')}</datalist>`;
  const lines = String(s.inst_lines || '')
    .split('\n')
    .filter(Boolean)
    .map(esc)
    .join('<br>');
  const field = (label, inner, cls = '') => `<label class="ac-line ${cls}"><span>${label}</span>${inner}</label>`;
  const drawForm = () => {
    const isCV = type === 'credit',
      isOA = type === 'onaccount';
    body.innerHTML = `<form class="ac-paper-wrap" id="acf" novalidate>
      ${ed ? `<p class="ac-editing">${I('pencil', 15)} Editing <b>${esc(ed.voucher_no)}</b> · entered by ${esc(ed.created_by_name)} <button type="button" class="linkbtn" id="acx">Cancel editing</button></p>` : ''}
      <div class="ac-paper ac-paper-${type}">
        <div class="ac-ph">${LOGO[s.logo] ? `<img src="${LOGO[s.logo]}" alt="" width="46" height="46">` : ''}<div><b>${esc(s.inst_name)}</b>${lines ? `<small>${lines}</small>` : ''}</div></div>
        <div class="ac-band"><div class="ac-types" role="radiogroup" aria-label="Voucher type">${Object.entries({
          debit: 'Debit voucher',
          onaccount: 'On account voucher',
          credit: 'Credit voucher',
        })
          .map(([k, l]) => `<button type="button" role="radio" aria-checked="${type === k}" class="${type === k ? 'on' : ''}" data-ty="${k}">${l}</button>`)
          .join('')}</div>
          <label class="ac-date"><span>Date :</span><input type="date" name="date" value="${esc(v.date)}" max="${todayIso()}" required></label></div>
        <div class="ac-fields">
          ${
            isCV
              ? field(
                  'Credit A/c',
                  `<input name="head" list="achl" value="${esc(v.head && v.head !== 'Credit' ? v.head : '')}" placeholder="Credit (or an account head)">`,
                ) + field('Received from', `<input name="received_from" value="${esc(v.received_from)}" placeholder="Name of the person or source" required>`)
              : (isOA ? '' : field('Debit A/c', `<input name="head" list="achl" value="${esc(v.head)}" placeholder="Account head" required>`)) +
                field('Paid to', `<input name="paid_to" value="${esc(v.paid_to)}" placeholder="Name of the receiver" required>`) +
                (isOA
                  ? field(
                      'Receiver’s phone',
                      `<input name="recipient_phone" type="tel" inputmode="tel" value="${esc(v.recipient_phone)}" placeholder="Needed to follow up the advance" required>`,
                    ) +
                    field(
                      'Head',
                      `<input name="head" list="achl" value="${esc(v.head === 'On Account' ? '' : v.head)}" placeholder="On Account (or an account head)">`,
                    )
                  : '')
          }
          ${field('Rupees', `<output id="acw">${esc(inWords(v.amount) || '— the amount in words appears here')}</output>`, 'ac-words')}
          ${field('Towards', `<textarea name="towards" rows="2" maxlength="500" placeholder="What it is for" required>${esc(v.towards)}</textarea>`, 'ac-towards')}
          ${field('Block', `<input name="block" list="acbl" value="${esc(v.block)}" placeholder="Building or block (optional)">`)}
          ${
            type === 'debit' && b.vendors.length
              ? field(
                  'Vendor',
                  `<select name="vendor_code"><option value="">No agreement (general / daily wages / not a contract)</option>${b.vendors
                    .map(
                      x =>
                        `<option value="${esc(x.vendor_code)}" ${(v.vendor_code || '').toLowerCase() === x.vendor_code.toLowerCase() ? 'selected' : ''}>${esc(x.vendor_code)} — ${esc(x.name)}</option>`,
                    )
                    .join('')}</select>`,
                )
              : ''
          }
          ${isOA ? field('Cleared on', `<input type="date" name="cleared_on" value="${esc(v.cleared_on)}"><small>Leave empty while the advance is out</small>`, 'ac-half') : ''}
          ${field('Remarks', `<input name="remarks" value="${esc(v.remarks)}" placeholder="Optional">`)}
        </div>
        <div class="ac-foot">
          <label class="ac-sig"><span>Checked by</span><input name="checked_by" value="${esc(v.checked_by)}"></label>
          <label class="ac-rs"><span>RS.</span><input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" value="${esc(v.amount ?? '')}" placeholder="0" required aria-label="Amount in rupees"></label>
          <label class="ac-sig"><span>Prepared by</span><input name="prep_by" value="${esc(v.prep_by)}"></label>
        </div>
        <div class="ac-mode"><span>Mode</span><div class="ac-chips">${MODES.map(m => `<label><input type="radio" name="mode" value="${m}" ${(v.mode || 'Cash') === m ? 'checked' : ''}><span>${m}</span></label>`).join('')}</div>
          <input name="cheque" value="${esc(v.cheque)}" placeholder="Cheque / UTR / reference no." aria-label="Cheque or reference number"></div>
      </div>
      ${dl('achl', b.heads)}${dl('acbl', b.blocks)}
      <div class="err" id="acerr" role="alert"></div>
      <p class="row ac-actions"><button type="button" class="btn" id="acprev">${I('eye', 16)} Preview</button>
        <button class="btn" name="go" value="save">${I('check', 16)} ${ed ? 'Save changes' : 'Save'}</button>
        ${A.acc.can.print ? `<button class="btn primary" name="go" value="print">${I('printer', 16)} Save and print</button>` : ''}</p>
      <p class="muted small ac-paperpick">Prints on <select id="acpp" aria-label="Paper">${Object.entries(PAPER)
        .map(([k, l]) => `<option value="${k}" ${paper() === k ? 'selected' : ''}>${l}</option>`)
        .join('')}</select></p>
    </form>`;
    const fm = body.querySelector('#acf');
    fm.querySelectorAll('[data-ty]').forEach(
      x =>
        (x.onclick = () => {
          Object.assign(v, collect(), { type: x.dataset.ty });
          type = x.dataset.ty;
          if (!ed) ls.set('acc-type', type);
          drawForm();
        }),
    );
    fm.querySelector('#acpp').onchange = e => ls.set('acc-paper', e.target.value);
    fm.amount.oninput = () => (fm.querySelector('#acw').textContent = inWords(fm.amount.value) || '— the amount in words appears here');
    body.querySelector('#acx')?.addEventListener('click', () => {
      A.editing = null;
      go('vouchers');
    });
    body.querySelector('#acprev').onclick = () => {
      const x = { ...collect(), type, amt_words: inWords(fm.amount.value), voucher_no: ed?.voucher_no || '(number given on save)' };
      printPage(vouchersPage([x], s, paper()));
    };
    fm.onsubmit = async e => {
      e.preventDefault();
      const err = body.querySelector('#acerr');
      err.textContent = '';
      const x = collect();
      const missing = [...fm.querySelectorAll('[required]')].find(el => !String(el.value).trim());
      if (missing) {
        err.textContent = `Fill in ${missing.closest('label')?.querySelector('span')?.textContent?.replace(/\s*:$/, '') || 'the marked fields'}`;
        missing.focus();
        return;
      }
      try {
        const saved = ed
          ? await api(`/accounts/vouchers/${ed.id}`, { method: 'PUT', body: { ...x, type, updated_at: ed.updated_at } })
          : await api('/accounts/vouchers', { method: 'POST', body: { ...x, type } });
        if (x.prep_by) ls.set('acc-prep', x.prep_by);
        toast(`${saved.voucher_no} saved`);
        if (e.submitter?.value === 'print') printVouchers([saved]);
        A.editing = null;
        done(saved);
      } catch (er) {
        err.textContent = er.message;
      }
    };
  };
  const collect = () => {
    const fm = body.querySelector('#acf'),
      o = Object.fromEntries(new FormData(fm));
    return { ...o, amount: o.amount === '' ? '' : Number(o.amount) };
  };
  // after a save: what was saved, and the next step
  const done = saved => {
    body.innerHTML = `<div class="card ac-done"><div class="ac-done-h">${I('check', 22)}<div><b>${esc(saved.voucher_no)} saved</b><span>${typePill(saved.type)} ${esc(saved.party)} · ${inr(saved.amount)} · ${dmy(saved.date)}</span></div></div>
      <p class="row">${A.acc.can.print ? `<button type="button" class="btn" id="acdp">${I('printer', 16)} Print</button>` : ''}<button type="button" class="btn primary" id="acdn">${I('plus', 16)} Next voucher</button><button type="button" class="btn ghost" id="acdl">See the list</button></p></div>`;
    body.querySelector('#acdp')?.addEventListener('click', () => printVouchers([saved]));
    body.querySelector('#acdn').onclick = () => form(body, go);
    body.querySelector('#acdl').onclick = () => go('vouchers');
  };
  drawForm();
}
