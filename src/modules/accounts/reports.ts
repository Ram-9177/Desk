import { BANK_MODES, isDay, today, voucherOut } from './core.ts';
import { knex } from './db.ts';
import { ctx } from './ctx.ts';
import { cached } from './cache.ts';
import { need } from './access.ts';
import { vouchersOf } from './vouchers.ts';
import type { Voucher } from './types.ts';

const MAX_EXPORT = 20000;
const range = (q: Record<string, unknown>) => {
  const from = isDay(q.from) ? q.from : '',
    to = isDay(q.to) ? q.to : '';
  if (from && to && from > to) throw ctx.bad('The start date is after the end date');
  return { from, to };
};
const BANK = `mode IN (${BANK_MODES.map(m => `'${m}'`).join(',')})`;
const r = (s: string) => knex.raw(s);

export function register() {
  const { S, wrap, bad } = ctx;
  // the dashboard: totals, on-account advances still out, the top heads, the months, the modes
  S.get(
    '/accounts/dashboard',
    wrap(async req => {
      const a = await need(req, 'dashboard'),
        { from, to } = range(req.query);
      const who = a.can.view_all ? 'all' : req.user.id; // the same figures for everyone who sees every voucher
      return cached(a.tenant.id, `dash:${who}:${from}:${to}`, async () => {
        const q = () => vouchersOf(a, req, { from, to });
        const totals = await q().first(
          r('count(*)::int as n'),
          r("coalesce(sum(amount) FILTER (WHERE type='debit'),0)::float as debit"),
          r("count(*) FILTER (WHERE type='debit')::int as debit_n"),
          r("coalesce(sum(amount) FILTER (WHERE type='credit'),0)::float as credit"),
          r("count(*) FILTER (WHERE type='credit')::int as credit_n"),
          r("coalesce(sum(amount) FILTER (WHERE type='onaccount'),0)::float as onaccount"),
          r("count(*) FILTER (WHERE type='onaccount')::int as onaccount_n"),
          r("coalesce(sum(amount) FILTER (WHERE type='onaccount' AND coalesce(cleared_on,'')=''),0)::float as oa_pending"),
          r("count(*) FILTER (WHERE type='onaccount' AND coalesce(cleared_on,'')='')::int as oa_pending_n"),
          r("coalesce(sum(amount) FILTER (WHERE mode='Cash'),0)::float as cash"),
          r(`coalesce(sum(amount) FILTER (WHERE ${BANK}),0)::float as bank`),
        );
        const heads = await q()
          .select('head', r('count(*)::int as n'), r('sum(amount)::float as amount'))
          .whereNot('type', 'credit')
          .groupBy('head')
          .orderByRaw('sum(amount) DESC')
          .limit(10);
        const months = await q()
          .select(
            r('substr(date,1,7) AS month'),
            r("coalesce(sum(amount) FILTER (WHERE type='debit'),0)::float as debit"),
            r("coalesce(sum(amount) FILTER (WHERE type='credit'),0)::float as credit"),
            r("coalesce(sum(amount) FILTER (WHERE type='onaccount'),0)::float as onaccount"),
            r('count(*)::int as n'),
          )
          .groupByRaw('1')
          .orderByRaw('1 DESC')
          .limit(12);
        const modes = await q().select('mode', r('count(*)::int as n'), r('sum(amount)::float as amount')).groupBy('mode').orderByRaw('3 DESC');
        const oa: Voucher[] = await q()
          .select('v.*')
          .where('type', 'onaccount')
          .where(w => w.whereNull('cleared_on').orWhere('cleared_on', ''))
          .orderBy('date')
          .limit(20);
        return { from, to, today: today(a.tenant.timezone || undefined), totals, heads, months: months.reverse(), modes, oa_pending: oa.map(voucherOut) };
      });
    }),
  );
  // the cash book: receipts (credit vouchers) on one side, payments (debit and on-account) on the other, cash and bank apart
  S.get(
    '/accounts/cashbook',
    wrap(async req => {
      const a = await need(req, 'cash_book'),
        { from, to } = range(req.query);
      const rows: Voucher[] = await vouchersOf(a, req, { from, to })
        .select('v.*')
        .orderBy(['date', 'voucher_no'])
        .limit(MAX_EXPORT + 1);
      if (rows.length > MAX_EXPORT) throw bad(`More than ${MAX_EXPORT} vouchers: pick a shorter period`);
      const line = (v: Voucher) => {
        const o = voucherOut(v),
          cash = o.mode === 'Cash' ? o.amount : 0;
        return {
          id: o.id,
          date: o.date,
          voucher_no: o.voucher_no,
          type: o.type,
          head: o.head,
          particulars: [o.party, o.towards].filter(Boolean).join(' — '),
          cash,
          bank: o.amount - cash,
        };
      };
      const receipts = rows.filter(v => v.type === 'credit').map(line),
        payments = rows.filter(v => v.type !== 'credit').map(line);
      const sum = (l: ReturnType<typeof line>[], k: 'cash' | 'bank') => Math.round(l.reduce((s, x) => s + x[k], 0) * 100) / 100;
      return {
        from,
        to,
        receipts,
        payments,
        totals: {
          receipts_cash: sum(receipts, 'cash'),
          receipts_bank: sum(receipts, 'bank'),
          payments_cash: sum(payments, 'cash'),
          payments_bank: sum(payments, 'bank'),
        },
      };
    }),
  );
  // every voucher matching the filters, for the Excel download (made in the browser)
  S.get(
    '/accounts/export',
    wrap(async req => {
      const a = await need(req, 'export');
      const rows: Voucher[] = await vouchersOf(a, req)
        .select('v.*')
        .orderBy(['v.date', 'v.voucher_no'])
        .limit(MAX_EXPORT + 1);
      if (rows.length > MAX_EXPORT) throw bad(`More than ${MAX_EXPORT} vouchers: narrow the dates or filters and download in parts`);
      return { vouchers: rows.map(voucherOut), campus: a.tenant.code };
    }),
  );
}
