// Reports: a sales dashboard. Pick a period; read it as an overview, item by item, by category, by service (dine-in,
// takeaway…), as insights (and an AI summary when the campus has an AI provider), or the day-to-day operations numbers.
import { useEffect, useRef, useState } from 'react';
import { Icon, Loading, download } from '../../shared/desk.tsx';
import { useCanteen } from '../App.tsx';
import { useAct, useLoad } from '../data.ts';
import { DAYS, ls, rupees } from '../lib/core.ts';
import { Delta, Donut, HBars, LineChart, ShareBar, type Pt } from '../charts.tsx';
import { TabError } from '../ui.tsx';

const RANGES = [
  ['day', 'Today'],
  ['yesterday', 'Yesterday'],
  ['week', '7 days'],
  ['month', '30 days'],
  ['this_month', 'This month'],
  ['last_month', 'Last month'],
  ['quarter', '90 days'],
  ['custom', 'Custom'],
];
const VIEWS = [
  ['overview', 'Overview'],
  ['items', 'Items'],
  ['categories', 'Categories'],
  ['service', 'Dine-in & takeaway'],
  ['insights', 'Insights'],
  ['ops', 'Operations'],
];
const KIND_ICON: Record<string, string> = { up: '📈', down: '📉', tip: '💡', warn: '⚠️', info: 'ℹ️' };
const dd = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const span = (a: string, b: string) => (a === b ? dd(a) : `${dd(a)} – ${dd(b)}`);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

// the report's answer is wide (every view's numbers at once); its rows are read as they come
type R = Record<string, any>;
interface Sel {
  range: string;
  from?: string;
  to?: string;
}
interface Ins {
  kind: string;
  title: string;
  text: string;
}
const Insight = ({ i }: { i: Ins }) => (
  <div className={`cn-ins ${i.kind}`}>
    <span aria-hidden="true">{KIND_ICON[i.kind]}</span>
    <div>
      <b>{i.title}</b>
      <div className="muted small">{i.text}</div>
    </div>
  </div>
);
const Kpi = ({ label, val, d, sub }: { label: string; val: React.ReactNode; d?: React.ReactNode; sub?: React.ReactNode }) => (
  <div className="card cn-kpi">
    <span className="muted small">{label}</span>
    <b>{val}</b>
    <span className="small">
      {d}
      {sub}
    </span>
  </div>
);

