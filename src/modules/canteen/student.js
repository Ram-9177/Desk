import {
  EMAIL,
  FLOORS,
  LIVE,
  MAX_LINES,
  MAX_OPEN_PER_DEVICE,
  MAX_QTY,
  OTP_MIN,
  UTR,
  addDays,
  canteenLive,
  canteenName,
  dayOf,
  dealOf,
  esc,
  nextToken,
  payOf,
  priceNow,
  qrSvg,
  rupees,
  sha,
  stateOf,
  str,
  timedOf,
  upiLink,
  utrTaken,
} from './core.js';
import { all, now, one, run, tx, uid } from '../../db.js';
import crypto from 'node:crypto';
import { HttpErr, P, app, bad, limit, notFound, tenantBySlug, wrap } from './ctx.js';
import { RATE_DAYS, addrOf, blocksOf, canRate, combosOf, deviceOf, expire, mail, menuOf, menuTick, offNow, prepMin, pub, shortLink } from './kit.js';
import { checkCode, dayCheck, imgUrl, otpHash } from './receipts.js';
import { seatTable, tablesOf, unseat } from './tables.js';

const orderByKey = async req => {
  const tn = await tenantBySlug(req.params.slug);
  if (!canteenLive(tn)) throw notFound();
  const o = await one('SELECT * FROM canteen_orders WHERE id=? AND tenant_id=?', req.params.id, tn.id);
  const k = String(req.query.k || req.body?.k || '');
  if (!o || Buffer.byteLength(k) !== Buffer.byteLength(o.view_key) || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(o.view_key))) throw notFound();
  return { tn, o };
};

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  // ================= short link + QR =================
  // https://<site>/<campus>/cafeteria opens the canteen menu (the link printed under the QR code at the counter)
  {
    app.get(['/:slug/cafeteria', '/desk/:slug/cafeteria'], async (req, res) => {
      const slug = String(req.params.slug).toLowerCase(),
        tn = await one('SELECT slug FROM tenants WHERE slug=? AND is_active=1', slug).catch(() => null);
      res.redirect(302, tn ? `${req.path.startsWith('/desk/') ? '/desk' : ''}/#/d/${tn.slug}/canteen` : '/');
    });
    app.get('/api/canteen-qr/:slug.svg', async (req, res, next) => {
      try {
        const tn = await one('SELECT slug FROM tenants WHERE slug=? AND is_active=1', String(req.params.slug).toLowerCase());
        if (!tn) throw notFound();
        const svg = await qrSvg(shortLink(tn));
        res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' }).send(svg);
      } catch (e) {
        next(e);
      }
    });
  }
  // ================= student (public, no login to browse) =================
  P.get(
    '/:slug/canteen',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug);
      if (!canteenLive(tn)) return { on: false, campus: tn.name, name: canteenName(tn) };
      await expire(tn);
      await menuTick(tn);
      const st = stateOf(tn),
        since = addDays(dayOf(tn.timezone), -6),
        pop = {},
        pay = payOf(tn);
      for (const o of await all(`SELECT items FROM canteen_orders WHERE tenant_id=? AND day>=? AND status='collected'`, tn.id, since))
        for (const it of JSON.parse(o.items)) pop[it.id] = (pop[it.id] || 0) + it.qty;
      // fast moving: the items ordered most today (at least 5 each), up to 5
      const fastQ = {};
      for (const o of await all(
        `SELECT items FROM canteen_orders WHERE tenant_id=? AND day=? AND status NOT IN ('cancelled','rejected')`,
        tn.id,
        dayOf(tn.timezone),
      ))
        for (const it of JSON.parse(o.items)) fastQ[it.id] = (fastQ[it.id] || 0) + it.qty;
      const fast = Object.entries(fastQ)
        .filter(x => x[1] >= 5)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(x => x[0]);
      const busy = (
        await one(`SELECT count(*) n FROM canteen_orders WHERE tenant_id=? AND day=? AND status IN ('placed','accepted')`, tn.id, dayOf(tn.timezone))
      ).n;
      return {
        on: true,
        open: st.accepting,
        state: st,
        busy,
        pay: {
          // cash is only for buying at the counter: an order placed online (pickup or delivery) is paid by UPI
          cash: false,
          upi: !!pay.upi_id,
          delivery: pay.delivery && !!pay.upi_id,
          delivery_cash: false,
          blocks: pay.delivery ? await blocksOf(tn) : [],
          floors: FLOORS,
          delivery_fee_paise: Math.round(pay.delivery_fee * 100),
          delivery_note: pay.delivery_note,
          pay_window_min: pay.pay_window_min,
        },
        wait_min: await prepMin(tn.id),
        popular: Object.entries(pop)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .filter(x => x[1] >= 2)
          .map(x => x[0]),
        fast,
        campus: tn.name,
        name: canteenName(tn),
        day: dayOf(tn.timezone),
        time_menus: (({ now, next }) => ({ now, next }))(timedOf(tn)),
        // dine-in: the tables, and which are free right now (an occupied one cannot be picked)
        tables: (await tablesOf(tn.id, { activeOnly: true })).map(t => ({ id: t.id, name: t.name, seats: t.seats, area: t.area, free: t.status === 'free' })),
        ...(await menuOf(tn.id, false, tn)),
      };
    }),
  );
  // step 1 of the first order on a device: email a six-digit code
  P.post(
    '/:slug/canteen/otp',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug);
      if (!canteenLive(tn)) throw notFound();
      const email = str(req.body.email, 120).toLowerCase();
      if (!EMAIL.test(email)) throw bad('Please enter a valid email address');
      // a hostel or campus Wi-Fi shares one address: per address generous, per email strict (on every campus together),
      // and a ceiling for the whole server so nobody can use the canteen to flood inboxes
      limit('cotp-ip:' + req.ip, 300);
      limit('cotp:' + email, 5);
      limit('cotp-all', 3000);
      const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
      await run('UPDATE canteen_otps SET used_at=? WHERE tenant_id=? AND email=? AND used_at IS NULL', now(), tn.id, email);
      await run(
        'INSERT INTO canteen_otps (id, tenant_id, email, code_hash, expires_at, created_at) VALUES (?,?,?,?,?,?)',
        uid(),
        tn.id,
        email,
        otpHash(tn.id, email, code),
        new Date(Date.now() + OTP_MIN * 6e4).toISOString(),
        now(),
      );
      await mail(tn, email, 'canteen_otp', `Your canteen code: ${code}`, [
        `Your code to order from ${esc(canteenName(tn))} is <b style="font-size:22px;letter-spacing:4px">${code}</b>`,
        `It works for ${OTP_MIN} minutes. If you did not ask for it, ignore this email.`,
      ]);
      return { sent: true, minutes: OTP_MIN };
    }),
  );
  // step 2: check the code; this device is remembered (a device key kept in the browser), so later orders need no code
  P.post(
    '/:slug/canteen/verify',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug);
      if (!canteenLive(tn)) throw notFound();
      const email = str(req.body.email, 120).toLowerCase(),
        code = str(req.body.code, 10);
      limit('cver-ip:' + req.ip, 3000);
      const o = await one('SELECT * FROM canteen_otps WHERE tenant_id=? AND email=? AND used_at IS NULL ORDER BY created_at DESC LIMIT 1', tn.id, email);
      if (!o || o.expires_at < now()) throw bad('That code has expired. Please ask for a new one.');
      // every try is counted before the code is looked at, in one step: many tries sent at once cannot all be checked
      // against the same count (5 tries is 5 tries, however fast they come)
      const counted = await one('UPDATE canteen_otps SET attempts=attempts+1 WHERE id=? AND attempts<5 RETURNING attempts', o.id);
      if (!counted) throw bad('Too many wrong tries. Please ask for a new code.');
      const want = otpHash(tn.id, email, code);
      if (!/^\d{6}$/.test(code) || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(o.code_hash)))
        throw bad('That code is not right. Please check the email and try again.');
      // …and a code verifies one device: of two right tries at once, one wins
      if (!(await one('UPDATE canteen_otps SET used_at=? WHERE id=? AND used_at IS NULL RETURNING id', now(), o.id)))
        throw bad('That code has expired. Please ask for a new one.');
      const device = crypto.randomBytes(24).toString('base64url');
      await run(
        'INSERT INTO canteen_devices (token_hash, tenant_id, email, created_at, last_used_at) VALUES (?,?,?,?,?)',
        sha(device),
        tn.id,
        email,
        now(),
        now(),
      );
      return { device, email };
    }),
  );
  P.post(
    '/:slug/canteen/device',
    wrap(async req => {
      // is this device still verified?
      const tn = await tenantBySlug(req.params.slug),
        dv = await deviceOf(tn.id, req.body.device);
      return dv ? { ok: true, email: dv.email } : { ok: false };
    }),
  );
  P.post(
    '/:slug/canteen/orders',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug),
        b = req.body;
      if (!canteenLive(tn)) throw notFound();
      const st = stateOf(tn);
      if (!st.accepting)
        throw bad(
          st.why === 'later'
            ? `The canteen opens at ${st.opens_at}.`
            : st.why === 'last_orders_done'
              ? `Last orders are over for today (closes at ${st.closes_at}).`
              : 'The canteen is not taking orders right now.',
        );
      const dv = await deviceOf(tn.id, b.device);
      if (!dv) throw new HttpErr(401, 'VERIFY', 'Please verify your email first');
      limit('cord:' + dv.token_hash, 40); // orders per phone per hour
      const name = str(b.name, 80);
      if (!name) throw bad('Please enter your name');
      const lines = Array.isArray(b.items) ? b.items.slice(0, MAX_LINES + 1) : [];
      if (!lines.length) throw bad('Your cart is empty');
      if (lines.length > MAX_LINES) throw bad('Too many different items in one order');
      const pay = payOf(tn),
        mode = 'upi', // online orders are paid by UPI; cash only for buying at the counter
        fulfil = b.fulfil === 'delivery' ? 'delivery' : 'pickup';
      if (b.pay_mode === 'cash') throw bad('Online orders are paid by UPI. To pay cash, buy at the canteen counter.');
      if (!pay.upi_id) throw bad("Online orders are paid by UPI, and this canteen hasn't set up UPI yet. Please buy at the canteen counter.");
      if (fulfil === 'delivery' && !pay.delivery) throw bad('Delivery is not available. Please choose pickup.');
      // delivery address: Block (from the campus list, or typed when the campus has none / "Other"), floor, room, landmark
      let deliverTo = null,
        addr = null;
      if (fulfil === 'delivery') {
        const a = b.addr && typeof b.addr === 'object' ? b.addr : null;
        if (a) ({ addr, deliverTo } = await addrOf(tn, a));
        else {
          deliverTo = str(b.deliver_to, 120);
          if (deliverTo.length < 3) throw bad('Please say where to deliver (block, floor, room)');
        }
      }
      if (fulfil === 'delivery' && !str(b.phone, 20)) throw bad('Please give a phone number so the delivery person can reach you');
      const dineIn = fulfil === 'pickup' && b.service === 'dine_in';
      if (dineIn && !b.table_id) throw bad('Pick a table to eat here, or choose pickup');
      if (dineIn && (await one(`SELECT 1 FROM canteen_orders WHERE device_hash=? AND table_id IS NOT NULL AND status IN ${LIVE} LIMIT 1`, dv.token_hash)))
        throw bad('You already have a table. Finish that order first, or choose pickup for this one.');
      await expire(tn);
      await menuTick(tn);
      const open = await one(`SELECT count(*) n FROM canteen_orders WHERE device_hash=? AND status IN ${LIVE}`, dv.token_hash);
      if (open.n >= MAX_OPEN_PER_DEVICE) throw bad(`You already have ${open.n} orders in progress. Please collect them first.`);
      const ids = [...new Set(lines.map(l => String(l.id)))];
      const rows = await all(`SELECT * FROM canteen_items WHERE tenant_id=? AND id = ANY(?::text[])`, tn.id, ids);
      const out = [],
        cats = await all('SELECT id, name FROM canteen_categories WHERE tenant_id=?', tn.id),
        cmb = await combosOf(
          tn.id,
          rows.filter(r => r.is_combo).map(r => r.id),
        );
      for (const r of rows) if (r.is_combo && cmb[r.id].sold_out) r.sold_out = 1; // a combo is sold out when a part is
      for (const r of rows) if (r.is_combo && cmb[r.id].unavailable) r.available = 0; // and unavailable when a part is
      const tt = timedOf(tn);
      for (const l of lines) {
        const it = rows.find(r => r.id === String(l.id)),
          qty = Math.floor(Number(l.qty));
        if (!it || !it.active) throw bad('Something in your cart is no longer on the menu. Please refresh.');
        if (tt.off(it.id)) throw bad(offNow(it, tt));
        if (it.available === 0) throw bad(`${it.name} is unavailable right now. Please remove it from your cart.`);
        // out of stock: still bookable; the manager confirms it can be made before the order goes to the kitchen
        if (!(qty >= 1 && qty <= MAX_QTY)) throw bad(`Quantity for ${it.name} must be 1 to ${MAX_QTY}`);
        const prev = out.find(x => x.id === it.id);
        if (prev) {
          prev.qty = Math.min(MAX_QTY, prev.qty + qty);
          continue;
        }
        const d = dealOf(it),
          cat = cats.find(c => c.id === it.category_id)?.name || null;
        out.push({
          id: it.id,
          name: it.name,
          price_paise: priceNow(it),
          qty,
          ...(it.image_key ? { img: imgUrl(it.image_key) } : {}),
          ...(d ? { mrp_paise: it.price_paise, deal: d.kind, pct: d.pct } : {}),
          ...(cat ? { category: cat } : {}),
          ...(it.sold_out ? { booked: true } : {}),
          ...(it.is_combo ? { parts: cmb[it.id].parts } : {}),
        });
      }
      const fee = fulfil === 'delivery' ? Math.round(pay.delivery_fee * 100) : 0,
        total = out.reduce((s, x) => s + x.price_paise * x.qty, 0) + fee,
        day = dayOf(tn.timezone);
      // the student saw a total; if a deal ended or a price changed meanwhile, say so instead of charging a different amount
      if (b.expect_paise != null && Number(b.expect_paise) !== total)
        throw new HttpErr(
          409,
          'PRICE_CHANGED',
          `Prices changed while you were ordering. The total is now ${rupees(total)}. Please check your cart and order again.`,
        );
      await run('UPDATE canteen_devices SET last_used_at=? WHERE token_hash=?', now(), dv.token_hash);
      const seat = dineIn ? await seatTable(tn.id, b.table_id) : null; // students never join a taken table
      for (let i = 0; i < 5; i++) {
        // the next token of the day; a race on the unique index just takes the next one
        const n = await nextToken(tn.id, day);
        const o = {
          id: uid(),
          tenant_id: tn.id,
          day,
          token_no: n,
          view_key: crypto.randomBytes(12).toString('base64url'),
          device_hash: dv.token_hash,
          email: dv.email,
          name,
          phone: str(b.phone, 20) || null,
          note: str(b.note, 200) || null,
          items: JSON.stringify(out),
          total_paise: total,
          status: 'placed',
          created_at: now(),
          pay_mode: mode,
          pay_status: 'unpaid',
          fulfil,
          has_booked: out.some(x => x.booked) ? 1 : 0,
          deliver_to: deliverTo,
          deliver_addr: addr ? JSON.stringify(addr) : null,
          delivery_fee_paise: fee,
          ...(seat ? { service: 'dine_in', table_id: seat.table.id, table_no: seat.table.name } : {}),
        };
        try {
          await run(
            `INSERT INTO canteen_orders (${Object.keys(o).join(',')}) VALUES (${Object.keys(o)
              .map(() => '?')
              .join(',')})`,
            ...Object.values(o),
          );
          return { ...pub(o), key: o.view_key };
        } catch (e) {
          if (e.code !== '23505') {
            if (seat) await unseat(seat.table.id, seat.took);
            throw e;
          }
        }
      }
      if (seat) await unseat(seat.table.id, seat.took);
      throw new HttpErr(503, 'BUSY', 'The canteen is busy, please try again');
    }),
  );
  P.get(
    '/:slug/canteen/orders/:id',
    wrap(async req => {
      let { tn, o } = await orderByKey(req);
      if (o.status === 'placed') {
        await expire(tn);
        o = await one('SELECT * FROM canteen_orders WHERE id=?', o.id);
      }
      const pay = payOf(tn),
        upi = o.status === 'placed' && o.pay_mode === 'upi' && pay.upi_id ? { link: upiLink(pay, o), id: pay.upi_id, name: pay.upi_name } : null;
      const pay_by = o.status === 'placed' && o.pay_status === 'unpaid' ? new Date(Date.parse(o.created_at) + pay.pay_window_min * 6e4).toISOString() : null;
      const ahead = ['placed', 'accepted'].includes(o.status)
        ? (await one(`SELECT count(*) n FROM canteen_orders WHERE tenant_id=? AND day=? AND token_no<? AND status='accepted'`, tn.id, o.day, o.token_no)).n
        : 0;
      const ratings = o.status === 'collected' ? await all('SELECT item_id, stars, comment FROM canteen_ratings WHERE order_id=?', o.id) : [];
      return {
        ...pub(o),
        canteen: canteenName(tn),
        can_rate: canRate(o),
        rated: !!o.rated_at,
        ratings,
        feedback_note: o.feedback_note || '',
        ahead,
        wait_min: await prepMin(tn.id),
        upi,
        pay_by,
        server_time: now(),
        check: o.pay_status === 'paid' ? { ...dayCheck(tn.id, dayOf(tn.timezone)), code: checkCode(o) } : null,
      };
    }),
  );
  // the student paid by UPI: they send the reference number (UTR) from their UPI app; staff check it and send the order to the kitchen
  P.post(
    '/:slug/canteen/orders/:id/upi-ref',
    wrap(async req => {
      const { tn } = await orderByKey(req);
      await expire(tn);
      const o = await one('SELECT * FROM canteen_orders WHERE id=?', req.params.id); // past the pay time: already cancelled
      limit('cupi:' + o.id, 10);
      const ref = str(req.body.ref, 40).replace(/\s/g, '');
      if (!UTR.test(ref)) throw bad('Enter the UPI reference number (UTR) from your UPI app: 6 to 30 letters or digits');
      if (o.status !== 'placed' || o.pay_mode !== 'upi') throw bad('This order is not waiting for a UPI payment');
      if (await utrTaken(ref, o.id)) throw bad('That reference number is already used on another order. Check the UTR in your UPI app.');
      const ru = await run(
        `UPDATE canteen_orders SET upi_ref=?, pay_status='claimed' WHERE id=? AND status='placed' AND coalesce(pay_status,'unpaid')<>'paid'`,
        ref,
        o.id,
      );
      if (!ru.changes) throw bad('This order is no longer waiting for payment. Please refresh.');
      return { ok: true, pay_status: 'claimed' };
    }),
  );
  // feedback on a collected / delivered order: stars (1-5) for each item taken, an optional comment each, a note. Sent again it replaces the earlier one.
  P.post(
    '/:slug/canteen/orders/:id/feedback',
    wrap(async req => {
      const { tn, o } = await orderByKey(req);
      limit('crate:' + o.id, 20);
      if (o.status !== 'collected') throw bad('You can rate your food once you have it');
      if (!canRate(o)) throw bad(`Feedback is open for ${RATE_DAYS} days after the order`);
      const taken = JSON.parse(o.items),
        got = Array.isArray(req.body.items) ? req.body.items : [],
        rows = [];
      for (const it of taken) {
        const g = got.find(x => x && String(x.id) === it.id);
        if (!g || g.stars == null || g.stars === '') continue;
        const st = Math.round(Number(g.stars));
        if (!(st >= 1 && st <= 5)) throw bad('Stars are 1 to 5');
        if (!rows.some(r => r.id === it.id)) rows.push({ id: it.id, name: it.name, stars: st, comment: str(g.comment, 300) || null });
      }
      if (!rows.length) throw bad('Tap the stars for at least one item');
      await tx(async () => {
        await run('DELETE FROM canteen_ratings WHERE order_id=?', o.id);
        for (const r of rows)
          await run(
            'INSERT INTO canteen_ratings (tenant_id, order_id, item_id, item_name, stars, comment, day, created_at) VALUES (?,?,?,?,?,?,?,?)',
            tn.id,
            o.id,
            r.id,
            r.name,
            r.stars,
            r.comment,
            o.day,
            now(),
          );
        await run('UPDATE canteen_orders SET rated_at=?, feedback_note=? WHERE id=?', now(), str(req.body.note, 500) || null, o.id);
      });
      return { ok: true, rated: rows.length };
    }),
  );
  // while the student types the UTR: is it already used on another order (any campus)? Only for their own order (its key)
  P.get(
    '/:slug/canteen/orders/:id/utr-check',
    wrap(async req => {
      const { o } = await orderByKey(req);
      limit('cutr:' + o.id, 120);
      const ref = str(req.query.ref, 40).replace(/\s/g, '');
      return { taken: UTR.test(ref) ? await utrTaken(ref, o.id) : false };
    }),
  );
  // the same UPI payment as a QR code (for paying from another phone or a laptop screen)
  P.get('/:slug/canteen/orders/:id/upi.svg', async (req, res, next) => {
    try {
      const { tn, o } = await orderByKey(req),
        pay = payOf(tn);
      if (!pay.upi_id || o.pay_mode !== 'upi') throw notFound();
      res.set('Content-Type', 'image/svg+xml').send(await qrSvg(upiLink(pay, o)));
    } catch (e) {
      next(e);
    }
  });
  P.post(
    '/:slug/canteen/orders/:id/cancel',
    wrap(async req => {
      const { o } = await orderByKey(req);
      if (o.pay_status === 'claimed') throw bad('You sent a UPI payment for this order. Please ask at the counter.');
      const r = await run(
        `UPDATE canteen_orders SET status='cancelled', closed_at=? WHERE id=? AND status='placed' AND coalesce(pay_status,'unpaid')='unpaid'`,
        now(),
        o.id,
      );
      if (!r.changes) throw bad('The canteen has already taken this order, so it can no longer be cancelled.');
      return pub({ ...o, status: 'cancelled' });
    }),
  );
  // this device's recent orders (the last 3 days), for "My orders"
  P.post(
    '/:slug/canteen/mine',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug),
        dv = await deviceOf(tn.id, req.body.device);
      if (!dv) return [];
      await expire(tn);
      const rows = await all(
        'SELECT * FROM canteen_orders WHERE device_hash=? AND tenant_id=? AND day>=? ORDER BY created_at DESC LIMIT 20',
        dv.token_hash,
        tn.id,
        addDays(dayOf(tn.timezone), -2),
      );
      return rows.map(o => ({ ...pub(o), key: o.view_key }));
    }),
  );
}
