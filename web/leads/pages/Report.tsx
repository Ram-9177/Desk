// Reports (admins: the campus; tele-callers: their own numbers): the period, the numbers, small charts, a row per
// tele-caller, the courses asked about and why people said no. Every lead of the period downloads as a CSV.
import { useState } from 'react';
import { useHost } from '../../shared/host.tsx';
import { useReport } from '../api.ts';
import { dayKey, mins } from '../lib/time.ts';
import type { Access, Report as R } from '../lib/types.ts';
import { ErrorLine, Icon, Loading, cx } from '../ui.tsx';

const CH = ['#1D4ED8', '#16A34A', '#F59E0B', '#7C3AED', '#DC2626', '#0891B2', '#64748B'];
const OUT = { no_answer: 'No answer', callback: 'Call back', interested: 'Interested', won: 'Converted', lost: 'Not interested', invalid: 'Wrong number' };
const STN = {
  new: 'New',
  trying: 'Not reached yet',
  callback: 'Call back',
  interested: 'Interested',
  won: 'Converted',
  lost: 'Not interested',
  invalid: 'Wrong number',
};
type Period = number | { from: string; to: string };
const periodOf = (p: Period) => (typeof p === 'number' ? { from: dayKey(new Date(Date.now() - (p - 1) * 864e5)), to: dayKey(new Date()) } : p);

