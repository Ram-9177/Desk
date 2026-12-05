// Vendors: the list with each vendor's ledger figures, one vendor (details, agreement files, ledger, print the statement),
// and the vendor form (with up to three agreement files)
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useBoot, useChange, useVendor, useVendors } from '../api.ts';
import { useHost } from '../host.tsx';
import { dmy, inr, plural } from '../lib/format.ts';
import { ledgerPage, printPage } from '../lib/print.ts';
import { AGREEMENT, PAY, type Vendor } from '../lib/types.ts';
import { inWords } from '../lib/words.ts';
import { Badge, Bar, Button, Dialog, Empty, ErrorLine, Icon, IconButton, Kpi, Kpis, Loading, Select } from '../ui/index.tsx';

const readFiles = (input: HTMLInputElement | null) =>
  Promise.all(
    [...(input?.files || [])].map(
      f =>
        new Promise<{ name: string; data: string }>((res, rej) => {
          if (f.size > 10 * 1024 * 1024) return rej(new Error(`${f.name} is over 10 MB`));
          const r = new FileReader();
          r.onload = () => res({ name: f.name, data: String(r.result) });
          r.onerror = () => rej(new Error(`${f.name} could not be read`));
          r.readAsDataURL(f);
        }),
    ),
  );
const agTone = (a: Vendor['agreement']) =>
  a === 'expiring' || a === 'not_started' ? 'warn' : a === 'expired' || a === 'terminated' ? 'bad' : a === 'completed' ? 'muted' : 'good';

