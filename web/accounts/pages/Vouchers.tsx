// Vouchers: the list, with search and filters (kept in the address, so a filtered list can be bookmarked or shared),
// the totals, and per voucher: print, edit, mark an on-account advance cleared, delete (with the reason).
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useBoot, useChange, useVouchers, type Filters } from '../api.ts';
import { useHost } from '../host.tsx';
import { downloadLedger, downloadVouchers } from '../lib/excel.ts';
import { dmy, inr, plural, todayIso } from '../lib/format.ts';
import { MODES, TYPES, type Voucher } from '../lib/types.ts';
import { usePrint } from '../print.ts';
import { useCan } from '../App.tsx';
import { Button, Dialog, Empty, ErrorLine, Field, IconButton, Icon, Kpi, Kpis, Loading, Select } from '../ui/index.tsx';

export const TypePill = ({ type }: { type: Voucher['type'] }) => <span className={`acx-tp acx-tp-${type}`}>{TYPES[type]}</span>;
const KEYS: (keyof Filters)[] = ['q', 'from', 'to', 'type', 'oa', 'head', 'mode', 'by'];

export default function Vouchers() {
  const can = useCan(),
    { api, toast } = useHost(),
    nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const f = Object.fromEntries(KEYS.map(k => [k, sp.get(k) || ''])) as Filters;
  const [q, setQ] = useState(f.q);
  const [limit, setLimit] = useState(100);
  const boot = useBoot(),
    list = useVouchers(f, limit);
  const print = usePrint();
  const [clearing, setClearing] = useState<Voucher | null>(null),
    [deleting, setDeleting] = useState<Voucher | null>(null),
    [err, setErr] = useState('');
  const clear = useChange((api, a: { id: string; date: string }) => api(`/accounts/vouchers/${a.id}/clear`, { method: 'POST', body: { date: a.date } }));
  const del = useChange((api, a: { id: string; reason: string }) => api(`/accounts/vouchers/${a.id}`, { method: 'DELETE', body: { reason: a.reason } }));
  const set = (k: keyof Filters, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    setSp(n, { replace: true });
    setLimit(100);
  };
  // the search waits for a pause in typing before it asks the server
  useEffect(() => {
    const t = setTimeout(() => q.trim() !== f.q && set('q', q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const any = KEYS.some(k => f[k]);
  const b = boot.data;
  const t = list.data?.totals;
  return (
    <>
      <div className="acx-filters">
        <label className="search grow basis-64">
          <Icon name="search" />
          <input value={q} placeholder="Number, party, purpose, phone, cheque…" aria-label="Search vouchers" onChange={e => setQ(e.target.value)} />
        </label>
        <Field label="From" className="acx-d">
          <input type="date" value={f.from} onChange={e => set('from', e.target.value)} />
        </Field>
        <Field label="To" className="acx-d">
          <input type="date" value={f.to} onChange={e => set('to', e.target.value)} />
        </Field>
        <Select
          aria-label="Type"
          value={f.type}
          onChange={e => set('type', e.target.value)}
          options={[['', 'All types'], ...(Object.entries(TYPES) as [string, string][])]}
        />
        <Select
          aria-label="On-account status"
          value={f.oa}
          onChange={e => set('oa', e.target.value)}
          options={[
            ['', 'Any status'],
            ['pending', 'On account: pending'],
            ['cleared', 'On account: cleared'],
          ]}
        />
        <Select
          aria-label="Account head"
          value={f.head}
          onChange={e => set('head', e.target.value)}
          options={[['', 'All heads'], ...(b?.heads || []).map(h => [h.name, h.name] as [string, string])]}
        />
        <Select
          aria-label="Mode"
          value={f.mode}
          onChange={e => set('mode', e.target.value)}
          options={[['', 'All modes'], ...MODES.map(m => [m, m] as [string, string])]}
        />
        {can.view_all && !!b?.people.length && (
          <Select
            aria-label="Entered by"
            value={f.by}
            onChange={e => set('by', e.target.value)}
            options={[['', 'Everyone'], ...b.people.map(p => [p.id || p.name, p.name] as [string, string])]}
          />
        )}
        <span className="acx-fx">
          {any && (
            <Button
              variant="ghost"
              onClick={() => {
                setQ('');
                setSp(new URLSearchParams(), { replace: true });
              }}
            >
              Clear filters
            </Button>
          )}
          {can.export && (
            <>
              {(['vouchers', 'ledger'] as const).map(kind => (
                <Button
                  key={kind}
                  icon="download"
                  data-testid={`excel-${kind}`}
                  title={
                    kind === 'ledger'
                      ? 'Head-wise ledger: a sheet per account head with cash and cheque totals'
                      : 'Every voucher in the list, with all its details'
                  }
                  onClick={async () => {
                    try {
                      const d = await api<{ vouchers: Voucher[]; campus: string }>(
                        `/accounts/export?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`,
                      );
                      if (!d.vouchers.length) return toast('No vouchers match the filters');
                      if (kind === 'ledger') downloadLedger(d.vouchers, d.campus, `Ledger-${d.campus}-${todayIso()}.xlsx`);
                      else downloadVouchers(d.vouchers, `Vouchers-${d.campus}-${todayIso()}.xlsx`);
                      toast(`${plural(d.vouchers.length, 'voucher')} downloaded`);
                    } catch (e) {
                      toast((e as Error).message);
                    }
                  }}
                >
                  {kind === 'ledger' ? 'Ledger' : 'Excel'}
                </Button>
              ))}
            </>
          )}
          {can.create && (
            <Button variant="primary" icon="plus" onClick={() => nav('/new')}>
              New voucher
            </Button>
          )}
        </span>
      </div>
      {t && (
        <Kpis>
          <Kpi label="Vouchers" value={t.n} />
          <Kpi label="Debit" value={inr(t.debit)} tone="out" />
          <Kpi label="Credit" value={inr(t.credit)} tone="in" />
          <Kpi label="On account" value={inr(t.onaccount)} tone="oa" />
          <Kpi label="On account pending" value={t.oa_pending} tone={t.oa_pending ? 'hot' : undefined} />
        </Kpis>
      )}
      {list.isLoading ? (
        <Loading what="vouchers" />
      ) : list.error ? (
        <ErrorLine error={list.error} />
      ) : !list.data?.vouchers.length ? (
        <Empty title={`No vouchers${any ? ' match these filters' : ' yet'}`} line={can.create ? 'Tap New voucher to write the first one.' : undefined} />
      ) : (
        <div className="acx-rows" data-testid="voucher-rows">
          <div className="acx-row acx-rh" aria-hidden="true">
            <span>Date</span>
            <span>Voucher</span>
            <span>Party / towards</span>
            <span>Head</span>
            <span>Mode</span>
            <span className="acx-amt">Amount</span>
            <span>By</span>
            <span />
          </div>
          {list.data.vouchers.map(v => (
            <div key={v.id} className={`acx-row acx-${v.type}`} data-id={v.id}>
              <span className="acx-c-date">{dmy(v.date)}</span>
              <span className="acx-c-no">
                <b>{v.voucher_no}</b>
                <TypePill type={v.type} />
                {v.type === 'onaccount' && (
                  <span className={`acx-oa acx-oa-${v.oa_status}`}>{v.oa_status === 'cleared' ? 'Cleared ' + dmy(v.cleared_on) : 'Pending'}</span>
                )}
              </span>
              <span className="acx-c-party">
                <b>{v.party}</b>
                <small>{v.towards}</small>
              </span>
              <span className="acx-c-head">
                {v.head}
                {v.block && <small>{v.block}</small>}
                {v.vendor_code && <small className="acx-vtag">{v.vendor_code}</small>}
              </span>
              <span className="acx-c-mode">
                {v.mode}
                {v.cheque && <small>{v.cheque}</small>}
              </span>
              <span className={`acx-amt ${v.type === 'credit' ? 'in' : 'out'}`}>{inr(v.amount)}</span>
              <span className="acx-c-by">
                <small>{v.created_by_name}</small>
              </span>
              <span className="acx-c-act">
                {can.print && <IconButton icon="printer" label={`Print ${v.voucher_no}`} onClick={() => print([v])} />}
                {v.can_edit && <IconButton icon="pencil" label={`Edit ${v.voucher_no}`} onClick={() => nav(`/edit/${v.id}`)} />}
                {v.can_edit && v.oa_status === 'pending' && <IconButton icon="check" label={`Mark ${v.voucher_no} cleared`} onClick={() => setClearing(v)} />}
                {v.can_delete && <IconButton icon="xmark" danger label={`Delete ${v.voucher_no}`} onClick={() => setDeleting(v)} />}
              </span>
            </div>
          ))}
        </div>
      )}
      {list.data?.more && (
        <p>
          <Button onClick={() => setLimit(l => l + 100)}>Show more</Button>
        </p>
      )}
      {clearing && (
        <Dialog
          title={`Mark ${clearing.voucher_no} cleared`}
          ok="Mark cleared"
          error={err}
          onClose={() => (setClearing(null), setErr(''))}
          onSubmit={async fm => {
            try {
              await clear.mutateAsync({ id: clearing.id, date: (fm.elements.namedItem('d') as HTMLInputElement).value });
              toast('Marked cleared');
              setClearing(null);
            } catch (e) {
              setErr((e as Error).message);
            }
          }}
        >
          <p className="muted">
            {clearing.paid_to} · {inr(clearing.amount)} · given {dmy(clearing.date)}
          </p>
          <Field label="Cleared on">
            <input type="date" name="d" defaultValue={todayIso()} min={clearing.date} required />
          </Field>
        </Dialog>
      )}
      {deleting && (
        <Dialog
          title={`Delete ${deleting.voucher_no}?`}
          ok="Delete"
          error={err}
          onClose={() => (setDeleting(null), setErr(''))}
          onSubmit={async fm => {
            try {
              await del.mutateAsync({ id: deleting.id, reason: (fm.elements.namedItem('r') as HTMLInputElement).value });
              toast('Voucher deleted');
              setDeleting(null);
            } catch (e) {
              setErr((e as Error).message);
            }
          }}
        >
          <p>
            {deleting.party} · {inr(deleting.amount)} · {dmy(deleting.date)}
          </p>
          <p className="muted small">It is kept in the history; its number is not used again.</p>
          <Field label="Why">
            <input name="r" maxLength={300} placeholder="e.g. Entered twice" required />
          </Field>
        </Dialog>
      )}
    </>
  );
}