// horizontal bars: [label, value, shown text?]
export function HBars({ title, rows, empty }: { title: string; rows: [string, number, string?][]; empty: string }) {
  const m = Math.max(1, ...rows.map(r => r[1]));
  return (
    <div className="card ld-chart">
      <b>{title}</b>
      {rows.length ? (
        <div className="ld-hb">
          {rows.map((r, i) => (
            <div className="ld-hbr" key={r[0]}>
              <span className="l" title={r[0]}>
                {r[0]}
              </span>
              <span className="t">
                <i style={{ width: `${Math.max(2, Math.round((r[1] / m) * 100))}%`, background: CH[i % CH.length] }} />
              </span>
              <b>{r[2] ?? r[1]}</b>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted small">{empty}</p>
      )}
    </div>
  );
}
export function DayBars({ days }: { days: R['days'] }) {
  const m = Math.max(1, ...days.map(d => d.received)),
    w = Math.max(4, Math.floor(600 / Math.max(1, days.length)) - 2),
    h = (n: number) => Math.round((n / m) * 100);
  return (
    <div className="card ld-chart">
      <b>Leads in, by day</b>{' '}
      <span className="muted small">
        <i className="ld-sw" style={{ background: CH[0] }} />
        Came in <i className="ld-sw" style={{ background: CH[1] }} />
        Converted
      </span>
      <svg viewBox={`0 0 ${days.length * (w + 2)} 120`} preserveAspectRatio="none" className="ld-days" role="img" aria-label="Leads by day">
        {days.map((d, i) => (
          <g key={d.day}>
            <title>{`${d.day}: ${d.received} in, ${d.won} converted`}</title>
            <rect x={i * (w + 2)} y={110 - h(d.received)} width={w} height={h(d.received)} fill={CH[0]} opacity=".85" />
            <rect x={i * (w + 2)} y={110 - h(d.won)} width={w} height={h(d.won)} fill={CH[1]} />
          </g>
        ))}
        <line x1="0" y1="110.5" x2={days.length * (w + 2)} y2="110.5" stroke="#D0D5DD" />
      </svg>
      <div className="ld-dx muted small">
        <span>{days[0]?.day || ''}</span>
        <span>{days[days.length - 1]?.day || ''}</span>
      </div>
    </div>
  );
}
const Kp = ({ l, v, s, hot }: { l: string; v: string | number; s?: string; hot?: boolean }) => (
  <div className="kpi2">
    <span>{l}</span>
    <b className={cx(hot && 'hot')}>{v}</b>
    {s && <small>{s}</small>}
  </div>
);

export function Report({ acc }: { acc: Access }) {
  const { api, toast } = useHost();
  const [period, setPeriod] = useState<Period>(30);
  const q = useReport(periodOf(period));
  if (q.isLoading) return <Loading />;
  if (!q.data) return <ErrorLine error={q.error} />;
  const r = q.data,
    fc = r.first_call;
  const custom = (from: string, to: string) => from && to && setPeriod({ from, to });
  const csv = async () => {
    try {
      const res = await api<Response>(`/leads.csv?from=${r.from}&to=${r.to}`, { raw: true });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error?.message || 'Could not download');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = `leads-${r.from}-to-${r.to}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <>
      <div className="ld-per">
        {[7, 30, 90].map(n => (
          <button key={n} type="button" className={cx('chip-btn', period === n && 'on')} data-p={n} onClick={() => setPeriod(n)}>
            Last {n} days
          </button>
        ))}
        <span className="ld-cust">
          <input type="date" id="ldf" key={'f' + r.from} defaultValue={r.from} aria-label="From" onChange={e => custom(e.target.value, r.to)} /> to{' '}
          <input type="date" id="ldt" key={'t' + r.to} defaultValue={r.to} aria-label="To" onChange={e => custom(r.from, e.target.value)} />
        </span>
        <button type="button" className="btn" id="ldcsv" onClick={() => void csv()}>
          <Icon name="download" /> Download leads (CSV)
        </button>
      </div>
      <div className="card kpis2">
        <Kp
          l="Leads in"
          v={r.received}
          s={Object.entries(r.by_source)
            .map(([k, v]) => `${v} ${{ whatsapp: 'WhatsApp', import: 'imported', manual: 'by hand' }[k] || k}`)
            .join(' · ')}
        />
        <Kp l="Converted" v={r.won} s={r.conv_pct == null ? '' : `${r.conv_pct}% of the leads in`} />
        <Kp l="First call on time" v={fc.on_time_pct == null ? '—' : fc.on_time_pct + '%'} s={`target ${mins(fc.target_min)} of working time`} />
        <Kp l="Usual time to first call" v={mins(fc.median_min)} s={`${fc.called} of ${fc.of} called`} />
        <Kp l="Calls made" v={r.calls} />
        <Kp l="Open now" v={r.open_now} s={r.unassigned ? `${r.unassigned} with nobody` : ''} />
        <Kp l="Late now" v={r.late_now} hot={!!r.late_now} />
        <Kp l="Waiting for a first call" v={fc.waiting} />
      </div>
      {r.days.length > 1 && <DayBars days={r.days} />}
      <div className="ld-two">
        <HBars
          title="Where the leads are now"
          rows={Object.entries(STN)
            .filter(([k]) => r.status[k])
            .map(([k, v]) => [v, r.status[k]])}
          empty="No leads in this period"
        />
        <HBars
          title="How the calls went"
          rows={Object.entries(OUT)
            .filter(([k]) => r.outcomes[k])
            .map(([k, v]) => [v, r.outcomes[k]])}
          empty="No calls in this period"
        />
      </div>
      {!!r.callers.length && (
        <div className="card ld-tab">
          <b>{acc.admin ? 'Tele-callers' : 'My numbers'}</b>
          <div className="tblwrap">
            <table className="rtable">
              <thead>
                <tr>
                  {['Name', 'Leads in', 'Calls', 'Reached', 'Converted', 'Rate', 'Open now', 'Late now'].map(h => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.callers.map(c => (
                  <tr key={c.id}>
                    <td>
                      {c.name}
                      {!c.caller && <span className="muted small"> (not a tele-caller now)</span>}
                    </td>
                    <td>{c.leads}</td>
                    <td>{c.calls}</td>
                    <td>{c.reached}</td>
                    <td>{c.won}</td>
                    <td>{c.conv_pct == null ? '—' : c.conv_pct + '%'}</td>
                    <td>{c.open}</td>
                    <td className={cx(!!c.late && 'hot')}>{c.late}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <div className="ld-two">
        <HBars
          title="Courses asked about"
          rows={r.courses.map(c => [c.course, c.leads, `${c.leads}${c.won ? ` · ${c.won} converted` : ''}`])}
          empty="No leads in this period"
        />
        <HBars title="Why people said no" rows={r.lost_reasons.map(x => [x.reason, x.n])} empty="Nobody said no in this period" />
      </div>
    </>
  );
}
