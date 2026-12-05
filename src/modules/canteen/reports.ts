import { all } from '../../db.ts';
import { DEAL_KINDS, addDays, dayOf, payOf, tokenLabel } from './core.ts';
import { S, wrap } from './ctx.ts';
import { needCan } from './access.ts';
import { pub } from './kit.ts';
import { AI_SYSTEM, aiInput, insightsOf, parseAi } from './insights.ts';
import { aiAsk } from '../../lib/ai-hook.ts';

// how each order was served: at a table, taken away from the counter, picked up after ordering online, or delivered
export const SERVICES = [
  ['dine_in', 'Dine-in'],
  ['takeaway', 'Takeaway'],
  ['pickup', 'Pickup (online)'],
  ['delivery', 'Delivery'],
];
export const serviceOf = o =>
  o.service === 'dine_in' ? 'dine_in' : o.fulfil === 'delivery' || o.service === 'delivery' ? 'delivery' : o.channel === 'counter' ? 'takeaway' : 'pickup';
const MAX_SPAN = 366;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
// the period a report covers: a named range, or from–to (at most a year; the two ends swap if given backwards)
export function rangeOf(q, today) {
  const ym = today.slice(0, 7),
    monthStart = ym + '-01',
    lastMonthEnd = addDays(monthStart, -1);
  const named = {
    day: [today, today],
    yesterday: [addDays(today, -1), addDays(today, -1)],
    week: [addDays(today, -6), today],
    month: [addDays(today, -29), today],
    quarter: [addDays(today, -89), today],
    this_month: [monthStart, today],
    last_month: [lastMonthEnd.slice(0, 7) + '-01', lastMonthEnd],
  }[q.range];
  if (named) return { from: named[0], to: named[1] };
  let from = YMD.test(q.from || '') ? q.from : addDays(today, -6),
    to = YMD.test(q.to || '') ? q.to : today;
  if (from > to) [from, to] = [to, from];
  if (to > today) to = today;
  if (from > to) from = to;
  if (daysBetween(from, to) >= MAX_SPAN) from = addDays(to, -(MAX_SPAN - 1));
  return { from, to };
}
// Monday of the week a day falls in
const weekOf = d => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
const bucket = (days, key) =>
  Object.values(
    days.reduce((m, x) => {
      const k = key(x.day),
        e = (m[k] ||= { key: k, from: x.day, to: x.day, orders: 0, paise: 0 });
      e.to = x.day;
      e.orders += x.orders;
      e.paise += x.paise;
      return m;
    }, {} as Obj),
  );

