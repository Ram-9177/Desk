import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Accounts } from '../src/screens/accounts/Accounts';

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];
const ALL = { view_dashboard: true, create_voucher: true, view_all_vouchers: true, edit_voucher: true, delete_voucher: true, print_voucher: true, export_excel: true, cash_book: true, account_heads: true, view_vendor_ledger: true, manage_vendors: true };
const CLERK = { ...Object.fromEntries(Object.keys(ALL).map((k) => [k, false])), create_voucher: true, print_voucher: true, view_vendor_ledger: true };
const V = {
  id: 'v1',
  voucher_no: 'SMGG-DV-2026-00001',
  type: 'debit',
  type_text: 'Debit voucher',
  date: '2026-12-01',
  head: 'Salaries',
  ac_name: '',
  received_from: '',
  paid_to: 'Ramu',
  party: 'Ramu',
  vendor_id: '',
  recipient_phone: '',
  reversal_date: '',
  towards: 'December advance',
  block: '',
  amount: 2500,
  amt_words: 'Two Thousand Five Hundred Rupees Only',
  mode: 'Cash',
  cheque: '',
  prep_by: '',
  checked_by: '',
  remarks: '',
  created_by: 'u1',
  created_by_name: 'Kavya',
};

function serve(can: Record<string, boolean>, access = { on: true, admin: can === ALL, use: true }) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const path = url.replace(/^\/api/, '').split('?')[0]!,
        method = init.method ?? 'GET';
      calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { 'content-type': 'application/json' } });
      if (path === '/accounts/access') return ok({ ...access, can });
      if (path === '/accounts/lists')
        return ok({
          can,
          admin: access.admin,
          types: { debit: 'Debit voucher', credit: 'Credit voucher', onaccount: 'On account' },
          modes: ['Cash', 'Cheque'],
          perms: [['create_voucher', 'Create vouchers', '']],
          heads: [{ id: 'h1', name: 'Salaries', type: 'common' }],
          blocks: [],
          vendors: [],
          campus: { name: 'Alpha', code: 'SMGG' },
        });
      if (path === '/accounts/vouchers' && method === 'GET') return ok({ page: 1, size: 50, total: 1, sums: { credit: 0, debit: 2500, onaccount: 0, pending: 0 }, rows: [V] });
      if (path === '/accounts/vouchers' && method === 'POST') return ok({ ...V, id: 'v2', voucher_no: 'SMGG-DV-2026-00002' });
      return ok({}, 404);
    }),
  );
}
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Accounts />
      </MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => vi.spyOn(window, 'confirm').mockReturnValue(false));
afterEach(() => vi.unstubAllGlobals());

describe('Accounts', () => {
  it('when the campus has it off, says so and shows nothing else', async () => {
    serve(ALL, { on: false, admin: true, use: false });
    show();
    expect(await screen.findByText('Accounts is switched off for this campus')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('the admin sees every tab, the vouchers with totals, and Export and New voucher', async () => {
    serve(ALL);
    show();
    expect(await screen.findByText('SMGG-DV-2026-00001')).toBeInTheDocument();
    for (const t of ['Vouchers', 'Cash book', 'Dashboard', 'Vendors', 'Heads & blocks', 'Staff']) expect(screen.getByRole('tab', { name: t })).toBeInTheDocument();
    expect(screen.getByText('Paid ₹2,500')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
  });

  it('a clerk sees only Vouchers and Vendors, and no Export', async () => {
    serve(CLERK);
    show();
    await screen.findByText('SMGG-DV-2026-00001');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Vouchers', 'Vendors']);
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  });

  it('makes a voucher: what is typed is what is sent', async () => {
    serve(CLERK);
    show();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'New voucher' }));
    const d = screen.getByRole('dialog');
    await u.selectOptions(within(d).getByLabelText('Account head'), 'Salaries');
    await u.type(within(d).getByLabelText('Paid to'), 'Sita');
    await u.type(within(d).getByLabelText('Towards'), 'Lab chairs');
    await u.type(within(d).getByLabelText('Amount (₹)'), '12a00');
    await u.click(within(d).getByRole('button', { name: 'Save voucher' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const body = calls.find((c) => c.method === 'POST')!.body as Record<string, unknown>;
    expect(body).toMatchObject({ type: 'debit', head: 'Salaries', paid_to: 'Sita', towards: 'Lab chairs', amount: 1200, mode: 'Cash' });
  });
});
