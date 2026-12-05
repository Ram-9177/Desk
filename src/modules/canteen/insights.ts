// Smart insights for the canteen owner, worked out from a sales report (see salesReport in reports.js): what went up or down
// against the period before, what sells best and least, which categories carry the sales, when demand peaks, what to prepare,
// what to pair as a combo and what to look at. Plain rules on the numbers, so they are free, instant and always the same;
// the AI summary (when the campus has an AI provider) reads the same numbers.
//   insight: { kind: up | down | tip | warn | info, area: sales | items | categories | demand | service | feedback, title, text }
const rs = p => '₹' + Math.round(p / 100).toLocaleString('en-IN');
const pct = (now, before) => (before ? Math.round(((now - before) / before) * 100) : null);
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hr = h => `${((h + 11) % 12) + 1} ${h < 12 ? 'am' : 'pm'}`;

export function insightsOf(r) {
  const out: any[] = [],
    add = (kind, area, title, text) => out.push({ kind, area, title, text }),
    p = r.prev || {},
    period = r.span === 1 ? 'yesterday' : `the ${r.span} days before`;
  if (!r.collected) {
    add('info', 'sales', 'No sales in this period', 'Insights appear once orders are collected in the period you pick.');
    return out;
  }
  // sales against the period before
  const ch = pct(r.revenue_paise, p.revenue_paise);
  if (ch === null) add('info', 'sales', `${rs(r.revenue_paise)} in sales`, `${r.collected} orders. Nothing was sold in ${period} to compare with.`);
  else if (Math.abs(ch) < 5) add('info', 'sales', 'Sales are steady', `${rs(r.revenue_paise)}, within ${Math.abs(ch)}% of ${period} (${rs(p.revenue_paise)}).`);
  else
    add(
      ch > 0 ? 'up' : 'down',
      'sales',
      `Sales ${ch > 0 ? 'up' : 'down'} ${Math.abs(ch)}%`,
      `${rs(r.revenue_paise)} against ${rs(p.revenue_paise)} in ${period}; ${r.collected} orders against ${p.collected}.` +
        (pct(r.aov_paise, p.aov_paise) !== null && Math.abs(pct(r.aov_paise, p.aov_paise)) >= 5
          ? ` The average order ${r.aov_paise > p.aov_paise ? 'grew' : 'fell'} to ${rs(r.aov_paise)}.`
          : ''),
    );
  // best sellers
  const byQty = [...r.items_all].sort((x, y) => y.qty - x.qty),
    best = byQty[0],
    earner = r.items_all[0];
  if (best)
    add(
      'tip',
      'items',
      `Best seller: ${best.name}`,
      `${best.qty} sold (${rs(best.paise)}).` +
        (earner && earner.name !== best.name ? ` ${earner.name} brings in the most money: ${rs(earner.paise)}.` : ' It also brings in the most money.') +
        ' Keep it in stock and near the top of the menu.',
    );
  const top3 = r.items_all.slice(0, 3).reduce((s, e) => s + e.share, 0);
  if (r.items_all.length >= 6 && top3 >= 60)
    add(
      'warn',
      'items',
      `${Math.round(top3)}% of sales from 3 items`,
      'Sales lean on a few items: a shortage of any of them hurts. Promote a few others to spread the load.',
    );
  // movers against the period before
  if (p.items && Object.keys(p.items).length) {
    const moves = r.items_all
      .map(e => ({ name: e.name, qty: e.qty, was: p.items[e.name] || 0 }))
      .filter(m => m.was >= 3 || m.qty >= 5)
      .map(m => ({ ...m, d: m.was ? (m.qty - m.was) / m.was : 1 }));
    const up = moves.filter(m => m.d >= 0.3).sort((x, y) => y.d - x.d)[0],
      down = Object.entries(p.items as Record<string, number>)
        .filter(([, was]) => was >= 3)
        .map(([name, was]) => ({ name, was, qty: r.items_all.find(e => e.name === name)?.qty || 0 }))
        .map(m => ({ ...m, d: (m.qty - m.was) / m.was }))
        .filter(m => m.d <= -0.3)
        .sort((x, y) => x.d - y.d)[0];
    if (up)
      add(
        'up',
        'items',
        `Rising: ${up.name}`,
        up.was ? `${up.qty} sold against ${up.was} in ${period} (+${Math.round(up.d * 100)}%).` : `${up.qty} sold; none in ${period}.`,
      );
    if (down)
      add(
        'down',
        'items',
        `Falling: ${down.name}`,
        `${down.qty} sold against ${down.was} in ${period} (${Math.round(down.d * 100)}%). Check its taste, price or stock.`,
      );
  }
  // least sellers and items that sold nothing
  if (r.unsold?.length)
    add(
      'warn',
      'items',
      `${r.unsold.length} item${r.unsold.length === 1 ? '' : 's'} sold nothing`,
      `${r.unsold
        .slice(0, 5)
        .map(u => u.name)
        .join(
          ', ',
        )}${r.unsold.length > 5 ? '…' : ''}. Put ${r.unsold.length === 1 ? 'it' : 'them'} on a deal, move ${r.unsold.length === 1 ? 'it' : 'them'} to a time menu when ${r.unsold.length === 1 ? 'it sells' : 'they sell'}, or take ${r.unsold.length === 1 ? 'it' : 'them'} off.`,
    );
  else {
    const low = r.least?.[0];
    if (low && r.items_all.length >= 5) add('info', 'items', `Slowest: ${low.name}`, `Only ${low.qty} sold (${rs(low.paise)}) in this period.`);
  }
  // categories
  if (r.categories.length >= 2) {
    const [c1] = r.categories,
      cl = r.categories[r.categories.length - 1];
    add(
      'info',
      'categories',
      `${c1.category} leads with ${c1.share}%`,
      `${rs(c1.paise)} from ${c1.qty} items; ${c1.best} sells most there. ${cl.category} is lowest: ${rs(cl.paise)} (${cl.share}%).`,
    );
  }
  // when demand peaks, and what to prepare
  const hours = [...(r.hours || [])].sort((x, y) => y.orders - x.orders);
  if (hours.length >= 3) {
    const peak = hours[0],
      share = Math.round((peak.orders / r.collected) * 100);
    add(
      'tip',
      'demand',
      `Rush hour: ${hr(peak.hour)}–${hr((peak.hour + 1) % 24)}`,
      `${share}% of orders come in this hour. Have staff on the counter and the best sellers ready before it starts.`,
    );
  }
  const wd = (r.weekdays || []).filter(w => w.days >= 2 && w.orders);
  if (wd.length >= 4) {
    const avg = w => w.paise / w.days,
      [hi] = [...wd].sort((x, y) => avg(y) - avg(x)),
      lo = [...wd].sort((x, y) => avg(x) - avg(y))[0];
    add('info', 'demand', `Busiest day: ${DOW[hi.dow]}`, `About ${rs(avg(hi))} a ${DOW[hi.dow]}, against ${rs(avg(lo))} on ${DOW[lo.dow]}s.`);
  }
  const daysWithSales = (r.days || []).filter(d => d.orders).length;
  if (daysWithSales >= 3 && byQty.length) {
    const plan = byQty
      .slice(0, 3)
      .map(e => `${e.name} ~${Math.max(1, Math.round(e.qty / daysWithSales))}`)
      .join(', ');
    add('tip', 'demand', 'Daily prep guide', `On an average open day: ${plan}. Prepare a little more before the rush, less on quiet days.`);
  }
  // pairs to sell as a combo
  if (r.pairs?.length) {
    const pr = r.pairs[0];
    add(
      'tip',
      'items',
      `Often ordered together: ${pr.items.join(' + ')}`,
      `${pr.orders} orders had both. A combo at a small discount can lift the average order.`,
    );
  }
  // dine-in / takeaway
  const sv = (r.services || []).filter(x => x.orders);
  if (sv.length >= 2) {
    const [s1] = [...sv].sort((x, y) => y.orders - x.orders);
    add('info', 'service', `${s1.name} is the most common`, sv.map(x => `${x.name} ${Math.round((x.orders / r.collected) * 100)}%`).join(' · ') + '.');
  }
  // discounts and feedback
  if (r.discount_paise && r.revenue_paise && r.discount_paise / (r.revenue_paise + r.discount_paise) >= 0.1)
    add(
      'warn',
      'sales',
      `Discounts at ${Math.round((r.discount_paise / (r.revenue_paise + r.discount_paise)) * 100)}% of sales`,
      `${rs(r.discount_paise)} given away. Check the deals still bring extra orders.`,
    );
  const poor = (r.feedback?.items || []).filter(t => t.ratings >= 3 && t.avg < 3)[0];
  if (poor)
    add('warn', 'feedback', `Low ratings: ${poor.name}`, `Average ${poor.avg} / 5 from ${poor.ratings} ratings. Read the comments and check the recipe.`);
  return out;
}

