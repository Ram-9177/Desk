import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { routes } from '../App.tsx';
import { HostContext, type Host } from '../../shared/host.tsx';
import type { Lead } from '../lib/types.ts';

beforeAll(() => {
  // jsdom has <dialog> but not its modal methods
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});
const lead = (p: Partial<Lead>): Lead => ({
  id: 'l1',
  no: 1,
  ref: 'L0001',
  name: 'Ravi Kumar',
  phone: '919876500001',
  phone_text: '+91 98765 00001',
  email: '',
  course: 'BPT',
  city: 'Guntur',
  message: 'Fees for BPT?',
  source: 'whatsapp',
  source_text: 'WhatsApp',
  extra: { Hostel: 'yes' },
  status: 'new',
  status_text: 'New',
  open: true,
  assigned_to: 'u-ravi',
  caller: 'Ravi',
  due_at: new Date(Date.now() + 36e5).toISOString(),
  next_call_at: null,
  attempts: 0,
  first_call_at: null,
  last_call_at: null,
  last_message_at: null,
  unread: true,
  created_at: new Date(Date.now() - 6e5).toISOString(),
  closed_at: null,
  close_reason: null,
  late: false,
  ...p,
});
const OUTCOMES = {
  no_answer: 'No answer / busy / switched off',
  callback: 'Asked to call back',
  interested: 'Interested',
  won: 'Converted (joined / paid)',
  lost: 'Not interested',
  invalid: 'Wrong number / not a lead',
};
function setup(
  path: string,
  access: Record<string, unknown> = { on: true, admin: false, caller: true, use: true, setup: false, desk: false, due: 2, unread: 1 },
) {
  const sent: { path: string; body?: any }[] = [];
  const api = vi.fn(async (p: string, o?: { method?: string; body?: any }) => {
    if (o?.method) {
      sent.push({ path: p, body: o.body });
      return { ...lead({}), status: o.body?.outcome || 'new' };
    }
    if (p === '/leads/access') return access;
    if (p.startsWith('/leads?view=tocall'))
      return {
        view: 'tocall',
        rows: [lead({}), lead({ id: 'l2', ref: 'L0002', name: '', late: true })],
        pool: [],
        later: 0,
        later_next: null,
        counts: { late: 1, new: 2, due: 0, today: 0, total: 2 },
      };
    if (p.startsWith('/leads?view=all')) return { view: 'all', total: 1, offset: 0, rows: [lead({})] };
    if (p === '/leads/l1')
      return {
        lead: lead({}),
        events: [{ kind: 'created', outcome: 'whatsapp', body: 'Fees for BPT?', actor_name: null, next_call_at: null, created_at: lead({}).created_at }],
        callers: [],
        outcomes: OUTCOMES,
        lost_reasons: ['Fees too high'],
        retry_min: 120,
        can: { assign: false, take: false, log: true },
      };
    throw new Error('unexpected ' + p);
  });
  const toast = vi.fn();
  const host: Host = { api: api as Host['api'], toast, icon: () => '', me: () => 'Ravi', tenant: () => 't' };
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <HostContext.Provider value={host}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </HostContext.Provider>,
  );
  return { sent, router, toast };
}

describe('the Leads screens', () => {
  it('opens a tele-caller on To call: the counts, late first, Call and WhatsApp on each card', async () => {
    const { router } = setup('/');
    await waitFor(() => expect(router.state.location.pathname).toBe('/tocall'));
    const cards = await screen.findAllByRole('article');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByRole('link', { name: /Call/ })).toHaveAttribute('href', 'tel:+919876500001');
    expect(within(cards[0]).getByRole('link', { name: /WhatsApp/ })).toHaveAttribute('href', 'https://wa.me/919876500001');
    expect(screen.getByText('No name yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /To call|All leads|My numbers|Set up/ }).map(b => b.textContent)).toEqual([
      'To call 2',
      'All leads',
      'My numbers',
    ]);
  });
  it('logs a call: a call back needs a time, then it is sent with the note', async () => {
    const u = userEvent.setup();
    const { sent, toast } = setup('/tocall');
    await u.click((await screen.findAllByRole('button', { name: /Log call/ }))[0]);
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getAllByRole('radio')).toHaveLength(6);
    expect(within(dlg).getByText('Hostel')).toBeInTheDocument(); // what they told the bot
    await u.click(within(dlg).getByRole('button', { name: 'Save call' }));
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Pick how the call went');
    await u.click(within(dlg).getByRole('radio', { name: 'Asked to call back' }));
    await u.click(within(dlg).getByRole('button', { name: 'Tomorrow 10 am' }));
    await u.type(within(dlg).getByLabelText('What they said'), 'Father decides');
    await u.click(within(dlg).getByRole('button', { name: 'Save call' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ path: '/leads/l1/call', body: { outcome: 'callback', note: 'Father decides', next_call_at: expect.any(String) } });
    expect(new Date(sent[0].body.next_call_at).getHours()).toBe(10);
    expect(toast).toHaveBeenCalledWith('Call saved');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('lists every lead and searches when the typing stops', async () => {
    const u = userEvent.setup();
    setup('/all');
    expect(await screen.findByText('1 lead')).toBeInTheDocument();
    await u.type(screen.getByLabelText('Search leads'), 'Rao');
    await new Promise(r => setTimeout(r, 400));
    expect(screen.getByRole('button', { name: /L0001/ })).toBeInTheDocument();
  });
  it('says when Leads are not set up for this person', async () => {
    setup('/', { on: false, admin: false, caller: false, use: false, setup: false, desk: true, due: 0, unread: 0 });
    expect(await screen.findByText('Leads are not set up for you')).toBeInTheDocument();
  });
});
