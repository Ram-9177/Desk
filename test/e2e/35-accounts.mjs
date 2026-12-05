// End-to-end tests, part of test/e2e.mjs (run with npm test): Accounts (vouchers, vendors, cash book, roles).
import { PNG, T, api, check, fails, login, ok, q, sec } from './core.mjs';
import { accountsUi } from './accounts-ui.mjs';

export async function steps() {
  sec('Accounts: off until the super admin turns it on');
  const alpha = (await q("SELECT id, features_on FROM tenants WHERE slug='alpha'"))[0],
    beta = (await q("SELECT id FROM tenants WHERE slug='beta'"))[0];
  const A = { tenant: alpha.id };
  {
    const a = (await api('/accounts/access', { token: T.asha })).data;
    check('Accounts is off at first, for everyone', a.on === false && a.use === false);
  }
  await fails('nothing opens while it is off (not even for the super admin)', '/accounts/boot', { token: T.sa, ...A }, 403, 'not turned on');
  await fails(
    'a campus admin cannot turn Accounts on',
    `/tenants/${alpha.id}`,
    { token: T.asha, method: 'PATCH', body: { features_on: [...JSON.parse(alpha.features_on || '[]'), 'accounts'] } },
    403,
  );
  await ok('super admin turns Accounts on for Alpha', `/tenants/${alpha.id}`, {
    token: T.sa,
    method: 'PATCH',
    body: { features_on: [...JSON.parse(alpha.features_on || '[]'), 'accounts'] },
  });
  {
    const sa = (await api('/accounts/access', { token: T.sa, ...A })).data,
      asha = (await api('/accounts/access', { token: T.asha })).data;
    check('…the super admin is an Accounts admin there', sa.on && sa.use && sa.role === 'admin' && sa.can.people && sa.can.delete);
    check('…a campus admin with no Accounts role sees nothing (vouchers are money)', asha.on === true && asha.use === false && !asha.can.create);
  }
  await fails('…and cannot open the vouchers', '/accounts/vouchers', { token: T.asha }, 403, 'no Accounts role');

  sec('Accounts: people, roles and the permission matrix');
  const mk = async (name, email) => {
    const r = await ok(`add ${name}`, '/users', { token: T.asha, method: 'POST', body: { name, email, role: 'provider' } });
    const t0 = await login(email, r.temp_password);
    await api('/me/password', { token: t0, method: 'POST', body: { current: r.temp_password, password: 'Accounts2026ok' } });
    return { id: r.id, tok: await login(email, 'Accounts2026ok') };
  };
  const anil = await mk('Anil Accountant', 'anil.acc@example.com'),
    chitra = await mk('Chitra Clerk', 'chitra.acc@example.com'),
    vani = await mk('Vani Viewer', 'vani.acc@example.com'),
    adi = await mk('Adi Admin', 'adi.acc@example.com');
  const ashaId = (await q("SELECT id FROM users WHERE email='asha@example.com'"))[0].id,
    binaId = (await q("SELECT id FROM users WHERE email='bina@example.com'"))[0].id;
  const people = await ok('the super admin opens Accounts → People', '/accounts/people', { token: T.sa, ...A });
  check(
    '…four roles, fifteen permissions, and the campus people to choose from (not another campus’s admin)',
    people.roles.length === 4 && people.perms.length === 15 && people.candidates.some(c => c.id === anil.id) && !people.candidates.some(c => c.id === binaId),
  );
  await fails(
    'a role must be one of the four',
    `/accounts/people/${anil.id}`,
    { token: T.sa, ...A, method: 'PUT', body: { role: 'boss' } },
    400,
    'Pick a role',
  );
  await fails(
    'another campus’s admin cannot be given a role here',
    `/accounts/people/${binaId}`,
    { token: T.sa, ...A, method: 'PUT', body: { role: 'viewer' } },
    400,
  );
  await ok('Adi → Admin', `/accounts/people/${adi.id}`, { token: T.sa, ...A, method: 'PUT', body: { role: 'admin' } });
  await ok('Anil → Accountant (Adi, an Accounts admin, gives it)', `/accounts/people/${anil.id}`, {
    token: adi.tok,
    ...A,
    method: 'PUT',
    body: { role: 'accountant' },
  });
  await ok('Chitra → Clerk', `/accounts/people/${chitra.id}`, { token: adi.tok, ...A, method: 'PUT', body: { role: 'clerk' } });
  await ok('Vani → Viewer', `/accounts/people/${vani.id}`, { token: adi.tok, ...A, method: 'PUT', body: { role: 'viewer' } });
  await fails(
    'an accountant cannot give roles (no People permission)',
    `/accounts/people/${ashaId}`,
    { token: anil.tok, ...A, method: 'PUT', body: { role: 'viewer' } },
    403,
  );
  await fails('nobody changes their own role', `/accounts/people/${adi.id}`, { token: adi.tok, ...A, method: 'PUT', body: { role: 'clerk' } }, 403, 'own');
  {
    const a = (await api('/accounts/access', { token: chitra.tok, ...A })).data;
    check(
      'a clerk may create, edit their own and print; nothing else',
      a.use && a.role === 'clerk' && a.can.create && a.can.edit_own && a.can.print && !a.can.view_all && !a.can.delete && !a.can.dashboard && !a.can.export,
    );
    check('…and, with no ticket team, Accounts is their desk', a.desk === false);
  }

  sec('Accounts: vouchers');
  const yr = new Date().getFullYear(),
    d = n => `${yr}-01-${String(n).padStart(2, '0')}`;
  const base = {
    date: d(10),
    head: 'Electrical',
    paid_to: 'Ramu Electricals',
    towards: 'Fan repairs in block A',
    amount: 5250,
    mode: 'Cash',
    block: 'A Block',
  };
  await fails('a viewer cannot create vouchers', '/accounts/vouchers', { token: vani.tok, ...A, method: 'POST', body: { type: 'debit', ...base } }, 403);
  await fails('the type is needed', '/accounts/vouchers', { token: chitra.tok, ...A, method: 'POST', body: { ...base } }, 400, 'type');
  await fails(
    '…and what it is for',
    '/accounts/vouchers',
    { token: chitra.tok, ...A, method: 'POST', body: { type: 'debit', ...base, towards: ' ' } },
    400,
    'Towards',
  );
  await fails(
    '…and an amount above zero',
    '/accounts/vouchers',
    { token: chitra.tok, ...A, method: 'POST', body: { type: 'debit', ...base, amount: -4 } },
    400,
    'amount',
  );
  await fails(
    'an on-account voucher needs the receiver’s phone',
    '/accounts/vouchers',
    { token: chitra.tok, ...A, method: 'POST', body: { type: 'onaccount', ...base } },
    400,
    'phone',
  );
  await fails(
    'a cleared date cannot be before the voucher date',
    '/accounts/vouchers',
    { token: chitra.tok, ...A, method: 'POST', body: { type: 'onaccount', ...base, recipient_phone: '9876500010', cleared_on: d(2) } },
    400,
    'before',
  );
  const v1 = await ok('a clerk saves a debit voucher', '/accounts/vouchers', { token: chitra.tok, ...A, method: 'POST', body: { type: 'debit', ...base } });
  check(
    '…numbered by campus, type and year; amount in words, as on paper',
    /^ALPHA-DV-\d{4}-00001$/.test(v1.voucher_no) && v1.amt_words === 'Five Thousand Two Hundred Fifty Rupees Only' && v1.created_by_name === 'Chitra Clerk',
  );
  const oa = await ok('…an on-account advance', '/accounts/vouchers', {
    token: chitra.tok,
    ...A,
    method: 'POST',
    body: { type: 'onaccount', ...base, paid_to: 'Suresh (driver)', towards: 'Diesel advance', amount: 2000, recipient_phone: '9876500010' },
  });
  const cv = await ok('Anil saves a credit voucher (a receipt, by NEFT)', '/accounts/vouchers', {
    token: anil.tok,
    ...A,
    method: 'POST',
    body: { type: 'credit', date: d(12), received_from: 'Hostel fees', towards: 'January hostel fees', amount: 100000.5, mode: 'NEFT', cheque: 'UTR123' },
  });
  check(
    '…a credit voucher is headed Credit; paise are kept and said',
    cv.head === 'Credit' && /^ALPHA-CV-/.test(cv.voucher_no) && cv.amt_words.endsWith('and Fifty Paise Only'),
  );
  const dv2 = await ok('Anil saves a debit voucher', '/accounts/vouchers', {
    token: anil.tok,
    ...A,
    method: 'POST',
    body: { type: 'debit', ...base, date: d(15), paid_to: 'Sai Stationery', head: 'Stationery', amount: 800, mode: 'Cheque', cheque: '004512' },
  });
  {
    const c = (await api('/accounts/vouchers', { token: chitra.tok, ...A })).data,
      v = (await api('/accounts/vouchers', { token: vani.tok, ...A })).data;
    check(
      'a clerk sees their own vouchers and every on-account one, not others’ debit or credit vouchers',
      c.vouchers.length === 2 && c.vouchers.every(x => x.created_by === chitra.id || x.type === 'onaccount'),
    );
    check(
      'a viewer sees all of them, with totals',
      v.vouchers.length === 4 && v.totals.debit === 6050 && v.totals.credit === 100000.5 && v.totals.oa_pending === 1,
    );
    check(
      '…and may change none',
      v.vouchers.every(x => !x.can_edit && !x.can_delete),
    );
  }
  await fails('a clerk cannot open someone else’s debit voucher', `/accounts/vouchers/${dv2.id}`, { token: chitra.tok, ...A }, 404);
  await fails('…nor edit it', `/accounts/vouchers/${dv2.id}`, { token: chitra.tok, ...A, method: 'PUT', body: { type: 'debit', ...base } }, 404);
  await ok('a clerk edits their own voucher', `/accounts/vouchers/${v1.id}`, {
    token: chitra.tok,
    ...A,
    method: 'PUT',
    body: { type: 'debit', ...base, amount: 5300, updated_at: v1.updated_at },
  });
  await fails(
    'an edit made on an old copy is refused (someone changed it since)',
    `/accounts/vouchers/${v1.id}`,
    { token: anil.tok, ...A, method: 'PUT', body: { type: 'debit', ...base, amount: 9999, updated_at: v1.updated_at } },
    409,
    'changed this voucher',
  );
  await fails(
    'a clerk cannot change a voucher’s type',
    `/accounts/vouchers/${v1.id}`,
    { token: chitra.tok, ...A, method: 'PUT', body: { type: 'credit', ...base, received_from: 'x' } },
    403,
  );
  await fails('a clerk cannot delete', `/accounts/vouchers/${v1.id}`, { token: chitra.tok, ...A, method: 'DELETE' }, 403);
  await fails(
    'the cleared date is checked',
    `/accounts/vouchers/${oa.id}/clear`,
    { token: chitra.tok, ...A, method: 'POST', body: { date: d(1) } },
    400,
    'before',
  );
  const cl = await ok('the clerk clears the on-account advance', `/accounts/vouchers/${oa.id}/clear`, {
    token: chitra.tok,
    ...A,
    method: 'POST',
    body: { date: d(20) },
  });
  check('…it shows as cleared', cl.oa_status === 'cleared' && cl.cleared_on === d(20));
  check(
    'searching finds by party, words or number',
    (await api('/accounts/vouchers?q=stationery', { token: vani.tok, ...A })).data.vouchers.length === 1 &&
      (await api(`/accounts/vouchers?q=${encodeURIComponent(cv.voucher_no)}`, { token: vani.tok, ...A })).data.vouchers[0]?.id === cv.id &&
      (await api(`/accounts/vouchers?type=credit&from=${d(11)}&to=${d(31)}`, { token: vani.tok, ...A })).data.vouchers.length === 1,
  );

  sec('Accounts: heads and blocks');
  await fails('a clerk cannot add account heads', '/accounts/heads', { token: chitra.tok, ...A, method: 'POST', body: { name: 'Fuel' } }, 403);
  const h = await ok('the accountant adds a head', '/accounts/heads', { token: anil.tok, ...A, method: 'POST', body: { name: 'Fuel', type: 'debit' } });
  await fails('…the same name twice is refused', '/accounts/heads', { token: anil.tok, ...A, method: 'POST', body: { name: ' fuel ' } }, 400, 'already');
  await ok('…and a block', '/accounts/blocks', { token: anil.tok, ...A, method: 'POST', body: { name: 'Girls Hostel' } });
  {
    const b = (await api('/accounts/boot', { token: chitra.tok, ...A })).data;
    check(
      'the voucher form offers them (and the print header of the campus)',
      b.heads.some(x => x.id === h.id) && b.blocks.some(x => x.name === 'Girls Hostel') && b.settings.voucher_code === 'ALPHA',
    );
  }
  await ok('a head taken off the list', `/accounts/heads/${h.id}`, { token: anil.tok, ...A, method: 'DELETE' });
  check('…no longer offered', !(await api('/accounts/boot', { token: chitra.tok, ...A })).data.heads.some(x => x.id === h.id));

  sec('Accounts: vendors and the vendor ledger');
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
  const ven = {
    company_name: 'Ramu Electricals',
    contact_name: 'Ramu',
    phone: '9876500020',
    pan: 'ABCDE1234F',
    agreed: 50000,
    period_start: d(5),
    period_end: `${yr + 1}-12-31`,
    work: 'Campus wiring',
  };
  await fails('a clerk cannot add vendors', '/accounts/vendors', { token: chitra.tok, ...A, method: 'POST', body: ven }, 403);
  await fails('a clerk cannot open the vendor ledger', '/accounts/vendors', { token: chitra.tok, ...A }, 403);
  await fails('a PAN is checked', '/accounts/vendors', { token: anil.tok, ...A, method: 'POST', body: { ...ven, pan: '12345' } }, 400, 'PAN');
  await fails(
    'only PDF, Word or photos as agreement files',
    '/accounts/vendors',
    {
      token: anil.tok,
      ...A,
      method: 'POST',
      body: { ...ven, files: [{ name: 'x.html', data: 'data:text/html;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64') }] },
    },
    400,
    'Only PDF',
  );
  const vn = await ok('the accountant adds a vendor with its agreement (a PDF)', '/accounts/vendors', {
    token: anil.tok,
    ...A,
    method: 'POST',
    body: { ...ven, files: [{ name: 'agreement.pdf', data: pdf }] },
  });
  check('…given the next vendor number', vn.vendor_code === 'V00001');
  await fails(
    'a voucher cannot name a vendor that does not exist',
    '/accounts/vouchers',
    { token: chitra.tok, ...A, method: 'POST', body: { type: 'debit', ...base, vendor_code: 'V09999' } },
    400,
    'No vendor',
  );
  await ok('a payment to the vendor before the agreement started', '/accounts/vouchers', {
    token: chitra.tok,
    ...A,
    method: 'POST',
    body: { type: 'debit', ...base, date: d(2), vendor_code: 'V00001', amount: 1000 },
  });
  await ok('…and two after it', '/accounts/vouchers', {
    token: chitra.tok,
    ...A,
    method: 'POST',
    body: { type: 'debit', ...base, date: d(8), vendor_code: 'v00001', amount: 15000 },
  });
  await ok('…', '/accounts/vouchers', {
    token: anil.tok,
    ...A,
    method: 'POST',
    body: { type: 'debit', ...base, date: d(9), vendor_code: 'V00001', amount: 5000, mode: 'NEFT' },
  });
  {
    const l = (await api('/accounts/vendors', { token: vani.tok, ...A })).data.vendors.find(x => x.id === vn.id),
      one = (await api(`/accounts/vendors/${vn.id}`, { token: vani.tok, ...A })).data;
    check(
      'the ledger counts only payments from the agreement’s start',
      l.paid === 20000 && l.balance === 30000 && l.paid_pct === 40 && l.pay_status === 'partial',
    );
    check('…the agreement is active', l.agreement === 'active');
    check(
      '…one vendor shows every payment, the early one marked as not counted, with the running balance',
      one.ledger.length === 3 && one.ledger[0].counted === false && one.ledger[2].balance === 30000 && one.files.length === 1 && one.can_manage === false,
    );
    const f = await api(`/accounts/vendors/${vn.id}/files/${one.files[0].storage_key}`, { token: vani.tok, ...A, raw: true });
    check('…its agreement file opens for a viewer, as a PDF', f.status === 200 && f.headers.get('content-type').startsWith('application/pdf'));
  }
  await ok('the vendor’s agreement is marked completed', `/accounts/vendors/${vn.id}`, {
    token: anil.tok,
    ...A,
    method: 'PUT',
    body: { ...ven, closed: 'completed' },
  });
  check(
    '…and it is no longer offered on the voucher form',
    (await api(`/accounts/vendors/${vn.id}`, { token: vani.tok, ...A })).data.agreement === 'completed' &&
      !(await api('/accounts/boot', { token: chitra.tok, ...A })).data.vendors.length,
  );
  await ok('a photo added to the vendor', `/accounts/vendors/${vn.id}/files`, { token: anil.tok, ...A, method: 'POST', body: { name: 'shop.png', data: PNG } });

  sec('Accounts: dashboard, cash book, download');
  await fails('a clerk has no dashboard', '/accounts/dashboard', { token: chitra.tok, ...A }, 403);
  {
    const db = (await api(`/accounts/dashboard?from=${d(1)}&to=${d(31)}`, { token: vani.tok, ...A })).data;
    check(
      'the dashboard adds up the vouchers (debit, credit, on account; cash and bank)',
      db.totals.debit === 6100 + 21000 &&
        db.totals.credit === 100000.5 &&
        db.totals.onaccount === 2000 &&
        db.totals.oa_pending_n === 0 &&
        db.totals.bank === 100000.5 + 800 + 5000,
    );
    check('…the top heads and the month', db.heads[0].head === 'Electrical' && db.months.length === 1);
    const cb = (await api(`/accounts/cashbook?from=${d(1)}&to=${d(31)}`, { token: vani.tok, ...A })).data;
    check(
      'the cash book puts receipts and payments apart, cash and bank apart',
      cb.receipts.length === 1 &&
        cb.totals.receipts_bank === 100000.5 &&
        cb.payments.length === 6 &&
        cb.totals.payments_cash === 5300 + 2000 + 1000 + 15000 &&
        cb.totals.payments_bank === 5800,
    );
    const ex = (await api(`/accounts/export?from=${d(1)}&to=${d(31)}`, { token: vani.tok, ...A })).data;
    check('the download has every voucher', ex.vouchers.length === 7);
  }
  await fails('a clerk cannot download', '/accounts/export', { token: chitra.tok, ...A }, 403);

  sec('Accounts: one permission added or taken away');
  await ok('Chitra (clerk) is also given Download and loses Print', `/accounts/people/${chitra.id}`, {
    token: adi.tok,
    ...A,
    method: 'PUT',
    body: { role: 'clerk', add: ['export'], remove: ['print'] },
  });
  {
    const a = (await api('/accounts/access', { token: chitra.tok, ...A })).data;
    check('…her permissions follow', a.can.export && !a.can.print && a.can.create);
  }
  check(
    '…and the download now works for her (her own and on-account vouchers)',
    (await api('/accounts/export', { token: chitra.tok, ...A })).data.vouchers.length === 4,
  );
  await ok('Anil may now give roles, but only what he has himself', `/accounts/people/${anil.id}`, {
    token: adi.tok,
    ...A,
    method: 'PUT',
    body: { role: 'accountant', add: ['people'] },
  });
  await fails(
    '…he cannot make someone an Admin (permissions he lacks)',
    `/accounts/people/${vani.id}`,
    { token: anil.tok, ...A, method: 'PUT', body: { role: 'admin' } },
    403,
    'do not have',
  );
  await fails('…nor change the Admin', `/accounts/people/${adi.id}`, { token: anil.tok, ...A, method: 'PUT', body: { role: 'viewer' } }, 403);

  sec('Accounts: delete, history, campuses');
  await ok('the admin deletes a voucher, saying why', `/accounts/vouchers/${dv2.id}`, {
    token: adi.tok,
    ...A,
    method: 'DELETE',
    body: { reason: 'Entered twice' },
  });
  check('…it is gone from the list', !(await api('/accounts/vouchers', { token: vani.tok, ...A })).data.vouchers.some(x => x.id === dv2.id));
  const nx = await ok('the next voucher does not reuse its number', '/accounts/vouchers', {
    token: anil.tok,
    ...A,
    method: 'POST',
    body: { type: 'debit', ...base },
  });
  check('…numbers keep counting', Number(nx.voucher_no.slice(-5)) === 8);
  await fails('a clerk cannot see the history', '/accounts/audit', { token: chitra.tok, ...A }, 403);
  {
    const h2 = (await api('/accounts/audit', { token: vani.tok, ...A })).data;
    check(
      'the history shows who did what (with the reason for the delete)',
      h2.some(x => x.action === 'voucher.delete' && x.actor === 'Adi Admin' && x.meta.reason === 'Entered twice') && h2.some(x => x.action === 'people.add'),
    );
  }
  await fails('Accounts stays off on Beta: a role on Alpha opens nothing there', '/accounts/vouchers', { token: anil.tok, tenant: beta.id }, 403);
  {
    const me = (await api('/me', { token: anil.tok })).data;
    check('the campus list of someone with an Accounts role includes that campus', !me.work || me.work.includes(alpha.id));
  }
  await ok('a role taken away', `/accounts/people/${vani.id}`, { token: adi.tok, ...A, method: 'DELETE' });
  await fails('…opens nothing any more', '/accounts/vouchers', { token: vani.tok, ...A }, 403);
  await accountsUi({ clerk: chitra.tok, admin: adi.tok }, alpha.id);
}