export function Report() {
  const { head } = useCanteen();
  const [sel, setSelS] = useState<Sel>(() => ({ range: 'week', ...ls.get<Partial<Sel>>('canteen-range2', {}) })),
    [view, setViewS] = useState(() => (VIEWS.some(v => v[0] === ls.get('canteen-rview', '')) ? ls.get('canteen-rview', '') : 'overview')),
    [group, setGroupS] = useState(() => ls.get('canteen-rgroup', 'day'));
  const setSel = (s: Sel) => (ls.set('canteen-range2', s), setSelS(s)),
    setView = (v: string) => (ls.set('canteen-rview', v), setViewS(v)),
    setGroup = (g: string) => (ls.set('canteen-rgroup', g), setGroupS(g));
  const qs = sel.range === 'custom' && sel.from && sel.to ? `from=${sel.from}&to=${sel.to}` : `range=${sel.range === 'custom' ? 'week' : sel.range}`;
  const q = useLoad<{ r: R; invR: R | null }>(`report:${qs}:${view === 'ops'}`, async api => {
    const r = await api<R>(`/canteen/report?${qs}`);
    // owners and managers see the inventory too
    const invR = view === 'ops' ? await api<R>(`/canteen/inventory/report?from=${r.from}&to=${r.to}`).catch(() => null) : null;
    return { r, invR };
  });
  const box = useRef<HTMLDivElement>(null),
    [w, setW] = useState(640);
  useEffect(() => {
    if (box.current) setW(box.current.clientWidth - 40);
  }, [q.data]);
  if (q.isLoading && !q.data) return <Loading />;
  if (!q.data)
    return (
      <>
        {head}
        <TabError error={q.error} />
      </>
    );
  const { r, invR } = q.data;
  const body = { overview: Overview, items: Items, categories: Categories, service: Service, insights: Insights, ops: Ops }[view] || Overview;
  return (
    <div ref={box}>
      {head}
      <div className="cn-rhead">
        <div className="tabs cn-ranges" role="group" aria-label="Period">
          {RANGES.map(([k, l]) => (
            <button
              key={k}
              type="button"
              className={'tab' + (sel.range === k ? ' on' : '')}
              data-rr={k}
              aria-pressed={sel.range === k}
              onClick={() => setSel(k === 'custom' ? { range: 'custom', from: sel.from || r.from, to: sel.to || r.to } : { range: k, from: '', to: '' })}
            >
              {l}
            </button>
          ))}
        </div>
        <form
          className="cn-custom"
          id="cnrc"
          hidden={sel.range !== 'custom'}
          key={r.from + r.to}
          onSubmit={e => {
            e.preventDefault();
            const f = e.currentTarget.elements as unknown as Record<string, HTMLInputElement>;
            setSel({ range: 'custom', from: f.from.value, to: f.to.value });
          }}
        >
          <label>
            From
            <input type="date" name="from" defaultValue={r.from} max={r.today} required />
          </label>
          <label>
            To
            <input type="date" name="to" defaultValue={r.to} max={r.today} required />
          </label>
          <button className="btn soft">Show</button>
        </form>
        <div className="cn-period">
          <b>{span(r.from, r.to)}</b>{' '}
          <span className="muted small">
            · {r.span} day{r.span === 1 ? '' : 's'} · {rupees(r.revenue_paise)} from {r.collected} orders
          </span>
        </div>
      </div>
      <div className="tabs cn-rviews" role="tablist">
        {VIEWS.map(([k, l]) => (
          <button
            key={k}
            type="button"
            role="tab"
            className={'tab' + (view === k ? ' on' : '')}
            aria-selected={view === k}
            data-view={k}
            onClick={() => setView(k)}
          >
            {l}
          </button>
        ))}
      </div>
      <div className="cn-rbody">{body({ r, invR, sel, group, setGroup, setView, w })}</div>
    </div>
  );
}
interface VP {
  r: R;
  invR: R | null;
  sel: Sel;
  group: string;
  setGroup: (g: string) => void;
  setView: (v: string) => void;
  w: number;
}
function Overview({ r, group, setGroup, setView, w }: VP) {
  const p = r.prev,
    svc = (r.services as R[]).filter(x => x.orders);
  const pts: Pt[] =
    group === 'week'
      ? r.weeks.map((x: R) => ({ label: dd(x.from), value: x.paise / 100, title: `Week of ${dd(x.from)}: ${rupees(x.paise)} · ${x.orders} orders` }))
      : group === 'month'
        ? r.months.map((m: R) => ({
            label: new Date(m.key + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' }),
            value: m.paise / 100,
            title: `${m.key}: ${rupees(m.paise)} · ${m.orders} orders`,
          }))
        : r.days.map((d: R) => ({ label: d.day.slice(8), value: d.paise / 100, title: `${dd(d.day)}: ${rupees(d.paise)} · ${d.orders} orders` }));
  const hm = Math.max(1, ...r.hours.map((h: R) => h.orders));
  return (
    <>
      <div className="cn-kpis cn-kpis6">
        <Kpi label="Sales" val={rupees(r.revenue_paise)} d={<Delta now={r.revenue_paise} before={p.revenue_paise} />} />
        <Kpi label="Orders" val={r.collected} d={<Delta now={r.collected} before={p.collected} />} />
        <Kpi label="Avg. order" val={rupees(r.aov_paise)} d={<Delta now={r.aov_paise} before={p.aov_paise} />} />
        <Kpi label="Items sold" val={r.items_sold} d={<Delta now={r.items_sold} before={p.items_sold} />} />
        <Kpi
          label="Customers"
          val={r.customers}
          d={<Delta now={r.customers} before={p.customers} />}
          sub={<span className="muted"> · {r.repeat_customers} came back</span>}
        />
        <Kpi
          label="Discounts"
          val={rupees(r.discount_paise)}
          sub={r.revenue_paise ? <span className="muted"> {pct(r.discount_paise, r.revenue_paise + r.discount_paise || 1)}% of sales</span> : null}
        />
      </div>
      <p className="muted small cn-vs">Arrows compare with {span(p.from, p.to)}.</p>
      <div className="card cn-trend">
        <div className="cn-ch">
          <b>Sales trend</b>
          <span className="cn-seg" role="group" aria-label="Group by">
            {[
              ['day', 'Daily'],
              ['week', 'Weekly'],
              ['month', 'Monthly'],
            ].map(([k, l]) => (
              <button key={k} type="button" className={'tab' + (group === k ? ' on' : '')} data-grp={k} aria-pressed={group === k} onClick={() => setGroup(k)}>
                {l}
              </button>
            ))}
          </span>
        </div>
        <LineChart points={pts} width={w} />
      </div>
      {!!r.insights.length && (
        <div className="card cn-ins-top">
          <div className="cn-ch">
            <b>Insights</b>
            <button type="button" className="linkbtn" data-view="insights" onClick={() => setView('insights')}>
              All insights <Icon name="chev" size={14} />
            </button>
          </div>
          {r.insights.slice(0, 3).map((i: Ins, k: number) => (
            <Insight i={i} key={k} />
          ))}
        </div>
      )}
      <div className="cn-two">
        <HBars
          title={
            <>
              Best sellers <span className="muted small">by quantity</span>
            </>
          }
          rows={[...r.items_all]
            .sort((x, y) => y.qty - x.qty)
            .slice(0, 6)
            .map(t => [t.name, t.qty, `${t.qty} · ${rupees(t.paise)}`])}
          empty="No collected orders yet."
        />
        <HBars
          title={
            <>
              Least sellers <span className="muted small">of those sold</span>
            </>
          }
          rows={r.least.slice(0, 6).map((t: R) => [t.name, t.qty, `${t.qty} · ${rupees(t.paise)}`])}
          empty="No collected orders yet."
        />
      </div>
      <div className="cn-three">
        <Donut title="Sales by category" parts={r.categories.slice(0, 6).map((c: R) => [c.category, c.paise, rupees(c.paise)])} />
        <Donut title="Dine-in & takeaway" parts={svc.map(x => [x.name, x.orders, x.orders])} />
        <Donut
          title="Payment mix"
          parts={[
            ['Cash', r.cash_paise, rupees(r.cash_paise)],
            ['UPI', r.upi_paise, rupees(r.upi_paise)],
          ]}
        />
      </div>
      {!!r.hours.length && (
        <div className="card">
          <b>Busy hours</b> <span className="muted small">orders by time placed</span>
          <div className="cn-bars">
            {r.hours.map((h: R) => (
              <div key={h.hour} title={`${h.hour}:00 – ${h.orders} orders, ${rupees(h.paise)}`}>
                <em>{h.orders}</em>
                <i className="hr" style={{ height: `${Math.round((h.orders / hm) * 100)}%` }}></i>
                <span>{h.hour}:00</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
const CMP: Record<string, (a: R, b: R) => number> = {
  paise: (a, b) => b.paise - a.paise,
  qty: (a, b) => b.qty - a.qty,
  qtyl: (a, b) => a.qty - b.qty,
  avg: (a, b) => b.avg_paise - a.avg_paise,
  name: (a, b) => a.name.localeCompare(b.name),
};
function Items({ r }: VP) {
  const p = r.prev;
  const [st, setStS] = useState(() => ({ q: '', c: '', s: 'paise', ...ls.get<Partial<{ q: string; c: string; s: string }>>('canteen-ritems', {}) }));
  const setSt = (x: Partial<typeof st>) => {
    const n = { ...st, ...x };
    ls.set('canteen-ritems', n);
    setStS(n);
  };
  const cats = [...new Set<string>(r.items_all.map((e: R) => e.category))].sort(),
    v = st.q.trim().toLowerCase(),
    shown: R[] = r.items_all.filter((e: R) => (!v || e.name.toLowerCase().includes(v)) && (!st.c || e.category === st.c)).sort(CMP[st.s] || CMP.paise);
  const csv = () => {
    const cell = (x: unknown) => (/[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x)),
      safe = (x: string) => (/^[=+\-@\t\r]/.test(String(x)) ? "'" + x : x); // never a formula in a spreadsheet
    const rows = [
      ['Item', 'Category', 'Quantity', 'Sales (Rs)', 'Avg price (Rs)', 'Orders', 'Share %', 'Quantity before'],
      ...shown.map(e => [safe(e.name), safe(e.category), e.qty, e.paise / 100, e.avg_paise / 100, e.orders, e.share, p.items?.[e.name] || 0]),
    ];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + rows.map(x => x.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
    a.download = `canteen-items-${r.from}-to-${r.to}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  return (
    <>
      <div className="card">
        <div className="cn-ch">
          <b>Item-wise sales</b>
          <span className="muted small">
            {r.items_all.length} items sold · {r.items_sold} plates · {rupees(r.revenue_paise)}
          </span>
        </div>
        <div className="cn-fsel cn-itf">
          <label>
            <span>Search</span>
            <input type="search" id="rits" placeholder="Item name" autoComplete="off" value={st.q} onChange={e => setSt({ q: e.target.value })} />
          </label>
          <label>
            <span>Category</span>
            <select id="ritc" value={st.c} onChange={e => setSt({ c: e.target.value })}>
              <option value="">All categories</option>
              {cats.map(c => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Sort by</span>
            <select id="ritsort" value={st.s} onChange={e => setSt({ s: e.target.value })}>
              <option value="paise">Sales: high to low</option>
              <option value="qty">Quantity: high to low</option>
              <option value="qtyl">Quantity: low to high</option>
              <option value="avg">Avg. price: high to low</option>
              <option value="name">Name: A to Z</option>
            </select>
          </label>
          <button type="button" className="btn soft" id="ritcsv" onClick={csv}>
            <Icon name="download" size={15} /> Download (CSV)
          </button>
        </div>
        <div className="cn-tscroll">
          <table className="cn-itab cn-rtab">
            <thead>
              <tr>
                <th>#</th>
                <th>Item</th>
                <th>Category</th>
                <th className="n">Qty</th>
                <th className="n">Sales</th>
                <th className="n">Avg. price</th>
                <th className="n">Orders</th>
                <th>Share</th>
                <th className="n">vs before</th>
              </tr>
            </thead>
            <tbody id="ritb">
              {shown.length ? (
                shown.map((e, i) => (
                  <tr key={e.name}>
                    <td className="muted">{i + 1}</td>
                    <td>
                      <b>{e.name}</b>
                    </td>
                    <td>{e.category}</td>
                    <td className="n">{e.qty}</td>
                    <td className="n">{rupees(e.paise)}</td>
                    <td className="n">{rupees(e.avg_paise)}</td>
                    <td className="n">{e.orders}</td>
                    <td>
                      <ShareBar pct={e.share} /> <span className="small">{e.share}%</span>
                    </td>
                    <td className="n">
                      <Delta now={e.qty} before={p.items?.[e.name] || 0} />
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={9} className="muted">
                    Nothing matches.
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr>
                <td></td>
                <td colSpan={2}>
                  <b>Total</b>
                </td>
                <td className="n">
                  <b id="ritq">{shown.reduce((s, e) => s + e.qty, 0)}</b>
                </td>
                <td className="n">
                  <b id="ritp">{rupees(shown.reduce((s, e) => s + e.paise, 0))}</b>
                </td>
                <td colSpan={4}></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
      {!!r.unsold.length && (
        <div className="card">
          <b>Not sold in this period</b>{' '}
          <span className="muted small">
            {r.unsold.length} item{r.unsold.length === 1 ? '' : 's'} on the menu
          </span>
          <div className="cn-unsold">
            {r.unsold.map((u: R, k: number) => (
              <span className="cn-chip ro" key={k}>
                {u.name} <span className="muted">· {u.category}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
function Categories({ r }: VP) {
  return (
    <>
      <div className="cn-two">
        <HBars title="Sales by category" rows={r.categories.map((c: R) => [c.category, c.paise, rupees(c.paise)])} empty="No collected orders yet." />
        <HBars
          title="Quantity by category"
          rows={[...r.categories].sort((a, b) => b.qty - a.qty).map(c => [c.category, c.qty, c.qty])}
          empty="No collected orders yet."
        />
      </div>
      <div className="card">
        <b>Category-wise report</b>
        <div className="cn-tscroll">
          <table className="cn-itab cn-rtab">
            <thead>
              <tr>
                <th>Category</th>
                <th className="n">Items sold</th>
                <th className="n">Qty</th>
                <th className="n">Sales</th>
                <th className="n">Avg. per plate</th>
                <th>Share</th>
                <th>Best seller</th>
              </tr>
            </thead>
            <tbody>
              {r.categories.length ? (
                r.categories.map((c: R) => (
                  <tr key={c.category}>
                    <td>
                      <b>{c.category}</b>
                    </td>
                    <td className="n">{c.items}</td>
                    <td className="n">{c.qty}</td>
                    <td className="n">{rupees(c.paise)}</td>
                    <td className="n">{rupees(c.qty ? Math.round(c.paise / c.qty) : 0)}</td>
                    <td>
                      <ShareBar pct={c.share} /> <span className="small">{c.share}%</span>
                    </td>
                    <td>{c.best || '—'}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={7} className="muted">
                    No collected orders yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {r.categories.map((c: R) => {
        const list = r.items_all.filter((e: R) => e.category === c.category);
        return (
          <details className="card cn-catd" key={c.category}>
            <summary>
              <b>{c.category}</b>{' '}
              <span className="muted small">
                {list.length} items · {rupees(c.paise)}
              </span>
            </summary>
            <table className="cn-itab cn-rtab">
              <tbody>
                {list.map((e: R) => (
                  <tr key={e.name}>
                    <td>{e.name}</td>
                    <td className="n">{e.qty}</td>
                    <td className="n">{rupees(e.paise)}</td>
                    <td>
                      <ShareBar pct={pct(e.paise, c.paise)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        );
      })}
    </>
  );
}
function Service({ r }: VP) {
  const tot = r.collected || 1,
    svc = (r.services as R[]).filter(x => x.orders);
  return (
    <>
      <div className="cn-kpis">
        {r.services.map((x: R) => (
          <Kpi
            key={x.name}
            label={x.name}
            val={rupees(x.paise)}
            sub={`${x.orders} orders · ${pct(x.orders, tot)}% · avg ${rupees(x.orders ? Math.round(x.paise / x.orders) : 0)}`}
          />
        ))}
      </div>
      <div className="cn-two">
        <Donut title="Orders" parts={svc.map(x => [x.name, x.orders, x.orders])} />
        <Donut title="Sales" parts={svc.map(x => [x.name, x.paise, rupees(x.paise)])} />
      </div>
      <div className="card">
        <b>Dine-in &amp; takeaway report</b>
        <div className="cn-tscroll">
          <table className="cn-itab cn-rtab">
            <thead>
              <tr>
                <th>Service</th>
                <th className="n">Orders</th>
                <th className="n">Items</th>
                <th className="n">Sales</th>
                <th className="n">Avg. order</th>
                <th>Share of orders</th>
              </tr>
            </thead>
            <tbody>
              {r.services.map((x: R) => (
                <tr key={x.name}>
                  <td>
                    <b>{x.name}</b>
                  </td>
                  <td className="n">{x.orders}</td>
                  <td className="n">{x.qty}</td>
                  <td className="n">{rupees(x.paise)}</td>
                  <td className="n">{rupees(x.orders ? Math.round(x.paise / x.orders) : 0)}</td>
                  <td>
                    <ShareBar pct={pct(x.orders, tot)} /> <span className="small">{pct(x.orders, tot)}%</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">Dine-in and takeaway are counter sales; pickup and delivery are online orders.</p>
      </div>
    </>
  );
}
function Insights({ r, sel }: VP) {
  const { api, toast } = useAct();
  const p = r.prev;
  const [ai, setAi] = useState<R | null>(null),
    [busy, setBusy] = useState(false);
  return (
    <>
      <div className="card cn-ai" id="cnai">
        <div className="cn-ch">
          <b>✨ AI summary</b>
          <button
            type="button"
            className="btn primary"
            id="cnaib"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                setAi(await api<R>('/canteen/report/ai', { method: 'POST', body: sel.range === 'custom' ? { from: r.from, to: r.to } : { range: sel.range } }));
              } catch (e) {
                toast((e as Error).message);
              }
              setBusy(false);
            }}
          >
            {busy ? 'Reading the numbers…' : ai ? 'Write again' : 'Write an AI summary'}
          </button>
        </div>
        <div className="muted small" id="cnaio">
          {!ai ? (
            "The AI reads this period's numbers (no names or contact details) and writes a short summary with next steps. It uses the AI provider set up on the Mail desk."
          ) : ai.off ? (
            <p>{ai.off}</p>
          ) : (
            <>
              <p className="cn-ais">{ai.summary}</p>
              {!!ai.points.length && (
                <>
                  <b>What the numbers say</b>
                  <ul>
                    {ai.points.map((x: string, k: number) => (
                      <li key={k}>{x}</li>
                    ))}
                  </ul>
                </>
              )}
              {!!ai.actions.length && (
                <>
                  <b>Next steps</b>
                  <ul>
                    {ai.actions.map((x: string, k: number) => (
                      <li key={k}>{x}</li>
                    ))}
                  </ul>
                </>
              )}
              <p className="muted small">
                Written by {ai.provider || 'the AI'}
                {ai.cached ? ' (a few minutes ago)' : ''}. Check before acting on it.
              </p>
            </>
          )}
        </div>
      </div>
      <div className="card">
        <b>Smart insights</b>{' '}
        <span className="muted small">
          {span(r.from, r.to)} against {span(p.from, p.to)}
        </span>
        {r.insights.length ? r.insights.map((i: Ins, k: number) => <Insight i={i} key={k} />) : <p className="muted small">No insights for this period.</p>}
      </div>
      {!!r.pairs.length && (
        <div className="card">
          <b>Often ordered together</b> <span className="muted small">combo ideas</span>
          {r.pairs.map((x: R, k: number) => (
            <div className="cn-item" key={k}>
              <span>{x.items.join(' + ')}</span>
              <b>{x.orders} orders</b>
            </div>
          ))}
        </div>
      )}
      {r.weekdays.some((x: R) => x.days && x.orders) && (
        <HBars
          title="Average sales by weekday"
          rows={r.weekdays.filter((x: R) => x.days).map((x: R) => [DAYS[x.dow], x.paise / x.days, rupees(Math.round(x.paise / x.days))])}
          empty=""
        />
      )}
    </>
  );
}
const Stars = ({ n }: { n: number }) => (
  <span className="cn-stars ro" aria-label={`${n} of 5`}>
    {'★'.repeat(Math.round(n))}
    <i>{'★'.repeat(5 - Math.round(n))}</i>
  </span>
);
function Ops({ r, invR }: VP) {
  const { can } = useCanteen();
  const { api, toast } = useAct();
  const ch = (k: string) => (r.channels as R[]).find(c => c.channel === k)?.paise || 0,
    fb = r.feedback;
  const cells: [string, React.ReactNode][] = [
    ['Counter sales', rupees(ch('counter'))],
    ['Online sales', rupees(ch('online'))],
    ['Cash taken', rupees(r.cash_paise)],
    ['UPI taken', rupees(r.upi_paise)],
    ['Pickups', r.pickups],
    ['Deliveries', r.deliveries],
    ['Bill reprints', r.reprints],
    ['Not paid in time', r.not_paid],
    [
      'Kitchen on time',
      r.sla.prep_total ? (
        <>
          {pct(r.sla.prep_on_time, r.sla.prep_total)}% <small className="muted">≤ {r.sla.prep_target} min</small>
        </>
      ) : (
        '—'
      ),
    ],
    [
      'Delivery on time',
      r.sla.delivery_total ? (
        <>
          {pct(r.sla.delivery_on_time, r.sla.delivery_total)}% <small className="muted">≤ {r.sla.delivery_target} min</small>
        </>
      ) : (
        '—'
      ),
    ],
    ['Avg. prep time', r.avg_prep_min == null ? '—' : r.avg_prep_min + ' min'],
    ['Avg. delivery time', r.sla.avg_delivery_min == null ? '—' : r.sla.avg_delivery_min + ' min'],
    ['Rejected', r.rejected],
    ['Cancelled', r.cancelled],
  ];
  return (
    <>
      <div className="cn-kpis">
        {cells.map(([l, v]) => (
          <div className="card" key={l}>
            <span className="muted small">{l}</span>
            <b>{v}</b>
          </div>
        ))}
      </div>
      {can.reports_csv && (
        <p className="row">
          <button
            className="btn soft"
            id="cncsv"
            onClick={() =>
              download(api, `/canteen/orders.csv?from=${r.from}&to=${r.to}`, `canteen-orders-${r.from}-to-${r.to}.csv`).catch(e => toast((e as Error).message))
            }
          >
            <Icon name="download" size={16} /> Download orders (CSV)
          </button>
        </p>
      )}
      <div className="cn-three">
        <Donut
          title="Online vs counter"
          parts={r.channels.map((c: R) => [c.channel === 'counter' ? 'Counter (walk-in)' : 'Online', c.paise, rupees(c.paise)])}
        />
        <Donut
          title="Pickup vs delivery"
          parts={[
            ['Pickup', r.pickups, r.pickups],
            ['Delivery', r.deliveries, r.deliveries],
          ]}
        />
        <Donut
          title="Order outcomes"
          parts={[
            ['Collected', r.collected, r.collected],
            ['Rejected', r.rejected, r.rejected],
            ['Cancelled / not paid', r.cancelled, r.cancelled],
          ]}
        />
      </div>
      {!!invR?.rows?.length && (
        <div className="card">
          <b>Inventory · bought, used and wasted</b>
          <div className="muted small">
            {rupees(invR.bought_paise)} bought · {rupees(invR.waste_paise)} wasted
          </div>
          <div className="cn-tscroll">
            <table className="cn-itab">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>In</th>
                  <th>Used</th>
                  <th>Wasted</th>
                  <th>Bought</th>
                </tr>
              </thead>
              <tbody>
                {invR.rows.map((x: R, k: number) => (
                  <tr key={k}>
                    <td>{x.item}</td>
                    <td>
                      {x.in} {x.unit}
                    </td>
                    <td>{x.use}</td>
                    <td>{x.waste}</td>
                    <td>{rupees(x.bought_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <div className="card">
        <b>Cash drawer by staff</b>
        <div className="muted small">
          Payments each person confirmed (counter sales and online orders), without refunded orders: match against the cash drawer and the UPI app.
        </div>
        <div className="cn-tscroll">
          <table className="cn-itab">
            <thead>
              <tr>
                <th>Staff</th>
                <th>Orders</th>
                <th>Counter</th>
                <th>Cash</th>
                <th>UPI</th>
              </tr>
            </thead>
            <tbody>
              {r.staff.length ? (
                r.staff.map((x: R, k: number) => (
                  <tr key={k}>
                    <td>{x.name}</td>
                    <td>{x.orders}</td>
                    <td>{x.counter}</td>
                    <td>{rupees(x.cash_paise)}</td>
                    <td>{rupees(x.upi_paise)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="muted">
                    No payments yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <div className="cn-two">
        <div className="card">
          <b>Deals</b>
          {r.deals.length ? (
            r.deals.map((t: R, k: number) => (
              <div className="cn-item" key={k}>
                <span>{t.name}</span>
                <span>
                  <b>{t.qty}</b> sold{' '}
                  <span className="muted small">
                    · {rupees(t.paise)} · −{rupees(t.discount_paise)}
                  </span>
                </span>
              </div>
            ))
          ) : (
            <p className="muted small">No deals sold in this period.</p>
          )}
        </div>
        <div className="card">
          <b>Why orders were rejected</b>
          {r.reasons.length ? (
            r.reasons.map((t: R, k: number) => (
              <div className="cn-item" key={k}>
                <span>{t.reason}</span>
                <b>{t.count}</b>
              </div>
            ))
          ) : (
            <p className="muted small">None.</p>
          )}
        </div>
      </div>
      {fb && (
        <div className="card">
          <b>Student feedback</b>{' '}
          <span className="muted small">
            {fb.count ? (
              <>
                {fb.count} rating{fb.count === 1 ? '' : 's'} on {fb.orders} order{fb.orders === 1 ? '' : 's'} · average <b>{fb.avg}</b> / 5
              </>
            ) : (
              'Students rate each item after they collect their order (the email has a link).'
            )}
          </span>
          {fb.items.length ? (
            <div className="cn-tscroll">
              <table className="cn-itab">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Average</th>
                    <th>Ratings</th>
                    <th>1–2 stars</th>
                  </tr>
                </thead>
                <tbody>
                  {fb.items.map((t: R, k: number) => (
                    <tr key={k}>
                      <td>{t.name}</td>
                      <td>
                        <Stars n={t.avg} /> {t.avg}
                      </td>
                      <td>{t.ratings}</td>
                      <td>{t.low ? <b className="err">{t.low}</b> : '0'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted small">No ratings in this period yet.</p>
          )}
          {!!(fb.comments.length || fb.notes.length) && (
            <details>
              <summary className="muted small">Comments ({fb.comments.length + fb.notes.length})</summary>
              {fb.comments.map((c: R, k: number) => (
                <div className="cn-fb-c" key={'c' + k}>
                  <Stars n={c.stars} /> <b>{c.item}</b> “{c.comment}”{' '}
                  <span className="muted small">
                    · {c.name} {c.token} · {c.day}
                  </span>
                </div>
              ))}
              {fb.notes.map((c: R, k: number) => (
                <div className="cn-fb-c" key={'n' + k}>
                  <b>Note</b> “{c.note}”{' '}
                  <span className="muted small">
                    · {c.name} {c.token} · {c.day}
                  </span>
                </div>
              ))}
            </details>
          )}
        </div>
      )}
      {!!r.refunds.length && (
        <div className="card">
          <b>Refunds to give</b>
          <div className="muted small">Paid orders that were then rejected: hand the money back at the counter.</div>
          {r.refunds.map((x: R, k: number) => (
            <div className="cn-item" key={k}>
              <span>
                <span className="cn-tk sm">{x.token}</span> {x.name} · {x.day} · {x.mode === 'upi' ? 'UPI ' + (x.ref || '') : 'Cash'}
              </span>
              <b>{rupees(x.paise)}</b>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