export function Vendors() {
  const d = useVendors(),
    nav = useNavigate();
  const [q, setQ] = useState(''),
    [ag, setAg] = useState(''),
    [pay, setPay] = useState(''),
    [adding, setAdding] = useState(false);
  if (d.isLoading) return <Loading what="vendors" />;
  if (!d.data) return <ErrorLine error={d.error} />;
  const t = q.toLowerCase();
  const rows = d.data.vendors.filter(
    v =>
      (!t || [v.vendor_code, v.company_name, v.contact_name, v.phone, v.pan, v.gst_number].join(' ').toLowerCase().includes(t)) &&
      (!ag || v.agreement === ag) &&
      (!pay || v.pay_status === pay),
  );
  const sum = (k: 'agreed' | 'paid' | 'balance') => rows.reduce((s, v) => s + v[k], 0);
  return (
    <>
      <div className="acx-filters">
        <label className="search grow basis-64">
          <Icon name="search" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Vendor no., company, name, phone, PAN, GST" aria-label="Search vendors" />
        </label>
        <Select
          aria-label="Agreement"
          value={ag}
          onChange={e => setAg(e.target.value)}
          options={[['', 'Every agreement'], ...(Object.entries(AGREEMENT) as [string, string][])]}
        />
        <Select
          aria-label="Payment"
          value={pay}
          onChange={e => setPay(e.target.value)}
          options={[['', 'Any payment'], ...(Object.entries(PAY) as [string, string][])]}
        />
        <span className="acx-fx">
          {d.data.can_manage && (
            <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
              Add vendor
            </Button>
          )}
        </span>
      </div>
      {rows.length ? (
        <>
          <Kpis>
            <Kpi label="Vendors" value={rows.length} />
            <Kpi label="Agreed" value={inr(sum('agreed'))} />
            <Kpi label="Paid" value={inr(sum('paid'))} tone="out" />
            <Kpi label="Balance" value={inr(sum('balance'))} tone="oa" />
          </Kpis>
          <div className="acx-vgrid">
            {rows.map(v => (
              <button type="button" key={v.id} className="card acx-vcard" data-testid="vendor-card" onClick={() => nav(`/vendors/${v.id}`)}>
                <span className="flex items-start justify-between gap-2">
                  <b>{v.name}</b>
                  <span className="acx-vtag">{v.vendor_code}</span>
                </span>
                <small className="muted">
                  {v.contact_name}
                  {v.phone && ' · ' + v.phone}
                </small>
                <Badge tone={agTone(v.agreement)}>
                  {AGREEMENT[v.agreement]}
                  {v.period_end && ' · till ' + dmy(v.period_end)}
                </Badge>
                <span className="grid grid-cols-[1fr_auto] items-center gap-2">
                  <Bar value={v.paid} max={v.agreed || v.paid} tone={v.pay_status === 'paid' ? 'in' : 'out'} />
                  <small>{v.paid_pct}%</small>
                </span>
                <span className="acx-vnums">
                  <span>
                    Agreed <b>{inr(v.agreed)}</b>
                  </span>
                  <span>
                    Paid <b>{inr(v.paid)}</b>
                  </span>
                  <span>
                    Balance <b>{inr(v.balance)}</b>
                  </span>
                </span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <Empty
          title={`No vendors${d.data.vendors.length ? ' match' : ' yet'}`}
          line={
            d.data.can_manage && !d.data.vendors.length
              ? 'Add a vendor with their agreement; debit vouchers that name the vendor are counted against it.'
              : undefined
          }
        />
      )}
      {adding && <VendorForm onClose={() => setAdding(false)} />}
    </>
  );
}

function VendorForm({ vendor, onClose }: { vendor?: Vendor; onClose: () => void }) {
  const { toast } = useHost(),
    nav = useNavigate();
  const [err, setErr] = useState(''),
    [agreed, setAgreed] = useState<string>(vendor ? String(vendor.agreed) : '');
  const save = useChange((api, body: Record<string, unknown>) =>
    vendor ? api(`/accounts/vendors/${vendor.id}`, { method: 'PUT', body }) : api('/accounts/vendors', { method: 'POST', body }),
  );
  const x: Partial<Vendor> = vendor || {};
  const f = (n: keyof Vendor, l: string, p: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="!m-0 flex flex-col gap-1">
      <span>{l}</span>
      <input name={n} defaultValue={String(x[n] ?? '')} {...p} />
    </label>
  );
  return (
    <Dialog
      wide
      title={vendor ? `Edit ${vendor.vendor_code}` : 'Add a vendor'}
      ok={vendor ? 'Save' : 'Add vendor'}
      error={err}
      onClose={onClose}
      onSubmit={async fm => {
        try {
          const o: Record<string, unknown> = Object.fromEntries(new FormData(fm));
          delete o.files;
          const files = vendor ? [] : await readFiles(fm.elements.namedItem('files') as HTMLInputElement);
          if (files.length > 3) throw new Error('At most 3 agreement files');
          const r = await save.mutateAsync(vendor ? o : { ...o, files });
          toast(`${r.vendor_code} saved`);
          onClose();
          nav(`/vendors/${r.id}`);
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <div className="grid gap-x-3.5 gap-y-2 sm:grid-cols-2">
        {f('company_name', 'Company name', { maxLength: 250 })}
        {f('contact_name', 'Vendor’s name', { maxLength: 250 })}
        {f('phone', 'Phone', { inputMode: 'tel', required: true, type: 'tel' })}
        {f('email', 'Email', { type: 'email' })}
        {f('pan', 'PAN', { maxLength: 10, placeholder: 'ABCDE1234F' })}
        {f('aadhaar', 'Aadhaar', { inputMode: 'numeric', maxLength: 14 })}
        {f('gst_number', 'GST number', { maxLength: 15 })}
        {f('bank_details', 'Bank account details', { maxLength: 500 })}
        <label className="!m-0 flex flex-col gap-1 sm:col-span-2">
          <span>Address</span>
          <textarea name="address" rows={2} maxLength={500} defaultValue={x.address} />
        </label>
        <label className="!m-0 flex flex-col gap-1 sm:col-span-2">
          <span>Work (scope of the agreement)</span>
          <textarea name="work" rows={2} maxLength={1000} defaultValue={x.work} />
        </label>
        {f('period_start', 'Agreement starts', { type: 'date' })}
        {f('period_end', 'Agreement ends', { type: 'date' })}
        <label className="!m-0 flex flex-col gap-1">
          <span>Agreed amount (₹)</span>
          <input name="agreed" type="number" min="0" step="0.01" inputMode="decimal" value={agreed} onChange={e => setAgreed(e.target.value)} />
          <small className="muted">{inWords(agreed)}</small>
        </label>
        {f('auth_by', 'Signed for the college by', { placeholder: 'e.g. Principal' })}
        {f('auth_role', 'Their designation')}
        {f('auth_place', 'Place of agreement')}
        {vendor ? (
          <label className="!m-0 flex flex-col gap-1">
            <span>Agreement</span>
            <select name="closed" defaultValue={x.closed || ''}>
              <option value="">Running (status from its dates)</option>
              <option value="completed">Completed</option>
              <option value="terminated">Terminated</option>
            </select>
          </label>
        ) : (
          <label className="!m-0 flex flex-col gap-1 sm:col-span-2">
            <span>Agreement files (PDF, Word or photos; up to 3)</span>
            <input type="file" name="files" multiple accept=".pdf,.doc,.docx,image/jpeg,image/png" />
          </label>
        )}
        <label className="!m-0 flex flex-col gap-1 sm:col-span-2">
          <span>Remarks</span>
          <input name="remarks" defaultValue={x.remarks} maxLength={1000} />
        </label>
      </div>
    </Dialog>
  );
}

export function VendorPage() {
  const { id = '' } = useParams(),
    nav = useNavigate(),
    { api, toast } = useHost();
  const v = useVendor(id),
    boot = useBoot();
  const [editing, setEditing] = useState(false),
    [removing, setRemoving] = useState(false);
  const remove = useChange(api => api(`/accounts/vendors/${id}`, { method: 'DELETE' }));
  const dropFile = useChange((api, key: string) => api(`/accounts/vendors/${id}/files/${key}`, { method: 'DELETE' }));
  const addFile = useChange((api, f: { name: string; data: string }) => api(`/accounts/vendors/${id}/files`, { method: 'POST', body: f }));
  if (v.isLoading) return <Loading what="the vendor" />;
  if (!v.data) return <ErrorLine error={v.error} />;
  const d = v.data;
  const row = (l: string, val: string) =>
    val ? (
      <div key={l}>
        <dt>{l}</dt>
        <dd>{val}</dd>
      </div>
    ) : null;
  return (
    <>
      <p>
        <button type="button" className="linkbtn inline-flex items-center gap-1" onClick={() => nav('/vendors')}>
          <Icon name="back" size={15} /> All vendors
        </button>
      </p>
      <section className="card acx-vpage" data-testid="vendor-page">
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div>
            <h2 className="!mb-1">
              {d.name} <span className="acx-vtag">{d.vendor_code}</span>
            </h2>
            <Badge tone={agTone(d.agreement)}>{AGREEMENT[d.agreement]}</Badge>{' '}
            <span className="muted small">
              {dmy(d.period_start) || '—'} to {dmy(d.period_end) || '—'}
            </span>
          </div>
          <p className="row !flex-nowrap">
            <Button icon="printer" className="shrink-0 whitespace-nowrap" onClick={() => printPage(ledgerPage(d, boot.data?.settings || {}))}>
              Ledger statement
            </Button>
            {d.can_manage && (
              <>
                <Button icon="pencil" onClick={() => setEditing(true)}>
                  Edit
                </Button>
                <Button variant="ghost" className="text-[var(--danger)]" onClick={() => setRemoving(true)}>
                  Remove
                </Button>
              </>
            )}
          </p>
        </div>
        <Kpis>
          <Kpi label="Agreed" value={inr(d.agreed)} sub={d.amt_words} />
          <Kpi label="Paid" value={inr(d.paid)} sub={`${plural(d.payments, 'payment')} · ${d.paid_pct}%`} tone="out" />
          <Kpi label="Balance" value={inr(d.balance)} sub={PAY[d.pay_status]} tone="oa" />
        </Kpis>
        <dl className="acx-dl">
          {row('Contact', d.contact_name)}
          {row('Phone', d.phone)}
          {row('Email', d.email)}
          {row('PAN', d.pan)}
          {row('Aadhaar', d.aadhaar)}
          {row('GST', d.gst_number)}
          {row('Bank', d.bank_details)}
          {row('Address', d.address)}
          {row('Work', d.work)}
          {row('Signed by', [d.auth_by, d.auth_role, d.auth_place].filter(Boolean).join(', '))}
          {row('Remarks', d.remarks)}
        </dl>
        <h3>Agreement files</h3>
        <div className="flex flex-wrap items-center gap-2">
          {d.files.length ? (
            d.files.map(f => (
              <span className="acx-file" key={f.storage_key}>
                <button
                  type="button"
                  className="linkbtn inline-flex items-center gap-1"
                  onClick={async () => {
                    try {
                      const r = await api<Response>(`/accounts/vendors/${d.id}/files/${f.storage_key}`, { raw: true });
                      if (!r.ok) throw new Error('The file could not be opened');
                      window.open(URL.createObjectURL(await r.blob()), '_blank', 'noopener');
                    } catch (e) {
                      toast((e as Error).message);
                    }
                  }}
                >
                  <Icon name="file" size={15} /> {f.file_name}
                </button>
                {d.can_manage && (
                  <IconButton icon="xmark" label={`Remove ${f.file_name}`} onClick={() => dropFile.mutateAsync(f.storage_key).catch(e => toast(e.message))} />
                )}
              </span>
            ))
          ) : (
            <span className="muted">None</span>
          )}
          {d.can_manage && d.files.length < 3 && (
            <label className="btn ghost !m-0 inline-flex cursor-pointer items-center gap-1.5">
              <Icon name="plus" size={15} /> Add a file
              <input
                type="file"
                hidden
                accept=".pdf,.doc,.docx,image/jpeg,image/png"
                onChange={async e => {
                  try {
                    const [f] = await readFiles(e.target);
                    await addFile.mutateAsync(f);
                    toast('File added');
                  } catch (er) {
                    toast((er as Error).message);
                  }
                }}
              />
            </label>
          )}
        </div>
        <h3>Ledger</h3>
        {d.ledger.length ? (
          <table className="rtable">
            <thead>
              <tr>
                <th>Date</th>
                <th>Voucher</th>
                <th>Towards</th>
                <th>Mode</th>
                <th className="num">Paid</th>
                <th className="num">Balance</th>
              </tr>
            </thead>
            <tbody>
              {d.ledger.map(p => (
                <tr key={p.id} className={p.counted ? '' : 'muted'}>
                  <td>{dmy(p.date)}</td>
                  <td>{p.voucher_no}</td>
                  <td>
                    {p.towards}
                    {!p.counted && <small> (before the agreement: not counted)</small>}
                  </td>
                  <td>
                    {p.mode} {p.cheque}
                  </td>
                  <td className="num">{inr(p.amount)}</td>
                  <td className="num">{p.counted ? inr(p.balance) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No payments yet. A debit voucher that picks this vendor appears here.</p>
        )}
      </section>
      {editing && <VendorForm vendor={d} onClose={() => setEditing(false)} />}
      {removing && (
        <Dialog
          title={`Remove ${d.vendor_code}?`}
          ok="Remove"
          onClose={() => setRemoving(false)}
          onSubmit={async () => {
            await remove.mutateAsync(undefined);
            toast('Vendor removed');
            nav('/vendors');
          }}
        >
          <p>{d.name} leaves the vendor list. Vouchers already paid to it keep its number.</p>
        </Dialog>
      )}
    </>
  );
}
