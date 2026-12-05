import crypto from 'node:crypto';
import express from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { audit } from '../../audit.js';
import { now } from '../../db/knex.js';
import { bad, notFound, parse, wrap } from '../../http.js';
import { need } from './access.js';
import { MODES, PERMS, TYPES, clean, norm } from './core.js';
import { Filters, books, pub, type VoucherRow } from './vouchers.js';

const MOST_ROWS = 20000;
const csvCell = (v: unknown) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // a cell a spreadsheet would run as a formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const dmy = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');

export function bookRoutes(db: Knex) {
  const r = express.Router();

  // what the voucher form and the filters need
  r.get(
    '/accounts/lists',
    wrap(async (req) => {
      const a = await need(db, req);
      return {
        can: a.can,
        admin: a.admin,
        types: TYPES,
        modes: MODES,
        perms: PERMS,
        heads: await db('acc_heads').where({ tenant_id: a.tenant.id, active: 1 }).orderByRaw('lower(name)').select('id', 'name', 'type'),
        blocks: await db('acc_blocks').where({ tenant_id: a.tenant.id, active: 1 }).orderByRaw('lower(name)').select('id', 'name'),
        vendors: await db('acc_vendors')
          .where({ tenant_id: a.tenant.id })
          .whereNull('deleted_at')
          .orderByRaw('lower(vendor_id)')
          .limit(2000)
          .select('vendor_id', db.raw("COALESCE(NULLIF(company_name,''), vendor_name) AS name")),
        campus: { name: a.tenant.name, code: String(a.tenant.accounts_code || a.tenant.code || '').toUpperCase() },
      };
    }),
  );

  for (const [kind, table, label] of [
    ['heads', 'acc_heads', 'head'],
    ['blocks', 'acc_blocks', 'block'],
  ] as const) {
    r.post(
      `/accounts/${kind}`,
      wrap(async (req) => {
        const a = await need(db, req, 'account_heads');
        const b = parse(z.object({ name: z.string({ message: `Type the ${label}'s name` }), type: z.string().optional() }), req.body);
        const name = clean(b.name, 250);
        if (!name) throw bad(`Type the ${label}'s name`);
        const type = kind === 'heads' ? (['common', 'debit', 'credit', 'onaccount'].includes(b.type ?? '') ? b.type : 'common') : undefined;
        const had = await db(table).where({ tenant_id: a.tenant.id, name_norm: norm(name) }).first('id', 'active');
        if (had?.active) throw bad(`That ${label} is already in the list`);
        const id: string = had?.id ?? crypto.randomUUID();
        if (had) await db(table).where({ id }).update({ active: 1, name, ...(type ? { type } : {}) });
        else await db(table).insert({ id, tenant_id: a.tenant.id, name, name_norm: norm(name), ...(type ? { type } : {}), created_by: req.user.id, created_at: now() });
        await audit(db, req, `accounts.${label}.add`, table, id, { name, type });
        return { id, name, type };
      }),
    );
    // taken off the list; old vouchers keep the name they were made with
    r.delete(
      `/accounts/${kind}/:id`,
      wrap(async (req) => {
        const a = await need(db, req, 'account_heads');
        const n = await db(table).where({ id: req.params.id, tenant_id: a.tenant.id, active: 1 }).update({ active: 0 });
        if (!n) throw notFound();
        await audit(db, req, `accounts.${label}.remove`, table, req.params.id ?? null);
        return { ok: true };
      }),
    );
  }

  // The cash book, as the old app's: receipts (credit) on the left, payments (debit and on-account) on the right, each in
  // date order, split into cash and cheque (anything not paid in cash), with the totals.
  r.get(
    '/accounts/cashbook',
    wrap(async (req) => {
      const a = await need(db, req, 'cash_book');
      const f = parse(Filters, { ...req.query, type: '' });
      const rows = (await books(db, req, a, f).orderBy([{ column: 'date' }, { column: 'created_at' }, { column: 'id' }]).limit(MOST_ROWS + 1)) as VoucherRow[];
      if (rows.length > MOST_ROWS) throw bad('Too many vouchers for one cash book. Pick a shorter period.');
      const cash = (v: VoucherRow) => (v.mode || 'Cash').toLowerCase() === 'cash';
      const line = (v: VoucherRow, who: 'received_from' | 'paid_to') => {
        const p = [v[who], v.towards].filter(Boolean).join(' t/w ');
        return { id: v.id, voucher_no: v.voucher_no, date: v.date, head: v.head, particulars: v.block ? `${p} - ${v.block}` : p, cash: cash(v) ? Number(v.amount) : 0, cheque: cash(v) ? 0 : Number(v.amount) };
      };
      const receipts = rows.filter((v) => v.type === 'credit').map((v) => line(v, 'received_from'));
      const payments = rows.filter((v) => v.type !== 'credit').map((v) => line(v, 'paid_to'));
      const sum = (l: typeof receipts, k: 'cash' | 'cheque') => l.reduce((s, x) => s + x[k], 0);
      const totals = { receipts_cash: sum(receipts, 'cash'), receipts_cheque: sum(receipts, 'cheque'), payments_cash: sum(payments, 'cash'), payments_cheque: sum(payments, 'cheque') };
      return { campus: a.tenant.name, from: f.from ?? '', to: f.to ?? '', receipts, payments, totals: { ...totals, balance_cash: totals.receipts_cash - totals.payments_cash, balance_cheque: totals.receipts_cheque - totals.payments_cheque } };
    }),
  );

  r.get(
    '/accounts/dashboard',
    wrap(async (req) => {
      const a = await need(db, req, 'view_dashboard');
      const f = parse(Filters, req.query),
        base = () => books(db, req, a, f);
      const n = (x: unknown) => Number(x ?? 0);
      const byType = await base().groupBy('type').select('type', db.raw('count(*)::int AS n'), db.raw('sum(amount)::bigint AS total'));
      const byMonth = await base()
        .groupByRaw('1')
        .orderByRaw('1 DESC')
        .limit(12)
        .select(db.raw('substr(date,1,7) AS month'), db.raw("COALESCE(sum(amount) FILTER (WHERE type='credit'),0)::bigint AS credit"), db.raw("COALESCE(sum(amount) FILTER (WHERE type<>'credit'),0)::bigint AS paid"));
      const byHead = await base().groupBy('head', 'type').orderByRaw('4 DESC').limit(15).select('head', 'type', db.raw('count(*)::int AS n'), db.raw('sum(amount)::bigint AS total'));
      const pending = (await base().andWhere('type', 'onaccount').andWhereRaw("COALESCE(reversal_date,'')=''").orderBy('date').limit(20)) as VoucherRow[];
      return {
        byType: byType.map((x: { type: keyof typeof TYPES; n: number; total: unknown }) => ({ ...x, total: n(x.total), text: TYPES[x.type] })),
        byMonth: byMonth.reverse().map((x: { month: string; credit: unknown; paid: unknown }) => ({ month: x.month, credit: n(x.credit), paid: n(x.paid) })),
        byHead: byHead.map((x: { total: unknown }) => ({ ...x, total: n(x.total) })),
        pending: pending.map(pub),
      };
    }),
  );

  // vouchers as a spreadsheet (CSV, which Excel opens), with the same filters as the list
  r.get(
    '/accounts/export.csv',
    wrap(async (req, res) => {
      const a = await need(db, req, 'export_excel');
      const f = parse(Filters, req.query);
      const rows = (await books(db, req, a, f).orderBy([{ column: 'date' }, { column: 'created_at' }, { column: 'id' }]).limit(MOST_ROWS + 1)) as VoucherRow[];
      if (rows.length > MOST_ROWS) throw bad('Too many vouchers for one file. Pick a shorter period.');
      const head = ['Voucher No', 'Date', 'Type', 'Head', 'A/c Name', 'Received From', 'Paid To', 'Vendor ID', 'Towards', 'Block', 'Amount', 'Amount in Words', 'Mode', 'Cheque / Ref', 'Receiver Phone', 'Cleared On', 'Prepared By', 'Checked By', 'Remarks', 'Created By'];
      const body = rows.map((v) =>
        [v.voucher_no, dmy(v.date), TYPES[v.type], v.head, v.ac_name, v.received_from, v.paid_to, v.vendor_id, v.towards, v.block, Number(v.amount), v.amt_words, v.mode, v.cheque, v.recipient_phone, dmy(v.reversal_date), v.prep_by, v.checked_by, v.remarks, v.created_by_name]
          .map(csvCell)
          .join(','),
      );
      await audit(db, req, 'accounts.export', 'acc_voucher', null, { rows: rows.length, from: f.from ?? '', to: f.to ?? '' });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="vouchers-${a.tenant.code || 'campus'}-${now().slice(0, 10)}.csv"`);
      res.send('﻿' + [head.join(','), ...body].join('\r\n'));
      return undefined;
    }),
  );
  return r;
}
