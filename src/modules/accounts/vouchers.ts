import type { Request } from 'express';
import type { Knex } from 'knex';
import { MAX_AMOUNT, TYPES, inWords, isDay, nextVoucherNo, str, voucherOut } from './core.ts';
import { knex, now, uid } from './db.ts';
import { ctx } from './ctx.ts';
import { touch } from './cache.ts';
import { audit, forbid, need, type Ready } from './access.ts';
import { read, voucherIn, type VoucherIn } from './schemas.ts';
import type { Type, Voucher } from './types.ts';

// which vouchers a person sees: everyone's (View all), else their own and every on-account voucher (shared, as before)
const mayEdit = (a: Ready, req: Request, v: Pick<Voucher, 'created_by' | 'type'>) =>
  a.can.edit_all || (a.can.edit_own && (v.created_by === req.user.id || v.type === 'onaccount'));
export type Filters = Partial<Record<'from' | 'to' | 'type' | 'oa' | 'head' | 'block' | 'mode' | 'vendor' | 'by' | 'q', unknown>>;

// the filters every list, total and download share: dates, type, words, head, block, mode, on-account status, who, vendor
export function scoped(a: Ready, req: Request, f: Filters = req.query as Filters) {
  return (q: Knex.QueryBuilder) => {
    q.where('v.tenant_id', a.tenant.id).whereNull('v.deleted_at');
    if (!a.can.view_all) q.where(w => w.where('v.created_by', req.user.id).orWhere('v.type', 'onaccount'));
    if (isDay(f.from)) q.where('v.date', '>=', f.from);
    if (isDay(f.to)) q.where('v.date', '<=', f.to);
    if (typeof f.type === 'string' && f.type in TYPES) q.where('v.type', f.type);
    if (f.oa === 'pending') q.where('v.type', 'onaccount').where(w => w.whereNull('v.cleared_on').orWhere('v.cleared_on', ''));
    if (f.oa === 'cleared') q.where('v.type', 'onaccount').where('v.cleared_on', '>', '');
    for (const k of ['head', 'block', 'mode'] as const) if (typeof f[k] === 'string' && f[k].trim()) q.whereRaw(`lower(v.${k}) = lower(?)`, [str(f[k])]);
    if (typeof f.vendor === 'string' && f.vendor.trim()) q.whereRaw('lower(v.vendor_code) = lower(?)', [str(f.vendor, 50)]);
    if (typeof f.by === 'string' && f.by.trim()) q.where(w => w.where('v.created_by', f.by as string).orWhere('v.created_by_name', f.by as string));
    if (typeof f.q === 'string' && f.q.trim()) {
      const t = '%' + str(f.q, 100).replace(/[\\%_]/g, m => '\\' + m) + '%';
      q.where(w => {
        for (const c of ['voucher_no', 'paid_to', 'received_from', 'towards', 'head', 'recipient_phone', 'cheque', 'vendor_code', 'remarks'])
          w.orWhere(`v.${c}`, 'ilike', t);
      });
    }
    return q;
  };
}
export const vouchersOf = (a: Ready, req: Request, f?: Filters) => knex('accounts_vouchers as v').modify(scoped(a, req, f));

// What a saved voucher must have (the same checks, and the same words, as the old system)
async function check(a: Ready, b: VoucherIn) {
  const type = b.type as Type;
  const v = {
    type,
    date: b.date,
    head: b.head,
    ac_name: b.ac_name,
    received_from: type === 'credit' ? b.received_from : '',
    paid_to: type !== 'credit' ? b.paid_to : '',
    vendor_code: type === 'debit' ? b.vendor_code || null : null,
    recipient_phone: type === 'onaccount' ? b.recipient_phone : '',
    cleared_on: type === 'onaccount' ? b.cleared_on || '' : '',
    towards: b.towards,
    block: b.block,
    amount: b.amount,
    mode: b.mode,
    cheque: b.cheque,
    prep_by: b.prep_by,
    checked_by: b.checked_by,
    remarks: b.remarks,
    amt_words: '',
  };
  if (type === 'credit') {
    v.head ||= 'Credit';
    v.ac_name ||= 'Credit';
  }
  if (type === 'onaccount') v.head ||= 'On Account';
  const bad = ctx.bad;
  if (!v.head) throw bad('Pick or type the account head');
  if (type === 'credit' && !v.received_from) throw bad('Type who the money was received from');
  if (type !== 'credit' && !v.paid_to) throw bad('Type who the money was paid to');
  if (!v.towards) throw bad('Type what it is for (Towards)');
  if (!(v.amount > 0) || v.amount > MAX_AMOUNT) throw bad('Type an amount above zero');
  if (type === 'onaccount' && !/^[+\d][\d\s-]{6,}$/.test(v.recipient_phone)) throw bad('Type the receiver’s phone number (needed for on-account vouchers)');
  if (v.cleared_on && v.cleared_on < v.date) throw bad('The cleared date cannot be before the voucher date');
  if (v.vendor_code) {
    const ven = await knex('accounts_vendors')
      .select('vendor_code')
      .where('tenant_id', a.tenant.id)
      .whereRaw('lower(vendor_code)=lower(?)', [v.vendor_code])
      .whereNull('deleted_at')
      .first();
    if (!ven) throw bad(`No vendor ${v.vendor_code} on this campus. Pick one from the list.`);
    v.vendor_code = ven.vendor_code; // as the vendor list writes it
  }
  v.amt_words = inWords(v.amount);
  return v;
}

