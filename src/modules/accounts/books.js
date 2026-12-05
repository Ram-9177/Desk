import { all, now, one, run, uid } from '../../db.js';
import { audit } from '../../core/http.js';
import { MODES, PERMS, TYPES, clean, norm } from './core.js';
import { need } from './access.js';
import { filtersOf, pub, seeWhere } from './vouchers.js';
import { S, bad, notFound, wrap } from './ctx.js';

const HEAD_TYPES = ['common', 'debit', 'credit', 'onaccount'];
const MOST_EXPORT = 20000;
const csvCell = v => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // a cell a spreadsheet would run as a formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const dmy = d => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');

export function register() {
  // what the voucher form and the filters need: heads, blocks, vendors (names only), modes, and what this person may do
  S.get(
    '/accounts/lists',
    wrap(async req => {
      const a = await need(req);
      const vendors = await all(
        `SELECT vendor_id, COALESCE(NULLIF(company_name,''), vendor_name) name FROM acc_vendors WHERE tenant_id=? AND deleted_at IS NULL ORDER BY lower(vendor_id) LIMIT 2000`,
        req.tenantId,
      );
      return {
        can: a.can,
        admin: a.admin,
        types: TYPES,
        modes: MODES,
        perms: PERMS,
        heads: await all('SELECT id, name, type FROM acc_heads WHERE tenant_id=? AND active=1 ORDER BY lower(name)', req.tenantId),
        blocks: await all('SELECT id, name FROM acc_blocks WHERE tenant_id=? AND active=1 ORDER BY lower(name)', req.tenantId),
        vendors,
        campus: { name: a.tenant.name, code: String(a.tenant.accounts_code || a.tenant.code || '').toUpperCase() },
      };
    }),
  );

  for (const [kind, table, label] of [
    ['heads', 'acc_heads', 'head'],
    ['blocks', 'acc_blocks', 'block'],
  ]) {
    S.post(
      `/accounts/${kind}`,
      wrap(async req => {
        await need(req, 'account_heads');
        const name = clean(req.body?.name, 250);
        if (!name) throw bad(`Type the ${label}'s name`);
        const type = kind === 'heads' ? (HEAD_TYPES.includes(req.body?.type) ? req.body.type : 'common') : undefined;
        const had = await one(`SELECT id, active FROM ${table} WHERE tenant_id=? AND name_norm=?`, req.tenantId, norm(name));
        if (had?.active) throw bad(`That ${label} is already in the list`);
        let id = had?.id;
        if (had)
          await run(`UPDATE ${table} SET active=1, name=?${kind === 'heads' ? ', type=?' : ''} WHERE id=?`, name, ...(kind === 'heads' ? [type] : []), had.id);
        else {
          id = uid();
          await run(
            `INSERT INTO ${table} (id, tenant_id, name, name_norm, ${kind === 'heads' ? 'type, ' : ''}created_by, created_at) VALUES (?, ?, ?, ?, ${kind === 'heads' ? '?, ' : ''}?, ?)`,
            id,
            req.tenantId,
            name,
            norm(name),
            ...(kind === 'heads' ? [type] : []),
            req.user.id,
            now(),
          );
        }
        await audit(req, `accounts.${label}.add`, table, id, { name, type });
        return { id, name, type };
      }),
    );
    // taken off the list; old vouchers keep the name they were made with
    S.delete(
      `/accounts/${kind}/:id`,
      wrap(async req => {
        await need(req, 'account_heads');
        const r = await run(`UPDATE ${table} SET active=0 WHERE id=? AND tenant_id=? AND active=1`, req.params.id, req.tenantId);
        if (!r.changes) throw notFound();
        await audit(req, `accounts.${label}.remove`, table, req.params.id);
        return { ok: true };
      }),
    );
  }

  // The cash book, as the old app's: receipts (credit vouchers) on the left, payments (debit and on-account) on the right,
  // each in date order, split into cash and cheque (anything not paid in cash), with the totals.
  S.get(
    '/accounts/cashbook',
    wrap(async req => {
      const a = await need(req, 'cash_book');
      const f = filtersOf({ ...req.query, type: '' }),
        w = seeWhere(req, a);
      const rows = await all(
        `SELECT * FROM acc_vouchers WHERE tenant_id=? AND deleted_at IS NULL AND ${w.sql} AND ${f.sql} ORDER BY date, created_at, id LIMIT ?`,
        req.tenantId,
        ...w.args,
        ...f.args,
        MOST_EXPORT + 1,
      );
      if (rows.length > MOST_EXPORT) throw bad('Too many vouchers for one cash book. Pick a shorter period.');
      const cash = v => (v.mode || 'Cash').toLowerCase() === 'cash';
      const line = (v, who) => {
        const p = [v[who], v.towards].filter(Boolean).join(' t/w ');
        return {
          id: v.id,
          voucher_no: v.voucher_no,
          date: v.date,
          head: v.head,
          particulars: v.block ? `${p} - ${v.block}` : p,
          cash: cash(v) ? Number(v.amount) : 0,
          cheque: cash(v) ? 0 : Number(v.amount),
        };
      };
      const receipts = rows.filter(v => v.type === 'credit').map(v => line(v, 'received_from'));
      const payments = rows.filter(v => v.type !== 'credit').map(v => line(v, 'paid_to'));
      const sum = (l, k) => l.reduce((s, x) => s + x[k], 0);
      const totals = {
        receipts_cash: sum(receipts, 'cash'),
        receipts_cheque: sum(receipts, 'cheque'),
        payments_cash: sum(payments, 'cash'),
        payments_cheque: sum(payments, 'cheque'),
      };
      totals.balance_cash = totals.receipts_cash - totals.payments_cash;
      totals.balance_cheque = totals.receipts_cheque - totals.payments_cheque;
      return { campus: a.tenant.name, from: req.query.from || '', to: req.query.to || '', receipts, payments, totals };
    }),
  );

  // The dashboard: totals by type, by month (last 12) and the top heads, for what this person may see.
  S.get(
    '/accounts/dashboard',
    wrap(async req => {
      const a = await need(req, 'view_dashboard');
      const f = filtersOf(req.query),
        w = seeWhere(req, a);
      const where = `tenant_id=? AND deleted_at IS NULL AND ${w.sql} AND ${f.sql}`,
        args = [req.tenantId, ...w.args, ...f.args];
      const byType = await all(`SELECT type, count(*)::int n, sum(amount)::bigint total FROM acc_vouchers WHERE ${where} GROUP BY type`, ...args);
      const byMonth = await all(
        `SELECT substr(date,1,7) AS month, COALESCE(sum(amount) FILTER (WHERE type='credit'),0)::bigint credit, COALESCE(sum(amount) FILTER (WHERE type<>'credit'),0)::bigint paid
         FROM acc_vouchers WHERE ${where} GROUP BY 1 ORDER BY 1 DESC LIMIT 12`,
        ...args,
      );
      const byHead = await all(
        `SELECT head, type, count(*)::int n, sum(amount)::bigint total FROM acc_vouchers WHERE ${where} GROUP BY head, type ORDER BY 4 DESC LIMIT 15`,
        ...args,
      );
      const pending = await all(
        `SELECT * FROM acc_vouchers WHERE ${where} AND type='onaccount' AND COALESCE(reversal_date,'')='' ORDER BY date LIMIT 20`,
        ...args,
      );
      const n = x => Number(x || 0);
      return {
        byType: byType.map(r => ({ ...r, total: n(r.total), text: TYPES[r.type] })),
        byMonth: byMonth.reverse().map(r => ({ month: r.month, credit: n(r.credit), paid: n(r.paid) })),
        byHead: byHead.map(r => ({ ...r, total: n(r.total) })),
        pending: pending.map(pub),
      };
    }),
  );

  // Vouchers as a spreadsheet (CSV: Excel opens it), with the same filters as the list.
  S.get('/accounts/export.csv', async (req, res, next) => {
    try {
      const a = await need(req, 'export_excel');
      const f = filtersOf(req.query),
        w = seeWhere(req, a);
      const rows = await all(
        `SELECT * FROM acc_vouchers WHERE tenant_id=? AND deleted_at IS NULL AND ${w.sql} AND ${f.sql} ORDER BY date, created_at, id LIMIT ?`,
        req.tenantId,
        ...w.args,
        ...f.args,
        MOST_EXPORT + 1,
      );
      if (rows.length > MOST_EXPORT) throw bad('Too many vouchers for one file. Pick a shorter period.');
      const head = [
        'Voucher No',
        'Date',
        'Type',
        'Head',
        'A/c Name',
        'Received From',
        'Paid To',
        'Vendor ID',
        'Towards',
        'Block',
        'Amount',
        'Amount in Words',
        'Mode',
        'Cheque / Ref',
        'Receiver Phone',
        'Cleared On',
        'Prepared By',
        'Checked By',
        'Remarks',
        'Created By',
      ];
      const body = rows.map(v =>
        [
          v.voucher_no,
          dmy(v.date),
          TYPES[v.type],
          v.head,
          v.ac_name,
          v.received_from,
          v.paid_to,
          v.vendor_id,
          v.towards,
          v.block,
          Number(v.amount),
          v.amt_words,
          v.mode,
          v.cheque,
          v.recipient_phone,
          dmy(v.reversal_date),
          v.prep_by,
          v.checked_by,
          v.remarks,
          v.created_by_name,
        ]
          .map(csvCell)
          .join(','),
      );
      await audit(req, 'accounts.export', 'acc_voucher', null, { rows: rows.length, from: req.query.from || '', to: req.query.to || '' });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="vouchers-${a.tenant.code || 'campus'}-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send('﻿' + [head.join(','), ...body].join('\r\n'));
    } catch (e) {
      next(e);
    }
  });
}
