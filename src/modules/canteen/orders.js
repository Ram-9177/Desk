import { all, now, one, run } from '../../db.js';
import {
  LIVE,
  NEXT,
  STATUS,
  UTR,
  canteenName,
  dayOf,
  esc,
  isOpen,
  payOf,
  printCfg,
  rupees,
  stateOf,
  stockBack,
  stockOut,
  str,
  tokenLabel,
  utrTaken,
} from './core.js';
import { S, bad, notFound, wrap } from './ctx.js';
import { checkCode, dayCheck } from './receipts.js';
import { needCan } from './access.js';
import { expire, giveBill, mail, orderLink, pub, withCashier } from './kit.js';
import { kotsSafe } from './printers.js';

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  // ---- orders ----
  S.get(
    '/canteen/orders',
    wrap(async req => {
      const a0 = await needCan(req, 'orders');
      await expire(a0.tenant);
      const a = a0,
        day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day || '') ? req.query.day : dayOf(a.tenant.timezone);
      const rows = await all(
        `SELECT * FROM canteen_orders WHERE tenant_id=? AND (day=? OR (day<? AND status IN ${LIVE})) ORDER BY day DESC, token_no DESC`,
        req.tenantId,
        day,
        day,
      );
      const pr = payOf(a.tenant);
      return {
        sla: { prep: pr.prep_sla_min, delivery: pr.delivery_sla_min },
        print: printCfg(pr, a.tenant),
        upi: pr.upi_id ? { id: pr.upi_id } : null,
        day,
        open: isOpen(a.tenant),
        state: stateOf(a.tenant),
        name: canteenName(a.tenant),
        today_check: dayCheck(req.tenantId, day),
        orders: (await withCashier(rows)).map(o => ({ ...pub(o), check_code: checkCode(o), email: o.email, phone: o.phone, earlier: o.day !== day })),
      };
    }),
  );
  S.post(
    '/canteen/orders/:id/:to(accepted|rejected|ready|out|collected)',
    wrap(async req => {
      const to = req.params.to,
        a = await needCan(
          req,
          ...{ accepted: ['pay'], rejected: ['reject'], ready: ['ready', 'kitchen'], out: ['handover'], collected: ['handover', 'pos'] }[to],
        ),
        o = await one('SELECT * FROM canteen_orders WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!o) throw notFound();
      if (!(NEXT[o.status] || []).includes(to)) throw bad(`This order is ${STATUS[o.status].toLowerCase()}; it can't be marked ${to}.`);
      const reason = str(req.body.reason, 200);
      if (to === 'rejected' && reason.length < 3) throw bad('Please give the student a reason for rejecting');
      if (to === 'out' && o.fulfil !== 'delivery') throw bad('This order is for pickup at the counter');
      if (to === 'accepted') {
        // payment confirmed by staff: cash taken at the counter, or the UPI payment seen in the canteen's UPI app
        // how it was paid, as the counter saw it: cash, or UPI (the student's UTR, or one the cashier reads in the canteen's UPI app; it may be left empty)
        const pm = req.body.pay_mode === 'upi' || req.body.pay_mode === 'cash' ? req.body.pay_mode : o.pay_mode || 'cash';
        // an online order is paid by UPI; only one placed as cash before that rule may still be closed as cash
        if (pm === 'cash' && (o.channel || 'online') !== 'counter' && o.pay_mode !== 'cash')
          throw bad('Online orders are paid by UPI. Cash is only for buying at the counter.');
        let ref = pm === 'upi' ? o.upi_ref || null : null;
        if (pm === 'upi') {
          if (!payOf(a.tenant).upi_id && o.pay_mode !== 'upi') throw bad('UPI is not set up for this canteen');
          if (req.body.upi_ref !== undefined) {
            const r = str(req.body.upi_ref, 40).replace(/\s/g, '');
            if (r && !UTR.test(r)) throw bad('A UPI reference number (UTR) is 6 to 30 letters or digits');
            ref = r || null;
          }
          if (ref && (await utrTaken(ref, o.id))) throw bad('That UPI reference is already used on another order');
        }
        let r0;
        try {
          r0 = await run(
            `UPDATE canteen_orders SET pay_status='paid', pay_mode=?, upi_ref=?, paid_at=?, paid_by=?, status='accepted', accepted_at=?, handled_by=? WHERE id=? AND status='placed'`,
            pm,
            ref,
            now(),
            req.user.id,
            now(),
            req.user.id,
            o.id,
          );
        } catch (e) {
          if (e.code === '23505') throw bad('That UPI reference is already used on another order');
          throw e;
        }
        if (!r0.changes) throw bad('Someone else just updated this order. Please refresh.');
        Object.assign(o, { pay_mode: pm, upi_ref: ref });
        o.bill_no = await giveBill(req.tenantId, o.id);
        Object.assign(o, { pay_status: 'paid', paid_at: now(), paid_by: req.user.id, cashier_name: req.user.name, status: 'accepted', accepted_at: now() });
        await stockOut(req.tenantId, o, req.user);
        await kotsSafe(req.tenantId, o);
      }
      const col = { accepted: 'accepted_at', ready: 'ready_at', out: 'out_at', collected: 'collected_at', rejected: 'closed_at' }[to];
      const r =
        to === 'accepted'
          ? { changes: 1 }
          : await run(
              `UPDATE canteen_orders SET status=?, ${col}=?, ${to === 'collected' ? 'closed_at=?,' : ''} reject_reason=?, handled_by=? WHERE id=? AND status=?`,
              to,
              now(),
              ...(to === 'collected' ? [now()] : []),
              to === 'rejected' ? reason : o.reject_reason,
              req.user.id,
              o.id,
              o.status,
            );
      if (!r.changes) throw bad('Someone else just updated this order. Please refresh.');
      if (to === 'rejected' && o.stock_out === 1 && o.status === 'accepted' && !o.kot_started_at) await stockBack(req.tenantId, o, req.user); // not cooked yet: the stock goes back (ready / out / not collected was cooked: it stays used)
      const n = { ...o, status: to, reject_reason: to === 'rejected' ? reason : o.reject_reason },
        tk = tokenLabel(o.token_no);
      if (to === 'ready' && o.fulfil !== 'delivery')
        await mail(
          a.tenant,
          o.email,
          'canteen_ready',
          `Order ${tk} is ready to collect`,
          [`Hi ${esc(o.name)},`, `Your order <b>${tk}</b> is ready. Show the token at the counter to collect it.`],
          orderLink(a.tenant, o),
        );
      if (to === 'collected')
        await mail(
          a.tenant,
          o.email,
          'canteen_feedback',
          `How was your food? Order ${tk}`,
          [
            `Hi ${esc(o.name)},`,
            `Your order <b>${tk}</b> was ${o.fulfil === 'delivery' ? 'delivered' : 'collected'}. Enjoy your food!`,
            `How was it? Rate ${JSON.parse(o.items).length === 1 ? 'the item' : 'each item'} you took: it takes a few seconds and helps the canteen get better.`,
          ],
          orderLink(a.tenant, o, true),
          'Rate my food',
        );
      if (to === 'out')
        await mail(
          a.tenant,
          o.email,
          'canteen_out',
          `Order ${tk} is on its way`,
          [`Hi ${esc(o.name)},`, `Your order <b>${tk}</b> is out for delivery to ${esc(o.deliver_to)}.`],
          orderLink(a.tenant, o),
        );
      if (to === 'rejected')
        await mail(
          a.tenant,
          o.email,
          'canteen_rejected',
          `Order ${tk} could not be accepted`,
          [
            `Hi ${esc(o.name)},`,
            `Sorry, the canteen could not take your order <b>${tk}</b>.`,
            `Reason: ${esc(reason)}`,
            ...(o.pay_status === 'paid'
              ? [`You paid ${rupees(o.total_paise)}: please collect your refund at the counter with this token.`]
              : o.pay_status === 'claimed'
                ? [
                    `The canteen could not confirm your UPI payment. If money did leave your account, bring this token and your UPI app's payment screen to the counter.`,
                  ]
                : []),
          ],
          orderLink(a.tenant, o),
        );
      return pub(n);
    }),
  );
}
