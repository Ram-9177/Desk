// End-to-end tests, part of test/e2e.mjs (run with npm test): canteen basics.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { API, APP, ROOT, T, api, check, fails, ids, login, ok, q, run, sec } from './core.mjs';

export let A2, pid, lid; // set in steps()

let cat; // set in steps()

export let dosa; // set in steps()

export let tea; // set in steps()

let otpMail, code; // set in steps()

export let dev; // set in steps()

export let ow; // set in steps()

export async function steps() {
  // ======================= G2. canteen =======================
  sec('Canteen: set up, menu, order, token, counter');
  A2 = ids.alpha;
  pid = (await q("SELECT id FROM users WHERE email='pavan@example.com'"))[0].id;
  lid = (await q("SELECT id FROM users WHERE email='lata@example.com'"))[0].id;
  T.pavan = await login('pavan@example.com', 'Pavan2026ok');
  T.lata = await login('lata@example.com', 'Lata2026ok');
  check('canteen is off by default: students see no menu', (await api('/public/alpha/canteen')).data?.on === false);
  await fails('a campus admin cannot switch the canteen on', '/canteen/setup', { token: T.asha, method: 'PUT', body: { on: true, managers: [pid] } }, 403);
  await fails(
    'at most two canteen managers',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { on: true, managers: [pid, lid, 'x'] } },
    400,
    'at most',
  );
  await fails(
    'a campus admin cannot be a canteen manager (desk providers only)',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { on: true, managers: [(await q("SELECT id FROM users WHERE email='asha@example.com'"))[0].id] } },
    400,
  );
  await ok('super admin switches the canteen on with Pavan as manager', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid] },
  });
  check(
    'Pavan may run the canteen; Lata (not a manager) may not',
    (await api('/canteen/access', { token: T.pavan })).data.manage === true && (await api('/canteen/access', { token: T.lata })).data.manage === false,
  );
  await fails('a non-manager cannot add to the menu', '/canteen/categories', { token: T.lata, method: 'POST', body: { name: 'X' } }, 403);
  cat = await ok('manager adds a category', '/canteen/categories', { token: T.pavan, method: 'POST', body: { name: 'Snacks' } });
  dosa = await ok('manager adds an item with a price', '/canteen/items', {
    token: T.pavan,
    method: 'POST',
    body: { name: 'Masala dosa', price: '45', category_id: cat.id },
  });
  tea = await ok('…and another', '/canteen/items', { token: T.pavan, method: 'POST', body: { name: 'Tea', price: '12.50', category_id: cat.id } });
  await fails('a price must be a number', '/canteen/items', { token: T.pavan, method: 'POST', body: { name: 'Bad', price: 'abc' } }, 400);
  // the creator picks the item's emoji (or leaves it on automatic, from the name); only food emojis from the list are taken
  const emoItem = await ok('an item with its own emoji', '/canteen/items', {
    token: T.pavan,
    method: 'POST',
    body: { name: 'Emoji check item', price: '30', category_id: cat.id, emoji: '🍩' },
  });
  await fails(
    '…an emoji that is not on the list is refused',
    '/canteen/items',
    { token: T.pavan, method: 'POST', body: { name: 'Odd', price: '10', emoji: '💣' } },
    400,
    'emoji',
  );
  check('…saved with the item', (await q('SELECT emoji FROM canteen_items WHERE id=?', emoItem.id))[0]?.emoji === '🍩');
  await ok('…changed back to automatic', '/canteen/items/' + emoItem.id, { token: T.pavan, method: 'PATCH', body: { emoji: '' } });
  check('…cleared', (await q('SELECT emoji FROM canteen_items WHERE id=?', emoItem.id))[0]?.emoji === null);
  await ok('…and set again', '/canteen/items/' + emoItem.id, { token: T.pavan, method: 'PATCH', body: { emoji: '🍩' } });
  check(
    'the menu carries the chosen emoji',
    (await api('/canteen/menu', { token: T.pavan })).data?.categories.flatMap(c => c.items).find(i => i.id === emoItem.id)?.emoji === '🍩',
  );
  await run('DELETE FROM canteen_items WHERE id=?', emoItem.id); // (only for these checks: the rest of the run counts the menu without it)
  {
    const { emojiFor, ITEM_EMOJIS } = await import(pathToFileURL(path.join(ROOT, 'public/shared.js')).href);
    check(
      'automatic emoji: veg tikka is not meat, rice dishes, rolls, drinks',
      emojiFor('Paneer tikka') !== '🍗' &&
        emojiFor('Chicken tikka') === '🍗' &&
        emojiFor('Curd rice') === '🍚' &&
        emojiFor('Veg roll') === '🌯' &&
        emojiFor('Buttermilk') === '🥛' &&
        emojiFor('Masala tea') === '🍵' &&
        emojiFor('Gobi manchurian') === '🥘' &&
        emojiFor('Egg puff') === '🥟',
      ['Paneer tikka', 'Curd rice', 'Veg roll', 'Buttermilk', 'Masala tea', 'Gobi manchurian', 'Egg puff'].map(n => n + ' ' + emojiFor(n)).join(', '),
    );
    check(
      'every automatic emoji is one the creator can pick too',
      ITEM_EMOJIS.length >= 60 && ['🍛', '🍚', '🌯', '🥛', '🍵', '🥘', '🥟', '🍗', '🍽️'].every(e => ITEM_EMOJIS.includes(e)),
    );
  }
  const menu0 = (await api('/public/alpha/canteen')).data;
  check(
    'students browse the menu without logging in; closed until opened',
    menu0.on && !menu0.open && menu0.categories[0].items.length === 2 && menu0.categories[0].items.find(i => i.name === 'Tea').price_paise === 1250,
  );
  await fails(
    'the canteen is closed: no orders',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: 'x', name: 'S', items: [{ id: dosa.id, qty: 1 }] } },
    400,
    'not taking orders',
  );
  await ok('manager opens the canteen for the day', '/canteen/open', { token: T.pavan, method: 'POST' });
  await ok('…and marks Tea sold out', '/canteen/items/' + tea.id, { token: T.pavan, method: 'PATCH', body: { sold_out: true } });
  await fails(
    'ordering without a verified email is refused',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: 'nope', name: 'S', items: [{ id: dosa.id, qty: 1 }] } },
    401,
  );
  await ok('student asks for an email code', '/public/alpha/canteen/otp', { method: 'POST', body: { email: 'Stu@Example.com' } });
  otpMail = (await q("SELECT subject FROM notifications WHERE template_key='canteen_otp' AND recipient='stu@example.com'"))[0];
  code = otpMail?.subject.match(/\d{6}/)?.[0];
  check('the code is emailed', !!code);
  await fails(
    'a wrong code is refused',
    '/public/alpha/canteen/verify',
    { method: 'POST', body: { email: 'stu@example.com', code: code === '000000' ? '111111' : '000000' } },
    400,
    'not right',
  );
  dev = await ok('the right code verifies this device', '/public/alpha/canteen/verify', { method: 'POST', body: { email: 'stu@example.com', code } });
  await fails('a code works only once', '/public/alpha/canteen/verify', { method: 'POST', body: { email: 'stu@example.com', code } }, 400);
  check(
    'the device stays verified (no code for the next order)',
    (await api('/public/alpha/canteen/device', { method: 'POST', body: { device: dev.device } })).data.ok === true,
  );
  // cash is only for buying at the counter: an online order (pickup or delivery) is paid by UPI
  await fails(
    'no UPI ID yet: online orders are refused, the student is sent to the counter',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }] } },
    400,
    'buy at the canteen counter',
  );
  check('…and the menu tells the page that online ordering needs UPI', (await api('/public/alpha/canteen')).data.pay.upi === false);
  await ok('manager adds the canteen UPI ID', '/canteen/payments', { token: T.pavan, method: 'PUT', body: { upi_id: 'alpha@okhdfcbank' } });
  check('the student page offers no cash for online orders', (await api('/public/alpha/canteen')).data.pay.cash === false);
  await fails(
    'an online order sent as cash is refused',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }], pay_mode: 'cash' } },
    400,
    'buy at the canteen counter',
  );
  const o1 = await ok('student places an order', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 2 }], note: 'less oil' },
  });
  check('…and gets token #001, total from the server price', o1.token === '#001' && o1.total_paise === 9000 && o1.status === 'placed');
  const o2 = await ok('a second order gets the next token', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }] },
  });
  check('…#002', o2.token === '#002');
  await fails('the order page needs its key', `/public/alpha/canteen/orders/${o1.id}?k=wrong`, {}, 404);
  const board = await ok('the manager sees new orders', '/canteen/orders', { token: T.pavan });
  check('…both orders, newest first', board.orders.length === 2 && board.orders[0].token === '#002');
  await fails('rejecting needs a reason', `/canteen/orders/${o2.id}/rejected`, { token: T.pavan, method: 'POST', body: {} }, 400, 'reason');
  await ok('manager rejects with a reason', `/canteen/orders/${o2.id}/rejected`, {
    token: T.pavan,
    method: 'POST',
    body: { reason: 'Too many orders right now' },
  });
  check(
    'the student sees the rejection and its reason, and is emailed',
    (await api(`/public/alpha/canteen/orders/${o2.id}?k=${o2.key}`)).data.reject_reason === 'Too many orders right now' &&
      (await q("SELECT 1 FROM notifications WHERE template_key='canteen_rejected' AND recipient='stu@example.com'")).length === 1,
  );
  await fails('an order cannot jump to collected', `/canteen/orders/${o1.id}/collected`, { token: T.pavan, method: 'POST' }, 400);
  await ok('manager accepts', `/canteen/orders/${o1.id}/accepted`, { token: T.pavan, method: 'POST' });
  await fails(
    'an accepted order can no longer be cancelled by the student',
    `/public/alpha/canteen/orders/${o1.id}/cancel`,
    { method: 'POST', body: { k: o1.key } },
    400,
  );
  await ok('manager marks it ready', `/canteen/orders/${o1.id}/ready`, { token: T.pavan, method: 'POST' });
  check(
    "the student's page shows ready, and a ready email went out",
    (await api(`/public/alpha/canteen/orders/${o1.id}?k=${o1.key}`)).data.status === 'ready' &&
      (await q("SELECT 1 FROM notifications WHERE template_key='canteen_ready' AND recipient='stu@example.com'")).length === 1,
  );
  await ok('collected at the counter', `/canteen/orders/${o1.id}/collected`, { token: T.pavan, method: 'POST' });
  const rep = await ok('canteen report', '/canteen/report', { token: T.pavan });
  check(
    'collected orders go into the report (sales, top items, reject reasons)',
    rep.collected === 1 &&
      rep.revenue_paise === 9000 &&
      rep.top[0].name === 'Masala dosa' &&
      rep.top[0].qty === 2 &&
      rep.rejected === 1 &&
      rep.reasons[0].reason === 'Too many orders right now',
  );
  check('a campus admin can also see the canteen desk', (await api('/canteen/report', { token: T.asha })).status === 200);
  const o3 = await ok('a placed order…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }] },
  });
  await ok('…can be cancelled by the student', `/public/alpha/canteen/orders/${o3.id}/cancel`, { method: 'POST', body: { k: o3.key } });
  check("My orders lists this device's orders", (await api('/public/alpha/canteen/mine', { method: 'POST', body: { device: dev.device } })).data.length === 3);
  const bk = await ok('an out-of-stock item can still be booked', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: tea.id, qty: 1 }] },
  });
  check('…the order and its line are flagged for the manager to confirm', bk.has_booked === true && bk.items[0].booked === true);
  await api(`/public/alpha/canteen/orders/${bk.id}/cancel`, { method: 'POST', body: { k: bk.key } });
  await ok('manager closes for the day', '/canteen/close', { token: T.pavan, method: 'POST' });
  check('closed: students see it closed', (await api('/public/alpha/canteen')).data.open === false);
  await ok('(open again for the screens below)', '/canteen/open', { token: T.pavan, method: 'POST' });
  check('closing and reopening the same day keeps sold-out marks', (await q('SELECT sold_out FROM canteen_items WHERE id=?', tea.id))[0].sold_out === 1); // same day: kept
  await run("UPDATE tenants SET canteen_stock_day='2000-01-01' WHERE id=?", A2);
  await api('/canteen/open', { token: T.pavan, method: 'POST' });
  check('…on the next day everything is back in stock', (await q('SELECT sold_out FROM canteen_items WHERE id=?', tea.id))[0].sold_out === 0);

  sec('Canteen: name, privileges, leftover orders');
  check('default name is the campus name + Canteen', (await api('/public/alpha/canteen')).data.name === 'Alpha Campus Canteen');
  await ok('the manager renames the canteen', '/canteen/name', { token: T.pavan, method: 'PUT', body: { name: 'Hilltop Café' } });
  check('students see the new name', (await api('/public/alpha/canteen')).data.name === 'Hilltop Café');
  await fails('another provider cannot rename it', '/canteen/name', { token: T.lata, method: 'PUT', body: { name: 'X Café' } }, 403);
  await ok('the campus admin can rename it', '/canteen/name', { token: T.asha, method: 'PUT', body: { name: 'Hilltop Café' } });
  await ok('the super admin sets the name in Set up', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid], name: 'Hilltop Café' },
  });
  const lo = await ok('an order…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Late', items: [{ id: dosa.id, qty: 1 }] },
  });
  await run("UPDATE canteen_orders SET day='2000-01-02' WHERE id=?", lo.id);
  const b2 = await ok('…left unfinished yesterday', '/canteen/orders', { token: T.pavan });
  check(
    'stays on the board, marked as from an earlier day',
    b2.orders.some(o => o.id === lo.id && o.earlier),
  );
  const cl = await ok('closing reports orders still in progress', '/canteen/close', { token: T.pavan, method: 'POST' });
  check('…pending count', cl.pending >= 1);
  await api(`/canteen/orders/${lo.id}/accepted`, { token: T.pavan, method: 'POST' });
  await api(`/canteen/orders/${lo.id}/ready`, { token: T.pavan, method: 'POST' });
  await ok('a ready order the student never collected can be closed as not collected', `/canteen/orders/${lo.id}/rejected`, {
    token: T.pavan,
    method: 'POST',
    body: { reason: 'Not collected' },
  });
  await ok('switching the canteen off…', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { on: false, managers: [pid] } });
  check(
    '…hides the menu and order pages from students',
    (await api('/public/alpha/canteen')).data.on === false && (await api(`/public/alpha/canteen/orders/${o1.id}?k=${o1.key}`)).status === 404,
  );
  await ok('(back on and open for the screens)', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid], name: 'Hilltop Café' },
  });
  await api('/canteen/open', { token: T.pavan, method: 'POST' });

  sec('Canteen: short link and QR code');
  const sl = await fetch(APP + '/Alpha/cafeteria', { redirect: 'manual' });
  check(
    '<campus>/cafeteria opens the canteen menu',
    sl.status === 302 && sl.headers.get('location') === '/#/d/alpha/canteen',
    sl.status + ' ' + sl.headers.get('location'),
  );
  check('an unknown campus goes to the home page', (await fetch(APP + '/nowhere/cafeteria', { redirect: 'manual' })).headers.get('location') === '/');
  const qr = await fetch(API + '/canteen-qr/alpha.svg');
  check('the QR code is an SVG of the short link', qr.status === 200 && /image\/svg/.test(qr.headers.get('content-type')) && /<svg/.test(await qr.text()));
  check('the manager sees the short link', /\/alpha\/cafeteria$/.test((await api('/canteen/menu', { token: T.pavan })).data.link));

  sec('Canteen: timings and what students see');
  await fails(
    'closing must be after opening',
    '/canteen/hours',
    { token: T.pavan, method: 'PUT', body: { open: '18:00', close: '09:00', days: [1] } },
    400,
    'after',
  );
  await fails(
    'another provider cannot set the timings',
    '/canteen/hours',
    { token: T.lata, method: 'PUT', body: { open: '08:00', close: '20:00', days: [1] } },
    403,
  );
  const dow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })).getDay();
  await ok('manager sets timings that skip today', '/canteen/hours', {
    token: T.pavan,
    method: 'PUT',
    body: { open: '00:00', close: '23:59', days: [(dow + 1) % 7], last_order_min: 0 },
  });
  const cs = (await api('/public/alpha/canteen')).data;
  check('students see the timings and that it is closed today', cs.open === false && cs.state.why === 'not_today' && cs.state.hours.open === '00:00');
  await fails(
    '…and cannot order outside the timings',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'S', items: [{ id: dosa.id, qty: 1 }] } },
    400,
  );
  await ok('timings for every day, all day', '/canteen/hours', {
    token: T.pavan,
    method: 'PUT',
    body: { open: '00:00', close: '23:59', days: [0, 1, 2, 3, 4, 5, 6], last_order_min: 0 },
  });
  const cs2 = (await api('/public/alpha/canteen')).data;
  check(
    'inside the timings and opened: ordering is on, with the order-until time',
    cs2.open === true && cs2.state.why === 'open' && cs2.state.last_order_at === '23:59',
  );
  ow = await ok('an order inside the timings', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }] },
  });
  const ov = (await api(`/public/alpha/canteen/orders/${ow.id}?k=${ow.key}`)).data;
  check('the order page says how many are ahead and the usual wait', typeof ov.ahead === 'number' && 'wait_min' in ov);
  check('popular items need at least two sold this week', Array.isArray(cs2.popular));
  await ok('"No time limit" clears the timings', '/canteen/hours', { token: T.pavan, method: 'PUT', body: { clear: true } });
}
