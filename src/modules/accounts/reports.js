import { all, one } from '../../db.js';
import { BANK_MODES, isDay, today, voucherOut } from './core.js';
import { S, bad, wrap } from './ctx.js';
import { need } from './access.js';
import { filters } from './vouchers.js';

const MAX_EXPORT = 20000;
const range = q => {
  const from = isDay(q.from) ? q.from : '',
    to = isDay(q.to) ? q.to : '';
  if (from && to && from > to) throw bad('The start date is after the end date');
  return { from, to };
};
const BANK = `mode IN (${BANK_MODES.map(m => `'${m}'`).join(',')})`;

export function register() {
  // the dashboard: totals, on-account advances still out, the top heads, the months, the modes
  S.get(
    '/accounts/dashboard',
    wrap(async req => {
      const a = await need(req, 'dashboard'),
        { from, to } = range(req.query);
      const { where, args } = filters(a, req, { from, to });
      const tot = await one(
        `SELECT count(*)::int n,
        coalesce(sum(amount) FILTER (WHERE type='debit'),0)::float debit, count(*) FILTER (WHERE type='debit')::int debit_n,
        coalesce(sum(amount) FILTER (WHERE type='credit'),0)::float credit, count(*) FILTER (WHERE type='credit')::int credit_n,
        coalesce(sum(amount) FILTER (WHERE type='onaccount'),0)::float onaccount, count(*) FILTER (WHERE type='onaccount')::int onaccount_n,
        coalesce(sum(amount) FILTER (WHERE type='onaccount' AND coalesce(cleared_on,'')=''),0)::float oa_pending, count(*) FILTER (WHERE type='onaccount' AND coalesce(cleared_on,'')='')::int oa_pending_n,
        coalesce(sum(amount) FILTER (WHERE mode='Cash'),0)::float cash, coalesce(sum(amount) FILTER (WHERE ${BANK}),0)::float bank
        FROM accounts_vouchers v WHERE ${where}`,
        ...args,
      );
      const heads = await all(
        `SELECT head, count(*)::int n, sum(amount)::float amount FROM accounts_vouchers v WHERE ${where} AND type<>'credit' GROUP BY head ORDER BY sum(amount) DESC LIMIT 10`,
        ...args,
      );
      const months = await all(
        `SELECT substr(date,1,7) AS month, coalesce(sum(amount) FILTER (WHERE type='debit'),0)::float debit, coalesce(sum(amount) FILTER (WHERE type='credit'),0)::float credit,
        coalesce(sum(amount) FILTER (WHERE type='onaccount'),0)::float onaccount, count(*)::int n FROM accounts_vouchers v WHERE ${where}
        GROUP BY 1 ORDER BY 1 DESC LIMIT 12`,
        ...args,
      );
      const modes = await all(
        `SELECT mode, count(*)::int n, sum(amount)::float amount FROM accounts_vouchers v WHERE ${where} GROUP BY mode ORDER BY 3 DESC`,
        ...args,
      );
      const oa = await all(
        `SELECT * FROM accounts_vouchers v WHERE ${where} AND type='onaccount' AND coalesce(cleared_on,'')='' ORDER BY date LIMIT 20`,
        ...args,
      );
      return { from, to, today: today(a.tenant.timezone), totals: tot, heads, months: months.reverse(), modes, oa_pending: oa.map(voucherOut) };
    }),
  );
  // the cash book: receipts (credit vouchers) on one side, payments (debit and on-account) on the other, cash and bank apart
  S.get(
    '/accounts/cashbook',
    wrap(async req => {
      const a = await need(req, 'cash_book'),
        { from, to } = range(req.query);
      const { where, args } = filters(a, req, { from, to });
      const rows = await all(`SELECT * FROM accounts_vouchers v WHERE ${where} ORDER BY date, voucher_no LIMIT ?`, ...args, MAX_EXPORT + 1);
      if (rows.length > MAX_EXPORT) throw bad(`More than ${MAX_EXPORT} vouchers: pick a shorter period`);
      const line = v => {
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
      const sum = (l, k) => Math.round(l.reduce((s, r) => s + r[k], 0) * 100) / 100;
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
      const a = await need(req, 'export'),
        { where, args } = filters(a, req);
      const rows = await all(`SELECT v.* FROM accounts_vouchers v WHERE ${where} ORDER BY v.date, v.voucher_no LIMIT ?`, ...args, MAX_EXPORT + 1);
      if (rows.length > MAX_EXPORT) throw bad(`More than ${MAX_EXPORT} vouchers: narrow the dates or filters and download in parts`);
      return { vouchers: rows.map(voucherOut), campus: a.tenant.code };
    }),
  );
}
