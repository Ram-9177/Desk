import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { routes } from '../App.tsx';
import { HostContext, type Host } from '../host.tsx';

const can = Object.fromEntries(
  [
    'dashboard',
    'create',
    'view_all',
    'edit_own',
    'edit_all',
    'delete',
    'print',
    'export',
    'cash_book',
    'masters',
    'vendors_view',
    'vendors_manage',
    'audit',
    'people',
    'setup',
  ].map(k => [k, k === 'create' || k === 'edit_own' || k === 'print']),
);
const boot = {
  heads: [{ id: 'h1', name: 'Electrical', type: 'debit' }],
  blocks: [],
  vendors: [],
  settings: { voucher_code: 'SMGG', inst_name: 'St. Mary’s', inst_lines: '', logo: 'none', sign_place: '', last_no: 0 },
  campus: { id: 't', code: 'SMGG', name: 'x' },
  people: [],
};
function setup(path: string) {
  const sent: { path: string; body?: any }[] = [];
  const api = vi.fn(async (p: string, o?: { method?: string; body?: any }) => {
    if (o?.method) {
      sent.push({ path: p, body: o.body });
      return { ...o.body, id: 'v1', voucher_no: 'SMGG-DV-2026-00001', party: o.body.paid_to };
    }
    if (p === '/accounts/access') return { on: true, use: true, role: 'clerk', role_text: 'Clerk', can, desk: false };
    if (p === '/accounts/boot') return boot;
    if (p.startsWith('/accounts/vouchers')) return { vouchers: [], totals: { n: 0, debit: 0, credit: 0, onaccount: 0, oa_pending: 0 }, more: false };
    throw new Error('unexpected ' + p);
  });
  const host: Host = { api: api as Host['api'], toast: vi.fn(), icon: () => '', me: () => 'Chitra', tenant: () => 't' };
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <HostContext.Provider value={host}>
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </HostContext.Provider>,
  );
  return { sent, router };
}

describe('the paper voucher form', () => {
  it('writes the amount in words, asks for a phone on account, and saves', async () => {
    const u = userEvent.setup();
    const { sent } = setup('/new');
    const amount = await screen.findByLabelText('Amount in rupees');
    await u.click(screen.getByRole('radio', { name: 'Debit voucher' }));
    await u.type(amount, '5250');
    expect(screen.getByText('Five Thousand Two Hundred Fifty Rupees Only')).toBeInTheDocument();
    await u.click(screen.getByRole('radio', { name: 'On account voucher' }));
    expect(document.querySelector('[name=recipient_phone]')).toBeInTheDocument();
    await u.click(screen.getByRole('radio', { name: 'Debit voucher' }));
    await u.type(document.querySelector<HTMLInputElement>('[name=head]')!, 'Electrical');
    await u.type(document.querySelector<HTMLInputElement>('[name=paid_to]')!, 'Ramu');
    await u.type(document.querySelector<HTMLTextAreaElement>('[name=towards]')!, 'Fans');
    await u.click(screen.getByRole('button', { name: /^Save$/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      path: '/accounts/vouchers',
      body: { type: 'debit', head: 'Electrical', paid_to: 'Ramu', towards: 'Fans', amount: 5250, mode: 'Cash', prep_by: 'Chitra' },
    });
    expect(await screen.findByText('SMGG-DV-2026-00001 saved')).toBeInTheDocument();
  });
  it('says what is missing before sending', async () => {
    const u = userEvent.setup();
    const { sent } = setup('/new');
    await screen.findByLabelText('Amount in rupees');
    await u.click(screen.getByRole('radio', { name: 'Credit voucher' }));
    await u.click(screen.getByRole('button', { name: /^Save$/ }));
    expect(await screen.findByText('Fill in Received from')).toBeInTheDocument();
    expect(sent).toHaveLength(0);
  });
  it('shows a clerk only the tabs their role allows, and sends other addresses to the list', async () => {
    const { router } = setup('/people');
    await waitFor(() => expect(router.state.location.pathname).toBe('/vouchers'));
    const tabs = (await screen.findAllByRole('link')).map(a => a.textContent?.trim());
    expect(tabs).toEqual(['Vouchers', 'New voucher']);
  });
});
