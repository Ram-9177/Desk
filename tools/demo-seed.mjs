// Demo campus for the STAGING copy: one sign-in for every role and some data to try each screen with.
//
//   node tools/demo-seed.mjs            (from the app folder, while the app is running; reads .env)
//
// It adds a campus "Demo Campus" (slug demo) next to whatever else is in the database and never touches the other
// campuses. Running it again leaves the data as it is and only resets the demo passwords (and the order day).
// It refuses to run against the live site: PUBLIC_BASE_URL must be a staging or local address.
import fs from 'node:fs';
import crypto from 'node:crypto';
import pg from 'pg';

const env = { ...Object.fromEntries(readEnv()), ...process.env };
function readEnv() {
  if (!fs.existsSync('.env')) return [];
  return fs
    .readFileSync('.env', 'utf8')
    .split('\n')
    .map(l => /^([A-Z0-9_]+)=(.*)$/.exec(l.trim()))
    .filter(Boolean)
    .map(([, k, v]) => [k, v.replace(/^(['"])(.*)\1$/, '$2')]);
}
const base = String(env.PUBLIC_BASE_URL || 'http://localhost');
if (!/^https?:\/\/(localhost|127\.0\.0\.1|[^/]*staging[^/]*)(:\d+)?(\/|$)/i.test(base)) {
  console.error(`Refused: PUBLIC_BASE_URL is ${base}. Demo accounts are only for a staging or local copy, never the live site.`);
  process.exit(1);
}
const API = `http://127.0.0.1:${env.PORT || 4300}/api`;
const PW = env.DEMO_PASSWORD || 'Demo@12345';
const DOMAIN = 'tech.in'; // short, easy to type sign-ins; staging sends no email, so no message ever goes to these
const SLUG = 'demo';
const db = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });
const q = async (sql, ...a) => (await db.query(sql, a)).rows;
const hashPw = pw => {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}; // as db.js

async function api(p, { token, tenant, method = 'GET', body } = {}) {
  const r = await fetch(API + p, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(tenant ? { 'x-tenant-id': tenant } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${j.error?.message || JSON.stringify(j).slice(0, 200)}`);
  return j.data;
}
const login = async email => (await api('/auth/login', { method: 'POST', body: { email, password: PW } })).token;

// every demo sign-in: [email, name, what they do]
const PEOPLE = {
  sa: [`ram@${DOMAIN}`, 'Ram (Demo Super Admin)', 'Super admin: every campus, tenants, canteen set up'],
  admin: [`admin@${DOMAIN}`, 'Demo Campus Admin', 'Campus admin: tickets, people, services, notices, reports'],
  it: [`it@${DOMAIN}`, 'Demo IT Staff', 'Service provider: IT Support tickets'],
  maint: [`maintenance@${DOMAIN}`, 'Demo Maintenance Staff', 'Service provider: Maintenance tickets'],
  hostel: [`hostel@${DOMAIN}`, 'Demo Hostel Warden', 'Service provider: Hostel tickets'],
  leads: [`leads@${DOMAIN}`, 'Demo Tele-caller', 'Leads: tele-caller'],
  manager: [`canteen@${DOMAIN}`, 'Demo Canteen Manager', 'Canteen manager: menu, orders, reports, payments'],
  counter: [`counter@${DOMAIN}`, 'Demo Counter Staff', 'Canteen counter: POS, payments'],
  kitchen: [`kitchen@${DOMAIN}`, 'Demo Kitchen Staff', 'Canteen kitchen: KOT screen'],
};
const setPw = email =>
  q(
    'UPDATE users SET password_hash=$1, must_change_pw=0, pw_issued_at=NULL, temp_pw_hash=NULL, temp_pw_expires=NULL, is_active=1 WHERE lower(email)=lower($2)',
    hashPw(PW),
    email,
  );

try {
  // the first demo sign-ins were demo.<role>@demo.smru.edu.in: those accounts (and their data) move to the short addresses
  for (const [k, [email]] of Object.entries(PEOPLE)) {
    const was = `demo.${{ sa: 'superadmin', maint: 'maintenance', manager: 'canteen' }[k] || k}@demo.smru.edu.in`;
    await q('UPDATE users SET email=$1 WHERE lower(email)=lower($2) AND NOT EXISTS (SELECT 1 FROM users WHERE lower(email)=lower($1))', email, was);
  }
  await fetch(API + '/health').catch(() => {
    throw new Error(`The app is not answering on ${API}: start it first`);
  });
  // the demo super admin signs in like anyone else (made here: super admins have no sign-up screen)
  const [saEmail, saName] = PEOPLE.sa;
  if (!(await q('SELECT 1 FROM users WHERE lower(email)=lower($1)', saEmail)).length)
    await q(
      "INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) VALUES ($1, NULL, $2, $3, 'super_admin', $4, 1, 0)",
      crypto.randomUUID(),
      saName,
      saEmail,
      hashPw(PW),
    );
  await setPw(saEmail);
  const SA = await login(saEmail);

  let tid = (await q('SELECT id FROM tenants WHERE slug=$1', SLUG))[0]?.id;
  const fresh = !tid;
  if (fresh) {
    console.log('Making Demo Campus…');
    tid = (await api('/tenants', { token: SA, method: 'POST', body: { code: 'DEMO', name: 'Demo Campus', slug: SLUG, timezone: 'Asia/Kolkata' } })).id;
    const A = { token: SA, tenant: tid };
    const svc = async (code, name, description, icon) =>
      (await api('/services', { ...A, method: 'POST', body: { code, name, description, form_schema: { icon, form_type: 'general', fields: [] } } })).id;
    const S = {
      it: await svc('IT', 'IT Support', 'Wi-Fi, email, lab computers, printers', 'monitor'),
      maint: await svc('MAINT', 'Maintenance', 'Electrical, plumbing, furniture, AC', 'bolt'),
      hostel: await svc('HOSTEL', 'Hostel', 'Rooms, mess, laundry, warden', 'home'),
    };
    const user = async (k, body) => (await api('/users', { ...A, method: 'POST', body: { email: PEOPLE[k][0], name: PEOPLE[k][1], ...body } })).id;
    const U = {
      admin: await user('admin', { role: 'tenant_admin' }),
      it: await user('it', { service_ids: [S.it] }),
      maint: await user('maint', { service_ids: [S.maint] }),
      hostel: await user('hostel', { service_ids: [S.hostel] }),
      leads: await user('leads', {}),
      manager: await user('manager', {}),
      counter: await user('counter', {}),
      kitchen: await user('kitchen', {}),
    };
    for (const k of Object.keys(U)) await setPw(PEOPLE[k][0]);

    // ---- service desk: tickets raised from the student portal, some worked on ----
    const raise = async (service_id, name, subject, description, i, location = 'Main block') => {
      const r = await api(`/public/${SLUG}/tickets`, {
        method: 'POST',
        body: {
          service_id,
          name,
          email: `student${i}@${DOMAIN}`,
          phone: `90000000${String(i).padStart(2, '0')}`,
          identifier: `DEMO2026${String(i).padStart(3, '0')}`,
          department: 'B.Tech CSE',
          location,
          subject,
          description,
        },
      });
      return (await q('SELECT id FROM tickets WHERE tenant_id=$1 AND ticket_no=$2', tid, r.ticket_no))[0].id;
    };
    const T = [
      await raise(S.it, 'Aarav Kumar', 'Wi-Fi not working in library', 'The library Wi-Fi drops every few minutes since Monday.', 1),
      await raise(S.it, 'Diya Reddy', 'Cannot sign in to student email', 'It says my password is wrong, but I just reset it.', 2),
      await raise(S.it, 'Kabir Shah', 'Lab 3 projector has no signal', 'HDMI cable seems loose on the projector in Lab 3.', 3),
      await raise(S.maint, 'Meera Iyer', 'Fan not working, Room 214', 'The ceiling fan in Room 214 (Main block, 2nd floor) does not start.', 4),
      await raise(S.maint, 'Rohan Das', 'Leaking tap in washroom', 'Ground floor washroom near the canteen: tap keeps running.', 5),
      await raise(S.hostel, 'Ananya Rao', 'Room change request', 'Requesting a room change to B-block for the next semester.', 6),
      await raise(S.hostel, 'Vihaan Patel', 'Hot water not available', 'No hot water in C-block bathrooms in the mornings.', 7),
      await raise(S.maint, 'Isha Nair', 'Broken chair in classroom 105', 'Two chairs in classroom 105 have broken legs.', 8),
    ];
    const tok = { it: await login(PEOPLE.it[0]), maint: await login(PEOPLE.maint[0]), hostel: await login(PEOPLE.hostel[0]) };
    const act = (who, id, to, note) =>
      api(`/tickets/${id}/status`, { token: tok[who], method: 'POST', body: { to, note, is_internal: false, approved: true } });
    await act('it', T[0], 'in_progress', 'Checking the access point in the library now.');
    await act('it', T[1], 'in_progress', 'Your account was locked after the reset. Unlocking it.');
    await act('it', T[1], 'closed', 'Unlocked. Please sign in again with your new password.');
    await act('maint', T[3], 'in_progress', 'Electrician on the way.');
    await act('maint', T[4], 'in_progress', 'Plumber assigned.');
    await act('maint', T[4], 'closed', 'Tap washer replaced.');
    await act('hostel', T[6], 'in_progress', 'Geyser in C-block being checked.');

    // ---- notices ----
    await api('/notices', {
      ...A,
      method: 'POST',
      body: { title: 'Welcome to the demo campus', body: 'This is test data on the staging copy. Try anything here.', status: 'published', as_typed: true },
    });
    await api('/notices', {
      ...A,
      method: 'POST',
      body: {
        title: 'Library open till 10 pm during exams',
        body: 'From next Monday the library stays open until 10 pm.',
        status: 'published',
        as_typed: true,
      },
    });

    // ---- food feedback (messes and meal times) ----
    await api('/food/settings', {
      ...A,
      method: 'PUT',
      body: {
        locations: [{ name: 'Boys mess' }, { name: 'Girls mess' }],
        windows: { breakfast: ['07:00', '10:00'], lunch: ['12:00', '15:00'], dinner: ['19:00', '22:00'] },
      },
    }).catch(e => console.log('  (food settings skipped:', e.message + ')'));

    // ---- leads ----
    await api('/leads/setup', { token: await login(PEOPLE.admin[0]), tenant: tid, method: 'PUT', body: { on: true, callers: [U.leads] } }).catch(e =>
      console.log('  (leads skipped:', e.message + ')'),
    );
    const LT = await login(PEOPLE.leads[0]);
    for (const [phone, name, course] of [
      ['9876500011', 'Sneha Varma', 'MBA'],
      ['9876500012', 'Arjun Mehta', 'B.Tech CSE'],
      ['9876500013', 'Priya Singh', 'BBA'],
      ['9876500014', 'Rahul Joshi', 'M.Tech'],
    ])
      await api('/leads', { token: LT, method: 'POST', body: { phone, name, course } }).catch(e => console.log('  (lead skipped:', e.message + ')'));

    // ---- canteen ----
    await api('/canteen/setup', {
      ...A,
      method: 'PUT',
      body: { on: true, managers: [U.manager], counter: [U.counter], kitchen: [U.kitchen], name: 'Demo Café' },
    });
    const M = { token: await login(PEOPLE.manager[0]) };
    await api('/canteen/payments', { ...M, method: 'PUT', body: { upi_id: 'democafe@okhdfcbank', upi_name: 'Demo Cafe' } });
    const cat = async name => (await api('/canteen/categories', { ...M, method: 'POST', body: { name } })).id;
    const C = { tea: await cat('Tea & coffee'), tiffin: await cat('Tiffins'), meals: await cat('Meals'), snacks: await cat('Snacks') };
    const item = async (category_id, name, price, extra = {}) =>
      (await api('/canteen/items', { ...M, method: 'POST', body: { category_id, name, price, ...extra } })).id;
    const I = {
      tea: await item(C.tea, 'Masala tea', '15'),
      coffee: await item(C.tea, 'Filter coffee', '20'),
      dosa: await item(C.tiffin, 'Masala dosa', '45'),
      idli: await item(C.tiffin, 'Idli (2)', '30'),
      vada: await item(C.tiffin, 'Medu vada', '25'),
      veg: await item(C.meals, 'Veg meals', '80'),
      biryani: await item(C.meals, 'Chicken biryani', '140', { is_veg: false }),
      samosa: await item(C.snacks, 'Samosa', '15'),
      puff: await item(C.snacks, 'Egg puff', '25', { is_veg: false }),
      juice: await item(C.snacks, 'Fresh lime juice', '30'),
    };
    await api('/canteen/combos', {
      ...M,
      method: 'POST',
      body: {
        name: 'Dosa + Coffee',
        price: '60',
        category_id: C.tiffin,
        parts: [
          { item_id: I.dosa, qty: 1 },
          { item_id: I.coffee, qty: 1 },
        ],
      },
    });
    await api(`/canteen/items/${I.puff}`, { ...M, method: 'PATCH', body: { available: false } }); // shows the Unavailable switch
    await api('/canteen/open', { ...M, method: 'POST' });
    await api(`/canteen/items/${I.vada}/stock`, { ...M, method: 'POST', body: { sold_out: true } }); // and Sold out (resets each day)
    // counter sales
    const K = { token: await login(PEOPLE.counter[0]) };
    const sold = [];
    for (const [items, pay_mode, service] of [
      [
        [
          { id: I.tea, qty: 2 },
          { id: I.samosa, qty: 2 },
        ],
        'cash',
        'takeaway',
      ],
      [
        [
          { id: I.veg, qty: 1 },
          { id: I.juice, qty: 1 },
        ],
        'upi',
        'dine_in',
      ],
      [
        [
          { id: I.dosa, qty: 1 },
          { id: I.coffee, qty: 1 },
        ],
        'cash',
        'takeaway',
      ],
    ])
      sold.push(
        await api('/canteen/pos', {
          ...K,
          method: 'POST',
          body: { items, pay_mode, service, ...(pay_mode === 'upi' ? { upi_ref: String(400000000000 + (Date.now() % 1e9)) } : {}) },
        }),
      );
    for (const o of sold.slice(0, 2)) {
      await api(`/canteen/orders/${o.id}/ready`, { ...M, method: 'POST' }).catch(() => {});
      await api(`/canteen/orders/${o.id}/collected`, { ...M, method: 'POST' }).catch(() => {});
    }
    // a student orders online (UPI): one waiting for payment, one paid and in the kitchen
    const stu = `student@${DOMAIN}`;
    await api(`/public/${SLUG}/canteen/otp`, { method: 'POST', body: { email: stu } });
    const code = (
      await q("SELECT subject FROM notifications WHERE template_key='canteen_otp' AND recipient=$1 ORDER BY created_at DESC LIMIT 1", stu)
    )[0]?.subject.match(/\d{6}/)?.[0];
    const dev = (await api(`/public/${SLUG}/canteen/verify`, { method: 'POST', body: { email: stu, code } })).device;
    const order = items =>
      api(`/public/${SLUG}/canteen/orders`, { method: 'POST', body: { device: dev, name: 'Demo Student', phone: '9000000099', items, pay_mode: 'upi' } });
    const o1 = await order([
      { id: I.idli, qty: 1 },
      { id: I.coffee, qty: 1 },
    ]);
    await api(`/canteen/orders/${o1.id}/accepted`, { ...M, method: 'POST' });
    await order([{ id: I.biryani, qty: 1 }]); // left waiting for the UPI payment
  } else console.log('Demo Campus is already here: keeping its data, resetting the demo passwords.');

  for (const [email] of Object.values(PEOPLE)) await setPw(email);
  if (!fresh) {
    // the canteen open for today (a copy refreshed from live, or a new day)
    const M = { token: await login(PEOPLE.manager[0]) };
    await api('/canteen/open', { token: M.token, method: 'POST' }).catch(() => {});
  }
  const pad = s => s.padEnd(38);
  console.log(`\nDemo sign-ins (password for all: ${PW}), at ${base.replace(/\/$/, '')}/\n`);
  for (const [email, , what] of Object.values(PEOPLE)) console.log('  ' + pad(email) + what);
  console.log(`\n  Student pages (no sign-in): ${base.replace(/\/$/, '')}/#/d/${SLUG}   canteen: ${base.replace(/\/$/, '')}/${SLUG}/cafeteria`);
  console.log(`  Canteen ordering asks for an email code: staging sends no email, so read it in Email → Delivery log (any address works).`);
} catch (e) {
  console.error('Demo set up stopped:', e.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