export function register() {
  const { S, wrap, bad, notFound, HttpErr } = ctx;
  const out = (a: Ready, req: Request, v: Voucher) => ({ ...voucherOut(v), can_edit: mayEdit(a, req, v), can_delete: a.can.delete && mayEdit(a, req, v) });
  S.get(
    '/accounts/vouchers',
    wrap(async req => {
      const a = await need(req);
      const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100)),
        offset = Math.max(0, Number(req.query.offset) || 0);
      const rows: Voucher[] = await vouchersOf(a, req)
        .select('v.*')
        .orderBy([
          { column: 'v.date', order: 'desc' },
          { column: 'v.voucher_no', order: 'desc' },
        ])
        .limit(limit)
        .offset(offset);
      const t = await vouchersOf(a, req).first(
        knex.raw('count(*)::int as n'),
        knex.raw("coalesce(sum(amount) FILTER (WHERE type='debit'),0)::float as debit"),
        knex.raw("coalesce(sum(amount) FILTER (WHERE type='credit'),0)::float as credit"),
        knex.raw("coalesce(sum(amount) FILTER (WHERE type='onaccount'),0)::float as onaccount"),
        knex.raw("count(*) FILTER (WHERE type='onaccount' AND coalesce(cleared_on,'')='')::int as oa_pending"),
      );
      return { vouchers: rows.map(v => out(a, req, v)), totals: t, more: offset + rows.length < t.n };
    }),
  );
  const load = async (a: Ready, req: Request): Promise<Voucher> => {
    const v = await vouchersOf(a, req, {}).select('v.*').where('v.id', req.params.id).first();
    if (!v) throw notFound();
    return v;
  };
  S.get(
    '/accounts/vouchers/:id',
    wrap(async req => {
      const a = await need(req);
      return out(a, req, await load(a, req));
    }),
  );
  S.post(
    '/accounts/vouchers',
    wrap(async req => {
      const a = await need(req, 'create'),
        v = await check(a, read(voucherIn, req.body, bad));
      const row: Voucher = await knex.transaction(async trx => {
        const r = { id: uid(), tenant_id: a.tenant.id, voucher_no: await nextVoucherNo(a.tenant, v.type, v.date, trx), ...v };
        const [saved] = await trx('accounts_vouchers')
          .insert({ ...r, created_by: req.user.id, created_by_name: req.user.name, created_at: now(), updated_by_name: req.user.name, updated_at: now() })
          .returning('*');
        return saved;
      });
      await touch(a.tenant.id);
      await audit(req, 'voucher.create', 'voucher', row.id, { voucher_no: row.voucher_no, type: row.type, amount: Number(row.amount), head: row.head });
      return out(a, req, row);
    }),
  );
  S.put(
    '/accounts/vouchers/:id',
    wrap(async req => {
      const a = await need(req, ['edit_own', 'edit_all']);
      const old = await load(a, req);
      if (!mayEdit(a, req, old)) throw forbid('You can edit only your own vouchers');
      const b = read(voucherIn, req.body, bad);
      if (b.updated_at && b.updated_at !== (old.updated_at || old.created_at))
        throw new HttpErr(409, 'CHANGED', `${old.updated_by_name || 'Someone'} changed this voucher after you opened it. Open it again to see the changes.`);
      const v = await check(a, b);
      if (v.type !== old.type && !a.can.edit_all) throw forbid('Only someone who may edit every voucher can change a voucher’s type');
      const [row] = await knex('accounts_vouchers')
        .where({ id: old.id, tenant_id: a.tenant.id })
        .update({ ...v, updated_by_name: req.user.name, updated_at: now() })
        .returning('*');
      const changed = (Object.keys(v) as (keyof typeof v)[]).filter(
        k => k !== 'amt_words' && String(v[k] ?? '') !== String(k === 'amount' ? Number(old[k]) : ((old as any)[k] ?? '')),
      );
      await touch(a.tenant.id);
      await audit(req, 'voucher.edit', 'voucher', old.id, {
        voucher_no: old.voucher_no,
        changed,
        ...(changed.includes('amount') ? { amount_was: Number(old.amount), amount: v.amount } : {}),
      });
      return out(a, req, row);
    }),
  );
  // an on-account advance settled (or settled by mistake: cleared date taken off again)
  S.post(
    '/accounts/vouchers/:id/clear',
    wrap(async req => {
      const a = await need(req, ['edit_own', 'edit_all']),
        v = await load(a, req);
      if (v.type !== 'onaccount') throw bad('Only on-account vouchers are cleared');
      if (!mayEdit(a, req, v)) throw forbid();
      const d = req.body?.date === null ? '' : String(req.body?.date || '');
      if (d && !isDay(d)) throw bad('Pick the date it was cleared');
      if (d && d < v.date) throw bad('The cleared date cannot be before the voucher date');
      const [row] = await knex('accounts_vouchers')
        .where('id', v.id)
        .update({ cleared_on: d, updated_by_name: req.user.name, updated_at: now() })
        .returning('*');
      await touch(a.tenant.id);
      await audit(req, d ? 'voucher.clear' : 'voucher.unclear', 'voucher', v.id, { voucher_no: v.voucher_no, date: d || null });
      return voucherOut(row);
    }),
  );
  // deleted vouchers are kept (hidden), so the numbers never repeat and the history shows what was there
  S.delete(
    '/accounts/vouchers/:id',
    wrap(async req => {
      const a = await need(req, 'delete'),
        v = await load(a, req);
      if (!mayEdit(a, req, v)) throw forbid('You can delete only your own vouchers');
      const why = str(req.body?.reason ?? req.query.reason, 300);
      await knex('accounts_vouchers').where('id', v.id).update({ deleted_at: now(), deleted_by_name: req.user.name });
      await touch(a.tenant.id);
      await audit(req, 'voucher.delete', 'voucher', v.id, { voucher_no: v.voucher_no, amount: Number(v.amount), type: v.type, reason: why || undefined });
      return { ok: true };
    }),
  );
}
