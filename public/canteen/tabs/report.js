import { donut, hbars, ls, rupees } from '../core.js';

export async function report(pg) {
  const { I, api, can, draw, esc, head, main, toast, wire } = pg;
  const rr = ls.get('canteen-range', 'week');
  const r = await api(`/canteen/report?range=${rr === 'day' ? 'day' : rr === 'month' ? 'month' : 'week'}`),
    from = r.from,
    to_ = r.to;
  const invR = await api(`/canteen/inventory/report?range=${rr === 'day' ? 'day' : rr === 'month' ? 'month' : 'week'}`).catch(() => null); // owners and managers see the inventory too
  const max = Math.max(1, ...r.days.map(x => x.paise));
  main.innerHTML = `${head()}<div class="tabs">${[
    ['day', 'Today'],
    ['week', '7 days'],
    ['month', '30 days'],
  ]
    .map(([k, l]) => `<button class="tab ${rr === k ? 'on' : ''}" data-rr="${k}">${l}</button>`)
    .join('')}</div>
    <div class="cn-kpis">${[
      ['Collected orders', r.collected],
      ['Sales', rupees(r.revenue_paise)],
      ['Avg. order', rupees(r.aov_paise)],
      ['Discounts given', rupees(r.discount_paise)],
      ['Customers', r.customers],
      ['Repeat customers', r.repeat_customers],
      ['Pickups', r.pickups],
      ['Counter sales', rupees(r.channels.find(c => c.channel === 'counter').paise)],
      ['Online sales', rupees(r.channels.find(c => c.channel === 'online').paise)],
      ['Bill reprints', r.reprints],
      ['Cash taken', rupees(r.cash_paise)],
      ['UPI taken', rupees(r.upi_paise)],
      ['Deliveries', r.deliveries],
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
      ['Avg. delivery time', r.sla.avg_delivery_min == null ? '—' : r.sla.avg_delivery_min + ' min'],
      ['Avg. prep time', r.avg_prep_min == null ? '—' : r.avg_prep_min + ' min'],
      ['Rejected', r.rejected],
      ['Cancelled', r.cancelled],
    ]
      .map(([l, v]) => `<div class="card"><span class="muted small">${l}</span><b>${v}</b></div>`)
      .join('')}</div>
    ${can.reports_csv ? `<p class="row"><button class="btn soft" id="cncsv">${I('download', 16)} Download orders (CSV)</button></p>` : ''}
    <div class="card"><b>Sales by day</b> <span class="muted small">collected orders</span><div class="cn-bars">${r.days.map(x => `<div title="${x.day}: ${x.orders} orders, ${rupees(x.paise)}">${x.paise && r.days.length <= 14 ? `<em>${rupees(x.paise)}</em>` : ''}<i style="height:${Math.round((x.paise / max) * 100)}%"></i><span>${x.day.slice(8)}</span></div>`).join('')}</div></div>
    ${
      r.hours.length
        ? `<div class="card"><b>Busy hours</b> <span class="muted small">orders by time placed</span><div class="cn-bars">${(() => {
            const hm = Math.max(1, ...r.hours.map(h => h.orders));
            return r.hours
              .map(
                h =>
                  `<div title="${h.hour}:00 – ${h.orders} orders, ${rupees(h.paise)}"><em>${h.orders}</em><i style="height:${Math.round((h.orders / hm) * 100)}%;background:#F59E0B"></i><span>${h.hour}:00</span></div>`,
              )
              .join('');
          })()}</div></div>`
        : ''
    }
    <div class="cn-three">${donut('Payment mix', [
      ['Cash', r.cash_paise, rupees(r.cash_paise)],
      ['UPI', r.upi_paise, rupees(r.upi_paise)],
    ])}
      ${donut('Pickup vs delivery', [
        ['Pickup', r.pickups, r.pickups],
        ['Delivery', r.deliveries, r.deliveries],
      ])}
      ${donut(
        'Online vs counter',
        r.channels.map(c => [c.channel === 'counter' ? 'Counter (walk-in)' : 'Online', c.paise, rupees(c.paise)]),
      )}
      ${donut('Order outcomes', [
        ['Collected', r.collected, r.collected],
        ['Rejected', r.rejected, r.rejected],
        ['Cancelled / not paid', r.cancelled, r.cancelled],
      ])}</div>
    <div class="cn-two">${hbars(
      'Sales by category',
      r.categories.map(t => [esc(t.category), t.paise, rupees(t.paise)]),
      'No collected orders yet.',
    )}
      ${hbars(
        'Top items by quantity',
        r.top.slice(0, 8).map(t => [esc(t.name), t.qty, t.qty]),
        'No collected orders yet.',
      )}</div>
    ${invR && invR.rows.length ? `<div class="card"><b>Inventory · bought, used and wasted</b><div class="muted small">${rupees(invR.bought_paise)} bought · ${rupees(invR.waste_paise)} wasted</div><table class="cn-itab"><thead><tr><th>Item</th><th>In</th><th>Used</th><th>Wasted</th><th>Bought</th></tr></thead><tbody>${invR.rows.map(x => `<tr><td>${esc(x.item)}</td><td>${x.in} ${esc(x.unit)}</td><td>${x.use}</td><td>${x.waste}</td><td>${rupees(x.bought_paise)}</td></tr>`).join('')}</tbody></table></div>` : ''}
    <div class="card"><b>Cash drawer by staff</b><div class="muted small">Payments each person confirmed (counter sales and online orders), without refunded orders: match against the cash drawer and the UPI app.</div>
      <table class="cn-itab"><thead><tr><th>Staff</th><th>Orders</th><th>Counter</th><th>Cash</th><th>UPI</th></tr></thead><tbody>${r.staff.map(x => `<tr><td>${esc(x.name)}</td><td>${x.orders}</td><td>${x.counter}</td><td>${rupees(x.cash_paise)}</td><td>${rupees(x.upi_paise)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No payments yet.</td></tr>'}</tbody></table></div>
    <div class="cn-two"><div class="card"><b>Deals</b>${r.deals.map(t => `<div class="cn-item"><span>${esc(t.name)}</span><span><b>${t.qty}</b> sold <span class="muted small">· ${rupees(t.paise)} · −${rupees(t.discount_paise)}</span></span></div>`).join('') || '<p class="muted small">No deals sold in this period.</p>'}</div></div>
    ${(() => {
      const fb = r.feedback;
      if (!fb) return '';
      const st = n => `<span class="cn-stars ro" aria-label="${n} of 5">${'★'.repeat(Math.round(n))}<i>${'★'.repeat(5 - Math.round(n))}</i></span>`;
      return `<div class="card"><b>Student feedback</b> <span class="muted small">${fb.count ? `${fb.count} rating${fb.count === 1 ? '' : 's'} on ${fb.orders} order${fb.orders === 1 ? '' : 's'} · average <b>${fb.avg}</b> / 5` : 'Students rate each item after they collect their order (the email has a link).'}</span>
        ${fb.items.length ? `<table class="cn-itab"><thead><tr><th>Item</th><th>Average</th><th>Ratings</th><th>1–2 stars</th></tr></thead><tbody>${fb.items.map(t => `<tr><td>${esc(t.name)}</td><td>${st(t.avg)} ${t.avg}</td><td>${t.ratings}</td><td>${t.low ? `<b class="err">${t.low}</b>` : '0'}</td></tr>`).join('')}</tbody></table>` : '<p class="muted small">No ratings in this period yet.</p>'}
        ${fb.comments.length || fb.notes.length ? `<details><summary class="muted small">Comments (${fb.comments.length + fb.notes.length})</summary>${fb.comments.map(c => `<div class="cn-fb-c">${st(c.stars)} <b>${esc(c.item)}</b> “${esc(c.comment)}” <span class="muted small">· ${esc(c.name)} ${c.token} · ${c.day}</span></div>`).join('')}${fb.notes.map(c => `<div class="cn-fb-c"><b>Note</b> “${esc(c.note)}” <span class="muted small">· ${esc(c.name)} ${c.token} · ${c.day}</span></div>`).join('')}</details>` : ''}</div>`;
    })()}
    <div class="card"><b>Every item</b><table class="cn-itab"><thead><tr><th>Item</th><th>Category</th><th>Qty</th><th>Sales</th><th>Discount</th></tr></thead><tbody>${r.items_all.map(t => `<tr><td>${esc(t.name)}</td><td>${esc(t.category)}</td><td>${t.qty}</td><td>${rupees(t.paise)}</td><td>${t.discount_paise ? '−' + rupees(t.discount_paise) : '—'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No collected orders yet.</td></tr>'}</tbody></table></div>
    <div class="cn-two">        ${r.refunds.length ? `<div class="card" style="grid-column:1/-1"><b>Refunds to give</b><div class="muted small">Paid orders that were then rejected: hand the money back at the counter.</div>${r.refunds.map(x => `<div class="cn-item"><span><span class="cn-tk sm">${x.token}</span> ${esc(x.name)} · ${esc(x.day)} · ${x.mode === 'upi' ? 'UPI ' + esc(x.ref || '') : 'Cash'}</span><b>${rupees(x.paise)}</b></div>`).join('')}</div>` : ''}
      <div class="card"><b>Why orders were rejected</b>${r.reasons.map(t => `<div class="cn-item"><span>${esc(t.reason)}</span><b>${t.count}</b></div>`).join('') || '<p class="muted small">None.</p>'}</div></div>`;
  wire();
  main.querySelectorAll('[data-rr]').forEach(
    b =>
      (b.onclick = () => {
        ls.set('canteen-range', b.dataset.rr);
        draw();
      }),
  );
  const csvb = document.getElementById('cncsv');
  if (csvb)
    csvb.onclick = async () => {
      try {
        const res = await api(`/canteen/orders.csv?from=${from}&to=${to_}`, { raw: true });
        if (!res.ok) throw new Error('Could not download');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await res.blob());
        a.download = `canteen-orders-${from}-to-${to_}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      } catch (e) {
        toast(e.message);
      }
    };
}
