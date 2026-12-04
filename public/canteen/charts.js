// Small SVG charts for the reports. Colours come from CSS (classes in 28-canteen-pro.css), so they follow the light and dark themes.
const fmtK = v =>
  v >= 1e7 ? (v / 1e7).toFixed(1) + 'Cr' : v >= 1e5 ? (v / 1e5).toFixed(1) + 'L' : v >= 1e3 ? (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'k' : String(Math.round(v));
const nice = m => {
  if (m <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(m)),
    f = m / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
};
// a line with a soft area under it: points = [{ label, value, title }]; value in rupees (or a count)
export function lineChart(points, { esc, money = true, height = 240, width = 640 } = {}) {
  if (!points.length) return '<p class="muted small">Nothing in this period.</p>';
  const W = Math.max(280, Math.round(width)),
    H = height,
    L = 44,
    R = 10,
    T = 14,
    B = 28,
    max = nice(Math.max(1, ...points.map(p => p.value))),
    n = points.length,
    x = i => L + (n === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1)),
    y = v => T + (H - T - B) * (1 - v / max),
    path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(''),
    area = `${path}L${x(n - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`,
    every = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(W / 70)))),
    ticks = [0, 0.25, 0.5, 0.75, 1].map(f => max * f);
  return `<svg class="cn-line" viewBox="0 0 ${W} ${H}" role="img" aria-label="Trend chart">
    ${ticks.map(t => `<line class="g" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text class="ax" x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${money ? '₹' : ''}${fmtK(t)}</text>`).join('')}
    <path class="a" d="${area}"/><path class="l" d="${path}"/>
    ${points
      .map(
        (p, i) =>
          `<g><circle class="d" cx="${x(i)}" cy="${y(p.value)}" r="${n > 40 ? 2 : 3.5}"/><rect class="hit" x="${x(i) - (W - L - R) / Math.max(1, n - 1) / 2}" y="${T}" width="${Math.max(6, (W - L - R) / Math.max(1, n - 1))}" height="${H - T - B}"><title>${esc(p.title)}</title></rect>${i % every === 0 || (i === n - 1 && (n - 1) % every >= every / 2) ? `<text class="ax" x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(p.label)}</text>` : ''}</g>`,
      )
      .join('')}
  </svg>`;
}
// a thin share bar for tables
export const shareBar = pct => `<span class="cn-share" title="${pct}%"><i style="width:${Math.max(1, Math.min(100, pct))}%"></i></span>`;
// the change against the period before: ▲ 12% / ▼ 4% / — ; lower-is-better metrics pass good = 'down'
export function delta(now, before, good = 'up') {
  if (!before) return now ? '<span class="cn-dl new">new</span>' : '';
  const p = Math.round(((now - before) / before) * 100);
  if (!p) return '<span class="cn-dl flat">0%</span>';
  const up = p > 0,
    ok = good === 'up' ? up : !up;
  return `<span class="cn-dl ${ok ? 'good' : 'bad'}" title="Against the period before">${up ? '▲' : '▼'} ${Math.abs(p)}%</span>`;
}
