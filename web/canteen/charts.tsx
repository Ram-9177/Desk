// Small charts for the canteen reports (inline SVG, no library). Ring and bar colours are the report's six; the line
// chart takes its colours from CSS (28-canteen-pro.css), so it follows the light and dark themes.
import type { ReactNode } from 'react';

const CH = ['#1E4B8F', '#16A34A', '#F59E0B', '#7C3AED', '#DC2626', '#0891B2'];
export type Part = [label: string, value: number, shown: ReactNode];

// ring chart with a legend
export function Donut({ title, parts }: { title: string; parts: Part[] }) {
  const tot = parts.reduce((s, p) => s + p[1], 0),
    r = 42,
    c = 2 * Math.PI * r;
  let a = 0;
  return (
    <div className="card cn-chart">
      <b>{title}</b>
      <div className="cn-donut">
        <svg viewBox="0 0 120 120" width="120" height="120" role="img" aria-label={title}>
          {tot ? (
            parts.map((p, i) => {
              const len = (p[1] / tot) * c,
                off = -a;
              a += len;
              return (
                <circle
                  key={i}
                  r={r}
                  cx="60"
                  cy="60"
                  fill="none"
                  stroke={CH[i % CH.length]}
                  strokeWidth="18"
                  strokeDasharray={`${len} ${c - len}`}
                  strokeDashoffset={off}
                  transform="rotate(-90 60 60)"
                >
                  <title>
                    {p[0]}: {typeof p[2] === 'string' || typeof p[2] === 'number' ? p[2] : ''}
                  </title>
                </circle>
              );
            })
          ) : (
            <circle r={r} cx="60" cy="60" fill="none" stroke="#E5E7EB" strokeWidth="18" />
          )}
        </svg>
        <ul>
          {parts.map((p, i) => (
            <li key={i}>
              <i style={{ background: CH[i % CH.length] }}></i>
              {p[0]}
              <b>{p[2]}</b>
              <span className="muted small">{tot ? Math.round((p[1] / tot) * 100) : 0}%</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
// horizontal bars
export function HBars({ title, rows, empty }: { title: ReactNode; rows: Part[]; empty: string }) {
  const m = Math.max(1, ...rows.map(r => r[1]));
  return (
    <div className="card cn-chart">
      <b>{title}</b>
      {rows.length ? (
        <div className="cn-hb">
          {rows.map((r, i) => (
            <div className="cn-hbr" key={i}>
              <span className="l" title={r[0]}>
                {r[0]}
              </span>
              <span className="t">
                <i style={{ width: `${Math.max(2, Math.round((r[1] / m) * 100))}%`, background: CH[i % CH.length] }}></i>
              </span>
              <b>{r[2]}</b>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted small">{empty}</p>
      )}
    </div>
  );
}
const fmtK = (v: number) =>
  v >= 1e7 ? (v / 1e7).toFixed(1) + 'Cr' : v >= 1e5 ? (v / 1e5).toFixed(1) + 'L' : v >= 1e3 ? (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'k' : String(Math.round(v));
const nice = (m: number) => {
  if (m <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(m)),
    f = m / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
};
export interface Pt {
  label: string;
  value: number;
  title: string;
}
// a line with a soft area under it; value in rupees (or a count)
export function LineChart({ points, money = true, height = 240, width = 640 }: { points: Pt[]; money?: boolean; height?: number; width?: number }) {
  if (!points.length) return <p className="muted small">Nothing in this period.</p>;
  const W = Math.max(280, Math.round(width)),
    H = height,
    L = 44,
    R = 10,
    T = 14,
    B = 28,
    max = nice(Math.max(1, ...points.map(p => p.value))),
    n = points.length,
    x = (i: number) => L + (n === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1)),
    y = (v: number) => T + (H - T - B) * (1 - v / max),
    path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(''),
    area = `${path}L${x(n - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`,
    every = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(W / 70)))),
    step = (W - L - R) / Math.max(1, n - 1);
  return (
    <svg className="cn-line" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Trend chart">
      {[0, 0.25, 0.5, 0.75, 1].map(f => {
        const t = max * f;
        return (
          <g key={f}>
            <line className="g" x1={L} x2={W - R} y1={y(t)} y2={y(t)} />
            <text className="ax" x={L - 6} y={y(t) + 4} textAnchor="end">
              {money ? '₹' : ''}
              {fmtK(t)}
            </text>
          </g>
        );
      })}
      <path className="a" d={area} />
      <path className="l" d={path} />
      {points.map((p, i) => (
        <g key={i}>
          <circle className="d" cx={x(i)} cy={y(p.value)} r={n > 40 ? 2 : 3.5} />
          <rect className="hit" x={x(i) - step / 2} y={T} width={Math.max(6, step)} height={H - T - B}>
            <title>{p.title}</title>
          </rect>
          {(i % every === 0 || (i === n - 1 && (n - 1) % every >= every / 2)) && (
            <text className="ax" x={x(i)} y={H - 8} textAnchor="middle">
              {p.label}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}
// a thin share bar for tables
export const ShareBar = ({ pct }: { pct: number }) => (
  <span className="cn-share" title={`${pct}%`}>
    <i style={{ width: `${Math.max(1, Math.min(100, pct))}%` }}></i>
  </span>
);
// the change against the period before: ▲ 12% / ▼ 4% / — ; lower-is-better metrics pass good = 'down'
export function Delta({ now, before, good = 'up' }: { now: number; before: number; good?: 'up' | 'down' }) {
  if (!before) return now ? <span className="cn-dl new">new</span> : null;
  const p = Math.round(((now - before) / before) * 100);
  if (!p) return <span className="cn-dl flat">0%</span>;
  const up = p > 0,
    ok = good === 'up' ? up : !up;
  return (
    <span className={`cn-dl ${ok ? 'good' : 'bad'}`} title="Against the period before">
      {up ? '▲' : '▼'} {Math.abs(p)}%
    </span>
  );
}
