// Accounts tabs beyond the vouchers: Dashboard, Cash book, Vendors (and one vendor's ledger), Heads & blocks, People
// (roles and the permission matrix), Set up (the voucher header and numbering) and History. accounts.js draws the tab row.
import { boot, h, inWords, ls, qs, typePill } from '../accounts.js';
import { cashBookPage, dmy, inr, ledgerPage, printPage, vouchersPage } from './print.js';

const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const monthStart = () => todayIso().slice(0, 8) + '01';
const fyStart = () => {
  const t = todayIso(),
    y = Number(t.slice(0, 4));
  return `${t.slice(5, 7) >= '04' ? y : y - 1}-04-01`;
};
// the period picker the dashboard and the cash book share (remembered per tab)
const periodBar = (key, extra = '') => {
  const { esc } = h(),
    p = ls.get(key, { from: monthStart(), to: '' });
  return {
    p,
    html: `<div class="ac-filters"><label class="ac-d"><span>From</span><input type="date" id="pf" value="${esc(p.from)}"></label><label class="ac-d"><span>To</span><input type="date" id="pt" value="${esc(p.to)}"></label>
      <span class="ac-quick"><button type="button" class="btn ghost" data-q="m">This month</button><button type="button" class="btn ghost" data-q="fy">This year (from April)</button><button type="button" class="btn ghost" data-q="all">All</button></span>${extra}</div>`,
    wire: (box, redraw) => {
      const set = (from, to) => {
        ls.set(key, { from, to });
        redraw();
      };
      box.querySelector('#pf').onchange = e => set(e.target.value, box.querySelector('#pt').value);
      box.querySelector('#pt').onchange = e => set(box.querySelector('#pf').value, e.target.value);
      box.querySelectorAll('[data-q]').forEach(b => (b.onclick = () => set(b.dataset.q === 'm' ? monthStart() : b.dataset.q === 'fy' ? fyStart() : '', '')));
    },
  };
};
const bar = (v, max, cls = '') => `<span class="ac-bar ${cls}"><i style="width:${max > 0 ? Math.max(2, Math.round((v / max) * 100)) : 0}%"></i></span>`;

// ================= Dashboard =================
export async function dashboard(body) {
  const { api, esc, I } = h(),
    pb = periodBar('acc-dash');
  const d = await api(`/accounts/dashboard?${qs(pb.p)}`),
    t = d.totals;
  const mMax = Math.max(1, ...d.months.map(m => Math.max(m.debit + m.onaccount, m.credit))),
    hMax = Math.max(1, ...d.heads.map(x => x.amount)),
    modeMax = Math.max(1, ...d.modes.map(x => x.amount));
  const month = m => new Date(m + '-01T00:00:00').toLocaleString('en-IN', { month: 'short', year: '2-digit' });
  body.innerHTML = `${pb.html}
    <div class="ac-kpis">
      <div class="ac-k out"><span>Debit (paid out)</span><b>${inr(t.debit)}</b><small>${t.debit_n} vouchers</small></div>
      <div class="ac-k in"><span>Credit (received)</span><b>${inr(t.credit)}</b><small>${t.credit_n} vouchers</small></div>
      <div class="ac-k oa"><span>On account (advances)</span><b>${inr(t.onaccount)}</b><small>${t.onaccount_n} vouchers</small></div>
      <div class="ac-k ${t.oa_pending_n ? 'hot' : ''}"><span>Advances not cleared</span><b>${inr(t.oa_pending)}</b><small>${t.oa_pending_n} pending</small></div>
      <div class="ac-k"><span>Cash · Bank</span><b>${inr(t.cash)}</b><small>${inr(t.bank)} by bank / cheque / UPI</small></div>
    </div>
    <div class="ac-grid">
      <div class="card"><div class="chead">${I('chart', 16)} <span>Month by month</span></div>
        ${
          d.months.length
            ? `<div class="ac-months">${d.months
                .map(
                  m =>
                    `<div class="ac-mo"><div class="ac-mo-bars"><i class="out" style="height:${Math.round(((m.debit + m.onaccount) / mMax) * 100)}%" title="Paid ${inr(m.debit + m.onaccount)}"></i><i class="in" style="height:${Math.round((m.credit / mMax) * 100)}%" title="Received ${inr(m.credit)}"></i></div><small>${month(m.month)}</small></div>`,
                )
                .join(
                  '',
                )}</div><p class="muted small"><span class="ac-dot out"></span> paid out (debit + on account) <span class="ac-dot in"></span> received (credit)</p>`
            : '<p class="muted">No vouchers in this period</p>'
        }</div>
      <div class="card"><div class="chead">${I('list', 16)} <span>Top heads (paid out)</span></div>
        ${d.heads.map(x => `<div class="ac-hrow"><span>${esc(x.head)} <small class="muted">${x.n}</small></span>${bar(x.amount, hMax, 'out')}<b>${inr(x.amount)}</b></div>`).join('') || '<p class="muted">None</p>'}</div>
      <div class="card"><div class="chead">${I('cash', 16)} <span>By mode</span></div>
        ${d.modes.map(x => `<div class="ac-hrow"><span>${esc(x.mode)} <small class="muted">${x.n}</small></span>${bar(x.amount, modeMax)}<b>${inr(x.amount)}</b></div>`).join('') || '<p class="muted">None</p>'}</div>
      <div class="card"><div class="chead">${I('clock', 16)} <span>Advances still out</span></div>
        ${
          d.oa_pending
            .map(v => {
              const days = Math.round((Date.parse(d.today) - Date.parse(v.date)) / 864e5);
              return `<div class="ac-hrow"><span><b>${esc(v.paid_to)}</b> <small class="muted">${esc(v.recipient_phone)} · ${esc(v.voucher_no)}</small></span><small class="${days > 30 ? 'ac-late' : 'muted'}">${days} day${days === 1 ? '' : 's'}</small><b>${inr(v.amount)}</b></div>`;
            })
            .join('') || '<p class="muted">Every advance is cleared</p>'
        }</div>
    </div>`;
  pb.wire(body, () => dashboard(body));
}