// the sales report for a campus over a period (also read by the insights and the AI summary)
export async function salesReport(a, tenantId, query) {
  const today = dayOf(a.tenant.timezone);
  const { from, to } = rangeOf(query, today), // worked out on the campus's own calendar
    span = daysBetween(from, to) + 1,
    prevFrom = addDays(from, -span),
    prevTo = addDays(from, -1);
  const rows = await all('SELECT * FROM canteen_orders WHERE tenant_id=? AND day>=? AND day<=? ORDER BY day, token_no', tenantId, from, to);
  const rt = await all(
    'SELECT r.*, o.token_no, o.name FROM canteen_ratings r JOIN canteen_orders o ON o.id=r.order_id WHERE r.tenant_id=? AND r.day>=? AND r.day<=? ORDER BY r.created_at DESC',
    tenantId,
    from,
    to,
  );
  const byItem: Obj = {};
  for (const r of rt) {
    const e = (byItem[r.item_name] ||= { name: r.item_name, n: 0, sum: 0, low: 0 });
    e.n++;
    e.sum += r.stars;
    if (r.stars <= 2) e.low++;
  }
  const feedback = {
    count: rt.length,
    orders: new Set(rt.map(r => r.order_id)).size,
    avg: rt.length ? Math.round((rt.reduce((x, r) => x + r.stars, 0) / rt.length) * 10) / 10 : null,
    items: Object.values(byItem)
      .map(e => ({ name: e.name, ratings: e.n, avg: Math.round((e.sum / e.n) * 10) / 10, low: e.low }))
      .sort((x, y) => x.avg - y.avg || y.ratings - x.ratings),
    comments: rt
      .filter(r => r.comment)
      .slice(0, 20)
      .map(r => ({ item: r.item_name, stars: r.stars, comment: r.comment, token: tokenLabel(r.token_no), name: r.name, day: r.day })),
    notes: rows
      .filter(o => o.feedback_note)
      .sort((x, y) => (y.rated_at || '').localeCompare(x.rated_at || ''))
      .slice(0, 20)
      .map(o => ({ note: o.feedback_note, token: tokenLabel(o.token_no), name: o.name, day: o.day })),
  };
  const done = rows.filter(o => o.status === 'collected'),
    items: Obj = {},
    cats: Obj = {},
    hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, orders: 0, paise: 0 })),
    kinds: Obj = {};
  const catNow = Object.fromEntries(
    (await all('SELECT i.id, c.name FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=?', tenantId)).map(r => [
      r.id,
      r.name,
    ]),
  );
  const hourOf = iso =>
    +new Intl.DateTimeFormat('en-GB', { timeZone: a.tenant.timezone || 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
  let discount = 0;
  const services = Object.fromEntries(SERVICES.map(([k, name]) => [k, { service: k, name, orders: 0, paise: 0, qty: 0 }]));
  for (const o of done) {
    const sv = services[serviceOf(o)];
    sv.orders++;
    sv.paise += o.total_paise;
    const h = hours[hourOf(o.created_at)];
    h.orders++;
    h.paise += o.total_paise;
    for (const it of JSON.parse(o.items)) {
      const e = (items[it.name] ||= {
        id: it.id,
        name: it.name,
        category: it.category || catNow[it.id] || 'No category',
        qty: 0,
        paise: 0,
        discount_paise: 0,
        orders: 0,
      });
      e.qty += it.qty;
      e.orders++;
      sv.qty += it.qty;
      e.paise += it.qty * it.price_paise;
      const c = (cats[e.category] ||= { category: e.category, qty: 0, paise: 0, names: new Set<any>() });
      c.names.add(it.name);
      c.qty += it.qty;
      c.paise += it.qty * it.price_paise;
      if (it.mrp_paise) {
        const off = (it.mrp_paise - it.price_paise) * it.qty;
        discount += off;
        e.discount_paise += off;
        const k = (kinds[it.deal] ||= { kind: it.deal, name: DEAL_KINDS[it.deal] || it.deal, qty: 0, paise: 0, discount_paise: 0 });
        k.qty += it.qty;
        k.paise += it.qty * it.price_paise;
        k.discount_paise += off;
      }
    }
  }
  const per: Obj = {};
  for (const o of done) if (o.email) per[o.email] = (per[o.email] || 0) + 1;
  const days: any[] = [];
  for (let d = from; d <= to && days.length < MAX_SPAN; d = addDays(d, 1)) {
    const x = done.filter(o => o.day === d);
    days.push({
      day: d,
      orders: x.length,
      paise: x.reduce((s, o) => s + o.total_paise, 0),
      rejected: rows.filter(o => o.day === d && o.status === 'rejected').length,
    });
  }
  const itemsSold = Object.values(items).reduce((x, e) => x + e.qty, 0),
    salesAll = Object.values(items).reduce((x, e) => x + e.paise, 0) || 1,
    ranked = Object.values(items)
      .map(e => ({ ...e, avg_paise: e.qty ? Math.round(e.paise / e.qty) : 0, share: Math.round((e.paise / salesAll) * 1000) / 10 }))
      .sort((x, y) => y.paise - x.paise || y.qty - x.qty),
    soldIds = new Set(ranked.map(e => e.id)),
    soldNames = new Set(ranked.map(e => e.name)),
    unsold = (
      await all(
        'SELECT i.id, i.name, c.name category FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.active=1 ORDER BY c.sort_order, i.sort_order, i.name',
        tenantId,
      )
    )
      .filter(i => !soldIds.has(i.id) && !soldNames.has(i.name))
      .map(i => ({ id: i.id, name: i.name, category: i.category || 'No category' }));
  // the same numbers for the period just before, to show what went up or down
  const prevDone = await all(
      "SELECT total_paise, items, email FROM canteen_orders WHERE tenant_id=? AND day>=? AND day<=? AND status='collected'",
      tenantId,
      prevFrom,
      prevTo,
    ),
    prevSales = prevDone.reduce((x, o) => x + o.total_paise, 0);
  const prev = {
    from: prevFrom,
    to: prevTo,
    collected: prevDone.length,
    revenue_paise: prevSales,
    aov_paise: prevDone.length ? Math.round(prevSales / prevDone.length) : 0,
    items_sold: prevDone.reduce((x, o) => x + JSON.parse(o.items).reduce((y, it) => y + it.qty, 0), 0),
    customers: new Set(prevDone.filter(o => o.email).map(o => o.email)).size,
  };
  const prevItems: Obj = {};
  for (const o of prevDone) for (const it of JSON.parse(o.items)) prevItems[it.name] = (prevItems[it.name] || 0) + it.qty;
  // items bought together: pairs that sit on the same order
  const pairN: Obj = {};
  for (const o of done) {
    const names = [...new Set(JSON.parse(o.items).map(it => it.name))].sort();
    for (let i = 0; i < names.length; i++)
      for (let j = i + 1; j < names.length; j++) pairN[names[i] + '\u0000' + names[j]] = (pairN[names[i] + '\u0000' + names[j]] || 0) + 1;
  }
  const pairs = Object.entries(pairN)
    .filter(([, n]) => n >= 2)
    .sort((x, y) => y[1] - x[1])
    .slice(0, 5)
    .map(([k, n]) => ({ items: k.split('\u0000'), orders: n }));
  const prep = done.filter(o => o.accepted_at && o.ready_at).map(o => (Date.parse(o.ready_at) - Date.parse(o.accepted_at)) / 6e4);
  const revenue = done.reduce((s, o) => s + o.total_paise, 0),
    taken = rows.filter(o => o.pay_status === 'paid' && !['rejected', 'cancelled'].includes(o.status));
  const out: Obj = {
    tz: a.tenant.timezone || 'Asia/Kolkata',
    today,
    from,
    to,
    feedback,
    collected: done.length,
    revenue_paise: revenue,
    aov_paise: done.length ? Math.round(revenue / done.length) : 0,
    discount_paise: discount,
    customers: Object.keys(per).length,
    repeat_customers: Object.values(per).filter(n => n > 1).length,
    pickups: done.filter(o => o.fulfil !== 'delivery').length,
    delivery_fee_paise: done.reduce((s, o) => s + (o.delivery_fee_paise || 0), 0),
    hours: hours.filter(h => h.orders),
    categories: Object.values(cats)
      .map(({ names, ...c }) => ({
        ...c,
        items: names.size,
        share: Math.round((c.paise / salesAll) * 1000) / 10,
        best: ranked.find(e => e.category === c.category)?.name || null,
      }))
      .sort((x, y) => y.paise - x.paise),
    items_all: ranked,
    items_sold: itemsSold,
    least: [...ranked].sort((x, y) => x.qty - y.qty || x.paise - y.paise).slice(0, 8),
    unsold,
    services: Object.values(services),
    weeks: bucket(days, d => weekOf(d)),
    months: bucket(days, d => d.slice(0, 7)),
    span,
    prev: { ...prev, items: prevItems },
    pairs,
    weekdays: [1, 2, 3, 4, 5, 6, 0].map(dow => {
      const x = days.filter(d => new Date(d.day + 'T00:00:00Z').getUTCDay() === dow);
      return { dow, days: x.length, orders: x.reduce((s, d) => s + d.orders, 0), paise: x.reduce((s, d) => s + d.paise, 0) };
    }),
    deals: Object.values(kinds),
    rejected: rows.filter(o => o.status === 'rejected').length,
    cancelled: rows.filter(o => o.status === 'cancelled').length,
    sla: (() => {
      const pr = payOf(a.tenant),
        dl = done.filter(o => o.fulfil === 'delivery' && o.out_at && o.collected_at).map(o => (Date.parse(o.collected_at) - Date.parse(o.out_at)) / 6e4);
      return {
        prep_target: pr.prep_sla_min,
        delivery_target: pr.delivery_sla_min,
        prep_total: prep.length,
        prep_on_time: prep.filter(m => m <= pr.prep_sla_min).length,
        delivery_total: dl.length,
        delivery_on_time: dl.filter(m => m <= pr.delivery_sla_min).length,
        avg_delivery_min: dl.length ? Math.round(dl.reduce((x, y) => x + y, 0) / dl.length) : null,
      };
    })(),
    avg_prep_min: prep.length ? Math.round(prep.reduce((x, y) => x + y, 0) / prep.length) : null,
    reasons: Object.entries(rows.filter(o => o.status === 'rejected').reduce((m, o) => ((m[o.reject_reason] = (m[o.reject_reason] || 0) + 1), m), {} as Obj))
      .map(([reason, count]) => ({ reason, count }))
      .sort((x: any, y: any) => y.count - x.count)
      .slice(0, 8),
    top: Object.values(items)
      .sort((x, y) => y.qty - x.qty)
      .slice(0, 15),
    days,
    cash_paise: taken.filter(o => (o.pay_mode || 'cash') === 'cash').reduce((s, o) => s + o.total_paise, 0),
    upi_paise: taken.filter(o => o.pay_mode === 'upi').reduce((s, o) => s + o.total_paise, 0), // money taken: paid and not refunded, like the cash drawer
    deliveries: done.filter(o => o.fulfil === 'delivery').length,
    not_paid: rows.filter(o => o.reject_reason === 'Not paid in time').length,
    refunds: rows
      .filter(o => o.status === 'rejected' && ['paid', 'claimed'].includes(o.pay_status))
      .map(o => ({ token: tokenLabel(o.token_no), day: o.day, name: o.name, paise: o.total_paise, mode: o.pay_mode, ref: o.upi_ref })),
    channels: ['online', 'counter'].map(c => {
      const x = done.filter(o => (o.channel || 'online') === c);
      return { channel: c, orders: x.length, paise: x.reduce((s, o) => s + o.total_paise, 0) };
    }),
    staff: await (async () => {
      const paid = rows.filter(o => o.pay_status === 'paid' && o.paid_by && o.status !== 'rejected'),
        by: Obj = {};
      for (const o of paid) {
        const e = (by[o.paid_by] ||= { id: o.paid_by, orders: 0, cash_paise: 0, upi_paise: 0, counter: 0 });
        e.orders++;
        e[o.pay_mode === 'upi' ? 'upi_paise' : 'cash_paise'] += o.total_paise;
        if (o.channel === 'counter') e.counter++;
      }
      const names = Object.fromEntries((await all('SELECT id, name FROM users WHERE id = ANY(?::text[])', Object.keys(by))).map(u => [u.id, u.name]));
      return Object.values(by)
        .map(e => ({ ...e, name: names[e.id] || 'Someone' }))
        .sort((x, y) => y.cash_paise + y.upi_paise - (x.cash_paise + x.upi_paise));
    })(),
    reprints: rows.reduce((s, o) => s + Math.max(0, (o.bill_prints || 0) - 1), 0),
  };
  out.insights = insightsOf(out);
  return out;
}

const aiCache = new Map<any, any>(); // campus + period → { at, out }: the same question within 30 minutes is answered from here
const aiDay = new Map<any, any>(); // campus → { day, n }: at most AI_PER_DAY fresh answers a day
const AI_PER_DAY = 20;

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  // ---- reports: collected orders ----
  S.get(
    '/canteen/report',
    wrap(async req => salesReport(await needCan(req, 'reports'), req.tenantId, req.query)),
  );
  // the AI's reading of the same report: a summary, findings and next steps
  S.post(
    '/canteen/report/ai',
    wrap(async req => {
      const a = await needCan(req, 'reports'),
        r = await salesReport(a, req.tenantId, req.body || {});
      if (!r.collected) return { off: 'No collected orders in this period to read' };
      const key = `${req.tenantId}|${r.from}|${r.to}|${r.revenue_paise}|${r.collected}`,
        hit = aiCache.get(key);
      if (hit && Date.now() - hit.at < 30 * 60e3) return { ...hit.out, cached: true };
      const d = aiDay.get(req.tenantId);
      if (d && d.day === r.today && d.n >= AI_PER_DAY) return { off: `The AI summary was asked ${AI_PER_DAY} times today; it is back tomorrow` };
      const res = await aiAsk('canteen', AI_SYSTEM, JSON.stringify(aiInput(r)), 900, parseAi);
      if (!res.value) return { off: res.off || 'The AI did not answer' };
      aiDay.set(req.tenantId, { day: r.today, n: (d && d.day === r.today ? d.n : 0) + 1 });
      const out = { ...res.value, provider: res.provider, from: r.from, to: r.to };
      aiCache.set(key, { at: Date.now(), out });
      if (aiCache.size > 500) aiCache.delete(aiCache.keys().next().value);
      return out;
    }),
  );
  // every order in the period as a spreadsheet (one row per order)
  S.get('/canteen/orders.csv', async (req, res, next) => {
    try {
      const a = await needCan(req, 'reports_csv'),
        today = dayOf(a.tenant.timezone);
      const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : addDays(today, -6),
        to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : today;
      const rows = await all('SELECT * FROM canteen_orders WHERE tenant_id=? AND day>=? AND day<=? ORDER BY day, token_no', req.tenantId, from, to);
      const q = v => {
        const t = String(v ?? '');
        return /[",\n]/.test(t) || /^[=+\-@]/.test(t) ? `"${t.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : t;
      };
      const ist = iso => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: a.tenant.timezone || 'Asia/Kolkata' }) : '');
      const head = [
        'Day',
        'Order',
        'Status',
        'Name',
        'Email',
        'Phone',
        'Items',
        'Qty',
        'Discount (₹)',
        'Delivery fee (₹)',
        'Total (₹)',
        'Payment',
        'Paid',
        'UTR',
        'Pickup / delivery',
        'Deliver to',
        'Placed',
        'Paid at',
        'Ready',
        'Done',
        'Reason',
      ];
      const lines = rows.map(o => {
        const it = JSON.parse(o.items),
          sh = pub(o);
        return [
          o.day,
          tokenLabel(o.token_no),
          sh.status_text,
          o.name,
          o.email,
          o.phone,
          it.map(i => `${i.qty} x ${i.name}`).join('; '),
          it.reduce((n, i) => n + i.qty, 0),
          (it.reduce((n, i) => n + ((i.mrp_paise || i.price_paise) - i.price_paise) * i.qty, 0) / 100).toFixed(2),
          ((o.delivery_fee_paise || 0) / 100).toFixed(2),
          (o.total_paise / 100).toFixed(2),
          o.pay_mode === 'upi' ? 'UPI' : 'Cash',
          o.pay_status === 'paid' ? 'Yes' : 'No',
          o.upi_ref,
          o.fulfil === 'delivery' ? 'Delivery' : 'Pickup',
          o.deliver_to,
          ist(o.created_at),
          ist(o.paid_at),
          ist(o.ready_at),
          ist(o.collected_at || o.closed_at),
          o.reject_reason,
        ]
          .map(q)
          .join(',');
      });
      res
        .set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="canteen-orders-${from}-to-${to}.csv"` })
        .send('\ufeff' + [head.join(','), ...lines].join('\r\n'));
    } catch (e) {
      next(e);
    }
  });
}
