// End-to-end tests, part of test/e2e.mjs (run with npm test): canteen payment kitchen.
import { API, T, api, check, fails, ok, q, run, sec } from './core.mjs';
import { A2, dev, dosa, ow, pid, tea } from './28-canteen-basics.mjs';

export let kid; // set in steps()

export async function steps() {
  sec('Canteen: payment before the kitchen, door delivery');
  await api(`/canteen/orders/${ow.id}/rejected`, { token: T.pavan, method: 'POST', body: { reason: 'Test clean-up' } });
  const ord = b =>
    api('/public/alpha/canteen/orders', {
      method: 'POST',
      body: { device: dev.device, name: 'Stu', phone: '9000000001', items: [{ id: dosa.id, qty: 2 }], ...b },
    });
  await api('/canteen/payments', { token: T.pavan, method: 'PUT', body: { upi_id: '' } }); // back to no UPI ID for these checks
  await fails(
    'UPI is refused until the canteen adds its UPI ID',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }], pay_mode: 'upi' } },
    400,
    'UPI',
  );
  await fails('a wrong UPI ID is refused', '/canteen/payments', { token: T.pavan, method: 'PUT', body: { cash: true, upi_id: 'not a upi id' } }, 400, 'UPI ID');
  await fails(
    'delivery needs a UPI ID (delivery orders are paid by UPI)',
    '/canteen/payments',
    { token: T.pavan, method: 'PUT', body: { delivery: true, upi_id: '' } },
    400,
    'UPI',
  );
  await fails('another provider cannot change payments', '/canteen/payments', { token: T.lata, method: 'PUT', body: { cash: true } }, 403);
  await ok('manager sets the canteen UPI ID, door delivery with a ₹10 charge', '/canteen/payments', {
    token: T.pavan,
    method: 'PUT',
    body: { cash: true, upi_id: 'hilltop@okhdfcbank', upi_name: 'Hilltop Cafe', delivery: true, delivery_fee: 10, pay_window_min: 20 },
  });
  const pm = (await api('/public/alpha/canteen')).data.pay;
  check('students see UPI (no cash online) and delivery with its charge', !pm.cash && pm.upi && pm.delivery && pm.delivery_fee_paise === 1000);
  await fails(
    'delivery needs a place',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', phone: '9000000001', items: [{ id: dosa.id, qty: 1 }], fulfil: 'delivery' } },
    400,
    'deliver',
  );
  await fails(
    'delivery needs a phone number',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }], fulfil: 'delivery', deliver_to: 'B-Block 214' } },
    400,
    'phone',
  );
  await ok('manager limits delivery to two blocks', '/canteen/payments', {
    token: T.pavan,
    method: 'PUT',
    body: {
      cash: true,
      upi_id: 'hilltop@okhdfcbank',
      upi_name: 'Hilltop Cafe',
      delivery: true,
      delivery_fee: 10,
      pay_window_min: 20,
      delivery_blocks: 'Boys hostel A\nMain block',
    },
  });
  check(
    'the checkout offers those blocks and floors',
    JSON.stringify((await api('/public/alpha/canteen')).data.pay.blocks) === '["Boys hostel A","Main block"]',
  );
  await fails(
    'a block outside the list is refused',
    '/public/alpha/canteen/orders',
    {
      method: 'POST',
      body: { device: dev.device, name: 'Stu', phone: '9000000001', items: [{ id: dosa.id, qty: 1 }], fulfil: 'delivery', addr: { block: 'Mars', room: '1' } },
    },
    400,
    'block',
  );
  await fails(
    'a room number is needed',
    '/public/alpha/canteen/orders',
    {
      method: 'POST',
      body: { device: dev.device, name: 'Stu', phone: '9000000001', items: [{ id: dosa.id, qty: 1 }], fulfil: 'delivery', addr: { block: 'Main block' } },
    },
    400,
    'room',
  );
  await fails(
    'a cash delivery order is refused (cash only at the counter)',
    '/public/alpha/canteen/orders',
    {
      method: 'POST',
      body: {
        device: dev.device,
        name: 'Stu',
        phone: '9000000001',
        items: [{ id: dosa.id, qty: 1 }],
        fulfil: 'delivery',
        pay_mode: 'cash',
        addr: { block: 'Main block', room: '1' },
      },
    },
    400,
    'UPI',
  );
  const da = (
    await ord({ fulfil: 'delivery', pay_mode: 'upi', addr: { block: 'Boys hostel A', floor: '2nd floor', room: '214', landmark: 'next to the lift' } })
  ).data;
  check(
    'the address is saved in parts and as one line for the delivery person',
    da.deliver_to === 'Boys hostel A, 2nd floor, Room 214, near next to the lift' && da.deliver_addr.room === '214',
  );
  await api(`/public/alpha/canteen/orders/${da.id}/cancel`, { method: 'POST', body: { k: da.key } });
  await ok('an old "cash for delivery" setting is ignored', '/canteen/payments', {
    token: T.pavan,
    method: 'PUT',
    body: {
      cash: true,
      upi_id: 'hilltop@okhdfcbank',
      upi_name: 'Hilltop Cafe',
      delivery: true,
      delivery_cash: true,
      delivery_fee: 10,
      pay_window_min: 20,
      delivery_blocks: 'Boys hostel A\nMain block',
    },
  });
  const dc = await ord({ fulfil: 'delivery', pay_mode: 'cash', addr: { block: 'Main block', room: '7' } });
  check(
    '…a cash delivery order is still refused',
    dc.status === 400 && /counter/.test(dc.error?.message || JSON.stringify(dc)),
    JSON.stringify(dc).slice(0, 200),
  );
  const du = (await ord({ fulfil: 'delivery', deliver_to: 'B-Block, Room 214', pay_mode: 'upi' })).data;
  check(
    'a UPI delivery order: total includes the delivery charge, waiting for payment',
    du.total_paise === 9000 + 1000 && du.status === 'placed' && du.pay_status === 'unpaid' && du.status_text === 'Waiting for UPI payment',
  );
  const dv1 = (await api(`/public/alpha/canteen/orders/${du.id}?k=${du.key}`)).data;
  check(
    'the order page has a UPI pay link to the canteen for the exact amount',
    /^upi:\/\/pay\?/.test(dv1.upi.link) && dv1.upi.link.includes('pa=hilltop%40okhdfcbank') && dv1.upi.link.includes('am=100.00') && !!dv1.pay_by,
  );
  check('…and a UPI QR code', (await fetch(`${API}/public/alpha/canteen/orders/${du.id}/upi.svg?k=${du.key}`)).status === 200);
  await fails(
    'the order cannot go to the kitchen by itself',
    `/public/alpha/canteen/orders/${du.id}/upi-ref`,
    { method: 'POST', body: { k: du.key, ref: '12' } },
    400,
    'reference',
  );
  await ok('student sends the UPI reference number', `/public/alpha/canteen/orders/${du.id}/upi-ref`, {
    method: 'POST',
    body: { k: du.key, ref: '412345678901' },
  });
  check('…the order shows the payment is being checked', (await api(`/public/alpha/canteen/orders/${du.id}?k=${du.key}`)).data.pay_status === 'claimed');
  await fails(
    'a paid-by-UPI order cannot be cancelled by the student',
    `/public/alpha/canteen/orders/${du.id}/cancel`,
    { method: 'POST', body: { k: du.key } },
    400,
    'UPI',
  );
  const cash = await ord({ pay_mode: 'cash' });
  check('a cash pickup order is refused too: online orders are paid by UPI', cash.status === 400, JSON.stringify(cash).slice(0, 200));
  const cu = (await ord({})).data;
  check('a pickup order waits for its UPI payment', cu.status_text === 'Waiting for UPI payment' && cu.fulfil === 'pickup' && cu.pay_mode === 'upi');
  const du2 = (await ord({ pay_mode: 'upi' })).data;
  await fails(
    'the same UPI reference cannot be used twice',
    `/public/alpha/canteen/orders/${du2.id}/upi-ref`,
    { method: 'POST', body: { k: du2.key, ref: '412345678901' } },
    400,
    'already used',
  );
  const bd = (await api('/canteen/orders', { token: T.pavan })).data.orders;
  check(
    'the board shows payment mode, reference and delivery place',
    bd.find(o => o.id === du.id).upi_ref === '412345678901' && bd.find(o => o.id === du.id).deliver_to === 'B-Block, Room 214',
  );
  await fails(
    'staff cannot take cash for an online order (cash is only for counter sales)',
    `/canteen/orders/${cu.id}/accepted`,
    { token: T.pavan, method: 'POST', body: { pay_mode: 'cash' } },
    400,
    'counter',
  );
  await ok('staff confirm the UPI payment → it goes to the kitchen', `/canteen/orders/${cu.id}/accepted`, { token: T.pavan, method: 'POST' });
  check('…and is marked paid', (await q('SELECT pay_status, paid_by FROM canteen_orders WHERE id=?', cu.id))[0].pay_status === 'paid');
  await ok('staff verify the UPI payment → kitchen', `/canteen/orders/${du.id}/accepted`, { token: T.pavan, method: 'POST' });
  await ok('packed', `/canteen/orders/${du.id}/ready`, { token: T.pavan, method: 'POST' });
  await ok('…ready (pickup)', `/canteen/orders/${cu.id}/ready`, { token: T.pavan, method: 'POST' });
  await fails('a pickup order cannot go out for delivery', `/canteen/orders/${cu.id}/out`, { token: T.pavan, method: 'POST' }, 400, 'pickup');
  await ok('out for delivery', `/canteen/orders/${du.id}/out`, { token: T.pavan, method: 'POST' });
  check(
    'the student is told it is on its way',
    (await q("SELECT 1 FROM notifications WHERE template_key='canteen_out'")).length === 1 &&
      (await api(`/public/alpha/canteen/orders/${du.id}?k=${du.key}`)).data.status_text === 'Out for delivery',
  );
  await ok('delivered', `/canteen/orders/${du.id}/collected`, { token: T.pavan, method: 'POST' });
  check('…shows Delivered', (await api(`/public/alpha/canteen/orders/${du.id}?k=${du.key}`)).data.status_text === 'Delivered');
  await ok('pickup collected', `/canteen/orders/${cu.id}/collected`, { token: T.pavan, method: 'POST' });
  await run('UPDATE canteen_orders SET created_at=? WHERE id=?', new Date(Date.now() - 3600e3).toISOString(), du2.id);
  const ex = (await api(`/public/alpha/canteen/orders/${du2.id}?k=${du2.key}`)).data;
  check('an order not paid in time is cancelled by itself', ex.status === 'cancelled' && ex.reject_reason === 'Not paid in time');
  const late = (await ord({ pay_mode: 'upi' })).data;
  await run('UPDATE canteen_orders SET created_at=? WHERE id=?', new Date(Date.now() - 3600e3).toISOString(), late.id);
  await fails(
    'a UPI reference sent after the pay time cannot revive the order',
    `/public/alpha/canteen/orders/${late.id}/upi-ref`,
    { method: 'POST', body: { k: late.key, ref: 'LATE123456' } },
    400,
    'not waiting',
  );
  const pr = await ok('paid, then rejected…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }] },
  });
  await api(`/canteen/orders/${pr.id}/accepted`, { token: T.pavan, method: 'POST' });
  await api(`/canteen/orders/${pr.id}/rejected`, { token: T.pavan, method: 'POST', body: { reason: 'Kitchen problem' } });
  const crep = (await api('/canteen/report', { token: T.pavan })).data;
  check(
    'report: UPI sales (online orders take no cash), deliveries, not paid, refunds to give',
    crep.upi_paise >= 19000 && crep.cash_paise === 0 && crep.deliveries >= 1 && crep.not_paid >= 1 && crep.refunds.some(x => x.token === pr.token),
    JSON.stringify({ upi: crep.upi_paise, cash: crep.cash_paise }),
  );

  sec('Canteen: kitchen (KOT) login, end to end');
  kid = (await q("SELECT id FROM users WHERE email='lata@example.com'"))[0].id;
  await fails(
    'a person cannot be both manager and kitchen',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { on: true, managers: [pid], kitchen: [pid], name: 'Hilltop Café' } },
    400,
    'both',
  );
  await ok('super admin makes Lata kitchen staff', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid], kitchen: [kid], name: 'Hilltop Café' },
  });
  const ka = (await api('/canteen/access', { token: T.lata })).data;
  check('kitchen staff get the kitchen screen only (not orders, menu or payments)', ka.kitchen === true && ka.cook === true && ka.manage === false);
  await fails('kitchen staff cannot confirm payments', '/canteen/orders/x/accepted', { token: T.lata, method: 'POST' }, 403);
  const k1 = await ok('student orders (cash, 2 dosa + 1 tea, with a note)', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: {
      device: dev.device,
      name: 'Ravi',
      items: [
        { id: dosa.id, qty: 2 },
        { id: tea.id, qty: 1 },
      ],
      note: 'no onion',
    },
  });
  check('not paid yet: nothing in the kitchen', !(await api('/canteen/kitchen', { token: T.lata })).data.kots.some(o => o.id === k1.id));
  const mb = (await api('/canteen/orders', { token: T.pavan })).data.orders.find(o => o.id === k1.id);
  check(
    'the manager sees order id, amount, items with quantities',
    mb.token === k1.token && mb.total_paise === 2 * 4500 + 1250 && mb.items.length === 2 && mb.items[0].qty === 2,
  );
  await ok('manager confirms the cash → KOT goes to the kitchen', `/canteen/orders/${k1.id}/accepted`, { token: T.pavan, method: 'POST' });
  const kk = (await api('/canteen/kitchen', { token: T.lata })).data.kots.find(o => o.id === k1.id);
  check(
    'the kitchen sees the KOT: items, quantities and the note',
    !!kk && kk.items.map(i => i.qty + ' ' + i.name).join() === '2 Masala dosa,1 Tea' && kk.note === 'no onion',
  );
  check(
    '…the student sees it was sent to the kitchen',
    (await api(`/public/alpha/canteen/orders/${k1.id}?k=${k1.key}`)).data.status_text === 'Sent to the kitchen',
  );
  await ok('kitchen starts cooking', `/canteen/kitchen/${k1.id}/start`, { token: T.lata, method: 'POST' });
  await fails('…only once', `/canteen/kitchen/${k1.id}/start`, { token: T.lata, method: 'POST' }, 400);
  check('the student sees it being cooked', (await api(`/public/alpha/canteen/orders/${k1.id}?k=${k1.key}`)).data.status_text === 'Being cooked');
  await ok('kitchen marks it ready', `/canteen/orders/${k1.id}/ready`, { token: T.lata, method: 'POST' });
  await fails('kitchen staff cannot hand it over (the counter does)', `/canteen/orders/${k1.id}/collected`, { token: T.lata, method: 'POST' }, 403);
  check(
    'the KOT leaves the kitchen list; the student sees Ready',
    !(await api('/canteen/kitchen', { token: T.lata })).data.kots.some(o => o.id === k1.id) &&
      (await api(`/public/alpha/canteen/orders/${k1.id}?k=${k1.key}`)).data.status === 'ready',
  );
  await ok('counter hands it over', `/canteen/orders/${k1.id}/collected`, { token: T.pavan, method: 'POST' });

  sec('Canteen: deals, badges, reports');
  await fails(
    'a deal needs 1–90% off',
    '/canteen/items/' + dosa.id,
    { token: T.pavan, method: 'PATCH', body: { deal_pct: 95, deal_kind: 'flash', deal_minutes: 30 } },
    400,
    '90',
  );
  await fails(
    'a flash sale needs a time',
    '/canteen/items/' + dosa.id,
    { token: T.pavan, method: 'PATCH', body: { deal_pct: 20, deal_kind: 'flash' } },
    400,
    'time',
  );
  await ok('manager starts a 20% flash sale on dosa for 30 min', '/canteen/items/' + dosa.id, {
    token: T.pavan,
    method: 'PATCH',
    body: { deal_pct: 20, deal_kind: 'flash', deal_minutes: 30 },
  });
  const dm = (await api('/public/alpha/canteen')).data,
    dd = [...dm.categories.flatMap(c => c.items)].find(i => i.id === dosa.id);
  check('students see the flash sale badge data and the new price', dd.deal.kind === 'flash' && dd.deal.pct === 20 && dd.price_now === 3600 && !!dd.deal.until);
  const fo = await ok('an order at the sale price', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Sale', items: [{ id: dosa.id, qty: 5 }] },
  });
  check(
    '…charged ₹36 each, remembering the full price and the deal',
    fo.total_paise === 5 * 3600 && fo.items[0].mrp_paise === 4500 && fo.items[0].deal === 'flash',
  );
  check('5 sold today: dosa gets the Fast moving badge', (await api('/public/alpha/canteen')).data.fast.includes(dosa.id));
  await run('UPDATE canteen_items SET deal_until=? WHERE id=?', new Date(Date.now() - 6e4).toISOString(), dosa.id);
  check(
    'when the sale time is over the full price is back',
    [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].find(i => i.id === dosa.id).price_now === 4500,
  );
  const eod = await ok('end-of-day sale: 30% off everything in stock for 60 min', '/canteen/deals/all', {
    token: T.pavan,
    method: 'POST',
    body: { pct: 30, minutes: 60, kind: 'eod' },
  });
  check(
    '…on every item in stock',
    eod.items >= 2 && [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].every(i => i.sold_out || i.deal?.kind === 'eod'),
  );
  await ok('end all deals', '/canteen/deals', { token: T.pavan, method: 'DELETE' });
  check(
    '…no deals left',
    [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].every(i => !i.deal),
  );
  await ok('a 50% discount on tea (no end)…', '/canteen/items/' + tea.id, { token: T.pavan, method: 'PATCH', body: { deal_pct: 50, deal_kind: 'discount' } });
  await ok('…then a 20% sale on everything', '/canteen/deals/all', { token: T.pavan, method: 'POST', body: { pct: 20, minutes: 30, kind: 'eod' } });
  const dl2 = [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)];
  check(
    'the sale on everything keeps a bigger deal (tea stays 50%), others get 20%',
    dl2.find(i => i.id === tea.id).deal.pct === 50 && dl2.find(i => i.id === dosa.id).deal.pct === 20,
  );
  await api('/canteen/deals', { token: T.pavan, method: 'DELETE' });
  await api(`/canteen/orders/${fo.id}/accepted`, { token: T.pavan, method: 'POST' });
  await api(`/canteen/orders/${fo.id}/ready`, { token: T.pavan, method: 'POST' });
  await api(`/canteen/orders/${fo.id}/collected`, { token: T.pavan, method: 'POST' });
  const rr2 = (await api('/canteen/report', { token: T.pavan })).data;
  check(
    'reports: discounts given, deals, categories, busy hours, every item, customers, average order',
    rr2.discount_paise >= 5 * 900 &&
      rr2.deals.some(d => d.kind === 'flash' && d.qty >= 5) &&
      rr2.categories.some(c => c.category === 'Snacks') &&
      rr2.hours.length >= 1 &&
      rr2.items_all.some(i => i.name === 'Masala dosa') &&
      rr2.customers >= 1 &&
      rr2.aov_paise > 0,
    JSON.stringify({ d: rr2.discount_paise, k: rr2.deals, c: rr2.categories }),
  );
  const ccsv = await fetch(API + '/canteen/orders.csv', { headers: { authorization: 'Bearer ' + T.pavan } }),
    ct = await ccsv.text();
  check(
    'orders download as CSV: one row per order with payment, UTR and delivery',
    ccsv.status === 200 &&
      /text\/csv/.test(ccsv.headers.get('content-type')) &&
      /Order,Status,Name/.test(ct) &&
      ct.includes(fo.token) &&
      ct.includes('412345678901'),
  );
  await fails('students cannot download the CSV', '/canteen/orders.csv', {}, 401);
}
