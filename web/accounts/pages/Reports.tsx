// Dashboard (totals, months, top heads, modes, advances still out) and Cash book (receipts and payments, cash and bank)
import { useState } from 'react';
import { useBoot, useReport } from '../api.ts';
import { dmy, fyStart, inr, monthStart, plural } from '../lib/format.ts';
import { cashBookPage, printPage, type CashBook as CB, type CashLine } from '../lib/print.ts';
import type { Voucher } from '../lib/types.ts';
import { Bar, Button, Card, ErrorLine, Field, Kpi, Kpis, Loading } from '../ui/index.tsx';

const usePeriod = (key: string) => {
  const read = () => {
    try {
      return JSON.parse(localStorage.getItem(key) || 'null') || { from: monthStart(), to: '' };
    } catch {
      return { from: monthStart(), to: '' };
    }
  };
  const [p, setP] = useState<{ from: string; to: string }>(read);
  const set = (n: { from: string; to: string }) => {
    setP(n);
    try {
      localStorage.setItem(key, JSON.stringify(n));
    } catch {
      /* private mode */
    }
  };
  return [p, set] as const;
};
function PeriodBar({ p, set, children }: { p: { from: string; to: string }; set: (n: { from: string; to: string }) => void; children?: React.ReactNode }) {
  return (
    <div className="acx-filters">
      <Field label="From" className="acx-d">
        <input type="date" value={p.from} onChange={e => set({ ...p, from: e.target.value })} />
      </Field>
      <Field label="To" className="acx-d">
        <input type="date" value={p.to} onChange={e => set({ ...p, to: e.target.value })} />
      </Field>
      <span className="flex flex-wrap gap-1">
        <Button variant="ghost" onClick={() => set({ from: monthStart(), to: '' })}>
          This month
        </Button>
        <Button variant="ghost" onClick={() => set({ from: fyStart(), to: '' })}>
          This year (from April)
        </Button>
        <Button variant="ghost" onClick={() => set({ from: '', to: '' })}>
          All
        </Button>
      </span>
      {children && <span className="acx-fx">{children}</span>}
    </div>
  );
}
interface Dash {
  today: string;
  totals: Record<string, number>;
  heads: { head: string; n: number; amount: number }[];
  months: { month: string; debit: number; credit: number; onaccount: number }[];
  modes: { mode: string; n: number; amount: number }[];
  oa_pending: Voucher[];
}
export function Dashboard() {
  const [p, set] = usePeriod('acc-dash');
  const d = useReport<Dash>('dashboard', p);
  if (d.isLoading) return <Loading />;
  if (!d.data) return <ErrorLine error={d.error} />;
  const { totals: t, months, heads, modes, oa_pending, today } = d.data;
  const mMax = Math.max(1, ...months.map(m => Math.max(m.debit + m.onaccount, m.credit))),
    hMax = Math.max(1, ...heads.map(x => x.amount)),
    modeMax = Math.max(1, ...modes.map(x => x.amount));
  const mon = (m: string) => new Date(m + '-01T00:00:00').toLocaleString('en-IN', { month: 'short', year: '2-digit' });
  return (
    <>
      <PeriodBar p={p} set={set} />
      <Kpis>
        <Kpi label="Debit (paid out)" value={inr(t.debit)} sub={plural(t.debit_n, 'voucher')} tone="out" />
        <Kpi label="Credit (received)" value={inr(t.credit)} sub={plural(t.credit_n, 'voucher')} tone="in" />
        <Kpi label="On account (advances)" value={inr(t.onaccount)} sub={plural(t.onaccount_n, 'voucher')} tone="oa" />
        <Kpi label="Advances not cleared" value={inr(t.oa_pending)} sub={`${t.oa_pending_n} pending`} tone={t.oa_pending_n ? 'hot' : undefined} />
        <Kpi label="Cash · Bank" value={inr(t.cash)} sub={`${inr(t.bank)} by bank / cheque / UPI`} />
      </Kpis>
      <div className="acx-grid">
        <Card title="Month by month" icon="chart">
          {months.length ? (
            <>
              <div className="acx-months" data-testid="months">
                {months.map(m => (
                  <div className="acx-mo" key={m.month}>
                    <div className="acx-mo-bars">
                      <i
                        className="out"
                        style={{ height: `${Math.round(((m.debit + m.onaccount) / mMax) * 100)}%` }}
                        title={`Paid ${inr(m.debit + m.onaccount)}`}
                      />
                      <i className="in" style={{ height: `${Math.round((m.credit / mMax) * 100)}%` }} title={`Received ${inr(m.credit)}`} />
                    </div>
                    <small>{mon(m.month)}</small>
                  </div>
                ))}
              </div>
              <p className="muted small">
                <span className="acx-dot out" /> paid out (debit + on account) <span className="acx-dot in" /> received (credit)
              </p>
            </>
          ) : (
            <p className="muted">No vouchers in this period</p>
          )}
        </Card>
        <Card title="Top heads (paid out)" icon="list">
          {heads.length ? (
            heads.map(x => (
              <div className="acx-hrow" key={x.head}>
                <span>
                  {x.head} <small className="muted">{x.n}</small>
                </span>
                <Bar value={x.amount} max={hMax} tone="out" />
                <b>{inr(x.amount)}</b>
              </div>
            ))
          ) : (
            <p className="muted">None</p>
          )}
        </Card>
        <Card title="By mode" icon="cash">
          {modes.length ? (
            modes.map(x => (
              <div className="acx-hrow" key={x.mode}>
                <span>
                  {x.mode} <small className="muted">{x.n}</small>
                </span>
                <Bar value={x.amount} max={modeMax} />
                <b>{inr(x.amount)}</b>
              </div>
            ))
          ) : (
            <p className="muted">None</p>
          )}
        </Card>
        <Card title="Advances still out" icon="clock">
          {oa_pending.length ? (
            oa_pending.map(v => {
              const days = Math.round((Date.parse(today) - Date.parse(v.date)) / 864e5);
              return (
                <div className="acx-hrow" key={v.id}>
                  <span>
                    <b>{v.paid_to}</b>{' '}
                    <small className="muted">
                      {v.recipient_phone} · {v.voucher_no}
                    </small>
                  </span>
                  <small className={days > 30 ? 'acx-late' : 'muted'}>{plural(days, 'day')}</small>
                  <b>{inr(v.amount)}</b>
                </div>
              );
            })
          ) : (
            <p className="muted">Every advance is cleared</p>
          )}
        </Card>
      </div>
    </>
  );
}

