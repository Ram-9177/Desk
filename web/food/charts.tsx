// The small charts of the Food scores, drawn as SVG and bars (no chart library): the line of average stars per meal,
// horizontal bars, the spread of 1–5 stars.
import type { Meal } from './api.ts';

const STAR_COLORS = ['#D92D20', '#F79009', '#FDB022', '#66C61C', '#17B26A'];
export function LineChart({ days, series, meals, h = 200 }: { days: string[]; series: Record<string, (number | null)[]>; meals: Meal[]; h?: number }) {
  const w = 640,
    p = 28,
    n = days.length,
    X = (i: number) => p + (n < 2 ? (w - 2 * p) / 2 : ((w - 2 * p) * i) / (n - 1)),
    Y = (v: number) => h - p - (v / 5) * (h - 2 * p);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="fchart" role="img" aria-label="Average score per meal over time">
      {[1, 2, 3, 4, 5].map(v => (
        <g key={v}>
          <line x1={p} x2={w - p} y1={Y(v)} y2={Y(v)} className="g" />
          <text x="4" y={Y(v) + 4}>
            {v}★
          </text>
        </g>
      ))}
      {meals.map(({ key: m, color }) => {
        const pts = (series[m] || []).map((v, i) => (v == null ? null : [X(i), Y(v)])).filter((q): q is number[] => !!q);
        return (
          <g key={m}>
            <polyline fill="none" stroke={color} strokeWidth="2.5" points={pts.map(q => q.join(',')).join(' ')} />
            {pts.map((q, i) => (
              <circle key={i} cx={q[0]} cy={q[1]} r="3.5" fill={color} />
            ))}
          </g>
        );
      })}
      {days.length <= 14 ? (
        days.map((d, i) => (
          <text key={d} x={X(i)} y={h - 6} textAnchor="middle">
            {d.slice(8)}/{d.slice(5, 7)}
          </text>
        ))
      ) : (
        <>
          <text x={p} y={h - 6}>
            {days[0]}
          </text>
          <text x={w - p} y={h - 6} textAnchor="end">
            {days.at(-1)}
          </text>
        </>
      )}
    </svg>
  );
}
export function HBars({ rows, colorOf }: { rows: [string, number][]; colorOf: (label: string) => string | undefined }) {
  const max = Math.max(1, ...rows.map(r => r[1]));
  if (!rows.length) return <p className="muted small">Nothing yet.</p>;
  return (
    <>
      {rows.map(([l, v]) => (
        <div className="hbar" key={l}>
          <span>{l}</span>
          <div>
            <i style={{ width: `${(100 * v) / max}%`, background: colorOf(l) }} />
          </div>
          <b>{v}</b>
        </div>
      ))}
    </>
  );
}
// how many 5, 4, 3, 2 and 1 star ratings (d[0] is one star)
export function StarSpread({ d }: { d: number[] }) {
  const t = d.reduce((x, y) => x + y, 0);
  return (
    <div className="sdist">
      {[4, 3, 2, 1, 0].map(i => (
        <div key={i}>
          <span>{i + 1}★</span>
          <i>
            <b style={{ width: `${t ? Math.round((100 * d[i]) / t) : 0}%`, background: STAR_COLORS[i] }} />
          </i>
          <em>{d[i]}</em>
        </div>
      ))}
    </div>
  );
}
export const Legend = ({ meals }: { meals: Meal[] }) => (
  <div className="flegend">
    {meals.map(m => (
      <span key={m.key}>
        <i style={{ background: m.color }} />
        {m.name}
      </span>
    ))}
  </div>
);
export const stars = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(1) + ' ★');
export const dayName = (ymd: string) =>
  new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