// ---- AI sales summary: the report's numbers (no names, emails or phone numbers) to the campus's AI provider ----
export const AI_SYSTEM = `You are a business analyst for a college canteen in India. You get one period's sales numbers as JSON
(money in rupees). Write for the canteen owner: plain, short sentences, no jargon. Use only the numbers given; never invent
any. Answer with JSON only, in this shape:
{"summary": "2-3 sentences on how the period went",
 "points": ["3 to 6 findings, each with its number: trends, best and weakest items, categories, timing, dine-in vs takeaway"],
 "actions": ["3 to 5 concrete things to do next week: what to stock or prepare, what to promote, combos, pricing, staffing"]}`;
const rsN = p => Math.round(p / 100);
export const aiInput = r => ({
  period: { from: r.from, to: r.to, days: r.span },
  sales: { rupees: rsN(r.revenue_paise), orders: r.collected, avg_order: rsN(r.aov_paise), items_sold: r.items_sold, discounts: rsN(r.discount_paise) },
  before: { rupees: rsN(r.prev.revenue_paise), orders: r.prev.collected, avg_order: rsN(r.prev.aov_paise), items_sold: r.prev.items_sold },
  top_items: r.items_all
    .slice(0, 12)
    .map(e => ({ name: e.name, category: e.category, qty: e.qty, rupees: rsN(e.paise), share_pct: e.share, qty_before: r.prev.items?.[e.name] || 0 })),
  least_items: r.least.slice(0, 5).map(e => ({ name: e.name, qty: e.qty })),
  unsold: r.unsold.slice(0, 10).map(u => u.name),
  categories: r.categories.map(c => ({ name: c.category, rupees: rsN(c.paise), qty: c.qty, share_pct: c.share, best: c.best })),
  service: r.services.map(x => ({ type: x.name, orders: x.orders, rupees: rsN(x.paise) })),
  busy_hours: r.hours.map(h => ({ hour: h.hour, orders: h.orders })),
  weekdays: r.weekdays.filter(w => w.days).map(w => ({ day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][w.dow], days: w.days, rupees: rsN(w.paise) })),
  bought_together: r.pairs,
  low_rated: (r.feedback?.items || []).filter(t => t.avg < 3.5).map(t => ({ name: t.name, avg: t.avg, ratings: t.ratings })),
});
export const parseAi = text => {
  try {
    const t = String(text || ''),
      j = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)),
      list = v =>
        Array.isArray(v)
          ? v
              .filter(x => typeof x === 'string' && x.trim())
              .map(x => x.trim().slice(0, 300))
              .slice(0, 6)
          : [];
    if (typeof j.summary !== 'string' || !j.summary.trim()) return null;
    return { summary: j.summary.trim().slice(0, 600), points: list(j.points), actions: list(j.actions) };
  } catch {
    return null;
  }
};
