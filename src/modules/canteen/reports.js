import { all } from '../../db.js';
import { DEAL_KINDS, addDays, dayOf, payOf, tokenLabel } from './core.js';
import { S, wrap } from './ctx.js';
import { needCan } from './access.js';
import { pub } from './kit.js';

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  // ---- reports: collected orders ----
  S.get(
    '/canteen/report',
    wrap(async req => {
      const a = await needCan(req, 'reports'),
        today = dayOf(a.tenant.timezone);
      const back = { day: 0, week: 6, month: 29 }[req.query.range]; // a range is worked out on the campus's own calendar
      const from = back != null ? addDays(today, -back) : /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : addDays(today, -6),
        to = back != null ? today : /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : today;
      const rows = await all('SELECT * FROM canteen_orders WHERE tenant_id=? AND day>=? AND day<=? ORDER BY day, token_no', req.tenantId, from, to);
      const rt = await all(
        'SELECT r.*, o.token_no, o.name FROM canteen_ratings r JOIN canteen_orders o ON o.id=r.order_id WHERE r.tenant_id=? AND r.day>=? AND r.day<=? ORDER BY r.created_at DESC',
        req.tenantId,
        from,
        to,
      );
      const byItem = {};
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
        items = {},
        cats = {},
        hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, orders: 0, paise: 0 })),
        kinds = {};
      const catNow = Object.fromEntries(
        (await all('SELECT i.id, c.name FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=?', req.tenantId)).map(
          r => [r.id, r.name],
        ),
      );
      const hourOf = iso =>
        +new Intl.DateTimeFormat('en-GB', { timeZone: a.tenant.timezone || 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
      let discount = 0;
      for (const o of done) {
        const h = hours[hourOf(o.created_at)];
        h.orders++;
        h.paise += o.total_paise;
        for (const it of JSON.parse(o.items)) {
          const e = (items[it.name] ||= { name: it.name, category: it.category || catNow[it.id] || 'No category', qty: 0, paise: 0, discount_paise: 0 });
          e.qty += it.qty;
          e.paise += it.qty * it.price_paise;
          const c = (cats[e.category] ||= { category: e.category, qty: 0, paise: 0 });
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
      const per = {};
      for (const o of done) if (o.email) per[o.email] = (per[o.email] || 0) + 1;
      const days = [];
      for (let d = from; d <= to && days.length < 92; d = addDays(d, 1)) {
        const x = done.filter(o => o.day === d);
        days.push({
          day: d,
          orders: x.length,
          paise: x.reduce((s, o) => s + o.total_paise, 0),
          rejected: rows.filter(o => o.day === d && o.status === 'rejected').length,
        });
      }
      const prep = done.filter(o => o.accepted_at && o.ready_at).map(o => (Date.parse(o.ready_at) - Date.parse(o.accepted_at)) / 6e4);
      const revenue = done.reduce((s, o) => s + o.total_paise, 0),
        taken = rows.filter(o => o.pay_status === 'paid' && !['rejected', 'cancelled'].includes(o.status));
      return {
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
        categories: Object.values(cats).sort((x, y) => y.paise - x.paise),
        items_all: Object.values(items).sort((x, y) => y.paise - x.paise),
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
        reasons: Object.entries(rows.filter(o => o.status === 'rejected').reduce((m, o) => ((m[o.reject_reason] = (m[o.reject_reason] || 0) + 1), m), {}))
          .map(([reason, count]) => ({ reason, count }))
          .sort((x, y) => y.count - x.count)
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
            by = {};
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
