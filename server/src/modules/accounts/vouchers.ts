import crypto from 'node:crypto';
import express, { type Request } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { audit } from '../../audit.js';
import { now } from '../../db/knex.js';
import { bad, forbid, notFound, parse, wrap } from '../../http.js';
import { accessOf, need, seeScope, type Access } from './access.js';
import { MODES, TYPES, clean, inWords, isDay, nextNo, type VType } from './core.js';

export interface VoucherRow {
  id: string;
  tenant_id: string;
  voucher_no: string;
  type: VType;
  date: string;
  head: string;
  ac_name: string | null;
  received_from: string | null;
  paid_to: string | null;
  vendor_id: string | null;
  recipient_phone: string | null;
  reversal_date: string | null;
  towards: string;
  block: string | null;
  amount: string | number;
  amt_words: string | null;
  mode: string;
  cheque: string | null;
  prep_by: string | null;
  checked_by: string | null;
  remarks: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
export const pub = (v: VoucherRow) => ({
  id: v.id,
  voucher_no: v.voucher_no,
  type: v.type,
  type_text: TYPES[v.type],
  date: v.date,
  head: v.head,
  ac_name: v.ac_name ?? '',
  received_from: v.received_from ?? '',
  paid_to: v.paid_to ?? '',
  party: v.paid_to || v.received_from || v.ac_name || '',
  vendor_id: v.vendor_id ?? '',
  recipient_phone: v.recipient_phone ?? '',
  reversal_date: v.reversal_date ?? '',
  towards: v.towards,
  block: v.block ?? '',
  amount: Number(v.amount),
  amt_words: v.amt_words || inWords(Number(v.amount)),
  mode: v.mode || 'Cash',
  cheque: v.cheque ?? '',
  prep_by: v.prep_by ?? '',
  checked_by: v.checked_by ?? '',
  remarks: v.remarks ?? '',
  created_by: v.created_by,
  created_by_name: v.created_by_name ?? '',
  created_at: v.created_at,
  updated_at: v.updated_at,
});

const day = (what: string) => z.string().refine(isDay, `Pick the ${what}`);
export const Filters = z.object({
  from: day('start date').optional().or(z.literal('')),
  to: day('end date').optional().or(z.literal('')),
  type: z.enum(['debit', 'credit', 'onaccount'], { message: 'Pick a voucher type' }).optional().or(z.literal('')),
  head: z.string().max(250).optional(),
  block: z.string().max(250).optional(),
  mode: z.string().max(50).optional(),
  vendor_id: z.string().max(50).optional(),
  q: z.string().max(80).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  size: z.coerce.number().int().min(1).max(200).default(50),
});
export type Filters = z.infer<typeof Filters>;

/** The filters of the list, the export, the cash book and the dashboard. */
export function filtered(q: Knex.QueryBuilder, f: Filters): Knex.QueryBuilder {
  if (f.from && f.to && f.from > f.to) throw bad('The start date is after the end date');
  if (f.from) q.andWhere('date', '>=', f.from);
  if (f.to) q.andWhere('date', '<=', f.to);
  if (f.type) q.andWhere('type', f.type);
  for (const k of ['head', 'block', 'mode', 'vendor_id'] as const) if (f[k]) q.andWhere(k, clean(f[k], 250));
  if (f.q) {
    const like = '%' + clean(f.q, 80).replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    q.andWhere((w) => {
      for (const c of ['voucher_no', 'head', 'towards', 'paid_to', 'received_from', 'ac_name', 'block', 'remarks']) void w.orWhereILike(c, like);
      void w.orWhereRaw('CAST(amount AS TEXT) = ?', [clean(f.q, 20)]);
    });
  }
  return q;
}
export const books = (db: Knex, req: Request, a: Access, f: Filters) =>
  filtered(seeScope(db('acc_vouchers').where({ tenant_id: a.tenant.id }).whereNull('deleted_at'), req, a), f);

const Voucher = z
  .object({
    type: z.enum(['debit', 'credit', 'onaccount'], { message: 'Pick the voucher type: debit, credit or on account' }),
    date: day('voucher date'),
    head: z.string({ message: 'Pick the account head' }).transform((v) => clean(v, 250)).refine(Boolean, 'Pick the account head'),
    ac_name: z.string().optional(),
    received_from: z.string().optional(),
    paid_to: z.string().optional(),
    vendor_id: z.string().optional(),
    recipient_phone: z.string().optional(),
    reversal_date: z.string().optional(),
    towards: z.string({ message: 'Say what it is towards' }).transform((v) => clean(v, 500)).refine(Boolean, 'Say what it is towards'),
    block: z.string().optional(),
    amount: z.coerce.number({ message: 'The amount must be a number above zero' }).transform(Math.round).refine((n) => n > 0 && n <= 1e10, 'The amount must be a number above zero'),
    amt_words: z.string().optional(),
    mode: z.enum(MODES, { message: 'Pick how it was paid' }).default('Cash'),
    cheque: z.string().optional(),
    prep_by: z.string().optional(),
    checked_by: z.string().optional(),
    remarks: z.string().optional(),
  })
  .transform((b) => ({
    type: b.type,
    date: b.date,
    head: b.head,
    ac_name: clean(b.ac_name, 250),
    received_from: clean(b.received_from, 250),
    paid_to: clean(b.paid_to, 250),
    vendor_id: clean(b.vendor_id, 50),
    recipient_phone: b.type === 'onaccount' ? clean(b.recipient_phone, 30) : '',
    reversal_date: b.type === 'onaccount' ? clean(b.reversal_date, 10) : '',
    towards: b.towards,
    block: clean(b.block, 250),
    amount: b.amount,
    amt_words: clean(b.amt_words, 500) || inWords(b.amount),
    mode: b.mode,
    cheque: clean(b.cheque, 120),
    prep_by: clean(b.prep_by, 120),
    checked_by: clean(b.checked_by, 120),
    remarks: clean(b.remarks, 500),
  }))
  .superRefine((v, ctx) => {
    const say = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (v.type === 'onaccount' && !v.recipient_phone) say("Give the receiver's phone number for an on-account voucher");
    if (v.recipient_phone && !/^[+0-9 ()-]{6,30}$/.test(v.recipient_phone)) say("Check the receiver's phone number");
    if (v.reversal_date && !isDay(v.reversal_date)) say('Pick the cleared date');
    if (v.reversal_date && v.reversal_date < v.date) say('The cleared date cannot be before the voucher date');
  });

async function voucherFor(db: Knex | Knex.Transaction, req: Request, a: Access, lock = false): Promise<VoucherRow> {
  const q = db('acc_vouchers').where({ id: req.params.id, tenant_id: a.tenant.id }).whereNull('deleted_at');
  if (lock) void q.forUpdate();
  const v = (await q.first()) as VoucherRow | undefined;
  if (!v) throw notFound();
  if (!a.can.view_all_vouchers && v.created_by !== req.user.id && v.type !== 'onaccount') throw notFound();
  return v;
}

export function voucherRoutes(db: Knex) {
  const r = express.Router();
  r.get(
    '/accounts/access',
    wrap(async (req) => {
      const a = await accessOf(db, req);
      if (!a) return { on: false, admin: false, use: false, can: {}, desk: true };
      // accounts staff in no ticket team open straight on Accounts
      const desk = req.user.role !== 'provider' || !a.staff || !a.on || !!(await db('service_members').where({ user_id: req.user.id }).first('user_id'));
      return { on: a.on, admin: a.admin, use: a.use, can: a.can, desk };
    }),
  );
  r.get(
    '/accounts/vouchers',
    wrap(async (req) => {
      const a = await need(db, req),
        f = parse(Filters, req.query);
      const totals = await books(db, req, a, f)
        .clone()
        .first(
          db.raw(`count(*)::int AS n,
            COALESCE(sum(amount) FILTER (WHERE type='credit'),0)::bigint AS credit,
            COALESCE(sum(amount) FILTER (WHERE type='debit'),0)::bigint AS debit,
            COALESCE(sum(amount) FILTER (WHERE type='onaccount'),0)::bigint AS onaccount,
            (count(*) FILTER (WHERE type='onaccount' AND COALESCE(reversal_date,'')=''))::int AS pending`),
        );
      const rows = (await books(db, req, a, f)
        .orderBy([{ column: 'date', order: 'desc' }, { column: 'created_at', order: 'desc' }, { column: 'id' }])
        .limit(f.size)
        .offset((f.page - 1) * f.size)) as VoucherRow[];
      return {
        page: f.page,
        size: f.size,
        total: totals.n,
        sums: { credit: Number(totals.credit), debit: Number(totals.debit), onaccount: Number(totals.onaccount), pending: totals.pending },
        rows: rows.map(pub),
      };
    }),
  );
  r.get(
    '/accounts/vouchers/:id',
    wrap(async (req) => pub(await voucherFor(db, req, await need(db, req)))),
  );
  r.post(
    '/accounts/vouchers',
    wrap(async (req) => {
      const a = await need(db, req, 'create_voucher'),
        v = parse(Voucher, req.body);
      return pub(
        await db.transaction(async (trx) => {
          const id = crypto.randomUUID(),
            t = now(),
            voucher_no = await nextNo(trx, a.tenant, v.type, v.date);
          await trx('acc_vouchers').insert({ id, tenant_id: a.tenant.id, voucher_no, ...v, created_by: req.user.id, created_by_name: req.user.name, created_at: t, updated_by: req.user.id, updated_at: t });
          await audit(trx, req, 'accounts.voucher.create', 'acc_voucher', id, { voucher_no, type: v.type, amount: v.amount, head: v.head });
          return (await trx('acc_vouchers').where({ id }).first()) as VoucherRow;
        }),
      );
    }),
  );
  r.put(
    '/accounts/vouchers/:id',
    wrap(async (req) => {
      const a = await need(db, req),
        v = parse(Voucher, req.body);
      return pub(
        await db.transaction(async (trx) => {
          const old = await voucherFor(trx, req, a, true);
          // without "Edit vouchers" a person may only update an on-account voucher (to mark it cleared)
          if (!a.can.edit_voucher && (old.type !== 'onaccount' || v.type !== 'onaccount'))
            throw forbid('Your Accounts access does not include editing vouchers. Ask the campus admin.');
          if (!a.admin && old.created_by !== req.user.id && old.type !== 'onaccount') throw forbid('You can change only your own vouchers');
          if (v.type !== old.type) throw bad('A voucher keeps its type. Delete it and make a new one of the other type.');
          await trx('acc_vouchers').where({ id: old.id }).update({ ...v, updated_by: req.user.id, updated_at: now() });
          const changed = Object.fromEntries(
            Object.entries(v)
              .filter(([k, x]) => String(old[k as keyof VoucherRow] ?? '') !== String(x ?? ''))
              .map(([k, x]) => [k, [old[k as keyof VoucherRow], x]]),
          );
          await audit(trx, req, 'accounts.voucher.update', 'acc_voucher', old.id, { voucher_no: old.voucher_no, changed });
          return (await trx('acc_vouchers').where({ id: old.id }).first()) as VoucherRow;
        }),
      );
    }),
  );
  r.delete(
    '/accounts/vouchers/:id',
    wrap(async (req) => {
      const a = await need(db, req, 'delete_voucher');
      await db.transaction(async (trx) => {
        const old = await voucherFor(trx, req, a, true);
        if (!a.admin && old.created_by !== req.user.id && old.type !== 'onaccount') throw forbid('You can delete only your own vouchers');
        await trx('acc_vouchers').where({ id: old.id }).whereNull('deleted_at').update({ deleted_at: now(), deleted_by: req.user.id, updated_at: now() });
        await audit(trx, req, 'accounts.voucher.delete', 'acc_voucher', old.id, { voucher_no: old.voucher_no, amount: Number(old.amount), head: old.head });
      });
      return { ok: true };
    }),
  );
  return r;
}
