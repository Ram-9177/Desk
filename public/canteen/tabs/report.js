import { donut, hbars, ls, rupees } from '../core.js';
import { delta, lineChart, shareBar } from '../charts.js';

// ---- Reports: a sales dashboard. Pick a period; read it as an overview, item by item, by category, by service (dine-in,
// takeaway…), as insights (and an AI summary when the campus has an AI provider), or the day-to-day operations numbers.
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
const KIND_ICON = { up: '📈', down: '📉', tip: '💡', warn: '⚠️', info: 'ℹ️' };
const dd = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const span = (a, b) => (a === b ? dd(a) : `${dd(a)} – ${dd(b)}`);

export async function report(pg) {
  const { I, api, can, draw, esc, head, main, toast, wire } = pg;
  const sel = { range: 'week', ...ls.get('canteen-range2', {}) },
    view = VIEWS.some(v => v[0] === ls.get('canteen-rview', '')) ? ls.get('canteen-rview', '') : 'overview',
    group = ls.get('canteen-rgroup', 'day');
  const qs = sel.range === 'custom' && sel.from && sel.to ? `from=${sel.from}&to=${sel.to}` : `range=${sel.range === 'custom' ? 'week' : sel.range}`;
  const r = await api(`/canteen/report?${qs}`),
    invR = view === 'ops' ? await api(`/canteen/inventory/report?from=${r.from}&to=${r.to}`).catch(() => null) : null; // owners and managers see the inventory too
  const p = r.prev,
    svc = r.services.filter(x => x.orders),
    kpi = (label, val, d, sub = '') =>
      `<div class="card cn-kpi"><span class="muted small">${label}</span><b>${val}</b><span class="small">${d}${sub}</span></div>`;

  // ---- each view ----
  const overview = () => {
    const pts =
      group === 'week'
        ? r.weeks.map(w => ({ label: dd(w.from), value: w.paise / 100, title: `Week of ${dd(w.from)}: ${rupees(w.paise)} · ${w.orders} orders` }))
        : group === 'month'
          ? r.months.map(m => ({
              label: new Date(m.key + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' }),
              value: m.paise / 100,
              title: `${m.key}: ${rupees(m.paise)} · ${m.orders} orders`,
            }))
          : r.days.map(d => ({ label: d.day.slice(8), value: d.paise / 100, title: `${dd(d.day)}: ${rupees(d.paise)} · ${d.orders} orders` }));
    return `<div class="cn-kpis cn-kpis6">
        ${kpi('Sales', rupees(r.revenue_paise), delta(r.revenue_paise, p.revenue_paise))}
        ${kpi('Orders', r.collected, delta(r.collected, p.collected))}
        ${kpi('Avg. order', rupees(r.aov_paise), delta(r.aov_paise, p.aov_paise))}
        ${kpi('Items sold', r.items_sold, delta(r.items_sold, p.items_sold))}
        ${kpi('Customers', r.customers, delta(r.customers, p.customers), ` <span class="muted">· ${r.repeat_customers} came back</span>`)}
        ${kpi('Discounts', rupees(r.discount_paise), '', r.revenue_paise ? ` <span class="muted">${Math.round((r.discount_paise / (r.revenue_paise + r.discount_paise || 1)) * 100)}% of sales</span>` : '')}
      </div>
      <p class="muted small cn-vs">Arrows compare with ${span(p.from, p.to)}.</p>
      <div class="card cn-trend"><div class="cn-ch"><b>Sales trend</b><span class="cn-seg" role="group" aria-label="Group by">${[
        ['day', 'Daily'],
        ['week', 'Weekly'],
        ['month', 'Monthly'],
      ]
        .map(([k, l]) => `<button type="button" class="tab ${group === k ? 'on' : ''}" data-grp="${k}" aria-pressed="${group === k}">${l}</button>`)
        .join('')}</span></div>${lineChart(pts, { esc, width: main.clientWidth - 40 })}</div>
      ${
        r.insights.length
          ? `<div class="card cn-ins-top"><div class="cn-ch"><b>Insights</b><button type="button" class="linkbtn" data-view="insights">All insights ${I('chev', 14)}</button></div>${r.insights
              .slice(0, 3)
              .map(
                i =>
                  `<div class="cn-ins ${i.kind}"><span aria-hidden="true">${KIND_ICON[i.kind]}</span><div><b>${esc(i.title)}</b><div class="muted small">${esc(i.text)}</div></div></div>`,
              )
              .join('')}</div>`
          : ''
      }
      <div class="cn-two">${hbars(
        'Best sellers <span class="muted small">by quantity</span>',
        [...r.items_all]
          .sort((x, y) => y.qty - x.qty)
          .slice(0, 6)
          .map(t => [esc(t.name), t.qty, `${t.qty} · ${rupees(t.paise)}`]),
        'No collected orders yet.',
      )}${hbars(
        'Least sellers <span class="muted small">of those sold</span>',
        r.least.slice(0, 6).map(t => [esc(t.name), t.qty, `${t.qty} · ${rupees(t.paise)}`]),
        'No collected orders yet.',
      )}</div>
      <div class="cn-three">${donut(
        'Sales by category',
        r.categories.slice(0, 6).map(c => [esc(c.category), c.paise, rupees(c.paise)]),
      )}${donut(
        'Dine-in & takeaway',
        svc.map(x => [x.name, x.orders, x.orders]),
      )}${donut('Payment mix', [
        ['Cash', r.cash_paise, rupees(r.cash_paise)],
        ['UPI', r.upi_paise, rupees(r.upi_paise)],
      ])}</div>
      ${
        r.hours.length
          ? `<div class="card"><b>Busy hours</b> <span class="muted small">orders by time placed</span><div class="cn-bars">${(() => {
              const hm = Math.max(1, ...r.hours.map(h => h.orders));
              return r.hours
                .map(
                  h =>
                    `<div title="${h.hour}:00 – ${h.orders} orders, ${rupees(h.paise)}"><em>${h.orders}</em><i class="hr" style="height:${Math.round((h.orders / hm) * 100)}%"></i><span>${h.hour}:00</span></div>`,
                )
                .join('');
            })()}</div></div>`
          : ''
      }`;
  };

  const items = () => {
    const cats = [...new Set(r.items_all.map(e => e.category))].sort();
    return `<div class="card"><div class="cn-ch"><b>Item-wise sales</b><span class="muted small">${r.items_all.length} items sold · ${r.items_sold} plates · ${rupees(r.revenue_paise)}</span></div>
      <div class="cn-fsel cn-itf"><label><span>Search</span><input type="search" id="rits" placeholder="Item name" autocomplete="off"></label>
        <label><span>Category</span><select id="ritc"><option value="">All categories</option>${cats.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>
        <label><span>Sort by</span><select id="ritsort"><option value="paise">Sales: high to low</option><option value="qty">Quantity: high to low</option><option value="qtyl">Quantity: low to high</option><option value="avg">Avg. price: high to low</option><option value="name">Name: A to Z</option></select></label>
        <button type="button" class="btn soft" id="ritcsv">${I('download', 15)} Download (CSV)</button></div>
      <div class="cn-tscroll"><table class="cn-itab cn-rtab"><thead><tr><th>#</th><th>Item</th><th>Category</th><th class="n">Qty</th><th class="n">Sales</th><th class="n">Avg. price</th><th class="n">Orders</th><th>Share</th><th class="n">vs before</th></tr></thead><tbody id="ritb"></tbody>
      <tfoot><tr><td></td><td colspan="2"><b>Total</b></td><td class="n"><b id="ritq"></b></td><td class="n"><b id="ritp"></b></td><td colspan="4"></td></tr></tfoot></table></div></div>
      ${
        r.unsold.length
          ? `<div class="card"><b>Not sold in this period</b> <span class="muted small">${r.unsold.length} item${r.unsold.length === 1 ? '' : 's'} on the menu</span><div class="cn-unsold">${r.unsold.map(u => `<span class="cn-chip ro">${esc(u.name)} <span class="muted">· ${esc(u.category)}</span></span>`).join('')}</div></div>`
          : ''
      }`;
  };
  const wireItems = () => {
    const tb = document.getElementById('ritb');
    if (!tb) return;
    const st = ls.get('canteen-ritems', { q: '', c: '', s: 'paise' }),
      qi = document.getElementById('rits'),
      ci = document.getElementById('ritc'),
      si = document.getElementById('ritsort');
    qi.value = st.q || '';
    ci.value = st.c || '';
    si.value = st.s || 'paise';
    let shown = [];
    const fill = () => {
      Object.assign(st, { q: qi.value, c: ci.value, s: si.value });
      ls.set('canteen-ritems', st);
      const q = st.q.trim().toLowerCase(),
        cmp = {
          paise: (a, b) => b.paise - a.paise,
          qty: (a, b) => b.qty - a.qty,
          qtyl: (a, b) => a.qty - b.qty,
          avg: (a, b) => b.avg_paise - a.avg_paise,
          name: (a, b) => a.name.localeCompare(b.name),
        }[st.s];
      shown = r.items_all.filter(e => (!q || e.name.toLowerCase().includes(q)) && (!st.c || e.category === st.c)).sort(cmp);
      tb.innerHTML =
        shown
          .map(
            (e, i) =>
              `<tr><td class="muted">${i + 1}</td><td><b>${esc(e.name)}</b></td><td>${esc(e.category)}</td><td class="n">${e.qty}</td><td class="n">${rupees(e.paise)}</td><td class="n">${rupees(e.avg_paise)}</td><td class="n">${e.orders}</td><td>${shareBar(e.share)} <span class="small">${e.share}%</span></td><td class="n">${delta(e.qty, p.items?.[e.name] || 0)}</td></tr>`,
          )
          .join('') || '<tr><td colspan="9" class="muted">Nothing matches.</td></tr>';
      document.getElementById('ritq').textContent = shown.reduce((s, e) => s + e.qty, 0);
      document.getElementById('ritp').textContent = rupees(shown.reduce((s, e) => s + e.paise, 0));
    };
    qi.oninput = ci.onchange = si.onchange = fill;
    fill();
    document.getElementById('ritcsv').onclick = () => {
      const cell = v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v)),
        safe = v => (/^[=+\-@\t\r]/.test(String(v)) ? "'" + v : v); // never a formula in a spreadsheet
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
  };

  const categories = () => `<div class="cn-two">${hbars(
    'Sales by category',
    r.categories.map(c => [esc(c.category), c.paise, rupees(c.paise)]),
    'No collected orders yet.',
  )}${hbars(
    'Quantity by category',
    [...r.categories].sort((a, b) => b.qty - a.qty).map(c => [esc(c.category), c.qty, c.qty]),
    'No collected orders yet.',
  )}</div>
    <div class="card"><b>Category-wise report</b><div class="cn-tscroll"><table class="cn-itab cn-rtab"><thead><tr><th>Category</th><th class="n">Items sold</th><th class="n">Qty</th><th class="n">Sales</th><th class="n">Avg. per plate</th><th>Share</th><th>Best seller</th></tr></thead><tbody>${
      r.categories
        .map(
          c =>
            `<tr><td><b>${esc(c.category)}</b></td><td class="n">${c.items}</td><td class="n">${c.qty}</td><td class="n">${rupees(c.paise)}</td><td class="n">${rupees(c.qty ? Math.round(c.paise / c.qty) : 0)}</td><td>${shareBar(c.share)} <span class="small">${c.share}%</span></td><td>${esc(c.best || '—')}</td></tr>`,
        )
        .join('') || '<tr><td colspan="7" class="muted">No collected orders yet.</td></tr>'
    }</tbody></table></div></div>
    ${r.categories
      .map(c => {
        const list = r.items_all.filter(e => e.category === c.category);
        return `<details class="card cn-catd"><summary><b>${esc(c.category)}</b> <span class="muted small">${list.length} items · ${rupees(c.paise)}</span></summary><table class="cn-itab cn-rtab"><tbody>${list
          .map(
            e =>
              `<tr><td>${esc(e.name)}</td><td class="n">${e.qty}</td><td class="n">${rupees(e.paise)}</td><td>${shareBar(c.paise ? Math.round((e.paise / c.paise) * 100) : 0)}</td></tr>`,
          )
          .join('')}</tbody></table></details>`;
      })
      .join('')}`;

  const service = () => {
    const tot = r.collected || 1;
    return `<div class="cn-kpis">${r.services
      .map(
        x =>
          `<div class="card cn-kpi"><span class="muted small">${esc(x.name)}</span><b>${rupees(x.paise)}</b><span class="small">${x.orders} orders · ${Math.round((x.orders / tot) * 100)}% · avg ${rupees(x.orders ? Math.round(x.paise / x.orders) : 0)}</span></div>`,
      )
      .join('')}</div>
      <div class="cn-two">${donut(
        'Orders',
        svc.map(x => [x.name, x.orders, x.orders]),
      )}${donut(
        'Sales',
        svc.map(x => [x.name, x.paise, rupees(x.paise)]),
      )}</div>
      <div class="card"><b>Dine-in &amp; takeaway report</b><div class="cn-tscroll"><table class="cn-itab cn-rtab"><thead><tr><th>Service</th><th class="n">Orders</th><th class="n">Items</th><th class="n">Sales</th><th class="n">Avg. order</th><th>Share of orders</th></tr></thead><tbody>${r.services
        .map(
          x =>
            `<tr><td><b>${esc(x.name)}</b></td><td class="n">${x.orders}</td><td class="n">${x.qty}</td><td class="n">${rupees(x.paise)}</td><td class="n">${rupees(x.orders ? Math.round(x.paise / x.orders) : 0)}</td><td>${shareBar(Math.round((x.orders / tot) * 100))} <span class="small">${Math.round((x.orders / tot) * 100)}%</span></td></tr>`,
        )
        .join('')}</tbody></table></div><p class="muted small">Dine-in and takeaway are counter sales; pickup and delivery are online orders.</p></div>`;
  };

  const insights =
    () => `<div class="card cn-ai" id="cnai"><div class="cn-ch"><b>✨ AI summary</b><button type="button" class="btn primary" id="cnaib">Write an AI summary</button></div>
      <div class="muted small" id="cnaio">The AI reads this period's numbers (no names or contact details) and writes a short summary with next steps. It uses the AI provider set up on the Mail desk.</div></div>
    <div class="card"><b>Smart insights</b> <span class="muted small">${span(r.from, r.to)} against ${span(p.from, p.to)}</span>${
      r.insights
        .map(
          i =>
            `<div class="cn-ins ${i.kind}"><span aria-hidden="true">${KIND_ICON[i.kind]}</span><div><b>${esc(i.title)}</b><div class="muted small">${esc(i.text)}</div></div></div>`,
        )
        .join('') || '<p class="muted small">No insights for this period.</p>'
    }</div>
    ${
      r.pairs.length
        ? `<div class="card"><b>Often ordered together</b> <span class="muted small">combo ideas</span>${r.pairs.map(x => `<div class="cn-item"><span>${x.items.map(esc).join(' + ')}</span><b>${x.orders} orders</b></div>`).join('')}</div>`
        : ''
    }
    ${
      r.weekdays.some(w => w.days && w.orders)
        ? hbars(
            'Average sales by weekday',
            r.weekdays
              .filter(w => w.days)
              .map(w => [['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][w.dow], w.paise / w.days, rupees(Math.round(w.paise / w.days))]),
            '',
          )
        : ''
    }`;
  const wireAi = () => {
    const b = document.getElementById('cnaib');
    if (!b) return;
    b.onclick = async () => {
      const out = document.getElementById('cnaio');
      b.disabled = true;
      b.textContent = 'Reading the numbers…';
      try {
        const a = await api('/canteen/report/ai', { method: 'POST', body: sel.range === 'custom' ? { from: r.from, to: r.to } : { range: sel.range } });
        if (a.off) out.innerHTML = `<p>${esc(a.off)}</p>`;
        else
          out.innerHTML = `<p class="cn-ais">${esc(a.summary)}</p>${a.points.length ? `<b>What the numbers say</b><ul>${a.points.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${a.actions.length ? `<b>Next steps</b><ul>${a.actions.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}<p class="muted small">Written by ${esc(a.provider || 'the AI')}${a.cached ? ' (a few minutes ago)' : ''}. Check before acting on it.</p>`;
      } catch (e) {
        toast(e.message);
      }
      b.disabled = false;
      b.textContent = 'Write again';
    };
  };

  const ops = () => `<div class="cn-kpis">${[
    ['Counter sales', rupees(r.channels.find(c => c.channel === 'counter').paise)],
    ['Online sales', rupees(r.channels.find(c => c.channel === 'online').paise)],
    ['Cash taken', rupees(r.cash_paise)],
    ['UPI taken', rupees(r.upi_paise)],
    ['Pickups', r.pickups],
    ['Deliveries', r.deliveries],
    ['Bill reprints', r.reprints],
    ['Not paid in time', r.not_paid],
    [
      'Kitchen on time',
      r.sla.prep_total ? `${Math.round((r.sla.prep_on_time / r.sla.prep_total) * 100)}% <small class="muted">≤ ${r.sla.prep_target} min</small>` : '—',
    ],
    [
      'Delivery on time',
      r.sla.delivery_total
        ? `${Math.round((r.sla.delivery_on_time / r.sla.delivery_total) * 100)}% <small class="muted">≤ ${r.sla.delivery_target} min</small>`
        : '—',
    ],
    ['Avg. prep time', r.avg_prep_min == null ? '—' : r.avg_prep_min + ' min'],
    ['Avg. delivery time', r.sla.avg_delivery_min == null ? '—' : r.sla.avg_delivery_min + ' min'],
    ['Rejected', r.rejected],
    ['Cancelled', r.cancelled],
  ]
    .map(([l, v]) => `<div class="card"><span class="muted small">${l}</span><b>${v}</b></div>`)
    .join('')}</div>
    ${can.reports_csv ? `<p class="row"><button class="btn soft" id="cncsv">${I('download', 16)} Download orders (CSV)</button></p>` : ''}
    <div class="cn-three">${donut(
      'Online vs counter',
      r.channels.map(c => [c.channel === 'counter' ? 'Counter (walk-in)' : 'Online', c.paise, rupees(c.paise)]),
    )}${donut('Pickup vs delivery', [
      ['Pickup', r.pickups, r.pickups],
      ['Delivery', r.deliveries, r.deliveries],
    ])}${donut('Order outcomes', [
      ['Collected', r.collected, r.collected],
      ['Rejected', r.rejected, r.rejected],
      ['Cancelled / not paid', r.cancelled, r.cancelled],
    ])}</div>
    ${invR && invR.rows.length ? `<div class="card"><b>Inventory · bought, used and wasted</b><div class="muted small">${rupees(invR.bought_paise)} bought · ${rupees(invR.waste_paise)} wasted</div><div class="cn-tscroll"><table class="cn-itab"><thead><tr><th>Item</th><th>In</th><th>Used</th><th>Wasted</th><th>Bought</th></tr></thead><tbody>${invR.rows.map(x => `<tr><td>${esc(x.item)}</td><td>${x.in} ${esc(x.unit)}</td><td>${x.use}</td><td>${x.waste}</td><td>${rupees(x.bought_paise)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
    <div class="card"><b>Cash drawer by staff</b><div class="muted small">Payments each person confirmed (counter sales and online orders), without refunded orders: match against the cash drawer and the UPI app.</div>
      <div class="cn-tscroll"><table class="cn-itab"><thead><tr><th>Staff</th><th>Orders</th><th>Counter</th><th>Cash</th><th>UPI</th></tr></thead><tbody>${r.staff.map(x => `<tr><td>${esc(x.name)}</td><td>${x.orders}</td><td>${x.counter}</td><td>${rupees(x.cash_paise)}</td><td>${rupees(x.upi_paise)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No payments yet.</td></tr>'}</tbody></table></div></div>
    <div class="cn-two"><div class="card"><b>Deals</b>${r.deals.map(t => `<div class="cn-item"><span>${esc(t.name)}</span><span><b>${t.qty}</b> sold <span class="muted small">· ${rupees(t.paise)} · −${rupees(t.discount_paise)}</span></span></div>`).join('') || '<p class="muted small">No deals sold in this period.</p>'}</div>
      <div class="card"><b>Why orders were rejected</b>${r.reasons.map(t => `<div class="cn-item"><span>${esc(t.reason)}</span><b>${t.count}</b></div>`).join('') || '<p class="muted small">None.</p>'}</div></div>
    ${(() => {
      const fb = r.feedback;
      if (!fb) return '';
      const st = n => `<span class="cn-stars ro" aria-label="${n} of 5">${'★'.repeat(Math.round(n))}<i>${'★'.repeat(5 - Math.round(n))}</i></span>`;
      return `<div class="card"><b>Student feedback</b> <span class="muted small">${fb.count ? `${fb.count} rating${fb.count === 1 ? '' : 's'} on ${fb.orders} order${fb.orders === 1 ? '' : 's'} · average <b>${fb.avg}</b> / 5` : 'Students rate each item after they collect their order (the email has a link).'}</span>
        ${fb.items.length ? `<div class="cn-tscroll"><table class="cn-itab"><thead><tr><th>Item</th><th>Average</th><th>Ratings</th><th>1–2 stars</th></tr></thead><tbody>${fb.items.map(t => `<tr><td>${esc(t.name)}</td><td>${st(t.avg)} ${t.avg}</td><td>${t.ratings}</td><td>${t.low ? `<b class="err">${t.low}</b>` : '0'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small">No ratings in this period yet.</p>'}
        ${fb.comments.length || fb.notes.length ? `<details><summary class="muted small">Comments (${fb.comments.length + fb.notes.length})</summary>${fb.comments.map(c => `<div class="cn-fb-c">${st(c.stars)} <b>${esc(c.item)}</b> “${esc(c.comment)}” <span class="muted small">· ${esc(c.name)} ${c.token} · ${c.day}</span></div>`).join('')}${fb.notes.map(c => `<div class="cn-fb-c"><b>Note</b> “${esc(c.note)}” <span class="muted small">· ${esc(c.name)} ${c.token} · ${c.day}</span></div>`).join('')}</details>` : ''}</div>`;
    })()}
    ${r.refunds.length ? `<div class="card"><b>Refunds to give</b><div class="muted small">Paid orders that were then rejected: hand the money back at the counter.</div>${r.refunds.map(x => `<div class="cn-item"><span><span class="cn-tk sm">${x.token}</span> ${esc(x.name)} · ${esc(x.day)} · ${x.mode === 'upi' ? 'UPI ' + esc(x.ref || '') : 'Cash'}</span><b>${rupees(x.paise)}</b></div>`).join('')}</div>` : ''}`;

  main.innerHTML = `${head()}<div class="cn-rhead">
      <div class="tabs cn-ranges" role="group" aria-label="Period">${RANGES.map(([k, l]) => `<button type="button" class="tab ${sel.range === k ? 'on' : ''}" data-rr="${k}" aria-pressed="${sel.range === k}">${l}</button>`).join('')}</div>
      <form class="cn-custom" id="cnrc" ${sel.range === 'custom' ? '' : 'hidden'}><label>From<input type="date" name="from" value="${esc(r.from)}" max="${esc(r.today)}" required></label><label>To<input type="date" name="to" value="${esc(r.to)}" max="${esc(r.today)}" required></label><button class="btn soft">Show</button></form>
      <div class="cn-period"><b>${span(r.from, r.to)}</b> <span class="muted small">· ${r.span} day${r.span === 1 ? '' : 's'} · ${rupees(r.revenue_paise)} from ${r.collected} orders</span></div>
    </div>
    <div class="tabs cn-rviews" role="tablist">${VIEWS.map(([k, l]) => `<button type="button" role="tab" class="tab ${view === k ? 'on' : ''}" aria-selected="${view === k}" data-view="${k}">${l}</button>`).join('')}</div>
    <div class="cn-rbody">${{ overview, items, categories, service, insights, ops }[view]()}</div>`;
  wire();
  main.querySelectorAll('[data-rr]').forEach(
    b =>
      (b.onclick = () => {
        if (b.dataset.rr === 'custom') {
          sel.range = 'custom';
          sel.from ||= r.from;
          sel.to ||= r.to;
        } else Object.assign(sel, { range: b.dataset.rr, from: '', to: '' });
        ls.set('canteen-range2', sel);
        draw();
      }),
  );
  const cf = document.getElementById('cnrc');
  cf.onsubmit = e => {
    e.preventDefault();
    ls.set('canteen-range2', { range: 'custom', from: cf.from.value, to: cf.to.value });
    draw();
  };
  main.querySelectorAll('[data-view]').forEach(
    b =>
      (b.onclick = () => {
        ls.set('canteen-rview', b.dataset.view);
        draw();
      }),
  );
  main.querySelectorAll('[data-grp]').forEach(
    b =>
      (b.onclick = () => {
        ls.set('canteen-rgroup', b.dataset.grp);
        draw();
      }),
  );
  wireItems();
  wireAi();
  const csvb = document.getElementById('cncsv');
  if (csvb)
    csvb.onclick = async () => {
      try {
        const res = await api(`/canteen/orders.csv?from=${r.from}&to=${r.to}`, { raw: true });
        if (!res.ok) throw new Error('Could not download');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await res.blob());
        a.download = `canteen-orders-${r.from}-to-${r.to}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      } catch (e) {
        toast(e.message);
      }
    };
}
