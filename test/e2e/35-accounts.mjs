// End-to-end tests, part of test/e2e.mjs (run with npm test): Accounts (the St. Mary's voucher system).
import { T, api, check, fails, login, ok, q, sec } from './core.mjs';

export async function steps() {
  sec('Accounts: switched on per campus, staff and what each may do');
  const aid = (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id;
  const mk = async (name, email, pw) => {
    const r = await ok(`add provider ${name}`, '/users', { token: T.asha, method: 'POST', body: { name, email, role: 'provider' } });
    const t0 = await login(email, r.temp_password);
    await api('/me/password', { token: t0, method: 'POST', body: { current: r.temp_password, password: pw } });
    return { id: r.id, tok: await login(email, pw) };
  };
  const clerk = await mk('Kavya Clerk', 'acc.kavya@example.com', 'Kavya2026ok'),
    other = await mk('Mohan Other', 'acc.mohan@example.com', 'Mohan2026ok');

  check('Accounts is off for every campus at first', (await api('/accounts/access', { token: T.asha })).data.on === false);
  await fails('…so nobody can use it', '/accounts/vouchers', { token: T.asha }, 403, 'switched off');
  const before = (await api('/me', { token: T.sa })).data.tenants.find(t => t.slug === 'alpha');
  const keepOn = JSON.parse(before.features_on || '[]');
  await ok('super admin turns Accounts on for Alpha', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_on: [...keepOn, 'accounts'] } });
  const adm = (await api('/accounts/access', { token: T.asha })).data;
  check('the campus admin can do everything', adm.on && adm.admin && adm.use && Object.values(adm.can).every(Boolean));
  check('a provider not on the staff list cannot use it', (await api('/accounts/access', { token: clerk.tok })).data.use === false);
  await fails('…and is refused', '/accounts/vouchers', { token: clerk.tok }, 403, 'not on the Accounts staff');
  await fails('a provider cannot open the staff list', '/accounts/staff', { token: clerk.tok }, 403);
  await fails('the voucher number start is checked', '/accounts/code', { token: T.asha, method: 'PUT', body: { code: 'a b' } }, 400);
  await ok('the campus admin sets the voucher number start', '/accounts/code', { token: T.asha, method: 'PUT', body: { code: 'smgg' } });
  await ok('Kavya joins the staff with the plain-user defaults', `/accounts/staff/${clerk.id}`, { token: T.asha, method: 'PUT', body: {} });
  await ok('Mohan joins too, with everything but seeing every voucher', `/accounts/staff/${other.id}`, {
    token: T.asha,
    method: 'PUT',
    body: { perms: ['create_voucher', 'edit_voucher', 'delete_voucher', 'cash_book', 'account_heads', 'export_excel', 'view_dashboard'] },
  });
  const st = await ok('the staff list', '/accounts/staff', { token: T.asha });
  check(
    '…shows both with what each may do',
    st.people.find(p => p.id === clerk.id).perms.join() === 'create_voucher,print_voucher,view_vendor_ledger' && st.people.find(p => p.id === other.id).on,
  );

  sec('Accounts: heads, vouchers and their numbers');
  await fails('Kavya cannot add heads without that access', '/accounts/heads', { token: clerk.tok, method: 'POST', body: { name: 'Salaries' } }, 403);
  await ok('Mohan adds a head', '/accounts/heads', { token: other.tok, method: 'POST', body: { name: 'Salaries', type: 'debit' } });
  await fails('…the same head twice is refused', '/accounts/heads', { token: other.tok, method: 'POST', body: { name: ' salaries ' } }, 400, 'already');
  await ok('…and a block', '/accounts/blocks', { token: other.tok, method: 'POST', body: { name: 'A Block' } });
  const base = { date: '2026-12-01', head: 'Salaries', towards: 'December advance', amount: 2500, mode: 'Cash' };
  await fails('a voucher needs a type', '/accounts/vouchers', { token: clerk.tok, method: 'POST', body: base }, 400, 'type');
  await fails('…an amount above zero', '/accounts/vouchers', { token: clerk.tok, method: 'POST', body: { ...base, type: 'debit', amount: 0 } }, 400, 'amount');
  await fails('…a real date', '/accounts/vouchers', { token: clerk.tok, method: 'POST', body: { ...base, type: 'debit', date: '01/12/2026' } }, 400, 'date');
  await fails(
    'an on-account voucher needs the receiver’s phone',
    '/accounts/vouchers',
    { token: clerk.tok, method: 'POST', body: { ...base, type: 'onaccount' } },
    400,
    'phone',
  );
  const d1 = await ok('Kavya makes a debit voucher', '/accounts/vouchers', {
    token: clerk.tok,
    method: 'POST',
    body: { ...base, type: 'debit', paid_to: 'Ramu', block: 'A Block' },
  });
  check(
    '…numbered SMGG-DV-2026-00001, with the amount in words',
    d1.voucher_no === 'SMGG-DV-2026-00001' && d1.amt_words === 'Two Thousand Five Hundred Rupees Only',
    d1.voucher_no,
  );
  const d2 = await ok('a second debit voucher', '/accounts/vouchers', {
    token: other.tok,
    method: 'POST',
    body: { ...base, type: 'debit', paid_to: 'Sita', amount: 1000, mode: 'Cheque', cheque: '000123' },
  });
  const c1 = await ok('a credit voucher', '/accounts/vouchers', {
    token: other.tok,
    method: 'POST',
    body: { ...base, type: 'credit', received_from: 'Student fees', amount: 50000 },
  });
  const o1 = await ok('an on-account voucher', '/accounts/vouchers', {
    token: other.tok,
    method: 'POST',
    body: { ...base, type: 'onaccount', paid_to: 'Raju', recipient_phone: '9876543210', amount: 700 },
  });
  check(
    'each type counts on its own',
    d2.voucher_no === 'SMGG-DV-2026-00002' && c1.voucher_no === 'SMGG-CV-2026-00001' && o1.voucher_no === 'SMGG-OA-2026-00001',
  );
  {
    const made = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        api('/accounts/vouchers', { token: other.tok, method: 'POST', body: { ...base, type: 'credit', received_from: 'R' + i, amount: 10 + i } }),
      ),
    );
    const nos = made.map(r => r.data?.voucher_no);
    check('vouchers made at the same moment never share a number', new Set(nos).size === 6 && nos.every(Boolean), nos.join());
  }

  sec('Accounts: who sees and changes which voucher');
  const kList = await ok('Kavya’s list', '/accounts/vouchers', { token: clerk.tok });
  check(
    'without "See every voucher" she sees her own and the on-account ones only',
    kList.rows.some(v => v.id === d1.id) && kList.rows.some(v => v.id === o1.id) && !kList.rows.some(v => v.id === d2.id || v.id === c1.id),
  );
  await fails('…and cannot open another person’s voucher', `/accounts/vouchers/${d2.id}`, { token: clerk.tok }, 404);
  const aList = await ok('the admin’s list', '/accounts/vouchers?size=100', { token: T.asha });
  check('the admin sees every voucher, with the totals', aList.total === 10 && aList.sums.debit === 3500 && aList.sums.pending === 1);
  await fails(
    'Kavya cannot edit her debit voucher without "Edit vouchers"',
    `/accounts/vouchers/${d1.id}`,
    { token: clerk.tok, method: 'PUT', body: { ...base, type: 'debit', amount: 9999 } },
    403,
  );
  await ok('…but may mark the on-account voucher cleared', `/accounts/vouchers/${o1.id}`, {
    token: clerk.tok,
    method: 'PUT',
    body: { ...base, type: 'onaccount', paid_to: 'Raju', recipient_phone: '9876543210', amount: 700, reversal_date: '2026-12-03' },
  });
  await fails(
    'a cleared date before the voucher date is refused',
    `/accounts/vouchers/${o1.id}`,
    { token: other.tok, method: 'PUT', body: { ...base, type: 'onaccount', recipient_phone: '9876543210', reversal_date: '2026-11-01' } },
    400,
    'before',
  );
  await fails(
    'Mohan cannot change Kavya’s voucher: without "See every voucher" it is not his to find',
    `/accounts/vouchers/${d1.id}`,
    { token: other.tok, method: 'PUT', body: { ...base, type: 'debit' } },
    404,
  );
  await fails('a voucher keeps its type', `/accounts/vouchers/${d2.id}`, { token: other.tok, method: 'PUT', body: { ...base, type: 'credit' } }, 400, 'type');
  await ok('Mohan edits his own', `/accounts/vouchers/${d2.id}`, {
    token: other.tok,
    method: 'PUT',
    body: { ...base, type: 'debit', paid_to: 'Sita', amount: 1200, mode: 'Cheque' },
  });
  await fails('Kavya cannot delete', `/accounts/vouchers/${d1.id}`, { token: clerk.tok, method: 'DELETE' }, 403);
  await ok('the admin deletes a voucher', `/accounts/vouchers/${d1.id}`, { token: T.asha, method: 'DELETE' });
  const kept = (await q('SELECT deleted_at FROM acc_vouchers WHERE id=?', d1.id))[0];
  check(
    '…it is kept, marked deleted, and in the audit log',
    !!kept.deleted_at && (await q("SELECT 1 FROM audit_logs WHERE action='accounts.voucher.delete' AND entity_id=?", d1.id)).length === 1,
  );

  sec('Accounts: cash book, dashboard, export, vendors');
  await fails('Kavya has no cash book', '/accounts/cashbook', { token: clerk.tok }, 403);
  const cb = await ok('the cash book', '/accounts/cashbook?from=2026-12-01&to=2026-12-31', { token: T.asha });
  check(
    'receipts are the credit vouchers; payments debit and on-account; cash and cheque apart',
    cb.receipts.length === 7 &&
      cb.payments.length === 2 &&
      cb.totals.payments_cheque === 1200 &&
      cb.totals.payments_cash === 700 &&
      cb.receipts[0].particulars.includes(' t/w '),
  );
  const dash = await ok('the dashboard', '/accounts/dashboard', { token: T.asha });
  check('…totals by type', dash.byType.find(t => t.type === 'debit').total === 1200);
  const csv = await api('/accounts/export.csv', { token: T.asha, raw: true });
  const text = await csv.text();
  check(
    'the export is a spreadsheet of the vouchers',
    csv.status === 200 && text.includes('Voucher No') && text.includes('SMGG-CV-2026-00001') && !text.includes('SMGG-DV-2026-00001'),
  );
  await fails('a vendor needs an ID', '/accounts/vendors', { token: T.asha, method: 'POST', body: { company_name: 'ABC' } }, 400, 'ID');
  const ven = await ok('the admin adds a vendor', '/accounts/vendors', {
    token: T.asha,
    method: 'POST',
    body: { vendor_id: 'V001', company_name: 'ABC Traders', aadhaar: '1234 5678 9012', agreed_amount: 120000 },
  });
  await fails(
    '…the same ID twice is refused',
    '/accounts/vendors',
    { token: T.asha, method: 'POST', body: { vendor_id: 'v001', company_name: 'X' } },
    400,
    'already',
  );
  await ok('a voucher paid to the vendor', '/accounts/vouchers', {
    token: T.asha,
    method: 'POST',
    body: { ...base, type: 'debit', vendor_id: 'V001', paid_to: 'ABC Traders', amount: 40000 },
  });
  const kv = await ok('Kavya sees the vendor ledger', '/accounts/vendors', { token: clerk.tok });
  check('…with what was paid, and the Aadhaar masked', kv[0].paid === 40000 && kv[0].aadhaar === 'XXXX XXXX 9012', JSON.stringify(kv[0]));
  const one = await ok('one vendor with every payment', `/accounts/vendors/${ven.id}`, { token: T.asha });
  check('…the admin sees the full Aadhaar and the payments', one.aadhaar === '1234 5678 9012' && one.vouchers.length === 1);
  await fails('Kavya cannot change vendors', `/accounts/vendors/${ven.id}`, { token: clerk.tok, method: 'DELETE' }, 403);

  sec('Accounts: taken off the staff, and other campuses');
  await ok('the admin takes Kavya off the staff', `/accounts/staff/${clerk.id}`, { token: T.asha, method: 'PUT', body: { perms: null } });
  await fails('…she can no longer use Accounts', '/accounts/vouchers', { token: clerk.tok }, 403);
  check('another campus has no Accounts (still off there)', (await api('/accounts/access', { token: T.bina })).data.on === false);
  check('…and none of Alpha’s vouchers', (await q('SELECT count(*)::int n FROM acc_vouchers WHERE tenant_id<>?', aid))[0].n === 0);
}
