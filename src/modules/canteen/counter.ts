import {
  FLOORS,
  MAX_LINES,
  UTR,
  canteenName,
  dayOf,
  dealOf,
  isOpen,
  kotRole,
  needsOf,
  nextToken,
  payOf,
  portionsLeft,
  priceNow,
  printCfg,
  qrSvg,
  r3,
  rupees,
  stationOn,
  stockOut,
  str,
  timedOf,
  utrTaken,
} from './core.ts';
import crypto from 'node:crypto';
import { all, now, one, run, uid } from '../../db.ts';
import { HttpErr, S, bad, limit, notFound, wrap } from './ctx.ts';
import { needCan } from './access.ts';
import { seatTable, tablesOf, unseat } from './tables.ts';
import { addrOf, blocksOf, combosOf, giveBill, menuOf, menuTick, offNow, pub } from './kit.ts';
import { imgUrl } from './receipts.ts';
import { kotsSafe } from './printers.ts';

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  // ---- the counter (POS): a customer pays in person (walk-in, or a delivery taken at the counter / by phone), the order goes straight to the kitchen ----
  // a walk-in paying by UPI: a QR for the exact bill, shown on the counter screen; the order is made only after the cashier sees the money
  S.get('/canteen/pos/upi.svg', async (req, res, next) => {
    try {
      const a = await needCan(req, 'pos', 'pay'),
        p = payOf(a.tenant),
        amt = Math.round(Number(req.query.amount));
      if (!p.upi_id) throw bad('UPI is not set up for this canteen');
      if (!(amt > 0 && amt <= 10000000)) throw bad('Amount needed');
      const link = `upi://pay?${new URLSearchParams({ pa: p.upi_id, pn: p.upi_name || canteenName(a.tenant), am: (amt / 100).toFixed(2), cu: 'INR', tn: `${canteenName(a.tenant)} counter bill` })}`;
      res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }).send(await qrSvg(link));
    } catch (e) {
      next(e);
    }
  });
  S.get(
    '/canteen/pos',
    wrap(async req => {
      const a = await needCan(req, 'pos'),
        p = payOf(a.tenant);
      await menuTick(a.tenant);
      return {
        name: canteenName(a.tenant),
        open: isOpen(a.tenant),
        upi: true,
        upi_id: p.upi_id,
        cash: true,
        blocks: await blocksOf(a.tenant),
        floors: FLOORS,
        delivery_fee_paise: Math.round(p.delivery_fee * 100),
        print: printCfg(p, a.tenant),
        left: await portionsLeft(req.tenantId),
        menus_now: timedOf(a.tenant).now,
        ...(await menuOf(req.tenantId, false, a.tenant)),
      };
    }),
  );
  S.post(
    '/canteen/pos',
    wrap(async req => {
      const a = await needCan(req, 'pos'),
        tn = a.tenant,
        b = req.body;
      if (!isOpen(tn)) throw bad('Open the canteen for the day first');
      await menuTick(tn);
      const mode = b.pay_mode === 'upi' ? 'upi' : 'cash',
        lines = Array.isArray(b.items) ? b.items.slice(0, MAX_LINES + 1) : [];
      if (!lines.length) throw bad('Add at least one item');
      if (lines.length > MAX_LINES) throw bad('Too many different items in one bill');
      // walk-in (takeaway / dine in): no address. Delivery (e.g. a phone order): the address and a phone number for the delivery person
      const service = ['dine_in', 'delivery'].includes(b.service) ? b.service : 'takeaway',
        del = service === 'delivery';
      let addr = null,
        deliverTo = null;
      if (del) {
        ({ addr, deliverTo } = await addrOf(tn, b.addr && typeof b.addr === 'object' ? b.addr : {}));
        if (!str(b.name, 80)) throw bad("Enter the customer's name for the delivery");
        if (!str(b.phone, 20)) throw bad('Enter a phone number so the delivery person can reach the customer');
      }
      const rows = await all(`SELECT * FROM canteen_items WHERE tenant_id=? AND id = ANY(?::text[])`, tn.id, [...new Set(lines.map(l => String(l.id)))]),
        cats = await all('SELECT id, name FROM canteen_categories WHERE tenant_id=?', tn.id),
        out: any[] = [];
      const cmb = await combosOf(
        tn.id,
        rows.filter(r => r.is_combo).map(r => r.id),
      );
      for (const r of rows) if (r.is_combo && cmb[r.id].sold_out) r.sold_out = 1; // a combo is sold out when a part is
      for (const r of rows) if (r.is_combo && cmb[r.id].unavailable) r.available = 0; // and unavailable when a part is
      const tt = timedOf(tn);
      for (const l of lines) {
        const it = rows.find(r => r.id === String(l.id)),
          qty = Math.floor(Number(l.qty));
        if (!it || !it.active) throw bad('An item is no longer on the menu. Please refresh.');
        if (tt.off(it.id)) throw bad(offNow(it, tt));
        if (it.available === 0) throw bad(`${it.name} is switched to unavailable. Remove it, or make it available again (Stock button on this screen).`);
        if (it.sold_out) throw bad(`${it.name} is marked sold out. Remove it, or mark it back in stock (Stock button on this screen).`);
        if (!(qty >= 1 && qty <= 99)) throw bad(`Quantity for ${it.name} must be 1 to 99`);
        const prev = out.find(x => x.id === it.id);
        if (prev) {
          prev.qty = Math.min(99, prev.qty + qty);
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
          ...(it.is_combo ? { parts: cmb[it.id].parts } : {}),
        });
      }
      const fee = del ? Math.round(payOf(tn).delivery_fee * 100) : 0,
        total = out.reduce((s, x) => s + x.price_paise * x.qty, 0) + fee;
      if (b.expect_paise != null && Number(b.expect_paise) !== total)
        throw new HttpErr(
          409,
          'PRICE_CHANGED',
          `Prices changed (a deal ended or a price was edited). The bill is now ${rupees(total)}: check it with the customer and charge again.`,
        );
      if (!b.force_stock) {
        const need = await needsOf(tn.id, out),
          short: any[] = [];
        for (const [inv, e] of need) {
          const it = await one('SELECT name, unit, qty FROM canteen_inv_items WHERE id=? AND active=1', inv);
          if (it && it.qty + 1e-9 < e.qty) short.push(`${it.name}: ${r3(it.qty)} ${it.unit} left, ${e.for.join(', ')} needs ${e.qty}`);
        }
        if (short.length)
          throw new HttpErr(
            409,
            'LOW_STOCK',
            `The inventory shows too little stock: ${short.join('; ')}. Sell anyway if the stock is really there (then count it).`,
          );
      }
      // dine-in at a table: the table must be free (or this party's own, when staff add to it)
      const tableWanted = service === 'dine_in' && b.table_id;
      if (tableWanted && b.dry) {
        const tb = (await tablesOf(tn.id)).find(x => x.id === String(b.table_id));
        if (!tb || tb.status === 'off') throw bad('Pick a table from the list');
        if (tb.status === 'occupied' && !b.join_table)
          throw new HttpErr(409, 'TABLE_TAKEN', `Table ${tb.name} is occupied. Pick a free table, or free it first if the guests have left.`);
      }
      if (b.dry) return { ok: true, total_paise: total }; // checked before the customer pays by UPI: menu, prices and stock are fine
      let tendered = null,
        ref = null;
      if (mode === 'cash') {
        tendered = Math.round(Number(b.tendered) * 100);
        if (!Number.isFinite(tendered) || b.tendered === '' || b.tendered == null) tendered = total; // nothing typed: exact amount
        if (tendered < total) throw bad(`Cash received (${rupees(tendered)}) is less than the bill (${rupees(total)})`);
        if (tendered > total + 200000) throw bad('That cash amount looks wrong');
      } else {
        ref = str(b.upi_ref, 40).replace(/\s/g, '') || null;
        if (ref && !UTR.test(ref)) throw bad('A UPI reference number is 6 to 30 letters or digits');
        if (ref && (await utrTaken(ref))) throw bad('That UPI reference is already used on another order');
      }
      const day = dayOf(tn.timezone),
        seat = tableWanted ? await seatTable(tn.id, b.table_id, { join: !!b.join_table }) : null, // seated first: the order's time is then on or after the table's
        t = now();
      try {
        for (let i = 0; i < 5; i++) {
          const n = await nextToken(tn.id, day);
          const o: Obj = {
            id: uid(),
            tenant_id: tn.id,
            day,
            token_no: n,
            view_key: crypto.randomBytes(12).toString('base64url'),
            device_hash: null,
            email: '',
            name: str(b.name, 80) || 'Walk-in',
            phone: str(b.phone, 20) || null,
            note: str(b.note, 200) || null,
            items: JSON.stringify(out),
            total_paise: total,
            status: 'accepted',
            created_at: t,
            accepted_at: t,
            pay_mode: mode,
            pay_status: 'paid',
            paid_at: t,
            paid_by: req.user.id,
            upi_ref: ref,
            fulfil: del ? 'delivery' : 'pickup',
            channel: 'counter',
            cash_tendered_paise: tendered,
            handled_by: req.user.id,
            service,
            table_no: service === 'dine_in' ? (seat ? seat.table.name : str(b.table_no, 10) || null) : null,
            table_id: seat ? seat.table.id : null,
            deliver_to: deliverTo,
            deliver_addr: addr ? JSON.stringify(addr) : null,
            delivery_fee_paise: fee,
          };
          try {
            await run(
              `INSERT INTO canteen_orders (${Object.keys(o).join(',')}) VALUES (${Object.keys(o)
                .map(() => '?')
                .join(',')})`,
              ...Object.values(o),
            );
          } catch (e) {
            if (e.code !== '23505') throw e;
            if (/upi/.test(e.constraint || '')) throw bad('That UPI reference is already used on another order');
            continue;
          }
          o.bill_no = await giveBill(tn.id, o.id);
          await stockOut(tn.id, o, req.user);
          await kotsSafe(tn.id, o);
          return { ...pub({ ...o, cashier_name: req.user.name }), change_paise: tendered != null ? tendered - total : 0 };
        }
      } catch (e) {
        if (seat) await unseat(seat.table.id, seat.took);
        throw e;
      }
      if (seat) await unseat(seat.table.id, seat.took);
      throw new HttpErr(503, 'BUSY', 'Busy, please try again');
    }),
  );
  // a bill or KOT was printed: counts reprints, so a second copy says DUPLICATE
  // a bill or KOT print. Counts reprints, so a second copy says DUPLICATE.
  //  claim: a print station takes a job (only once, so two stations never print the same new order twice)
  //  route: a screen that is not the printer: sent to the station when one is on (a hand print is asked for there), else printed on this screen
  S.post(
    '/canteen/orders/:id/printed',
    wrap(async req => {
      const kind = req.body.kind === 'kot' ? 'kot' : 'bill',
        a = await needCan(req, 'print_bill', ...(kind === 'kot' ? ['kitchen'] : []));
      const o = await one('SELECT status, pay_status, bill_prints, kot_prints FROM canteen_orders WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!o) throw notFound();
      if (kind === 'bill' && o.pay_status !== 'paid') throw bad('A bill is printed once the order is paid');
      if (req.body.route) {
        const pr = payOf(a.tenant),
          to = kind === 'bill' ? 'counter' : kotRole(pr, req.tenantId);
        if (stationOn(req.tenantId, to)) {
          if (req.body.hand) await run(`UPDATE canteen_orders SET ${kind}_ask=1 WHERE id=?`, req.params.id);
          return { routed: to };
        }
      }
      const r = await one(
        `UPDATE canteen_orders SET ${kind}_prints = coalesce(${kind}_prints,0) + 1, ${kind}_ask=0 WHERE id=?${req.body.claim ? ` AND (coalesce(${kind}_prints,0)=0 OR ${kind}_ask=1)` : ''} RETURNING ${kind}_prints n`,
        req.params.id,
      );
      if (!r) return { skip: true };
      return { prints: r.n, duplicate: r.n > 1 };
    }),
  );
  // staff typing a UTR (counter UPI sale, confirming a student's payment): already used on another order, on any campus?
  S.get(
    '/canteen/utr-check',
    wrap(async req => {
      await needCan(req, 'pos', 'pay');
      limit('cutr-s:' + req.user.id, 600);
      const ref = str(req.query.ref, 40).replace(/\s/g, '');
      return { taken: UTR.test(ref) ? await utrTaken(ref, str(req.query.order, 60)) : false };
    }),
  );
}
