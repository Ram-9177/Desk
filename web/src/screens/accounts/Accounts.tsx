import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api';
import { Button, Card, Dialog, Empty, Field, Loading, Said, Tabs, day, input, rupees } from '../../ui/kit';
import { printVoucher } from './print';
import type { Lists, Page, Perm, VType, Voucher } from './types';

/**
 * Accounts: the St. Mary's voucher system inside ONE Desk. Each tab shows only when the person may use it; the server
 * decides, the screen only hides what it would refuse.
 */
type Tab = 'vouchers' | 'cashbook' | 'dashboard' | 'vendors' | 'heads' | 'staff';
interface Access {
  on: boolean;
  admin: boolean;
  use: boolean;
  can: Record<Perm, boolean>;
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const monthStart = () => today().slice(0, 8) + '01';

export function Accounts() {
  const access = useQuery({ queryKey: ['acc-access'], queryFn: () => api<Access>('/accounts/access') });
  const [tab, setTab] = useState<Tab>('vouchers');
  if (access.isPending) return <Loading what="Accounts" />;
  if (access.isError) return <Said error={access.error} />;
  const a = access.data;
  if (!a.on) return <Empty title="Accounts is switched off for this campus" hint="The super admin turns it on in Tenants → Features → Accounts." />;
  if (!a.use) return <Empty title="You are not on the Accounts staff" hint="Ask the campus admin to add you in Accounts → Staff." />;
  const tabs = (
    [
      ['vouchers', 'Vouchers'],
      a.can.cash_book && ['cashbook', 'Cash book'],
      a.can.view_dashboard && ['dashboard', 'Dashboard'],
      (a.can.view_vendor_ledger || a.can.manage_vendors) && ['vendors', 'Vendors'],
      a.can.account_heads && ['heads', 'Heads & blocks'],
      a.admin && ['staff', 'Staff'],
    ] as ([Tab, string] | false)[]
  ).filter(Boolean) as [Tab, string][];
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold">Accounts</h1>
      <Tabs tabs={tabs} on={tab} pick={setTab} />
      {tab === 'vouchers' && <Vouchers />}
      {tab === 'cashbook' && <CashBook />}
      {tab === 'dashboard' && <Dashboard />}
      {tab === 'vendors' && <Vendors />}
      {tab === 'heads' && <Heads />}
      {tab === 'staff' && <Staff />}
    </div>
  );
}

const useLists = () => useQuery({ queryKey: ['acc-lists'], queryFn: () => api<Lists>('/accounts/lists') });
const qs = (o: Record<string, string | number>) =>
  Object.entries(o)
    .filter(([, v]) => v !== '' && v !== undefined)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');