// ================= Cash book =================
export async function cashBook(body) {
  const { api, I } = h(),
    pb = periodBar('acc-cb', `<span class="ac-fx"><button type="button" class="btn" id="cbp">${I('printer', 15)} Print</button></span>`);
  const cb = await api(`/accounts/cashbook?${qs(pb.p)}`),
    t = cb.totals;
  const side = (title, rows, cash, bank, cls) => `<div class="card ac-cb ${cls}"><div class="chead"><span>${title}</span></div>
    <table class="rtable"><thead><tr><th>Date</th><th>Particulars</th><th class="num">Cash</th><th class="num">Bank / cheque</th></tr></thead>
    <tbody>${rows.map(r => `<tr><td>${dmy(r.date)}</td><td>${h().esc(r.head)}${r.particulars ? ' — ' + h().esc(r.particulars) : ''}<br><small class="muted">${h().esc(r.voucher_no)}</small></td><td class="num">${r.cash ? inr(r.cash) : ''}</td><td class="num">${r.bank ? inr(r.bank) : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">None in this period</td></tr>'}</tbody>
    <tfoot><tr><td colspan="2">Total</td><td class="num">${inr(cash)}</td><td class="num">${inr(bank)}</td></tr></tfoot></table></div>`;
  body.innerHTML = `${pb.html}<div class="ac-kpis"><div class="ac-k"><span>Cash in hand (receipts − payments)</span><b>${inr(t.receipts_cash - t.payments_cash)}</b></div>
    <div class="ac-k"><span>Bank (receipts − payments)</span><b>${inr(t.receipts_bank - t.payments_bank)}</b></div></div>
    <div class="ac-cbs">${side('Receipts (credit vouchers)', cb.receipts, t.receipts_cash, t.receipts_bank, 'in')}${side('Payments (debit and on-account)', cb.payments, t.payments_cash, t.payments_bank, 'out')}</div>`;
  pb.wire(body, () => cashBook(body));
  body.querySelector('#cbp').onclick = async () => printPage(cashBookPage(cb, (await boot()).settings));
}

// ================= Vendors =================
const AG = { active: 'Active', expiring: 'Expiring soon', expired: 'Expired', not_started: 'Not started', completed: 'Completed', terminated: 'Terminated' };
const PAY = { unpaid: 'Unpaid', partial: 'Partly paid', paid: 'Fully paid' };
export async function vendors(body) {
  const { api, esc, I } = h(),
    d = await api('/accounts/vendors');
  const f = ls.get('acc-vf', { q: '', ag: '', pay: '' });
  const show = () => {
    const q = f.q.toLowerCase();
    const rows = d.vendors.filter(
      v =>
        (!q || [v.vendor_code, v.company_name, v.contact_name, v.phone, v.pan, v.gst_number].join(' ').toLowerCase().includes(q)) &&
        (!f.ag || v.agreement === f.ag) &&
        (!f.pay || v.pay_status === f.pay),
    );
    const sum = k => rows.reduce((s, v) => s + v[k], 0);
    body.querySelector('#vlist').innerHTML = rows.length
      ? `<div class="ac-kpis"><div class="ac-k"><span>Vendors</span><b>${rows.length}</b></div><div class="ac-k"><span>Agreed</span><b>${inr(sum('agreed'))}</b></div><div class="ac-k out"><span>Paid</span><b>${inr(sum('paid'))}</b></div><div class="ac-k oa"><span>Balance</span><b>${inr(sum('balance'))}</b></div></div>
      <div class="ac-vgrid">${rows
        .map(
          v => `<button type="button" class="card ac-vcard" data-v="${v.id}"><span class="ac-vh"><b>${esc(v.name)}</b><span class="ac-vtag">${esc(v.vendor_code)}</span></span>
          <small class="muted">${esc(v.contact_name)}${v.phone ? ' · ' + esc(v.phone) : ''}</small>
          <span class="ac-ag ac-ag-${v.agreement}">${AG[v.agreement]}${v.period_end ? ' · till ' + dmy(v.period_end) : ''}</span>
          <span class="ac-prog">${bar(v.paid, v.agreed || v.paid, v.pay_status === 'paid' ? 'in' : 'out')}<small>${v.paid_pct}%</small></span>
          <span class="ac-vnums"><span>Agreed <b>${inr(v.agreed)}</b></span><span>Paid <b>${inr(v.paid)}</b></span><span>Balance <b>${inr(v.balance)}</b></span></span></button>`,
        )
        .join('')}</div>`
      : `<div class="card empty"><span class="et">No vendors${d.vendors.length ? ' match' : ' yet'}</span>${d.can_manage && !d.vendors.length ? '<span>Add a vendor with their agreement; debit vouchers that name the vendor are counted against it.</span>' : ''}</div>`;
    body.querySelectorAll('[data-v]').forEach(b => (b.onclick = () => vendorPage(body, b.dataset.v)));
  };
  const opt = (v, l, cur) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`;
  body.innerHTML = `<div class="ac-filters"><label class="search">${I('search', 16)}<input id="vq" value="${esc(f.q)}" placeholder="Vendor no., company, name, phone, PAN, GST" aria-label="Search vendors"></label>
    <select id="vag" aria-label="Agreement">${opt('', 'Every agreement', f.ag)}${Object.entries(AG)
      .map(([k, l]) => opt(k, l, f.ag))
      .join('')}</select><select id="vpay" aria-label="Payment">${opt('', 'Any payment', f.pay)}${Object.entries(PAY)
      .map(([k, l]) => opt(k, l, f.pay))
      .join('')}</select>
    <span class="ac-fx">${d.can_manage ? `<button type="button" class="btn primary" id="vadd">${I('plus', 15)} Add vendor</button>` : ''}</span></div><div id="vlist"></div>`;
  body.querySelector('#vq').oninput = e => ((f.q = e.target.value), ls.set('acc-vf', f), show());
  body.querySelector('#vag').onchange = e => ((f.ag = e.target.value), ls.set('acc-vf', f), show());
  body.querySelector('#vpay').onchange = e => ((f.pay = e.target.value), ls.set('acc-vf', f), show());
  body.querySelector('#vadd')?.addEventListener('click', () => vendorForm(body, null));
  show();
}
const readFiles = input =>
  Promise.all(
    [...(input?.files || [])].map(
      f =>
        new Promise((res, rej) => {
          if (f.size > 10 * 1024 * 1024) return rej(new Error(`${f.name} is over 10 MB`));
          const r = new FileReader();
          r.onload = () => res({ name: f.name, data: r.result });
          r.onerror = () => rej(new Error(`${f.name} could not be read`));
          r.readAsDataURL(f);
        }),
    ),
  );
function vendorForm(body, v) {
  const { api, esc, dlg, toast } = h(),
    x = v || { auth_place: '' };
  const fld = (n, l, extra = '', type = 'text') => `<label>${l}</label><input name="${n}" type="${type}" value="${esc(x[n] ?? '')}" ${extra}>`;
  const d = dlg(
    `<h2>${v ? `Edit ${esc(v.vendor_code)}` : 'Add a vendor'}</h2><div class="ac-vform">
    ${fld('company_name', 'Company name', 'maxlength="250"')}${fld('contact_name', 'Vendor’s name', 'maxlength="250"')}
    ${fld('phone', 'Phone', 'inputmode="tel" required', 'tel')}${fld('email', 'Email', '', 'email')}
    ${fld('pan', 'PAN', 'maxlength="10" placeholder="ABCDE1234F"')}${fld('aadhaar', 'Aadhaar', 'inputmode="numeric" maxlength="14"')}
    ${fld('gst_number', 'GST number', 'maxlength="15"')}<label>Bank account details</label><input name="bank_details" value="${esc(x.bank_details)}" maxlength="500">
    <label class="wide">Address</label><textarea name="address" rows="2" class="wide" maxlength="500">${esc(x.address)}</textarea>
    <label class="wide">Work (scope of the agreement)</label><textarea name="work" rows="2" class="wide" maxlength="1000">${esc(x.work)}</textarea>
    ${fld('period_start', 'Agreement starts', '', 'date')}${fld('period_end', 'Agreement ends', '', 'date')}
    <label>Agreed amount (₹)</label><input name="agreed" type="number" min="0" step="0.01" inputmode="decimal" value="${esc(x.agreed ?? '')}"><output class="muted small" id="vw">${esc(inWords(x.agreed))}</output>
    ${fld('auth_by', 'Signed for the college by', 'placeholder="e.g. Principal"')}${fld('auth_role', 'Their designation')}${fld('auth_place', 'Place of agreement')}
    ${v ? `<label>Agreement</label><select name="closed"><option value="">Running (status from its dates)</option><option value="completed" ${x.closed === 'completed' ? 'selected' : ''}>Completed</option><option value="terminated" ${x.closed === 'terminated' ? 'selected' : ''}>Terminated</option></select>` : `<label class="wide">Agreement files (PDF, Word or photos; up to 3)</label><input type="file" name="files" class="wide" multiple accept=".pdf,.doc,.docx,image/jpeg,image/png">`}
    <label class="wide">Remarks</label><input name="remarks" class="wide" value="${esc(x.remarks)}" maxlength="1000"></div>`,
    async fm => {
      const o = Object.fromEntries(new FormData(fm));
      delete o.files;
      const files = v ? [] : await readFiles(fm.files);
      if (files.length > 3) throw new Error('At most 3 agreement files');
      const saved = v
        ? await api(`/accounts/vendors/${v.id}`, { method: 'PUT', body: o })
        : await api('/accounts/vendors', { method: 'POST', body: { ...o, files } });
      toast(`${saved.vendor_code} saved`);
      await boot(true);
      vendorPage(body, saved.id);
    },
    v ? 'Save' : 'Add vendor',
  );
  d.classList.add('ac-wide');
  d.querySelector('[name=agreed]').oninput = e => (d.querySelector('#vw').textContent = inWords(e.target.value));
}
async function vendorPage(body, id) {
  const { api, esc, I, toast, dlg } = h(),
    v = await api(`/accounts/vendors/${id}`);
  const row = (l, val) => (val ? `<div><dt>${l}</dt><dd>${esc(val)}</dd></div>` : '');
  body.innerHTML = `<p><button type="button" class="linkbtn" id="vback">${I('back', 15)} All vendors</button></p>
    <div class="card ac-vpage"><div class="ac-vph"><div><h2>${esc(v.name)} <span class="ac-vtag">${esc(v.vendor_code)}</span></h2><span class="ac-ag ac-ag-${v.agreement}">${AG[v.agreement]}</span> <span class="muted small">${dmy(v.period_start) || '—'} to ${dmy(v.period_end) || '—'}</span></div>
      <p class="row"><button type="button" class="btn" id="vpr">${I('printer', 15)} Ledger statement</button>${v.can_manage ? `<button type="button" class="btn" id="ved">${I('pencil', 15)} Edit</button><button type="button" class="btn ghost danger" id="vdel">Remove</button>` : ''}</p></div>
      <div class="ac-kpis"><div class="ac-k"><span>Agreed</span><b>${inr(v.agreed)}</b><small>${esc(v.amt_words)}</small></div><div class="ac-k out"><span>Paid</span><b>${inr(v.paid)}</b><small>${v.payments} payment${v.payments === 1 ? '' : 's'} · ${v.paid_pct}%</small></div><div class="ac-k oa"><span>Balance</span><b>${inr(v.balance)}</b><small>${PAY[v.pay_status]}</small></div></div>
      <dl class="ac-dl">${row('Contact', v.contact_name)}${row('Phone', v.phone)}${row('Email', v.email)}${row('PAN', v.pan)}${row('Aadhaar', v.aadhaar)}${row('GST', v.gst_number)}${row('Bank', v.bank_details)}${row('Address', v.address)}${row('Work', v.work)}${row('Signed by', [v.auth_by, v.auth_role, v.auth_place].filter(Boolean).join(', '))}${row('Remarks', v.remarks)}</dl>
      <h3>Agreement files</h3><div class="ac-files">${v.files.map(f => `<span class="ac-file"><button type="button" class="linkbtn" data-open="${f.storage_key}">${I('file', 15)} ${esc(f.file_name)}</button>${v.can_manage ? `<button type="button" class="ibtn" data-rm="${f.storage_key}" aria-label="Remove ${esc(f.file_name)}">${I('xmark', 14)}</button>` : ''}</span>`).join('') || '<span class="muted">None</span>'}
      ${v.can_manage && v.files.length < 3 ? `<label class="btn ghost ac-up">${I('plus', 15)} Add a file<input type="file" id="vup" hidden accept=".pdf,.doc,.docx,image/jpeg,image/png"></label>` : ''}</div>
      <h3>Ledger</h3>${
        v.ledger.length
          ? `<table class="rtable"><thead><tr><th>Date</th><th>Voucher</th><th>Towards</th><th>Mode</th><th class="num">Paid</th><th class="num">Balance</th></tr></thead><tbody>${v.ledger
              .map(
                p =>
                  `<tr class="${p.counted ? '' : 'muted'}"><td>${dmy(p.date)}</td><td>${esc(p.voucher_no)}</td><td>${esc(p.towards)}${p.counted ? '' : ' <small>(before the agreement: not counted)</small>'}</td><td>${esc(p.mode)} ${esc(p.cheque)}</td><td class="num">${inr(p.amount)}</td><td class="num">${p.counted ? inr(p.balance) : ''}</td></tr>`,
              )
              .join('')}</tbody></table>`
          : '<p class="muted">No payments yet. A debit voucher that picks this vendor appears here.</p>'
      }</div>`;
  body.querySelector('#vback').onclick = () => vendors(body);
  body.querySelector('#vpr').onclick = async () => printPage(ledgerPage(v, (await boot()).settings));
  body.querySelector('#ved')?.addEventListener('click', () => vendorForm(body, v));
  body.querySelector('#vdel')?.addEventListener('click', () =>
    dlg(
      `<h2>Remove ${esc(v.vendor_code)}?</h2><p>${esc(v.name)} leaves the vendor list. Vouchers already paid to it keep its number.</p>`,
      async () => {
        await api(`/accounts/vendors/${v.id}`, { method: 'DELETE' });
        toast('Vendor removed');
        await boot(true);
        vendors(body);
      },
      'Remove',
    ),
  );
  body.querySelectorAll('[data-open]').forEach(
    b =>
      (b.onclick = async () => {
        try {
          const r = await api(`/accounts/vendors/${v.id}/files/${b.dataset.open}`, { raw: true });
          if (!r.ok) throw new Error('The file could not be opened');
          window.open(URL.createObjectURL(await r.blob()), '_blank', 'noopener');
        } catch (e) {
          toast(e.message);
        }
      }),
  );
  body.querySelectorAll('[data-rm]').forEach(
    b =>
      (b.onclick = async () => {
        await api(`/accounts/vendors/${v.id}/files/${b.dataset.rm}`, { method: 'DELETE' }).catch(e => toast(e.message));
        vendorPage(body, v.id);
      }),
  );
  body.querySelector('#vup')?.addEventListener('change', async e => {
    try {
      const [f] = await readFiles(e.target);
      await api(`/accounts/vendors/${v.id}/files`, { method: 'POST', body: f });
      toast('File added');
    } catch (er) {
      toast(er.message);
    }
    vendorPage(body, v.id);
  });
}

// ================= Heads & blocks =================
export async function masters(body) {
  const { api, esc, I, toast } = h();
  const [heads, blocks] = await Promise.all([api('/accounts/heads'), api('/accounts/blocks')]);
  const box = (kind, title, rows, typed) => `<div class="card"><div class="chead">${I(kind === 'heads' ? 'list' : 'building', 16)} <span>${title}</span></div>
    <form class="ac-add" data-k="${kind}" data-fast><input name="name" maxlength="120" placeholder="${kind === 'heads' ? 'New account head, e.g. Electrical' : 'New block, e.g. Girls Hostel'}" required>
    ${typed ? `<select name="type" aria-label="Used for"><option value="common">Any voucher</option><option value="debit">Debit</option><option value="credit">Credit</option><option value="onaccount">On account</option></select>` : ''}<button class="btn">${I('plus', 15)} Add</button></form>
    <ul class="ac-mlist">${
      rows
        .filter(r => r.active)
        .map(
          r =>
            `<li><span>${esc(r.name)}${typed && r.type !== 'common' ? ` ${typePill(r.type)}` : ''}</span><button type="button" class="ibtn" data-rm="${kind}:${r.id}" aria-label="Take ${esc(r.name)} off the list">${I('xmark', 14)}</button></li>`,
        )
        .join('') || '<li class="muted">None yet</li>'
    }</ul></div>`;
  body.innerHTML = `<p class="muted">What the voucher form offers. Taking one off the list keeps it on the vouchers already saved.</p><div class="ac-grid">${box('heads', 'Account heads', heads, true)}${box('blocks', 'Blocks', blocks, false)}</div>`;
  body.querySelectorAll('.ac-add').forEach(
    fm =>
      (fm.onsubmit = async e => {
        e.preventDefault();
        try {
          await api(`/accounts/${fm.dataset.k}`, { method: 'POST', body: Object.fromEntries(new FormData(fm)) });
          await boot(true);
          masters(body);
        } catch (er) {
          toast(er.message);
        }
      }),
  );
  body.querySelectorAll('[data-rm]').forEach(
    b =>
      (b.onclick = async () => {
        const [k, id] = b.dataset.rm.split(':');
        await api(`/accounts/${k}/${id}`, { method: 'DELETE' }).catch(e => toast(e.message));
        await boot(true);
        masters(body);
      }),
  );
}

// ================= People: roles and the permission matrix =================
export async function people(body) {
  const { api, esc, I, toast, dlg } = h(),
    d = await api('/accounts/people');
  const roleOf = k => d.roles.find(r => r.key === k);
  const short = {
    dashboard: 'Dashboard',
    create: 'Create',
    view_all: 'See all',
    edit_own: 'Edit own',
    edit_all: 'Edit any',
    delete: 'Delete',
    print: 'Print',
    export: 'Excel',
    cash_book: 'Cash book',
    masters: 'Heads',
    vendors_view: 'Vendors',
    vendors_manage: 'Edit vendors',
    audit: 'History',
    people: 'People',
    setup: 'Set up',
  };
  body.innerHTML = `<p class="muted">Pick a role for each person; a tick that differs from their role is a permission added (<b class="ac-plus">+</b>) or taken away (<b class="ac-minus">−</b>) for that person only. The super admin is an Admin everywhere.</p>
    <div class="card ac-matrix-card"><div class="ac-scroll"><table class="ac-matrix"><thead><tr><th>Person</th><th>Role</th>${d.perms.map(p => `<th title="${esc(p.label)}"><span>${esc(short[p.key] || p.key)}</span></th>`).join('')}<th></th></tr></thead>
    <tbody>${
      d.members
        .map(m => {
          const self = m.user_id === d.me;
          return `<tr data-u="${m.user_id}" class="${m.active ? '' : 'muted'}"><th><b>${esc(m.name)}</b><small>${esc(m.email)}${m.active ? '' : ' · switched off'}</small></th>
        <td><select data-role ${self ? 'disabled' : ''} aria-label="Role of ${esc(m.name)}">${d.roles.map(r => `<option value="${r.key}" ${m.role === r.key ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></td>
        ${d.perms
          .map(p => {
            const inRole = roleOf(m.role).perms.includes(p.key),
              on = m.perms.includes(p.key);
            return `<td><label class="ac-tick ${on !== inRole ? (on ? 'plus' : 'minus') : ''}"><input type="checkbox" data-p="${p.key}" ${on ? 'checked' : ''} ${self ? 'disabled' : ''} aria-label="${esc(p.label)} — ${esc(m.name)}"></label></td>`;
          })
          .join('')}
        <td>${self ? '<small class="muted">you</small>' : `<button type="button" class="ibtn" data-rm aria-label="Take away ${esc(m.name)}’s Accounts role">${I('xmark', 15)}</button>`}</td></tr>`;
        })
        .join('') || `<tr><td colspan="${d.perms.length + 3}" class="muted">Nobody yet. Add the accounts staff below.</td></tr>`
    }</tbody></table></div></div>
    <div class="card"><div class="chead">${I('plus', 16)} <span>Give someone an Accounts role</span></div>
    ${
      d.candidates.length
        ? `<form class="ac-add" id="padd" data-fast><select name="user" required aria-label="Person"><option value="">Pick a person…</option>${d.candidates.map(c => `<option value="${c.id}">${esc(c.name)} — ${esc(c.email)}${c.role === 'tenant_admin' ? ' (campus admin)' : ''}</option>`).join('')}</select>
        <select name="role" aria-label="Role">${d.roles.map(r => `<option value="${r.key}" ${r.key === 'clerk' ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select><button class="btn primary">Add</button></form>
        <p class="muted small">Not in the list? Add them first in People (as a service provider of this campus), then here.</p>`
        : '<p class="muted">Everyone on this campus already has a role. Add people in People first.</p>'
    }</div>
    <div class="card"><div class="chead">${I('shield', 16)} <span>What each role can do</span></div><table class="rtable ac-roles"><thead><tr><th></th>${d.roles.map(r => `<th>${esc(r.name)}</th>`).join('')}</tr></thead>
    <tbody>${d.perms.map(p => `<tr><td>${esc(p.label)}</td>${d.roles.map(r => `<td class="c">${r.perms.includes(p.key) ? I('check', 15) : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const save = async (tr, role, add, remove) => {
    try {
      await api(`/accounts/people/${tr.dataset.u}`, { method: 'PUT', body: { role, add, remove } });
      toast('Saved');
    } catch (e) {
      toast(e.message);
    }
    people(body);
  };
  body.querySelectorAll('tr[data-u]').forEach(tr => {
    const m = d.members.find(x => x.user_id === tr.dataset.u);
    tr.querySelector('[data-role]').onchange = e => save(tr, e.target.value, [], []); // a new role starts from that role's own permissions
    tr.querySelectorAll('[data-p]').forEach(
      cb =>
        (cb.onchange = () => {
          const rp = roleOf(m.role).perms,
            ticked = [...tr.querySelectorAll('[data-p]')].filter(x => x.checked).map(x => x.dataset.p);
          save(
            tr,
            m.role,
            ticked.filter(k => !rp.includes(k)),
            rp.filter(k => !ticked.includes(k)),
          );
        }),
    );
    tr.querySelector('[data-rm]')?.addEventListener('click', () =>
      dlg(
        `<h2>Take away ${esc(m.name)}’s Accounts role?</h2><p>They will no longer see Accounts on this campus. Their vouchers stay.</p>`,
        async () => {
          await api(`/accounts/people/${m.user_id}`, { method: 'DELETE' });
          people(body);
        },
        'Take away',
      ),
    );
  });
  body.querySelector('#padd')?.addEventListener('submit', async e => {
    e.preventDefault();
    const o = Object.fromEntries(new FormData(e.target));
    try {
      await api(`/accounts/people/${o.user}`, { method: 'PUT', body: { role: o.role } });
      toast('Role given');
    } catch (er) {
      toast(er.message);
    }
    people(body);
  });
}

// ================= Set up: the voucher header and numbering =================
export async function setupTab(body) {
  const { api, esc, I, toast } = h(),
    d = await api('/accounts/setup'),
    s = d.settings;
  const sample = st => ({
    voucher_no: `${st.voucher_code || 'CODE'}-DV-${todayIso().slice(0, 4)}-${String(s.last_no + 1).padStart(5, '0')}`,
    type: 'debit',
    date: todayIso(),
    head: 'Electrical',
    paid_to: 'Sample Electricals',
    towards: 'Sample: tube lights for the library',
    block: 'Main block',
    amount: 2450,
    amt_words: inWords(2450),
    mode: 'Cash',
  });
  body.innerHTML = `<div class="ac-grid"><form class="card" id="stf" data-fast><div class="chead">${I('settings', 16)} <span>The printed voucher</span></div>
    <label>Institution name (top line)</label><input name="inst_name" value="${esc(s.inst_name)}" maxlength="120" required>
    <label>Lines under it (address, approvals) — up to 4</label><textarea name="inst_lines" rows="4" maxlength="640">${esc(s.inst_lines)}</textarea>
    <label>Logo</label><select name="logo">${Object.entries(d.logos)
      .map(([k, l]) => `<option value="${k}" ${s.logo === k ? 'selected' : ''}>${esc(l)}</option>`)
      .join('')}</select>
    <label>Voucher code (starts every voucher number)</label><input name="voucher_code" value="${esc(s.voucher_code)}" maxlength="10" pattern="[A-Za-z0-9]{2,10}" required>
    <small class="muted">Next number: <b id="nxt"></b>. Numbers never repeat; ${s.last_no} given so far on this campus.</small>
    <div class="err" id="sterr" role="alert"></div><p class="row"><button class="btn primary">Save</button></p></form>
    <div class="card"><div class="chead">${I('eye', 16)} <span>Preview</span></div><div class="ac-preview" id="stp"></div><p class="row"><button type="button" class="btn" id="stpr">${I('printer', 15)} Print a sample</button></p></div></div>`;
  const fm = body.querySelector('#stf');
  const cur = () => Object.fromEntries(new FormData(fm));
  const preview = () => {
    const st = cur();
    body.querySelector('#nxt').textContent = sample({ voucher_code: String(st.voucher_code || '').toUpperCase() }).voucher_no;
    body.querySelector('#stp').innerHTML = vouchersPage([sample(st)], st, 'a5')
      .replace(/^[\s\S]*<body>/, '')
      .replace(/<\/body>[\s\S]*$/, '');
  };
  fm.oninput = preview;
  preview();
  body.querySelector('#stpr').onclick = () => printPage(vouchersPage([sample(cur())], cur(), 'a4_single'));
  fm.onsubmit = async e => {
    e.preventDefault();
    try {
      await api('/accounts/setup', { method: 'PUT', body: cur() });
      await boot(true);
      toast('Saved');
    } catch (er) {
      body.querySelector('#sterr').textContent = er.message;
    }
  };
}

// ================= History =================
const ACTION = {
  'voucher.create': 'created voucher',
  'voucher.edit': 'edited voucher',
  'voucher.delete': 'deleted voucher',
  'voucher.clear': 'cleared on-account voucher',
  'voucher.unclear': 'took the cleared date off',
  'vendor.create': 'added vendor',
  'vendor.edit': 'edited vendor',
  'vendor.delete': 'removed vendor',
  'vendor.file_add': 'added a file to vendor',
  'vendor.file_remove': 'removed a file of vendor',
  'heads.add': 'added head',
  'heads.remove': 'took off head',
  'blocks.add': 'added block',
  'blocks.remove': 'took off block',
  'people.add': 'gave an Accounts role to',
  'people.change': 'changed the Accounts role of',
  'people.remove': 'took the Accounts role from',
  setup: 'changed the set up',
  import: 'imported from the old system',
};
export async function history(body) {
  const { api, esc } = h(),
    rows = await api('/accounts/audit?limit=300');
  const what = r => {
    const m = r.meta || {};
    const obj = m.voucher_no || m.vendor_code || m.name || '';
    const extra =
      r.action === 'voucher.edit' && m.changed?.length
        ? ` (${m.changed.join(', ')}${m.amount_was != null ? `: ${inr(m.amount_was)} → ${inr(m.amount)}` : ''})`
        : r.action === 'voucher.delete' && m.reason
          ? ` — “${m.reason}”`
          : r.action === 'voucher.create' && m.amount
            ? ` · ${inr(m.amount)}`
            : m.role
              ? ` as ${m.role}`
              : '';
    if (r.action.startsWith('legacy.'))
      return `${esc(r.action.slice(7).replace(/_/g, ' '))} <b>${esc(r.entity_id || '')}</b> <small class="muted">(old system)</small>`;
    return `${esc(ACTION[r.action] || r.action)} <b>${esc(obj)}</b>${esc(extra)}`;
  };
  body.innerHTML = `<div class="card"><ul class="ac-hist">${
    rows
      .map(
        r =>
          `<li><time>${new Date(r.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}</time><span><b>${esc(r.actor || 'Someone')}</b> ${what(r)}</span></li>`,
      )
      .join('') || '<li class="muted">Nothing yet</li>'
  }</ul></div>`;
}