export function CashBook() {
  const [p, set] = usePeriod('acc-cb');
  const cb = useReport<CB>('cashbook', p),
    boot = useBoot();
  const side = (title: string, rows: CashLine[], cash: number, bank: number, tone: string) => (
    <Card title={title} className={`acx-cb ${tone}`}>
      <table className="rtable">
        <thead>
          <tr>
            <th>Date</th>
            <th>Particulars</th>
            <th className="num">Cash</th>
            <th className="num">Bank / cheque</th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map(r => (
              <tr key={r.id}>
                <td>{dmy(r.date)}</td>
                <td>
                  {r.head}
                  {r.particulars && ' — ' + r.particulars}
                  <br />
                  <small className="muted">{r.voucher_no}</small>
                </td>
                <td className="num">{r.cash ? inr(r.cash) : ''}</td>
                <td className="num">{r.bank ? inr(r.bank) : ''}</td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={4} className="muted">
                None in this period
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2}>Total</td>
            <td className="num">{inr(cash)}</td>
            <td className="num">{inr(bank)}</td>
          </tr>
        </tfoot>
      </table>
    </Card>
  );
  return (
    <>
      <PeriodBar p={p} set={set}>
        <Button icon="printer" disabled={!cb.data} onClick={() => cb.data && printPage(cashBookPage(cb.data, boot.data?.settings || {}))}>
          Print
        </Button>
      </PeriodBar>
      {cb.isLoading ? (
        <Loading />
      ) : !cb.data ? (
        <ErrorLine error={cb.error} />
      ) : (
        <>
          <Kpis>
            <Kpi label="Cash in hand (receipts − payments)" value={inr(cb.data.totals.receipts_cash - cb.data.totals.payments_cash)} />
            <Kpi label="Bank (receipts − payments)" value={inr(cb.data.totals.receipts_bank - cb.data.totals.payments_bank)} />
          </Kpis>
          <div className="acx-cbs">
            {side('Receipts (credit vouchers)', cb.data.receipts, cb.data.totals.receipts_cash, cb.data.totals.receipts_bank, 'in')}
            {side('Payments (debit and on-account)', cb.data.payments, cb.data.totals.payments_cash, cb.data.totals.payments_bank, 'out')}
          </div>
        </>
      )}
    </>
  );
}
