// End-to-end tests, part of test/e2e.mjs (run with npm test): canteen stock printing.
import { API, T, api, check, fails, login, ok, q, run, sec } from './core.mjs';
import { A2, dev, pid, tea } from './28-canteen-basics.mjs';
import { kid } from './29-canteen-payment-kitchen.mjs';
import { cbase, rice } from './30-canteen-counter.mjs';

export async function steps() {
  // ---- inventory and kitchen in sync: a recipe leaves the store when its order goes to the kitchen ----
  sec('Canteen: recipes, kitchen take-out, sold out from the store, print stations');
  const batter = await ok('store: dosa batter 1 kg, alert at 0.2', '/canteen/inventory', {
    token: T.store,
    method: 'POST',
    body: { name: 'Vada batter', unit: 'kg', qty: '1', min_qty: '0.2', cost: '80' },
  });
  const vada = await ok('manager adds Medu vada', '/canteen/items', { token: T.pavan, method: 'POST', body: { name: 'Medu vada', price: '20' } });
  await fails(
    'a recipe needs a stock item from the inventory',
    `/canteen/items/${vada.id}/recipe`,
    { token: T.pavan, method: 'PUT', body: { lines: [{ inv_id: 'nope', qty: 1 }] } },
    400,
    'inventory',
  );
  await fails(
    '…and a quantity above 0',
    `/canteen/items/${vada.id}/recipe`,
    { token: T.pavan, method: 'PUT', body: { lines: [{ inv_id: batter.id, qty: 0 }] } },
    400,
    'one plate',
  );
  await fails(
    'counter staff cannot change recipes',
    `/canteen/items/${vada.id}/recipe`,
    { token: T.kavya, method: 'PUT', body: { lines: [{ inv_id: batter.id, qty: 0.1 }] } },
    403,
  );
  const rcp = await ok('recipe: one plate takes 0.25 kg batter (the same item twice is added together)', `/canteen/items/${vada.id}/recipe`, {
    token: T.pavan,
    method: 'PUT',
    body: {
      lines: [
        { inv_id: batter.id, qty: 0.15 },
        { inv_id: batter.id, qty: '0.1' },
      ],
    },
  });
  check('…saved once, with the plates the store can make', rcp.lines.length === 1 && rcp.lines[0].qty === 0.25 && rcp.left === 4, JSON.stringify(rcp));
  check('the menu screen shows the recipe and the plates left', (await api('/canteen/menu', { token: T.pavan })).data.left[vada.id] === 4);
  check(
    'the inventory shows what uses it',
    (await api('/canteen/inventory', { token: T.store })).data.items.find(i => i.id === batter.id).used_in[0]?.name === 'Medu vada',
  );
  const bqty = async () => (await q('SELECT qty FROM canteen_inv_items WHERE id=?', batter.id))[0].qty;
  const v1 = await ok('counter sells 2 vada', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 2 }] } });
  check(
    '…0.5 kg batter leaves the store at once, noted with the order',
    (await bqty()) === 0.5 && (await q("SELECT note FROM canteen_inv_moves WHERE order_id=? AND kind='use'", v1.id))[0]?.note.includes(v1.token),
  );
  await fails(
    'selling more than the store has asks first',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 3 }] } },
    409,
    'too little stock',
  );
  const vOn = await ok('an online order for 1 vada…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Ravi', items: [{ id: vada.id, qty: 1 }] },
  });
  check('…takes nothing before it is paid', (await bqty()) === 0.5);
  await ok('…paid at the counter: to the kitchen', `/canteen/orders/${vOn.id}/accepted`, { token: T.kavya, method: 'POST' });
  check('…now its batter leaves the store', (await bqty()) === 0.25);
  await api(`/canteen/orders/${vOn.id}/accepted`, { token: T.kavya, method: 'POST' });
  check('…only once', (await bqty()) === 0.25);
  await ok('rejected before cooking…', `/canteen/orders/${vOn.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Customer left' } });
  check(
    '…puts its batter back',
    (await bqty()) === 0.5 && (await q("SELECT 1 FROM canteen_inv_moves WHERE order_id=? AND kind='return'", vOn.id)).length === 1,
  );
  await ok('kitchen starts cooking order 1', `/canteen/kitchen/${v1.id}/start`, { token: T.lata, method: 'POST' });
  await ok('…then it is rejected', `/canteen/orders/${v1.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Burnt, refunded' } });
  check('cooked food is not put back', (await bqty()) === 0.5);
  const kv = (await api('/canteen/kitchen', { token: T.lata })).data;
  check('the kitchen sees the store stock it may take out', Array.isArray(kv.take) && kv.take.find(i => i.id === batter.id)?.recipe === true);
  await ok('the kitchen takes 0.3 kg out of the store', `/canteen/inventory/${batter.id}/move`, {
    token: T.lata,
    method: 'POST',
    body: { kind: 'use', qty: '0.3', note: 'Kitchen: chutney' },
  });
  await fails('…but cannot buy stock in', `/canteen/inventory/${batter.id}/move`, { token: T.lata, method: 'POST', body: { kind: 'in', qty: '5' } }, 403);
  check(
    'below one plate: Medu vada is sold out by itself',
    (await q('SELECT sold_out, sold_out_by FROM canteen_items WHERE id=?', vada.id))[0].sold_out_by === 'stock',
  );
  check(
    '…the kitchen is told the store is running low',
    (await api('/canteen/kitchen', { token: T.lata })).data.low.some(i => i.id === batter.id),
  );
  await fails(
    '…and the counter cannot sell it',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 1 }] } },
    400,
    'sold out',
  );
  await ok('the store buys 2 kg', `/canteen/inventory/${batter.id}/move`, { token: T.store, method: 'POST', body: { kind: 'in', qty: '2', cost: '160' } });
  check('…Medu vada is back on its own', (await q('SELECT sold_out, sold_out_by FROM canteen_items WHERE id=?', vada.id))[0].sold_out === 0);
  await ok('marked sold out by hand…', `/canteen/items/${vada.id}/stock`, { token: T.kavya, method: 'POST', body: { sold_out: true } });
  await ok('…a stock change', `/canteen/inventory/${batter.id}/move`, { token: T.store, method: 'POST', body: { kind: 'in', qty: '1' } });
  check('…does not undo a hand mark', (await q('SELECT sold_out FROM canteen_items WHERE id=?', vada.id))[0].sold_out === 1);
  await api(`/canteen/items/${vada.id}/stock`, { token: T.kavya, method: 'POST', body: { sold_out: false } });
  const v4 = await ok('a sale that is cooked…', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 1 }] } });
  await api(`/canteen/orders/${v4.id}/ready`, { token: T.kavya, method: 'POST' });
  await ok('…and then not collected', `/canteen/orders/${v4.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Not collected' } });
  check('…keeps its stock used (ready food was made)', (await bqty()) === 2.95, String(await bqty()));
  const nOrd = async () => (await q('SELECT count(*)::int n FROM canteen_orders'))[0].n,
    n0 = await nOrd();
  const dry = (await api('/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 1 }], pay_mode: 'upi', dry: true } })).data;
  check(
    'the check before a UPI payment at the counter makes no order and takes no stock',
    dry?.ok === true && (await nOrd()) === n0 && (await bqty()) === 2.95,
  );
  check(
    '…and still asks first when the store is short',
    (await api('/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 30 }], pay_mode: 'upi', dry: true } })).error?.code ===
      'LOW_STOCK',
  );
  const v3 = await ok('the store says 0.1 kg but the counter sells anyway', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: { items: [{ id: vada.id, qty: 20 }], force_stock: true },
  }).catch(() => null);
  check(
    '…the stock stops at 0 and the change says count it',
    (await bqty()) === 0 && (await q('SELECT note FROM canteen_inv_moves WHERE order_id=?', v3?.id))[0]?.note.includes('count this stock'),
  );
  // ---- print stations ----
  const since = new Date().toISOString();
  const pq0 = (await api(`/canteen/print/queue?role=counter&since=${since}`, { token: T.kavya })).data;
  check('a counter print station starts empty (nothing from before it was on)', pq0.jobs.length === 0, JSON.stringify(pq0.jobs.map(j => j.kind)));
  const ps = await ok('a sale at the counter…', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  const pq1 = (await api(`/canteen/print/queue?role=counter&since=${since}`, { token: T.kavya })).data;
  check(
    '…its bill (and its KOT: one printer) waits at the counter station',
    pq1.jobs.some(j => j.kind === 'bill' && j.order.id === ps.id) && pq1.jobs.some(j => j.kind === 'kot' && j.order.id === ps.id),
    JSON.stringify(pq1.jobs.map(j => j.kind)),
  );
  const c1 = (await api(`/canteen/orders/${ps.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill', claim: true } })).data,
    c2 = (await api(`/canteen/orders/${ps.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill', claim: true } })).data;
  check('two stations never print the same bill twice', c1.prints === 1 && c2.skip === true);
  const rt = (await api(`/canteen/orders/${ps.id}/printed`, { token: T.pavan, method: 'POST', body: { kind: 'bill', route: true, hand: true } })).data;
  check('Print pressed on another screen goes to the counter station', rt.routed === 'counter');
  const pq2 = (await api(`/canteen/print/queue?role=counter&since=${since}`, { token: T.kavya })).data;
  check(
    '…which prints it as a duplicate copy',
    pq2.jobs.some(j => j.kind === 'bill' && j.order.id === ps.id) &&
      (await api(`/canteen/orders/${ps.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill', claim: true } })).data.duplicate === true,
  );
  await fails('kitchen staff cannot run the counter printer', `/canteen/print/queue?role=counter`, { token: T.lata }, 403);
  check('the kitchen screen can be the kitchen printer', (await api(`/canteen/print/queue?role=kitchen&since=${since}`, { token: T.lata })).status === 200);
  // ---- UPI at the counter: an order waiting to pay is approved as cash or UPI (with the UTR the cashier sees, or none) ----
  const u1 = await ok('an online order to pay at the counter…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Pays by UPI here', items: [{ id: tea.id, qty: 1 }] },
  });
  await fails(
    '…a UTR that is not one is refused',
    `/canteen/orders/${u1.id}/accepted`,
    { token: T.kavya, method: 'POST', body: { pay_mode: 'upi', upi_ref: '12' } },
    400,
    'UTR',
  );
  await fails(
    '…a UTR used on another order is refused',
    `/canteen/orders/${u1.id}/accepted`,
    { token: T.kavya, method: 'POST', body: { pay_mode: 'upi', upi_ref: 'ctr998877' } },
    400,
    'already used',
  );
  const u1a = await ok('…paid by UPI at the counter, with the UTR from the canteen app', `/canteen/orders/${u1.id}/accepted`, {
    token: T.kavya,
    method: 'POST',
    body: { pay_mode: 'upi', upi_ref: 'CNT4455667' },
  });
  check(
    '…recorded as UPI with its UTR, paid, to the kitchen',
    u1a.pay_mode === 'upi' && u1a.upi_ref === 'CNT4455667' && u1a.pay_status === 'paid' && u1a.status === 'accepted',
  );
  check('the counter can show the UPI QR for an order', (await api('/canteen/pos/upi.svg?amount=1250', { token: T.kavya, raw: true })).status === 200);
  for (const o of [u1]) {
    await api(`/canteen/orders/${o.id}/ready`, { token: T.kavya, method: 'POST' });
    await api(`/canteen/orders/${o.id}/collected`, { token: T.kavya, method: 'POST' });
  }
  await ok('tidy: the recipe removed', `/canteen/items/${vada.id}/recipe`, { token: T.pavan, method: 'PUT', body: { lines: [] } });
  await api(`/canteen/items/${vada.id}`, { token: T.pavan, method: 'DELETE' });
  await api(`/canteen/inventory/${batter.id}`, { token: T.store, method: 'DELETE' });
  for (const o of [ps, v3].filter(Boolean)) {
    await api(`/canteen/orders/${o.id}/ready`, { token: T.kavya, method: 'POST' });
    await api(`/canteen/orders/${o.id}/collected`, { token: T.kavya, method: 'POST' });
  }
  // ---- fine features: every small action is its own tick box ----
  await ok('a kitchen chef also helps with the inventory: Used and Wasted only', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { [kid]: ['kitchen', 'stock', 'ready', 'inv_view', 'inv_use'] } },
  });
  check(
    '…Lata sees the inventory and the kitchen',
    (await api('/canteen/inventory', { token: T.lata })).status === 200 &&
      (await api('/canteen/kitchen', { token: T.lata })).status === 200 &&
      (await api('/canteen/access', { token: T.lata })).data.inventory === true,
  );
  await ok('…she records 1 kg of rice used', `/canteen/inventory/${rice.id}/move`, { token: T.lata, method: 'POST', body: { kind: 'use', qty: '1' } });
  await ok('…and 1 kg wasted', `/canteen/inventory/${rice.id}/move`, { token: T.lata, method: 'POST', body: { kind: 'waste', qty: '1', note: 'burnt' } });
  await fails(
    '…but not stock in',
    `/canteen/inventory/${rice.id}/move`,
    { token: T.lata, method: 'POST', body: { kind: 'in', qty: '5' } },
    403,
    'job does not include',
  );
  await fails('…nor counts', `/canteen/inventory/${rice.id}/move`, { token: T.lata, method: 'POST', body: { kind: 'count', qty: '5' } }, 403);
  await fails('…nor new stock items', '/canteen/inventory', { token: T.lata, method: 'POST', body: { name: 'Sugar', unit: 'kg' } }, 403);
  await fails('…nor editing them', '/canteen/inventory/' + rice.id, { token: T.lata, method: 'PATCH', body: { min_qty: '1' } }, 403);
  await fails('…nor inventory categories', '/canteen/inventory/categories', { token: T.lata, method: 'POST', body: { name: 'Oils' } }, 403);
  await fails('…nor the inventory report', '/canteen/inventory/report', { token: T.lata }, 403);
  {
    const durl = t => 'data:text/csv;base64,' + Buffer.from(t).toString('base64'),
      file = 'Category,Item,Unit,Stock now,Minimum level,Cost per unit (₹)\nGrains,Rice,kg,40,10,50\nSpices,Jeera,kg,1,0.5,400\n';
    await fails(
      'Upload stock needs "Add, edit and remove stock items"',
      '/canteen/inventory/upload/preview',
      { token: T.lata, method: 'POST', body: { name: 's.csv', data: durl(file) } },
      403,
      'job does not include',
    );
    await fails(
      '…and so does the import',
      '/canteen/inventory/upload/import',
      { token: T.lata, method: 'POST', body: { name: 's.csv', data: durl(file) } },
      403,
    );
    await ok('Lata may edit stock items, but not count or add categories', '/canteen/setup', {
      token: T.sa,
      tenant: A2,
      method: 'PUT',
      body: { ...cbase, perms: { [kid]: ['kitchen', 'inv_view', 'inv_items'] } },
    });
    const p = await ok('…her preview', '/canteen/inventory/upload/preview', { token: T.lata, method: 'POST', body: { name: 's.csv', data: durl(file) } });
    check(
      '…a new stock level is skipped (needs Counts) and a new category refused (needs Inventory categories), with reasons',
      p.refused === 2 &&
        p.added === 0 &&
        /needs the Counts feature/.test(p.rows[0].reason) &&
        /Inventory categories feature/.test(p.rows[1].reason) &&
        p.rows[1].row === 3,
      JSON.stringify(p),
    );
  }
  await ok('(Lata back to the kitchen defaults)', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { [kid]: null } } });
  const noPay = ['pos', 'print_bill', 'orders', 'reject', 'ready', 'handover', 'openclose', 'stock'];
  await ok('a counter person without "confirm payments"', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-cashier': noPay } },
  });
  const npS = await ok('…still sells at the POS', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  await api(`/canteen/orders/${npS.id}/ready`, { token: T.kavya, method: 'POST' });
  await api(`/canteen/orders/${npS.id}/collected`, { token: T.kavya, method: 'POST' });
  const npO = await ok('a student order online', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'No pay', items: [{ id: tea.id, qty: 1 }] },
  });
  check(
    '…she sees it on the orders board',
    (await api('/canteen/orders', { token: T.kavya })).data.orders.some(o => o.id === npO.id),
  );
  await fails('…but cannot confirm its payment', `/canteen/orders/${npO.id}/accepted`, { token: T.kavya, method: 'POST' }, 403, 'job does not include');
  await ok('…she can still reject it', `/canteen/orders/${npO.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Testing the features' } });
  await ok('(Kavya back to the counter defaults)', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-cashier': null } },
  });
  await ok('the owner with only the reports screen', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-owner': ['reports'] } },
  });
  check(
    '…sees the report but cannot download the orders CSV',
    (await api('/canteen/report', { token: T.owner })).status === 200 &&
      (await fetch(API + '/canteen/orders.csv', { headers: { authorization: 'Bearer ' + T.owner } })).status === 403,
  );
  await ok('…until "Download orders (CSV)" is ticked', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-owner': ['reports', 'reports_csv'] } },
  });
  check('…then the CSV downloads', (await fetch(API + '/canteen/orders.csv', { headers: { authorization: 'Bearer ' + T.owner } })).status === 200);
  await ok('a menu person: items and prices, no deals', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-owner': ['menu_items'] } },
  });
  const tNow = (await api('/canteen/menu', { token: T.owner })).data.categories.flatMap(c => c.items).find(i => i.id === tea.id);
  await ok('…can change a price', '/canteen/items/' + tea.id, { token: T.owner, method: 'PATCH', body: { price: String(tNow.price_paise / 100) } });
  await fails(
    '…cannot start a deal on an item',
    '/canteen/items/' + tea.id,
    { token: T.owner, method: 'PATCH', body: { deal_pct: 20, deal_kind: 'flash', deal_minutes: 30 } },
    403,
    'job does not include',
  );
  await fails('…nor a sale on everything', '/canteen/deals/all', { token: T.owner, method: 'POST', body: { pct: 20, minutes: 30 } }, 403);
  await fails('…nor photos, categories or the menu upload', '/canteen/categories', { token: T.owner, method: 'POST', body: { name: 'Nope' } }, 403);
  check(
    '…(photo and upload refused too)',
    (await api(`/canteen/items/${tea.id}/photo`, { token: T.owner, method: 'DELETE' })).status === 403 &&
      (await api('/canteen/menu/import', { token: T.owner, method: 'POST', body: { rows: [] } })).status === 403,
  );
  await ok('(Omar back to the owner defaults)', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { 'u-owner': null } } });
  await run(`UPDATE canteen_managers SET perms='["pos","orders"]' WHERE user_id='u-cashier'`);
  const oldP = (await api('/canteen/access', { token: T.kavya })).data.can;
  check(
    'an old saved setting ["pos","orders"] opens up to the fine features it covered',
    ['pos', 'print_bill', 'orders', 'pay', 'reject', 'ready', 'handover'].every(f => oldP[f] === true) &&
      !oldP.openclose &&
      !oldP.stock &&
      !oldP.reports &&
      (await api('/canteen/setup', { token: T.sa, tenant: A2 })).data.perms['u-cashier'].slice().sort().join() ===
        'handover,orders,pay,pos,print_bill,ready,reject,tables',
  );
  await run(`UPDATE canteen_managers SET perms=NULL WHERE user_id='u-cashier'`);
  // ---- several roles per person: a main job, plus the jobs they also work ----
  await run(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-chef', tenant_id, 'Mira Chef', 'mira@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
  );
  T.mira = await login('mira@example.com', 'Pavan2026ok');
  const cb2 = { ...cbase, kitchen: [kid, 'u-chef'] };
  await fails(
    'another job must be a real one',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cb2, also: { 'u-chef': ['inventory', 'chef'] } } },
    400,
    'Unknown canteen job',
  );
  check('…and nothing was saved', !(await q("SELECT 1 FROM canteen_managers WHERE user_id='u-chef'")).length);
  await fails(
    'other jobs need a main job first',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, also: { 'u-chef': ['inventory'] } } },
    400,
    'main canteen job',
  );
  await ok('super admin makes Mira Kitchen, also Inventory', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cb2, also: { 'u-chef': ['inventory', 'kitchen'] } },
  });
  const ma = (await api('/canteen/access', { token: T.mira })).data;
  check(
    '…her roles are Kitchen and Inventory, from what she can do',
    ma.roles.join() === 'kitchen,inventory' &&
      ma.also.join() === 'inventory' &&
      ma.job === 'kitchen' &&
      ma.can.kitchen &&
      ma.can.inv_use &&
      ma.can.inv_in &&
      !ma.can.pos &&
      !ma.can.orders &&
      ma.desk === false,
    JSON.stringify(ma.roles),
  );
  const ms = (await api('/canteen/setup', { token: T.sa, tenant: A2 })).data;
  check(
    '…Set up lists her other job (her main job left out) and the combined defaults, not custom',
    ms.also['u-chef'].join() === 'inventory' &&
      ms.kitchen.includes('u-chef') &&
      !ms.custom.includes('u-chef') &&
      ['kitchen', 'stock', 'ready', 'inv_view', 'inv_in', 'inv_use', 'inv_count', 'inv_items', 'inv_categories', 'inv_reports'].every(f =>
        ms.perms['u-chef'].includes(f),
      ),
  );
  await ok('…she records 2 kg of rice used', `/canteen/inventory/${rice.id}/move`, { token: T.mira, method: 'POST', body: { kind: 'use', qty: '2' } });
  const mk = await ok('(a counter sale for the kitchen)', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  await ok('…and starts its KOT', `/canteen/kitchen/${mk.id}/start`, { token: T.mira, method: 'POST' });
  await api(`/canteen/orders/${mk.id}/ready`, { token: T.mira, method: 'POST' });
  await api(`/canteen/orders/${mk.id}/collected`, { token: T.kavya, method: 'POST' });
  await fails('…but cannot sell', '/canteen/pos', { token: T.mira, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } }, 403);
  await ok('a save that does not mention her other jobs keeps them', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: cb2 });
  check('…still Kitchen + Inventory', (await api('/canteen/access', { token: T.mira })).data.roles.join() === 'kitchen,inventory');
  await ok('the manager also works the counter', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cb2, also: { [pid]: ['counter'] } } });
  check('…still one manager: the 2-manager rule is fine', (await api('/canteen/access', { token: T.pavan })).data.also.join() === 'counter');
  await fails(
    'a third person who also works as manager is refused',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cb2, also: { 'u-chef': ['inventory', 'manager'], [kid]: ['manager'] } } },
    400,
    'every canteen feature',
  );
  await ok('(the manager back to manager only)', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cb2, also: { [pid]: [] } } });
  await ok('custom features for Mira…', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cb2, perms: { 'u-chef': ['kitchen', 'ready', 'inv_view'] } },
  });
  check('…are custom', (await api('/canteen/setup', { token: T.sa, tenant: A2 })).data.custom.includes('u-chef'));
  await ok('removing her other job', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cb2, also: { 'u-chef': [] } } });
  const mb2 = (await api('/canteen/access', { token: T.mira })).data;
  check(
    '…takes the inventory away, and her features go back to the kitchen defaults',
    !mb2.can.inv_view &&
      !mb2.can.inv_use &&
      mb2.can.kitchen &&
      mb2.can.stock &&
      mb2.roles.join() === 'kitchen' &&
      !mb2.also.length &&
      !(await api('/canteen/setup', { token: T.sa, tenant: A2 })).data.custom.includes('u-chef'),
  );
  await fails('…the inventory is refused now', '/canteen/inventory', { token: T.mira }, 403);
  await ok('(Mira: Kitchen, also Inventory, for the screens)', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cb2, also: { 'u-chef': ['inventory'] } },
  });
}
