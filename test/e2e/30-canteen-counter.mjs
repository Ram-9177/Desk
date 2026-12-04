// End-to-end tests, part of test/e2e.mjs (run with npm test): canteen counter.
import jpeg from 'jpeg-js';
import { API, APP, PNG, T, api, cameraJpeg, check, fails, hides, jpgData, login, ok, q, run, sec } from './core.mjs';
import { A2, dev, dosa, pid, tea } from './28-canteen-basics.mjs';
import { kid } from './29-canteen-payment-kitchen.mjs';

export let cbase; // set in steps()

export let rice; // set in steps()

export async function steps() {
  sec('Canteen: counter (POS), printing, cash drawer');
  await run(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-cashier', tenant_id, 'Kavya Cashier', 'kavya@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
  );
  T.kavya = await login('kavya@example.com', 'Pavan2026ok');
  await fails(
    'one canteen job per person',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { on: true, managers: [pid], kitchen: [kid], counter: [kid], name: 'Hilltop Café' } },
    400,
    'one canteen job',
  );
  await ok('super admin makes Kavya counter staff (Lata stays kitchen)', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid], kitchen: [kid], counter: ['u-cashier'], name: 'Hilltop Café' },
  });
  const xca = (await api('/canteen/access', { token: T.kavya })).data;
  check('counter staff: counter and orders, not menu or reports', xca.counter && xca.cashier && !xca.manage && !xca.kitchen);
  await fails('counter staff cannot change the menu', '/canteen/items/' + dosa.id, { token: T.kavya, method: 'PATCH', body: { price: '1' } }, 403);
  await fails('…or see the reports', '/canteen/report', { token: T.kavya }, 403);
  await fails('kitchen staff cannot sell at the counter', '/canteen/pos', { token: T.lata, method: 'POST', body: { items: [{ id: dosa.id, qty: 1 }] } }, 403);
  const xpm0 = await ok('the counter loads the menu', '/canteen/pos', { token: T.kavya });
  check(
    '…with prices and print settings (one counter printer: KOT prints there too)',
    xpm0.categories.length >= 1 && xpm0.print.paper === '80' && xpm0.print.auto_bill === true && xpm0.print.kot_at_counter === true,
  );
  await fails('an empty bill is refused', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [] } }, 400, 'item');
  await fails(
    'cash short of the bill is refused',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: dosa.id, qty: 2 }], pay_mode: 'cash', tendered: '50' } },
    400,
    'less than',
  );
  await run('UPDATE canteen_items SET sold_out=1 WHERE id=?', tea.id);
  await fails(
    'a sold-out item cannot be sold at the counter',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } },
    400,
    'sold out',
  );
  await run('UPDATE canteen_items SET sold_out=0 WHERE id=?', tea.id);
  const xps = await ok('walk-in: 2 dosa + 1 tea, ₹200 cash', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: {
      items: [
        { id: dosa.id, qty: 2 },
        { id: tea.id, qty: 1 },
      ],
      pay_mode: 'cash',
      tendered: '200',
      note: 'parcel',
    },
  });
  check('the walk-in gets a bill number and the cashier on it', Number.isInteger(xps.bill_no) && xps.cashier === 'Kavya Cashier' && xps.service === 'takeaway');
  check(
    '…paid, change ₹97.50, a counter order already in the kitchen',
    xps.status === 'accepted' &&
      xps.pay_status === 'paid' &&
      xps.channel === 'counter' &&
      xps.total_paise === 10250 &&
      xps.change_paise === 9750 &&
      xps.name === 'Walk-in',
  );
  check(
    'the KOT is on the kitchen screen at once',
    (await api('/canteen/kitchen', { token: T.lata })).data.kots.some(o => o.id === xps.id && o.note === 'parcel'),
  );
  const xdi = await ok('dine in at table 4', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: { items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_no: '4' },
  });
  check(
    '…numbered bills run on (next bill number), dine in with its table',
    xdi.bill_no === xps.bill_no + 1 && xdi.service === 'dine_in' && xdi.table_no === '4',
  );
  await api(`/canteen/orders/${xdi.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Test clean-up' } });
  // ---- dine-in tables: set up, seat, never two parties on one table, the bill per table, free ----
  {
    {
      // today at a glance: each job sees only its own numbers
      const tk = (await api('/canteen/today', { token: T.kavya })).data,
        tm = (await api('/canteen/today', { token: T.pavan })).data,
        tl = (await api('/canteen/today', { token: T.lata })).data;
      check('Today: the cashier sees the queue but not the money', tk.on && tk.queue && tk.sales === undefined);
      check('…the kitchen sees the queue only', tl.queue && tl.sales === undefined && tl.tables === undefined && tl.low_stock === undefined);
      check("…the manager sees today's sales", tm.sales && typeof tm.sales.paise === 'number' && tm.queue);
    }
    await fails('counter staff cannot set up tables', '/canteen/tables', { token: T.kavya, method: 'POST', body: { name: '1' } }, 403);
    const made = await ok('the manager adds 4 tables in one go', '/canteen/tables', { token: T.pavan, method: 'POST', body: { count: 4, seats: 4 } });
    check('…named 1 to 4', JSON.stringify(made.added) === '["1","2","3","4"]', JSON.stringify(made));
    await ok('…and a window table for two', '/canteen/tables', { token: T.pavan, method: 'POST', body: { name: 'W1', seats: 2, area: 'Window' } });
    await fails('…a second table with the same name is refused', '/canteen/tables', { token: T.pavan, method: 'POST', body: { name: 'w1' } }, 400, 'already');
    const tabs = async (t = T.kavya) => (await api('/canteen/tables', { token: t })).data.tables,
      byName = async n => (await tabs()).find(x => x.name === n);
    const t1 = await byName('1'),
      t2 = await byName('2');
    check('counter staff see the floor: all free', (await tabs()).length === 5 && (await tabs()).every(x => x.status === 'free'));
    const d1 = await ok('dine-in at table 1', '/canteen/pos', {
      token: T.kavya,
      method: 'POST',
      body: { items: [{ id: tea.id, qty: 2 }], service: 'dine_in', table_id: t1.id },
    });
    check('…the order carries the table', d1.table_id === t1.id && d1.table_no === '1');
    const t1b = await byName('1');
    check(
      '…table 1 is occupied, with its bill',
      t1b.status === 'occupied' && t1b.orders.length === 1 && t1b.total_paise === d1.total_paise,
      JSON.stringify(t1b),
    );
    await fails(
      'another party cannot be seated at table 1',
      '/canteen/pos',
      { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_id: t1.id } },
      409,
      'occupied',
    );
    await fails(
      '…the check before a UPI payment says so too',
      '/canteen/pos',
      { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_id: t1.id, dry: true, pay_mode: 'upi' } },
      409,
      'occupied',
    );
    const more = await ok('the same party orders more at table 1 (staff say so)', '/canteen/pos', {
      token: T.kavya,
      method: 'POST',
      body: { items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_id: t1.id, join_table: true },
    });
    const t1c = await byName('1');
    check('…both orders are on the table’s bill', t1c.orders.length === 2 && t1c.total_paise === d1.total_paise + more.total_paise);
    // two orders for one free table at the same moment: exactly one gets it
    const race = await Promise.all(
      [0, 1, 2].map(() =>
        api('/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_id: t2.id } }),
      ),
    );
    check(
      'three orders for table 2 at once: one is seated, the others are told it is occupied',
      race.filter(r => r.status === 200).length === 1 && race.filter(r => r.status === 409).length === 2,
      JSON.stringify(race.map(r => r.status)),
    );
    // students: free tables only
    const pm = (await api('/public/alpha/canteen')).data;
    check(
      'students see the tables and which are free',
      pm.tables.length === 5 && pm.tables.find(x => x.name === '1').free === false && pm.tables.find(x => x.name === '3').free === true,
    );
    await fails(
      'a student cannot pick an occupied table',
      '/public/alpha/canteen/orders',
      { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_id: t1.id } },
      409,
      'occupied',
    );
    await fails(
      '…and must pick one to eat here',
      '/public/alpha/canteen/orders',
      { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: tea.id, qty: 1 }], service: 'dine_in' } },
      400,
      'Pick a table',
    );
    const t3 = await byName('3');
    const so = await ok('a student orders to eat at table 3', '/public/alpha/canteen/orders', {
      method: 'POST',
      body: { device: dev.device, name: 'Stu', items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_id: t3.id },
    });
    check(
      '…the order is dine-in at table 3, and the table is taken',
      so.service === 'dine_in' && so.table_no === '3' && (await byName('3')).status === 'occupied',
    );
    const t4 = await byName('4');
    await fails(
      'one phone cannot hold two tables at once',
      '/public/alpha/canteen/orders',
      { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_id: t4.id } },
      400,
      'already have a table',
    );
    // a student order that only claims a UPI payment stops holding the table after 15 minutes
    const old = new Date(Date.now() - 20 * 60e3).toISOString();
    await q(`UPDATE canteen_orders SET pay_status='claimed', created_at=? WHERE id=?`, old, so.id);
    await q('UPDATE canteen_tables SET occupied_since=? WHERE id=?', old, t3.id);
    check('an unconfirmed UPI claim does not hold a table for ever', (await byName('3')).status === 'free');
    await q(`UPDATE canteen_orders SET pay_status='unpaid' WHERE id=?`, so.id);
    await api(`/canteen/orders/${so.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Test clean-up' } });
    await q('UPDATE canteen_tables SET occupied_since=? WHERE id=?', new Date(Date.now() - 5 * 60e3).toISOString(), t3.id); // past the short hold
    check('a table whose only order was rejected is free again by itself', (await byName('3')).status === 'free');
    // free a table
    await fails('kitchen staff cannot free tables', `/canteen/tables/${t1.id}/free`, { token: T.lata, method: 'POST' }, 403);
    await ok('the guests left: counter staff free table 1', `/canteen/tables/${t1.id}/free`, { token: T.kavya, method: 'POST' });
    check(
      '…table 1 is free, its orders stay as they were',
      (await byName('1')).status === 'free' && (await q('SELECT count(*)::int n FROM canteen_orders WHERE table_id=?', t1.id))[0].n === 2,
    );
    await ok('…and the next party is seated there', '/canteen/pos', {
      token: T.kavya,
      method: 'POST',
      body: { items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_id: t1.id },
    });
    check('…a new bill starts for them', (await byName('1')).orders.length === 1);
    // manage
    const w1 = await byName('W1');
    await ok('the manager switches the window table off', `/canteen/tables/${w1.id}`, { token: T.pavan, method: 'PATCH', body: { active: false } });
    await fails(
      '…nobody can be seated there',
      '/canteen/pos',
      { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_id: w1.id } },
      400,
      'not in use',
    );
    check('…and students no longer see it', !(await api('/public/alpha/canteen')).data.tables.some(x => x.name === 'W1'));
    await fails('an occupied table cannot be removed', `/canteen/tables/${t1.id}`, { token: T.pavan, method: 'DELETE' }, 400, 'occupied');
    await ok('a free one can', `/canteen/tables/${w1.id}`, { token: T.pavan, method: 'DELETE' });
    await ok('closing for the day…', '/canteen/close', { token: T.pavan, method: 'POST' });
    check(
      '…frees every table',
      (await tabs(T.pavan)).every(x => x.status === 'free'),
    );
    await ok('…open again', '/canteen/open', { token: T.pavan, method: 'POST' });
    // the table orders were only for this test: take them out so the shift and report checks below count as before
    const ids = (await q('SELECT id FROM canteen_orders WHERE table_id IS NOT NULL')).map(r => r.id);
    for (const t of ['canteen_print_jobs', 'canteen_bills']) await q(`DELETE FROM ${t} WHERE order_id = ANY(?::text[])`, ids).catch(() => {});
    await q('DELETE FROM canteen_orders WHERE id = ANY(?::text[])', ids);
  }
  const xpe = await ok('exact cash when nothing is typed', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: { items: [{ id: tea.id, qty: 2 }], pay_mode: 'cash' },
  });
  check('…no change', xpe.change_paise === 0 && xpe.cash_tendered_paise === xpe.total_paise);
  const xrd = await ok('a walk-in sale for counter-only work', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  await ok('counter staff can mark it ready themselves (no kitchen screen needed)', `/canteen/orders/${xrd.id}/ready`, { token: T.kavya, method: 'POST' });
  await ok('…and hand it over', `/canteen/orders/${xrd.id}/collected`, { token: T.kavya, method: 'POST' });
  await ok('a UPI sale at the counter with its reference', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: { items: [{ id: dosa.id, qty: 1 }], pay_mode: 'upi', upi_ref: 'CTR998877' },
  });
  await fails(
    'the same UPI reference cannot be used again',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: dosa.id, qty: 1 }], pay_mode: 'upi', upi_ref: 'ctr998877' } },
    400,
    'already used',
  );
  const xpr1 = await ok('the bill prints (first copy)', `/canteen/orders/${xps.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill' } });
  const xpr2 = await ok('…a reprint', `/canteen/orders/${xps.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill' } });
  check('a reprint is marked DUPLICATE', xpr1.duplicate === false && xpr2.duplicate === true && xpr2.prints === 2);
  check(
    'the kitchen can print the KOT',
    (await api(`/canteen/orders/${xps.id}/printed`, { token: T.lata, method: 'POST', body: { kind: 'kot' } })).data.prints === 1,
  );
  await fails('the kitchen cannot print bills', `/canteen/orders/${xps.id}/printed`, { token: T.lata, method: 'POST', body: { kind: 'bill' } }, 403);
  const xun = await ok('an online order not paid yet…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Online', items: [{ id: dosa.id, qty: 1 }] },
  });
  await fails('…has no bill to print', `/canteen/orders/${xun.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill' } }, 400, 'paid');
  const xacc = (await api(`/canteen/orders/${xun.id}/accepted`, { token: T.kavya, method: 'POST' })).data;
  check(
    'online order paid at the counter: gets the next bill number and the cashier',
    xacc.bill_no > xdi.bill_no && xacc.cashier === 'Kavya Cashier' && xacc.pay_status === 'paid',
  );
  await ok('kitchen: start, ready', `/canteen/kitchen/${xps.id}/start`, { token: T.lata, method: 'POST' });
  await api(`/canteen/orders/${xps.id}/ready`, { token: T.lata, method: 'POST' });
  await ok('the counter hands the walk-in order over', `/canteen/orders/${xps.id}/collected`, { token: T.kavya, method: 'POST' });
  await ok('a counter sale refunded (rejected after paying)', `/canteen/orders/${xpe.id}/rejected`, {
    token: T.kavya,
    method: 'POST',
    body: { reason: 'Customer changed mind' },
  });
  check('no email is sent for a walk-in', !(await q("SELECT 1 FROM notifications WHERE recipient='' OR recipient IS NULL")).length);
  const xshf = (await api('/canteen/shift', { token: T.kavya })).data;
  check(
    "Kavya's shift: cash and UPI she took, the refund apart (the online order she confirmed was paid by UPI)",
    xshf.cash_paise === 10250 + 1250 && xshf.upi_paise === 4500 + 4500 && xshf.refunds_paise === xpe.total_paise + xdi.total_paise && xshf.counter_orders === 3,
    JSON.stringify(xshf),
  );
  const xrc = (await api('/canteen/report', { token: T.pavan })).data;
  check(
    'reports: counter vs online sales, cash drawer by staff, reprints',
    xrc.channels.find(c => c.channel === 'counter').orders >= 1 &&
      xrc.staff.some(x => x.name === 'Kavya Cashier' && x.cash_paise === 11500 && x.upi_paise === 9000) &&
      xrc.reprints >= 1,
    JSON.stringify(xrc.staff),
  );
  // sales reports: item-wise, category-wise, dine-in / takeaway, best and least sellers, weeks and months, the period before
  {
    const done = await q("SELECT * FROM canteen_orders WHERE status='collected' AND day>=? AND day<=?", xrc.from, xrc.to),
      qty = done.reduce((s, o) => s + JSON.parse(o.items).reduce((y, it) => y + it.qty, 0), 0);
    check('reports: items sold adds up every collected item', xrc.items_sold === qty, `${xrc.items_sold} vs ${qty}`);
    check(
      '…item-wise rows add up to the sales, with each one’s share, average price and order count',
      xrc.items_all.reduce((s, e) => s + e.paise, 0) === done.reduce((s, o) => s + JSON.parse(o.items).reduce((y, it) => y + it.qty * it.price_paise, 0), 0) &&
        xrc.items_all.every(e => e.avg_paise === Math.round(e.paise / e.qty) && e.orders >= 1 && e.share >= 0) &&
        Math.abs(xrc.items_all.reduce((s, e) => s + e.share, 0) - 100) < 1,
      JSON.stringify(xrc.items_all),
    );
    check(
      '…category-wise rows: quantity, share, how many items and the best one',
      xrc.categories.every(c => c.items >= 1 && c.best && c.share >= 0) && xrc.categories.reduce((s, c) => s + c.qty, 0) === qty,
      JSON.stringify(xrc.categories),
    );
    const sv = Object.fromEntries(xrc.services.map(x => [x.service, x]));
    check(
      '…dine-in, takeaway, pickup and delivery split every collected order',
      xrc.services.reduce((s, x) => s + x.orders, 0) === xrc.collected &&
        sv.dine_in.orders === done.filter(o => o.service === 'dine_in').length &&
        sv.takeaway.orders === done.filter(o => o.channel === 'counter' && o.service !== 'dine_in' && o.fulfil !== 'delivery').length,
      JSON.stringify(xrc.services),
    );
    check(
      '…least sellers come lowest quantity first',
      xrc.least.every((e, i) => !i || xrc.least[i - 1].qty <= e.qty),
    );
    check(
      '…items on the menu that sold nothing in the period are listed',
      Array.isArray(xrc.unsold) && xrc.unsold.every(u => !xrc.items_all.some(e => e.name === u.name)),
    );
    check(
      '…weekly and monthly totals match the daily ones',
      xrc.weeks.reduce((s, w) => s + w.paise, 0) === xrc.revenue_paise && xrc.months.reduce((s, w) => s + w.paise, 0) === xrc.revenue_paise,
    );
    check('…and the period before, for the trend', xrc.prev.to < xrc.from && xrc.span === 7 && typeof xrc.prev.revenue_paise === 'number');
    const named = async r => (await api('/canteen/report?range=' + r, { token: T.pavan })).data;
    const [y, tm, lm] = [await named('yesterday'), await named('this_month'), await named('last_month')];
    check(
      'report ranges: yesterday, this month and last month on the campus calendar',
      y.from === y.to &&
        y.to < y.today &&
        tm.from === tm.today.slice(0, 8) + '01' &&
        tm.to === tm.today &&
        lm.to < tm.from &&
        lm.from.endsWith('-01') &&
        lm.from.slice(0, 7) === lm.to.slice(0, 7),
      JSON.stringify([y.from, tm.from, lm.from, lm.to]),
    );
    const cu = (await api(`/canteen/report?from=${xrc.today}&to=2020-01-01`, { token: T.pavan })).data;
    check('a custom range given backwards is turned round and kept to a year', cu.to === cu.today && cu.span <= 366, JSON.stringify([cu.from, cu.to, cu.span]));
  }
  check(
    'insights come with the report: each with a kind, a title and a text',
    xrc.insights.length >= 3 && xrc.insights.every(i => i.kind && i.title && i.text),
    JSON.stringify(xrc.insights.map(i => i.title)),
  );
  {
    const ai = await ok('the AI summary, asked for', '/canteen/report/ai', { token: T.pavan, method: 'POST', body: { range: 'week' } });
    check('…with no AI provider set up it says so plainly', /No AI provider/.test(ai.off || ''), JSON.stringify(ai));
    await fails('…and counter staff cannot ask for it', '/canteen/report/ai', { token: T.kavya, method: 'POST', body: {} }, 403);
  }
  const rday = (await api('/canteen/report?range=day', { token: T.pavan })).data;
  check("the report's Today uses the campus's own date", rday.from === rday.to && rday.to === rday.today && rday.tz === 'Asia/Kolkata');
  check(
    'cash and UPI taken match the cash drawer total',
    rday.cash_paise + rday.upi_paise === rday.staff.reduce((s, x) => s + x.cash_paise + x.upi_paise, 0),
    JSON.stringify({ c: rday.cash_paise, u: rday.upi_paise, st: rday.staff }),
  );
  check(
    'reports leave walk-ins out of the customer count',
    xrc.customers === new Set((await q("SELECT email FROM canteen_orders WHERE status='collected' AND email<>''")).map(r => r.email)).size,
  );
  check(
    'canteen SLA: kitchen and delivery targets in the reports, apart from the ticket SLA',
    xrc.sla.prep_target === 15 && xrc.sla.delivery_target === 20 && xrc.sla.prep_total >= 1,
  );
  await fails(
    'a canteen target must be sensible',
    '/canteen/payments',
    { token: T.pavan, method: 'PUT', body: { cash: true, upi_id: 'hilltop@okhdfcbank', prep_sla_min: 0.4 } },
    400,
    'Kitchen target',
  );
  check(
    'canteen-only staff (Kavya, Lata) open on the canteen; Pavan (also an Electrical provider) keeps the desk',
    (await api('/canteen/access', { token: T.kavya })).data.desk === false && (await api('/canteen/access', { token: T.pavan })).data.desk === true,
  );
  check(
    "Pavan still sees his team's tickets",
    (await api('/tickets?status=all', { token: T.pavan })).status === 200 && (await api('/tickets?status=all', { token: T.pavan })).data.length >= 1,
  );
  const fsc = (await api('/fair', { token: T.asha })).data,
    lb = (await api('/points', { token: T.pavan })).data;
  check(
    'canteen-only staff are not in the desk Fair Score or the points board',
    !JSON.stringify(fsc || {}).includes('Kavya Cashier') && !JSON.stringify(lb || {}).includes('Kavya Cashier'),
    JSON.stringify({ fs: !!fsc, lb: !!lb }),
  );
  check(
    'canteen orders never become tickets',
    (await q("SELECT count(*)::int n FROM tickets WHERE subject ILIKE '%canteen%' OR description ILIKE '%KOT%'"))[0].n === 0,
  );
  await ok('canteen name: rename…', '/canteen/name', { token: T.pavan, method: 'PUT', body: { name: 'Fuel Cafe' } });
  check('…students see it', (await api('/public/alpha/canteen')).data.name === 'Fuel Cafe');
  const rn = await ok('…and reset to the default', '/canteen/name', { token: T.pavan, method: 'PUT', body: { name: '' } });
  check('…back to "Alpha Campus Canteen"', rn.name === 'Alpha Campus Canteen' && (await api('/public/alpha/canteen')).data.name === 'Alpha Campus Canteen');
  await api('/canteen/name', { token: T.pavan, method: 'PUT', body: { name: 'Hilltop Café' } });
  await ok('counter staff mark tea sold out during the shift', `/canteen/items/${tea.id}/stock`, { token: T.kavya, method: 'POST', body: { sold_out: true } });
  check('…students see it sold out', [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].find(i => i.id === tea.id).sold_out === 1);
  await ok('kitchen staff put it back in stock', `/canteen/items/${tea.id}/stock`, { token: T.lata, method: 'POST', body: { sold_out: false } });
  await fails('…but cannot change its price', '/canteen/items/' + tea.id, { token: T.lata, method: 'PATCH', body: { price: '1' } }, 403);
  // available / unavailable: shown on both menus, but nobody can order it, and opening a new day does not reset it
  await ok('counter staff switch tea to unavailable', `/canteen/items/${tea.id}/stock`, { token: T.kavya, method: 'POST', body: { available: false } });
  const stuTea = async () => [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].find(i => i.id === tea.id);
  check('…students still see tea, marked unavailable', (await stuTea())?.available === 0);
  const posTea = async () => {
    const m = (await api('/canteen/pos', { token: T.kavya })).data;
    return [...m.categories.flatMap(c => c.items), ...m.uncategorised].find(i => i.id === tea.id);
  };
  check('…so does the counter', (await posTea())?.available === 0);
  check('…the Stock list shows it', (await api('/canteen/stock', { token: T.kavya })).data.find(i => i.id === tea.id)?.available === 0);
  await fails(
    '…a student cannot order it (not even book it)',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: tea.id, qty: 1 }] } },
    400,
    'unavailable',
  );
  await fails('…nor can the counter', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } }, 400, 'unavailable');
  await fails('…a stranger cannot switch it', `/canteen/items/${tea.id}`, { method: 'PATCH', body: { available: true } }, 401);
  await run("UPDATE tenants SET canteen_stock_day='2000-01-01' WHERE id=?", A2);
  await ok('…a new day opens', '/canteen/open', { token: T.pavan, method: 'POST' });
  check('…tea is still unavailable (only sold-out marks reset)', (await stuTea())?.available === 0);
  await ok('kitchen staff make it available again', `/canteen/items/${tea.id}`, { token: T.lata, method: 'PATCH', body: { available: true } });
  check('…students and the counter can order it', (await stuTea())?.available === 1 && (await posTea())?.available === 1);
  await fails(
    'the counter is told when the bill changed (a deal ended) instead of charging a different amount',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }], expect_paise: 1 } },
    409,
    'Prices changed',
  );
  await fails(
    '…and so is a student',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: tea.id, qty: 1 }], expect_paise: 1 } },
    409,
    'Prices changed',
  );
  const okp = await ok('the right expected total goes through', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: { items: [{ id: tea.id, qty: 1 }], expect_paise: 1250 },
  });
  await api(`/canteen/orders/${okp.id}/ready`, { token: T.kavya, method: 'POST' });
  await api(`/canteen/orders/${okp.id}/collected`, { token: T.kavya, method: 'POST' });
  await ok('KOTs print in one place: choosing the kitchen printer turns off the counter one', '/canteen/payments', {
    token: T.pavan,
    method: 'PUT',
    body: { cash: true, upi_id: 'hilltop@okhdfcbank', auto_kot: true, kot_at_counter: true },
  });
  check('…only the counter one stays when both are sent', (await api('/canteen/menu', { token: T.pavan })).data.pay.auto_kot === false);
  await api('/canteen/payments', { token: T.pavan, method: 'PUT', body: { cash: true, upi_id: 'hilltop@okhdfcbank', kot_at_counter: true } });
  const uq = await fetch(API + '/canteen/pos/upi.svg?amount=1250', { headers: { authorization: 'Bearer ' + T.kavya } });
  check(
    'walk-in UPI: the counter gets a QR for the exact bill',
    uq.status === 200 && /svg/.test(uq.headers.get('content-type')) && /<svg/.test(await uq.text()),
  );
  check(
    '…not the kitchen, and not without an amount',
    (await fetch(API + '/canteen/pos/upi.svg?amount=1250', { headers: { authorization: 'Bearer ' + T.lata } })).status === 403 &&
      (await fetch(API + '/canteen/pos/upi.svg', { headers: { authorization: 'Bearer ' + T.kavya } })).status === 400,
  );
  await fails('counter staff cannot change item photos', `/canteen/items/${dosa.id}/photo`, { token: T.kavya, method: 'PUT', body: { data: PNG } }, 403);
  await fails(
    'a non-picture is refused as a photo',
    `/canteen/items/${dosa.id}/photo`,
    { token: T.pavan, method: 'PUT', body: { data: 'data:text/plain;base64,aGVsbG8gd29ybGQgdGhpcyBpcyB0ZXh0' } },
    400,
    'photo',
  );
  const cgp = await ok('a camera photo for the menu', `/canteen/items/${dosa.id}/photo`, {
    token: T.pavan,
    method: 'PUT',
    body: { data: jpgData(cameraJpeg()) },
  });
  const cgb = Buffer.from(await (await fetch(APP + cgp.img)).arrayBuffer());
  check(
    "…the menu shows it without the place it was taken or the phone's details, the picture the same",
    /\.jpg$/.test(cgp.img) && !hides(cgb) && Buffer.compare(jpeg.decode(cgb).data, jpeg.decode(cameraJpeg()).data) === 0,
  );
  const cph = await ok('manager adds a photo to Masala dosa', `/canteen/items/${dosa.id}/photo`, { token: T.pavan, method: 'PUT', body: { data: PNG } });
  check('…served for everyone to see', /^\/api\/canteen-img\/canteen-[a-f0-9]{24}\.png$/.test(cph.img) && (await fetch(APP + cph.img)).status === 200);
  check(
    '…on the student menu and the counter',
    [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].find(i => i.id === dosa.id).img === cph.img &&
      (await api('/canteen/pos', { token: T.kavya })).data.categories.flatMap(c => c.items).find(i => i.id === dosa.id).img === cph.img,
  );
  const pho = await ok('an order with it', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: dosa.id, qty: 1 }] } });
  check(
    '…the kitchen KOT shows the photo (screens only)',
    (await api('/canteen/kitchen', { token: T.lata })).data.kots.find(o => o.id === pho.id)?.items[0].img === cph.img,
  );
  check(
    'a made-up photo name is not served',
    (await fetch(APP + '/api/canteen-img/..%2F..%2Fetc%2Fpasswd')).status === 404 && (await fetch(APP + '/api/canteen-img/canteen-zz.png')).status === 404,
  );
  await api(`/canteen/orders/${pho.id}/ready`, { token: T.kavya, method: 'POST' });
  await api(`/canteen/orders/${pho.id}/collected`, { token: T.kavya, method: 'POST' });
  // the live receipt: today's colour and word and a check code, the same on the student's screen and the counter's
  const rcO = await ok('a student order for the receipt', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Receipt', items: [{ id: tea.id, qty: 1 }] },
  });
  check('no receipt before payment', !(await api(`/public/alpha/canteen/orders/${rcO.id}?k=${rcO.key}`)).data.check);
  await ok('…paid at the counter', `/canteen/orders/${rcO.id}/accepted`, { token: T.kavya, method: 'POST' });
  const rcS = (await api(`/public/alpha/canteen/orders/${rcO.id}?k=${rcO.key}`)).data,
    rcB = (await api('/canteen/orders', { token: T.kavya })).data;
  check(
    "the receipt's daily colour and check code match what the counter sees",
    !!rcS.check &&
      rcS.check.color === rcB.today_check.color &&
      rcS.check.hex === rcB.today_check.hex &&
      rcS.check.code === rcB.orders.find(o => o.id === rcO.id).check_code &&
      /^\d{4}$/.test(rcS.check.code) &&
      !!rcS.server_time,
  );
  await api(`/canteen/orders/${rcO.id}/ready`, { token: T.kavya, method: 'POST' });
  await api(`/canteen/orders/${rcO.id}/collected`, { token: T.kavya, method: 'POST' });
  await run(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-owner', tenant_id, 'Omar Owner', 'owner2@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
  );
  T.owner = await login('owner2@example.com', 'Pavan2026ok');
  await ok('super admin makes Omar the canteen owner', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid], kitchen: [kid], counter: ['u-cashier'], owner: ['u-owner'], name: 'Hilltop Café' },
  });
  const oa = (await api('/canteen/access', { token: T.owner })).data;
  check(
    'the owner gets the reports, opens on the canteen, and nothing else',
    oa.owner && oa.reports && !oa.manage && !oa.counter && !oa.kitchen && oa.desk === false,
  );
  check(
    '…the complete report and the CSV',
    (await api('/canteen/report?range=month', { token: T.owner })).status === 200 &&
      (await fetch(API + '/canteen/orders.csv', { headers: { authorization: 'Bearer ' + T.owner } })).status === 200,
  );
  await fails('…but cannot sell', '/canteen/pos', { token: T.owner, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } }, 403);
  await fails('…change prices', '/canteen/items/' + tea.id, { token: T.owner, method: 'PATCH', body: { price: '1' } }, 403);
  await fails('…or handle orders', '/canteen/orders', { token: T.owner }, 403);
  check('counter staff still cannot see reports', (await api('/canteen/report', { token: T.kavya })).status === 403);
  // ---- custom permissions per person ----
  const st0 = (await api('/canteen/setup', { token: T.sa, tenant: A2 })).data;
  check(
    "set up lists the features and each job's defaults",
    st0.features.length === 31 &&
      st0.features.every(f => f[2]) &&
      st0.jobs.counter.join() === 'pos,print_bill,orders,pay,reject,ready,handover,openclose,stock,tables' &&
      st0.jobs.owner.join() === 'reports,reports_csv,inv_reports' &&
      st0.jobs.kitchen.join() === 'kitchen,kitchen_out,stock,ready',
  );
  cbase = { on: true, managers: [pid], kitchen: [kid], counter: ['u-cashier'], owner: ['u-owner'], name: 'Hilltop Café' };
  await fails(
    'a person needs at least one feature',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { 'u-cashier': [] } } },
    400,
    'at least one feature',
  );
  check('…and nothing was changed by the refused save', (await api('/canteen/access', { token: T.kavya })).data.can.pos === true);
  await ok('super admin lets Kavya (counter) also see reports, but not open the day', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-cashier': ['pos', 'print_bill', 'orders', 'pay', 'reject', 'ready', 'handover', 'stock', 'reports'] } },
  });
  const kc = (await api('/canteen/access', { token: T.kavya })).data;
  check('Kavya now has reports and not open/close', kc.can.reports && !kc.can.openclose && kc.can.pos);
  check('…the report opens for her', (await api('/canteen/report', { token: T.kavya })).status === 200);
  await fails('…open/close is refused', '/canteen/close', { token: T.kavya, method: 'POST' }, 403, 'job does not include');
  await ok('a save that does not mention her features keeps them', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: cbase });
  check(
    '…still custom',
    (await api('/canteen/access', { token: T.kavya })).data.can.reports === true &&
      (await api('/canteen/setup', { token: T.sa, tenant: A2 })).data.custom.includes('u-cashier'),
  );
  await ok("back to the job's defaults", '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { 'u-cashier': null } } });
  check(
    '…reports gone again, open/close back',
    (await api('/canteen/access', { token: T.kavya })).data.can.reports === false &&
      (await api('/canteen/access', { token: T.kavya })).data.can.openclose === true,
  );
  await ok('the kitchen can be given open/close', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { [kid]: ['kitchen', 'stock', 'ready', 'openclose', 'orders'] } },
  });
  check('…Lata can open the day now', (await api('/canteen/open', { token: T.lata, method: 'POST' })).status === 200);
  await fails(
    'a set with no screen to use it on is refused',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { [kid]: ['stock', 'openclose'] } } },
    400,
    'at least one screen',
  );
  await fails(
    'confirming payments needs the Orders screen',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { [kid]: ['kitchen', 'pay'] } } },
    400,
    'Orders',
  );
  await fails(
    'the orders CSV needs the Reports screen',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { [kid]: ['kitchen', 'reports_csv'] } } },
    400,
    'Reports',
  );
  await ok('timings alone are fine: they open the Menu tab', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { [kid]: ['settings_hours'] } },
  });
  check(
    '…Lata sees the menu and may change the timings only',
    (await api('/canteen/menu', { token: T.lata })).status === 200 &&
      (await api('/canteen/access', { token: T.lata })).data.rename === true &&
      (await api('/canteen/name', { token: T.lata, method: 'PUT', body: { name: 'Nope Café' } })).status === 403 &&
      (await api('/canteen/kitchen', { token: T.lata })).status === 403,
  );
  await fails(
    'no more than 2 people with every feature (a counter person given everything counts)',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, managers: [pid, 'u-owner'], owner: [], perms: { 'u-cashier': st0.features.map(f => f[0]) } } },
    400,
    'every canteen feature',
  );
  await ok('(kitchen back to defaults)', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { [kid]: null } } });
  await fails('a campus admin cannot change canteen staff', '/canteen/setup', { token: T.asha, method: 'PUT', body: cbase }, 403);
  // ---- inventory ----
  await run(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-store', tenant_id, 'Sita Store', 'store@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
  );
  T.store = await login('store@example.com', 'Pavan2026ok');
  await ok('super admin gives Sita the Inventory job', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, inventory: ['u-store'] },
  });
  const sa2 = (await api('/canteen/access', { token: T.store })).data;
  check(
    'inventory staff: only the inventory, opening on the canteen',
    sa2.inventory && sa2.can.inv_view && sa2.can.inv_in && !sa2.can.pos && !sa2.manage && !sa2.can.menu_items && !sa2.can.reports && sa2.desk === false,
  );
  await fails('…cannot sell', '/canteen/pos', { token: T.store, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } }, 403);
  await fails('counter staff cannot touch the inventory', '/canteen/inventory', { token: T.kavya }, 403);
  rice = await ok('add rice: 25 kg, alert at 10, ₹48/kg', '/canteen/inventory', {
    token: T.store,
    method: 'POST',
    body: { name: 'Rice', unit: 'kg', category: 'Grains', qty: '25', min_qty: '10', cost: '48' },
  });
  check('…stock and value', rice.qty === 25 && rice.value_paise === 25 * 4800 && !rice.low);
  await fails('the same item twice is refused', '/canteen/inventory', { token: T.store, method: 'POST', body: { name: 'rice', unit: 'kg' } }, 400, 'already');
  const r1 = await ok('used 18 kg', `/canteen/inventory/${rice.id}/move`, { token: T.store, method: 'POST', body: { kind: 'use', qty: '18' } });
  check('…7 kg left: low stock', r1.qty === 7 && r1.low === true);
  await fails(
    'cannot use more than is there',
    `/canteen/inventory/${rice.id}/move`,
    { token: T.store, method: 'POST', body: { kind: 'use', qty: '8' } },
    400,
    'Only 7',
  );
  await fails('waste needs a reason', `/canteen/inventory/${rice.id}/move`, { token: T.store, method: 'POST', body: { kind: 'waste', qty: '1' } }, 400, 'why');
  await ok('1 kg wasted (wet)', `/canteen/inventory/${rice.id}/move`, { token: T.store, method: 'POST', body: { kind: 'waste', qty: '1', note: 'got wet' } });
  const r3 = await ok('bought 50 kg for ₹2,500', `/canteen/inventory/${rice.id}/move`, {
    token: T.store,
    method: 'POST',
    body: { kind: 'in', qty: '50', cost: '2500', note: 'Sri Ram Traders' },
  });
  check('…56 kg, the new price ₹50/kg', r3.qty === 56 && r3.cost_paise === 5000 && !r3.low);
  const r4 = await ok('a count finds 55 kg', `/canteen/inventory/${rice.id}/move`, { token: T.store, method: 'POST', body: { kind: 'count', qty: '55' } });
  check('…the level is set to the count', r4.qty === 55);
  await fails(
    'a count with no number is refused (not taken as zero)',
    `/canteen/inventory/${rice.id}/move`,
    { token: T.store, method: 'POST', body: { kind: 'count' } },
    400,
    'Enter the quantity',
  );
  await fails('an unknown unit is refused', '/canteen/inventory', { token: T.store, method: 'POST', body: { name: 'Salt', unit: 'bucket' } }, 400, 'unit');
  const inv = (await api('/canteen/inventory', { token: T.store })).data;
  check(
    'every change is kept with who did it',
    inv.moves.length === 5 && inv.moves.every(m => m.user_name === 'Sita Store') && inv.moves[0].kind === 'count' && inv.moves[0].qty === -1,
  );
  const ir = (await api('/canteen/inventory/report?range=day', { token: T.store })).data;
  check('inventory report: bought, used, wasted', ir.bought_paise === 250000 && ir.rows[0].use === 18 && ir.rows[0].waste === 1 && ir.waste_paise === 4800);
  check(
    'the owner sees the inventory report too (and can look, not change)',
    (await api('/canteen/inventory/report', { token: T.owner })).status === 200 &&
      (await api('/canteen/inventory', { token: T.owner })).status === 200 &&
      (await api(`/canteen/inventory/${rice.id}/move`, { token: T.owner, method: 'POST', body: { kind: 'in', qty: '1' } })).status === 403,
  );
  const icsv = await fetch(API + '/canteen/inventory.csv', { headers: { authorization: 'Bearer ' + T.store } });
  check('inventory history downloads as CSV', icsv.status === 200 && /Sri Ram Traders/.test(await icsv.text()));
  check('managers have the inventory too', (await api('/canteen/inventory', { token: T.pavan })).status === 200);
  {
    const res = await api('/canteen/inventory.csv', { token: T.store, raw: true }),
      text = Buffer.from(await res.arrayBuffer()).toString('utf8'),
      lines = text.slice(1).split('\r\n').filter(Boolean);
    check(
      'history CSV: UTF-8 BOM, CRLF, the exact columns, a dated file name',
      res.status === 200 &&
        text.startsWith('﻿') &&
        text.endsWith('\r\n') &&
        lines[0] === 'When (campus time),Item,Category,Unit,Change,Quantity,Before,After,Cost (₹),Note,By' &&
        /attachment; filename="canteen-inventory-history-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv"/.test(res.headers.get('content-disposition') || ''),
      lines[0] + ' | ' + res.headers.get('content-disposition'),
    );
    check(
      '…oldest first, campus time as YYYY-MM-DD HH:MM, signed quantities (the opening count, used −18, wasted −1, in +50 with its cost)',
      lines.length === 6 &&
        lines.slice(1).every(l => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2},Rice,Grains,kg,/.test(l)) &&
        /,Count,25,0,25,0\.00,Opening stock,Sita Store$/.test(lines[1]) &&
        /,Used,-18,25,7,/.test(lines[2]) &&
        /,Wasted,-1,7,6,48\.00,got wet,/.test(lines[3]) &&
        /,Stock in,50,6,56,2500\.00,Sri Ram Traders,/.test(lines[4]),
      lines.join(' | '),
    );
    check("…a count down is a plain negative number (no ' in front)", /,Count,-1,56,55,50\.00,,Sita Store$/.test(lines[5]) && !text.includes("'-"), lines[5]);
    const none = Buffer.from(await (await api('/canteen/inventory.csv?from=2099-01-01&to=2099-01-31', { token: T.store, raw: true })).arrayBuffer()).toString(
      'utf8',
    );
    check('…?from=&to= limits the days (a future month: just the header)', none.slice(1).split('\r\n').filter(Boolean).length === 1);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
      td = await api(`/canteen/inventory.csv?from=${today}&to=${today}`, { token: T.store, raw: true });
    check(
      '…today only: all six, named for the days asked',
      Buffer.from(await td.arrayBuffer())
        .toString('utf8')
        .slice(1)
        .split('\r\n')
        .filter(Boolean).length === 6 && (td.headers.get('content-disposition') || '').includes(`history-${today}-to-${today}.csv`),
    );
    check('…counter staff get 403', (await api('/canteen/inventory.csv', { token: T.kavya, raw: true })).status === 403);
  }
  // ---- inventory categories: create, read, rename, reorder, delete ----
  const ic0 = (await api('/canteen/inventory', { token: T.store })).data;
  check(
    'the category typed on Rice became a real category, with its item count',
    ic0.cats.some(c => c.name === 'Grains' && c.items === 1) &&
      ic0.items.find(i => i.name === 'Rice').category_id === ic0.cats.find(c => c.name === 'Grains').id,
  );
  const dairy = await ok('add the category Dairy', '/canteen/inventory/categories', { token: T.store, method: 'POST', body: { name: 'Dairy' } });
  await fails(
    'the same category twice is refused (any letter case)',
    '/canteen/inventory/categories',
    { token: T.store, method: 'POST', body: { name: 'dairy' } },
    400,
    'already exists',
  );
  const milk = await ok('add Milk into Dairy', '/canteen/inventory', {
    token: T.store,
    method: 'POST',
    body: { name: 'Milk', unit: 'litre', category_id: dairy.id, qty: '20', min_qty: '5', cost: '56' },
  });
  check('…Milk is in Dairy', milk.category_id === dairy.id && milk.category === 'Dairy');
  await fails(
    'a category from another campus or a made-up one is refused',
    '/canteen/inventory',
    { token: T.store, method: 'POST', body: { name: 'Curd', unit: 'kg', category_id: 'nope' } },
    400,
    'category',
  );
  await ok('rename Dairy to Dairy & eggs', '/canteen/inventory/categories/' + dairy.id, { token: T.store, method: 'PATCH', body: { name: 'Dairy & eggs' } });
  const ic1 = (await api('/canteen/inventory', { token: T.store })).data;
  check('…the item shows the new name', ic1.items.find(i => i.id === milk.id).category === 'Dairy & eggs');
  await fails(
    "renaming onto another category's name is refused",
    '/canteen/inventory/categories/' + dairy.id,
    { token: T.store, method: 'PATCH', body: { name: 'grains' } },
    400,
    'already has that name',
  );
  const firstBefore = ic1.cats[0].name;
  await ok('move Dairy & eggs up', '/canteen/inventory/categories/' + dairy.id, { token: T.store, method: 'PATCH', body: { move: 'up' } });
  check('…it is now first', (await api('/canteen/inventory', { token: T.store })).data.cats[0].id === dairy.id && firstBefore !== 'Dairy & eggs');
  await ok('move a stock item to another category', '/canteen/inventory/' + milk.id, {
    token: T.store,
    method: 'PATCH',
    body: { category_id: ic1.cats.find(c => c.name === 'Grains').id },
  });
  await ok('…and back', '/canteen/inventory/' + milk.id, { token: T.store, method: 'PATCH', body: { category_id: dairy.id } });
  await fails(
    'a category with items cannot be deleted without saying where they go',
    '/canteen/inventory/categories/' + dairy.id,
    { token: T.store, method: 'DELETE', body: {} },
    409,
    'Pick where to move',
  );
  const gid = ic1.cats.find(c => c.name === 'Grains').id;
  const del = await ok('delete Dairy & eggs, moving Milk to Grains', '/canteen/inventory/categories/' + dairy.id, {
    token: T.store,
    method: 'DELETE',
    body: { move_to: gid },
  });
  const ic2 = (await api('/canteen/inventory', { token: T.store })).data;
  check(
    '…the category is gone and Milk is in Grains',
    del.moved === 1 && !ic2.cats.some(c => c.id === dairy.id) && ic2.items.find(i => i.id === milk.id).category === 'Grains',
  );
  const empty = await ok('an empty category', '/canteen/inventory/categories', { token: T.store, method: 'POST', body: { name: 'Spices' } });
  await ok('…deletes straight away', '/canteen/inventory/categories/' + empty.id, { token: T.store, method: 'DELETE', body: {} });
  await fails(
    'counter staff cannot change inventory categories',
    '/canteen/inventory/categories',
    { token: T.kavya, method: 'POST', body: { name: 'X' } },
    403,
  );
  check(
    'the inventory report groups by category',
    (await api('/canteen/inventory/report?range=day', { token: T.store })).data.by_category.some(c => c.category === 'Grains'),
  );
  const tur = await ok('turmeric in grams at ₹0.45 a gram', '/canteen/inventory', {
    token: T.store,
    method: 'POST',
    body: { name: 'Turmeric', unit: 'g', qty: '1000', cost: '0.45' },
  });
  check('…its value is exact (₹450, not rounded per gram)', tur.value_paise === 45000);
  await ok('…a count finds 990 g', `/canteen/inventory/${tur.id}/move`, { token: T.store, method: 'POST', body: { kind: 'count', qty: '990' } });
  check(
    "…the count's cost is the 10 g difference (₹4.50), not the whole stock",
    (await q("SELECT cost_paise FROM canteen_inv_moves WHERE item_id=? AND kind='count' ORDER BY created_at DESC LIMIT 1", tur.id))[0].cost_paise === 450,
  );
  await ok('remove turmeric', '/canteen/inventory/' + tur.id, { token: T.store, method: 'DELETE' });
  await ok('add a new Turmeric', '/canteen/inventory', { token: T.store, method: 'POST', body: { name: 'Turmeric', unit: 'g' } });
  await fails(
    'putting the old one back would make two with the same name',
    '/canteen/inventory/' + tur.id,
    { token: T.store, method: 'PATCH', body: { active: true } },
    400,
    'already has that name',
  );
  {
    const pan = await ok('Paneer: 2 kg, minimum 5 (low)', '/canteen/inventory', {
      token: T.store,
      method: 'POST',
      body: { name: 'Paneer', unit: 'kg', qty: '2', min_qty: '5', cost: '300' },
    });
    const res = await api('/canteen/inventory-stock.csv', { token: T.store, raw: true }),
      text = Buffer.from(await res.arrayBuffer()).toString('utf8'),
      lines = text.slice(1).split('\r\n').filter(Boolean);
    check(
      'stock list CSV: BOM, the exact columns, one row per active item in category order then name',
      res.status === 200 &&
        text.startsWith('﻿') &&
        lines[0] === 'Category,Item,Unit,Stock now,Minimum level,Cost per unit (₹),Stock value (₹),Status,Last changed (campus time)' &&
        lines.length === 5 &&
        lines
          .slice(1)
          .map(l => l.split(',')[1])
          .join() === 'Milk,Rice,Paneer,Turmeric',
      lines.join(' | '),
    );
    check(
      '…OK, Low and Out, values to 2 decimals, the last change in campus time',
      /^Grains,Rice,kg,55,10,50,2750\.00,OK,\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(lines[2]) &&
        /^,Paneer,kg,2,5,300,600\.00,Low,/.test(lines[3]) &&
        /^,Turmeric,g,0,0,0,0\.00,Out,/.test(lines[4]),
      lines.join(' | '),
    );
    check(
      '…the owner (reports) may download it too; counter staff may not',
      (await api('/canteen/inventory-stock.csv', { token: T.owner, raw: true })).status === 200 &&
        (await api('/canteen/inventory-stock.csv', { token: T.kavya, raw: true })).status === 403,
    );
    await ok('(Paneer removed)', '/canteen/inventory/' + pan.id, { token: T.store, method: 'DELETE' });
  }
  await run(`UPDATE tenants SET features_off='["canteen"]' WHERE id=?`, A2);
  check(
    'Tenants → Features: Canteen switched off for the campus hides the canteen for students and staff',
    (await api('/public/alpha/canteen')).data.on === false &&
      (await api('/canteen/pos', { token: T.kavya })).status === 403 &&
      (await api('/canteen/access', { token: T.pavan })).data.on === false,
  );
  await run('UPDATE tenants SET features_off=NULL WHERE id=?', A2);
  check('…and back on', (await api('/public/alpha/canteen')).data.on === true);
  await ok('campus admin can also sell at the counter', '/canteen/pos', { token: T.asha, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  await api('/canteen/close', { token: T.pavan, method: 'POST' });
  await fails(
    'nothing is sold while the canteen is closed',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } },
    400,
    'Open the canteen',
  );
  await ok('counter staff can open the day', '/canteen/open', { token: T.kavya, method: 'POST' });
  const live = await ok('an order in progress…', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  await fails(
    '…blocks switching the canteen off (no stranded orders)',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { on: false, managers: [pid] } },
    400,
    'still in progress',
  );
  await api(`/canteen/orders/${live.id}/ready`, { token: T.kavya, method: 'POST' });
  await api(`/canteen/orders/${live.id}/collected`, { token: T.kavya, method: 'POST' });
  await run(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-temp', tenant_id, 'Temp Cook', 'temp@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
  );
  await run(`INSERT INTO canteen_managers (tenant_id, user_id, created_at, kind) VALUES (?, 'u-temp', now()::text, 'kitchen')`, A2);
  await ok('a kitchen person is deactivated…', '/users/u-temp', { token: T.asha, method: 'PATCH', body: { is_active: 0 } });
  check('…their canteen job ends too (not back if reactivated)', !(await q("SELECT 1 FROM canteen_managers WHERE user_id='u-temp'")).length);
}