// ---------------- vouchers ----------------
function Vouchers() {
  const lists = useLists();
  const [f, setF] = useState({ from: monthStart(), to: today(), type: '', q: '', page: 1 });
  const page = useQuery({ queryKey: ['acc-vouchers', f], queryFn: () => api<Page>('/accounts/vouchers?' + qs({ ...f, size: 50 })) });
  const [open, setOpen] = useState<Voucher | 'new' | null>(null);
  const [busy, setBusy] = useState('');
  if (lists.isPending) return <Loading what="the lists" />;
  if (lists.isError) return <Said error={lists.error} />;
  const L = lists.data,
    p = page.data;
  const download = async () => {
    setBusy('export');
    try {
      const r = await api<Response>('/accounts/export.csv?' + qs({ from: f.from, to: f.to, type: f.type, q: f.q }), { raw: true });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await r.blob());
      a.download = `vouchers-${L.campus.code || 'campus'}-${f.from}-to-${f.to}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      <Card
        actions={
          <div className="flex flex-wrap gap-2">
            {L.can.export_excel && (
              <Button onClick={() => void download()} disabled={busy === 'export'}>
                Export
              </Button>
            )}
            {L.can.create_voucher && (
              <Button kind="primary" onClick={() => setOpen('new')}>
                New voucher
              </Button>
            )}
          </div>
        }
        title="Vouchers"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <Field label="From">
            <input type="date" className={input} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, page: 1 })} />
          </Field>
          <Field label="To">
            <input type="date" className={input} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value, page: 1 })} />
          </Field>
          <Field label="Type">
            <select className={input} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value, page: 1 })}>
              <option value="">All types</option>
              {Object.entries(L.types).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Search">
            <input className={input} value={f.q} placeholder="Number, name, head, amount" onChange={(e) => setF({ ...f, q: e.target.value, page: 1 })} />
          </Field>
        </div>
        {p && (
          <div className="mt-3 flex flex-wrap gap-2 text-sm">
            <span className="rounded-full bg-success-soft px-3 py-1">Received {rupees(p.sums.credit)}</span>
            <span className="rounded-full bg-danger-soft px-3 py-1">Paid {rupees(p.sums.debit)}</span>
            <span className="rounded-full bg-accent-soft px-3 py-1">On account {rupees(p.sums.onaccount)}</span>
            {p.sums.pending > 0 && <span className="rounded-full bg-warning-soft px-3 py-1">{p.sums.pending} on account not cleared</span>}
          </div>
        )}
      </Card>
      {page.isPending && <Loading what="the vouchers" />}
      <Said error={page.error} />
      {p && p.rows.length === 0 && <Empty title="No vouchers in this period" hint={L.can.create_voucher ? 'Press New voucher to make one.' : undefined} />}
      {p && p.rows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full text-sm">
            <thead className="bg-hover text-left text-meta">
              <tr>
                <th className="px-3 py-2">Number</th>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Head</th>
                <th className="px-3 py-2">Party</th>
                <th className="px-3 py-2">Towards</th>
                <th className="px-3 py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {p.rows.map((v) => (
                <tr key={v.id} className="cursor-pointer border-t border-border hover:bg-hover" onClick={() => setOpen(v)}>
                  <td className="px-3 py-2 font-mono whitespace-nowrap">
                    <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => setOpen(v)}>
                      {v.voucher_no}
                    </button>
                    <span className="block text-xs text-meta">
                      {v.type_text}
                      {v.type === 'onaccount' && (v.reversal_date ? ' · cleared' : ' · not cleared')}
                    </span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{day(v.date)}</td>
                  <td className="px-3 py-2">{v.head}</td>
                  <td className="px-3 py-2">{v.party}</td>
                  <td className="px-3 py-2">{v.towards}</td>
                  <td className="px-3 py-2 text-right font-semibold whitespace-nowrap">{rupees(v.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center justify-between border-t border-border px-3 py-2 text-sm">
            <span className="text-meta">
              {p.total} vouchers · page {p.page} of {Math.max(1, Math.ceil(p.total / p.size))}
            </span>
            <span className="flex gap-2">
              <Button disabled={p.page <= 1} onClick={() => setF({ ...f, page: f.page - 1 })}>
                Previous
              </Button>
              <Button disabled={p.page * p.size >= p.total} onClick={() => setF({ ...f, page: f.page + 1 })}>
                Next
              </Button>
            </span>
          </div>
        </div>
      )}
      {open && <VoucherForm lists={L} voucher={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </>
  );
}

type Draft = Omit<Voucher, 'id' | 'voucher_no' | 'type_text' | 'party' | 'created_by' | 'created_by_name' | 'amount'> & { amount: string };
const blank = (type: VType): Draft => ({
  type,
  date: today(),
  head: '',
  ac_name: '',
  received_from: '',
  paid_to: '',
  vendor_id: '',
  recipient_phone: '',
  reversal_date: '',
  towards: '',
  block: '',
  amount: '',
  amt_words: '',
  mode: 'Cash',
  cheque: '',
  prep_by: '',
  checked_by: '',
  remarks: '',
});

function VoucherForm({ lists, voucher, onClose }: { lists: Lists; voucher: Voucher | null; onClose: () => void }) {
  const client = useQueryClient();
  const [d, setD] = useState<Draft>(voucher ? { ...voucher, amount: String(voucher.amount) } : blank('debit'));
  const can = lists.can;
  const editable = !voucher || can.edit_voucher || voucher.type === 'onaccount';
  const again = () => {
    void client.invalidateQueries({ queryKey: ['acc-vouchers'] });
    void client.invalidateQueries({ queryKey: ['acc-dash'] });
  };
  const save = useMutation({
    mutationFn: () => {
      const body = { ...d, amount: Number(d.amount) };
      return voucher ? api<Voucher>(`/accounts/vouchers/${voucher.id}`, { method: 'PUT', body }) : api<Voucher>('/accounts/vouchers', { method: 'POST', body });
    },
    onSuccess: (v) => {
      again();
      if (!voucher && can.print_voucher && confirmPrint()) printVoucher(v, lists.campus);
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/accounts/vouchers/${voucher!.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      again();
      onClose();
    },
  });
  const [sure, setSure] = useState(false);
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setD({ ...d, [k]: e.target.value });
  const heads = lists.heads.filter((h) => h.type === 'common' || h.type === d.type);
  const credit = d.type === 'credit',
    oa = d.type === 'onaccount';
  return (
    <Dialog title={voucher ? voucher.voucher_no : 'New voucher'} onClose={onClose} wide>
      <form
        className="grid grid-cols-1 gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <fieldset disabled={!editable} className="contents">
          <Field label="Type">
            <select className={input} value={d.type} disabled={!!voucher} onChange={(e) => setD({ ...d, type: e.target.value as VType })}>
              {Object.entries(lists.types).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Date">
            <input type="date" required className={input} value={d.date} onChange={set('date')} />
          </Field>
          <Field label="Account head">
            <select required className={input} value={d.head} onChange={set('head')}>
              <option value="">Pick the head</option>
              {heads.map((h) => (
                <option key={h.id}>{h.name}</option>
              ))}
              {d.head && !heads.some((h) => h.name === d.head) && <option>{d.head}</option>}
            </select>
          </Field>
          {credit ? (
            <>
              <Field label="Credit A/c name">
                <input className={input} value={d.ac_name} onChange={set('ac_name')} />
              </Field>
              <Field label="Received from">
                <input className={input} value={d.received_from} onChange={set('received_from')} />
              </Field>
            </>
          ) : (
            <>
              <Field label="Paid to">
                <input className={input} value={d.paid_to} onChange={set('paid_to')} />
              </Field>
              <Field label="Vendor (optional)">
                <select className={input} value={d.vendor_id} onChange={set('vendor_id')}>
                  <option value="">No vendor</option>
                  {lists.vendors.map((v) => (
                    <option key={v.vendor_id} value={v.vendor_id}>
                      {v.vendor_id} · {v.name}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          )}
          {oa && (
            <>
              <Field label="Receiver's phone">
                <input required inputMode="tel" className={input} value={d.recipient_phone} onChange={set('recipient_phone')} />
              </Field>
              <Field label="Cleared on" hint="Leave empty until the advance is settled">
                <input type="date" className={input} value={d.reversal_date} onChange={set('reversal_date')} />
              </Field>
            </>
          )}
          <Field label="Towards" wide>
            <textarea required rows={2} className={input + ' py-2'} value={d.towards} onChange={set('towards')} />
          </Field>
          <Field label="Block">
            <select className={input} value={d.block} onChange={set('block')}>
              <option value="">No block</option>
              {lists.blocks.map((b) => (
                <option key={b.id}>{b.name}</option>
              ))}
              {d.block && !lists.blocks.some((b) => b.name === d.block) && <option>{d.block}</option>}
            </select>
          </Field>
          <Field label="Amount (₹)">
            <input required inputMode="numeric" className={input} value={d.amount} onChange={(e) => setD({ ...d, amount: e.target.value.replace(/[^\d]/g, ''), amt_words: '' })} />
          </Field>
          <Field label="Mode">
            <select className={input} value={d.mode} onChange={set('mode')}>
              {lists.modes.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </Field>
          {d.mode !== 'Cash' && (
            <Field label="Cheque / reference no.">
              <input className={input} value={d.cheque} onChange={set('cheque')} />
            </Field>
          )}
          <Field label="Prepared by">
            <input className={input} value={d.prep_by} onChange={set('prep_by')} />
          </Field>
          <Field label="Checked by">
            <input className={input} value={d.checked_by} onChange={set('checked_by')} />
          </Field>
          <Field label="Remarks" wide>
            <input className={input} value={d.remarks} onChange={set('remarks')} />
          </Field>
        </fieldset>
        <div className="sm:col-span-2">
          <Said error={save.error ?? remove.error} />
        </div>
        <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
          {voucher && can.delete_voucher && (
            <>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> Yes, delete it
              </label>
              <Button kind="danger" disabled={!sure || remove.isPending} onClick={() => remove.mutate()}>
                Delete
              </Button>
            </>
          )}
          {voucher && can.print_voucher && <Button onClick={() => printVoucher(voucher, lists.campus)}>Print</Button>}
          <Button onClick={onClose}>Close</Button>
          {editable && (
            <Button kind="primary" type="submit" disabled={save.isPending}>
              {voucher ? 'Save changes' : 'Save voucher'}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
// the browser's own yes/no: a print right after saving, as the old app offered
const confirmPrint = () => window.confirm('Voucher saved. Print it now?');

// ---------------- cash book ----------------
interface Line {
  id: string;
  voucher_no: string;
  date: string;
  head: string;
  particulars: string;
  cash: number;
  cheque: number;
}
interface Book {
  campus: string;
  receipts: Line[];
  payments: Line[];
  totals: Record<'receipts_cash' | 'receipts_cheque' | 'payments_cash' | 'payments_cheque' | 'balance_cash' | 'balance_cheque', number>;
}
function CashBook() {
  const [r, setR] = useState({ from: monthStart(), to: today() });
  const b = useQuery({ queryKey: ['acc-cash', r], queryFn: () => api<Book>('/accounts/cashbook?' + qs(r)) });
  const side = (title: string, lines: Line[], cash: number, cheque: number) => (
    <Card title={title}>
      {lines.length === 0 ? (
        <p className="text-sm text-meta">None in this period.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-meta">
              <tr>
                <th className="py-1 pr-2">Date</th>
                <th className="py-1 pr-2">Particulars</th>
                <th className="py-1 pr-2 text-right">Cash</th>
                <th className="py-1 text-right">Cheque</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id} className="border-t border-border">
                  <td className="py-1 pr-2 whitespace-nowrap">{day(l.date)}</td>
                  <td className="py-1 pr-2">
                    {l.particulars}
                    <span className="block text-xs text-meta">
                      {l.head} · {l.voucher_no}
                    </span>
                  </td>
                  <td className="py-1 pr-2 text-right whitespace-nowrap">{l.cash ? rupees(l.cash) : ''}</td>
                  <td className="py-1 text-right whitespace-nowrap">{l.cheque ? rupees(l.cheque) : ''}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-border font-semibold">
                <td className="py-1" colSpan={2}>
                  Total
                </td>
                <td className="py-1 pr-2 text-right">{rupees(cash)}</td>
                <td className="py-1 text-right">{rupees(cheque)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
  return (
    <>
      <Card title="Cash book">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="From">
            <input type="date" className={input} value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} />
          </Field>
          <Field label="To">
            <input type="date" className={input} value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })} />
          </Field>
        </div>
        {b.data && (
          <p className="mt-3 text-sm">
            Balance: cash <b>{rupees(b.data.totals.balance_cash)}</b> · cheque <b>{rupees(b.data.totals.balance_cheque)}</b>
          </p>
        )}
      </Card>
      {b.isPending && <Loading what="the cash book" />}
      <Said error={b.error} />
      {b.data && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {side('Receipts (credit vouchers)', b.data.receipts, b.data.totals.receipts_cash, b.data.totals.receipts_cheque)}
          {side('Payments (debit and on account)', b.data.payments, b.data.totals.payments_cash, b.data.totals.payments_cheque)}
        </div>
      )}
    </>
  );
}

// ---------------- dashboard ----------------
interface Dash {
  byType: { type: VType; n: number; total: number; text: string }[];
  byMonth: { month: string; credit: number; paid: number }[];
  byHead: { head: string; type: VType; n: number; total: number }[];
  pending: Voucher[];
}
function Dashboard() {
  const d = useQuery({ queryKey: ['acc-dash'], queryFn: () => api<Dash>('/accounts/dashboard') });
  if (d.isPending) return <Loading what="the dashboard" />;
  if (d.isError) return <Said error={d.error} />;
  const x = d.data,
    top = Math.max(1, ...x.byMonth.flatMap((m) => [m.credit, m.paid])),
    headTop = Math.max(1, ...x.byHead.map((h) => h.total));
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:col-span-2">
        {(['credit', 'debit', 'onaccount'] as VType[]).map((t) => {
          const r = x.byType.find((y) => y.type === t);
          return (
            <Card key={t}>
              <p className="text-sm text-meta">{t === 'credit' ? 'Received' : t === 'debit' ? 'Paid' : 'On account'}</p>
              <p className="text-2xl font-bold">{rupees(r?.total ?? 0)}</p>
              <p className="text-xs text-meta">{r?.n ?? 0} vouchers</p>
            </Card>
          );
        })}
      </div>
      <Card title="By month: received and paid">
        {x.byMonth.length === 0 ? (
          <p className="text-sm text-meta">No vouchers yet.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {x.byMonth.map((m) => (
              <li key={m.month}>
                <span className="text-meta">{m.month}</span>
                <span className="mt-1 flex items-center gap-2">
                  <i className="block h-2 rounded bg-success" style={{ width: `${(m.credit / top) * 70}%` }} />
                  {rupees(m.credit)}
                </span>
                <span className="flex items-center gap-2">
                  <i className="block h-2 rounded bg-danger" style={{ width: `${(m.paid / top) * 70}%` }} />
                  {rupees(m.paid)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Top heads">
        <ul className="flex flex-col gap-2 text-sm">
          {x.byHead.map((h) => (
            <li key={h.head + h.type}>
              <span className="flex justify-between gap-2">
                <span>{h.head}</span>
                <b>{rupees(h.total)}</b>
              </span>
              <i className="mt-1 block h-2 rounded bg-accent" style={{ width: `${(h.total / headTop) * 100}%` }} />
            </li>
          ))}
        </ul>
      </Card>
      <Card title="On account, not cleared" className="lg:col-span-2">
        {x.pending.length === 0 ? (
          <p className="text-sm text-meta">Every on-account voucher is cleared.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {x.pending.map((v) => (
              <li key={v.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>
                  {v.voucher_no} · {v.paid_to} · {v.recipient_phone}
                </span>
                <span>
                  {day(v.date)} · <b>{rupees(v.amount)}</b>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ---------------- vendors ----------------
interface Vendor {
  id: string;
  vendor_id: string;
  company_name: string;
  vendor_name: string;
  phone: string;
  pan: string;
  aadhaar: string;
  email: string;
  gst_number: string;
  bank_account_details: string;
  work_description: string;
  agreed_amount: number;
  period_start: string;
  period_end: string;
  remarks: string;
  files: { name: string; type: string; data?: string }[];
  paid?: number;
  vouchers?: Voucher[];
}
const VFIELDS: [keyof Vendor, string][] = [
  ['vendor_id', 'Vendor ID'],
  ['company_name', 'Company'],
  ['vendor_name', 'Vendor name'],
  ['phone', 'Phone'],
  ['email', 'Email'],
  ['pan', 'PAN'],
  ['aadhaar', 'Aadhaar'],
  ['gst_number', 'GST number'],
  ['bank_account_details', 'Bank account details'],
  ['work_description', 'Work'],
  ['agreed_amount', 'Agreed amount (₹)'],
  ['period_start', 'Period from'],
  ['period_end', 'Period to'],
  ['remarks', 'Remarks'],
];
function Vendors() {
  const lists = useLists();
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: ['acc-vendors', q], queryFn: () => api<Vendor[]>('/accounts/vendors?' + qs({ q })) });
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const manage = !!lists.data?.can.manage_vendors;
  return (
    <>
      <Card
        title="Vendors"
        actions={
          manage && (
            <Button kind="primary" onClick={() => setOpen('new')}>
              Add vendor
            </Button>
          )
        }
      >
        <input className={input} placeholder="Find by ID, name or phone" value={q} onChange={(e) => setQ(e.target.value)} />
      </Card>
      {list.isPending && <Loading what="the vendors" />}
      <Said error={list.error} />
      {list.data?.length === 0 && <Empty title="No vendors yet" />}
      <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {list.data?.map((v) => (
          <li key={v.id}>
            <button type="button" className="w-full rounded-xl border border-border bg-surface p-4 text-left hover:bg-hover" onClick={() => setOpen(v.id)}>
              <b>{v.company_name || v.vendor_name}</b> <span className="font-mono text-xs text-meta">{v.vendor_id}</span>
              <span className="mt-1 block text-sm text-meta">
                Agreed {rupees(v.agreed_amount)} · paid {rupees(v.paid ?? 0)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {open && <VendorForm id={open === 'new' ? null : open} manage={manage} onClose={() => setOpen(null)} />}
    </>
  );
}
function VendorForm({ id, manage, onClose }: { id: string | null; manage: boolean; onClose: () => void }) {
  const client = useQueryClient();
  const one = useQuery({ queryKey: ['acc-vendor', id], queryFn: () => api<Vendor>(`/accounts/vendors/${id}`), enabled: !!id });
  const [d, setD] = useState<Partial<Vendor> | null>(id ? null : { files: [] });
  const v = d ?? one.data ?? null;
  const save = useMutation({
    mutationFn: () => (id ? api(`/accounts/vendors/${id}`, { method: 'PUT', body: v }) : api('/accounts/vendors', { method: 'POST', body: v })),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['acc-vendors'] });
      void client.invalidateQueries({ queryKey: ['acc-lists'] });
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/accounts/vendors/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['acc-vendors'] });
      onClose();
    },
  });
  const addFile = (files: FileList | null) => {
    if (!files || !v) return;
    for (const file of Array.from(files)) {
      const r = new FileReader();
      r.onload = () => setD((cur) => ({ ...(cur ?? v), files: [...((cur ?? v).files ?? []), { name: file.name, type: file.type, data: String(r.result) }] }));
      r.readAsDataURL(file);
    }
  };
  return (
    <Dialog title={id ? (v?.company_name || v?.vendor_name || 'Vendor') : 'Add vendor'} onClose={onClose} wide>
      {id && one.isPending && <Loading what="the vendor" />}
      {v && (
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <fieldset disabled={!manage} className="contents">
            {VFIELDS.map(([k, label]) => (
              <Field key={k} label={label}>
                <input
                  className={input}
                  type={k === 'period_start' || k === 'period_end' ? 'date' : 'text'}
                  value={String(v[k] ?? '')}
                  onChange={(e) => setD({ ...v, [k]: e.target.value })}
                />
              </Field>
            ))}
            <Field label="Files (PDF, Word, JPEG, PNG; up to 5)" wide>
              <ul className="text-sm">
                {(v.files ?? []).map((f, i) => (
                  <li key={i} className="flex items-center justify-between gap-2">
                    {f.data ? (
                      <a className="underline" href={f.data} download={f.name}>
                        {f.name}
                      </a>
                    ) : (
                      f.name
                    )}
                    {manage && (
                      <Button kind="soft" onClick={() => setD({ ...v, files: (v.files ?? []).filter((_, j) => j !== i) })}>
                        Remove
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              {manage && <input type="file" multiple accept=".pdf,.doc,.docx,image/png,image/jpeg" onChange={(e) => addFile(e.target.files)} />}
            </Field>
          </fieldset>
          {id && one.data?.vouchers && (
            <div className="sm:col-span-2">
              <h3 className="mb-1 font-semibold">Payments</h3>
              {one.data.vouchers.length === 0 ? (
                <p className="text-sm text-meta">Nothing paid yet.</p>
              ) : (
                <ul className="divide-y divide-border text-sm">
                  {one.data.vouchers.map((x) => (
                    <li key={x.id} className="flex justify-between gap-2 py-1">
                      <span>
                        {day(x.date)} · {x.voucher_no} · {x.towards}
                      </span>
                      <b>{rupees(x.amount)}</b>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="sm:col-span-2">
            <Said error={save.error ?? remove.error} />
          </div>
          <div className="flex justify-end gap-2 sm:col-span-2">
            {id && manage && (
              <Button kind="danger" onClick={() => remove.mutate()} disabled={remove.isPending}>
                Remove vendor
              </Button>
            )}
            <Button onClick={onClose}>Close</Button>
            {manage && (
              <Button kind="primary" type="submit" disabled={save.isPending}>
                Save
              </Button>
            )}
          </div>
        </form>
      )}
    </Dialog>
  );
}

// ---------------- heads & blocks ----------------
function Heads() {
  const client = useQueryClient();
  const lists = useLists();
  const [name, setName] = useState({ heads: '', blocks: '' });
  const [type, setType] = useState('common');
  const again = () => void client.invalidateQueries({ queryKey: ['acc-lists'] });
  const add = useMutation({
    mutationFn: (kind: 'heads' | 'blocks') => api(`/accounts/${kind}`, { method: 'POST', body: { name: name[kind], type } }),
    onSuccess: (_r, kind) => {
      setName({ ...name, [kind]: '' });
      again();
    },
  });
  const remove = useMutation({ mutationFn: (p: string) => api(p, { method: 'DELETE' }), onSuccess: again });
  if (!lists.data) return <Loading what="the lists" />;
  const L = lists.data;
  const part = (kind: 'heads' | 'blocks', title: string, rows: { id: string; name: string; type?: string }[]) => (
    <Card title={title}>
      <form
        className="mb-3 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate(kind);
        }}
      >
        <input className={input + ' flex-1'} placeholder="Name" value={name[kind]} onChange={(e) => setName({ ...name, [kind]: e.target.value })} aria-label={`New ${kind === 'heads' ? 'head' : 'block'}`} />
        {kind === 'heads' && (
          <select className={input + ' w-auto'} value={type} onChange={(e) => setType(e.target.value)} aria-label="Used on">
            <option value="common">Every type</option>
            <option value="debit">Debit</option>
            <option value="credit">Credit</option>
            <option value="onaccount">On account</option>
          </select>
        )}
        <Button kind="primary" type="submit" disabled={!name[kind].trim()}>
          Add
        </Button>
      </form>
      <ul className="divide-y divide-border text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2 py-1.5">
            <span>
              {r.name}
              {r.type && r.type !== 'common' && <span className="ml-2 text-xs text-meta">{L.types[r.type as VType]}</span>}
            </span>
            <Button kind="soft" onClick={() => remove.mutate(`/accounts/${kind}/${r.id}`)}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
  return (
    <>
      <Said error={add.error ?? remove.error} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {part('heads', 'Account heads', L.heads)}
        {part('blocks', 'Blocks', L.blocks)}
      </div>
    </>
  );
}

// ---------------- staff (campus admin) ----------------
interface StaffList {
  code: string;
  campus_code: string;
  defaults: Perm[];
  people: { id: string; name: string; email: string; on: boolean; perms: Perm[] }[];
}
function Staff() {
  const client = useQueryClient();
  const lists = useLists();
  const s = useQuery({ queryKey: ['acc-staff'], queryFn: () => api<StaffList>('/accounts/staff') });
  const [code, setCode] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const again = () => void client.invalidateQueries({ queryKey: ['acc-staff'] });
  const put = useMutation({ mutationFn: (x: { id: string; perms: Perm[] | null }) => api(`/accounts/staff/${x.id}`, { method: 'PUT', body: { perms: x.perms } }), onSuccess: again });
  const setNo = useMutation({ mutationFn: () => api('/accounts/code', { method: 'PUT', body: { code } }), onSuccess: () => {
    again();
    void client.invalidateQueries({ queryKey: ['acc-lists'] });
  } });
  if (s.isPending || !lists.data) return <Loading what="the staff" />;
  if (s.isError) return <Said error={s.error} />;
  const perms = lists.data.perms;
  const people = s.data.people.filter((p) => !q || (p.name + p.email).toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <Card title="Voucher numbers">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setNo.mutate();
          }}
        >
          <Field label="Numbers start with" hint={`Like SMGG-DV-2026-00001. Empty: the campus code (${s.data.campus_code}).`}>
            <input className={input} value={code ?? s.data.code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          </Field>
          <Button kind="primary" type="submit" disabled={code === null}>
            Save
          </Button>
        </form>
        <Said error={setNo.error} />
      </Card>
      <Card title="Who works in Accounts">
        <p className="mb-2 text-sm text-meta">Campus admins can do everything. Add service providers here and tick what each may do. New people are added in People.</p>
        <input className={input + ' mb-3'} placeholder="Find a person" value={q} onChange={(e) => setQ(e.target.value)} />
        <Said error={put.error} />
        <ul className="flex flex-col gap-3">
          {people.map((p) => (
            <li key={p.id} className="rounded-lg border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <b>{p.name}</b> <span className="text-sm text-meta">{p.email}</span>
                </span>
                {p.on ? (
                  <Button kind="soft" onClick={() => put.mutate({ id: p.id, perms: null })}>
                    Take off Accounts
                  </Button>
                ) : (
                  <Button kind="primary" onClick={() => put.mutate({ id: p.id, perms: s.data.defaults })}>
                    Add to Accounts
                  </Button>
                )}
              </div>
              {p.on && (
                <div className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
                  {perms.map(([k, label, hint]) => (
                    <label key={k} className="flex items-start gap-2 text-sm" title={hint}>
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={p.perms.includes(k)}
                        onChange={(e) => put.mutate({ id: p.id, perms: e.target.checked ? [...p.perms, k] : p.perms.filter((x) => x !== k) })}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
