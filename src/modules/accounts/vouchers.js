import { all, now, one, run, tx, uid } from '../../db.js';
import { audit } from '../../core/http.js';
import { MODES, TYPES, clean, inWords, isDay, nextNo } from './core.js';
import { access, forbid, need } from './access.js';
import { S, bad, notFound, wrap } from './ctx.js';

export const PAGE = 50,
  MOST = 200;

export const pub = v => ({
  id: v.id,
  voucher_no: v.voucher_no,
  type: v.type,
  type_text: TYPES[v.type],
  date: v.date,
  head: v.head,
  ac_name: v.ac_name || '',
  received_from: v.received_from || '',
  paid_to: v.paid_to || '',
  party: v.paid_to || v.received_from || v.ac_name || '',
  vendor_id: v.vendor_id || '',
  recipient_phone: v.recipient_phone || '',
  reversal_date: v.reversal_date || '',
  towards: v.towards,
  block: v.block || '',
  amount: Number(v.amount),
  amt_words: v.amt_words || inWords(v.amount),
  mode: v.mode || 'Cash',
  cheque: v.cheque || '',
  prep_by: v.prep_by || '',
  checked_by: v.checked_by || '',
  remarks: v.remarks || '',
  created_by: v.created_by,
  created_by_name: v.created_by_name || '',
  created_at: v.created_at,
  updated_at: v.updated_at,
});

// Which vouchers a person sees: with "See every voucher" all of the campus's; else their own and the on-account ones.
export const seeWhere = (req, a) => (a.can.view_all_vouchers ? { sql: 'true', args: [] } : { sql: `(created_by=? OR type='onaccount')`, args: [req.user.id] });

// The filters of the list, the export and the cash book: dates, type, head, block, mode, and words anywhere.
export function filtersOf(q) {
  const w = [],
    args = [];
  if (q.from !== undefined && q.from !== '') {
    if (!isDay(q.from)) throw bad('Pick the start date');
    w.push('date >= ?');
    args.push(q.from);
  }
  if (q.to !== undefined && q.to !== '') {
    if (!isDay(q.to)) throw bad('Pick the end date');
    w.push('date <= ?');
    args.push(q.to);
  }
  if (q.from && q.to && q.from > q.to) throw bad('The start date is after the end date');
  if (q.type) {
    if (!TYPES[q.type]) throw bad('Pick a voucher type');
    w.push('type = ?');
    args.push(q.type);
  }
  for (const k of ['head', 'block', 'mode', 'vendor_id']) {
    if (q[k]) {
      w.push(`${k} = ?`);
      args.push(clean(q[k], 250));
    }
  }
  if (q.q) {
    const like = '%' + clean(q.q, 80).replace(/[\\%_]/g, c => '\\' + c) + '%';
    w.push(
      `(voucher_no ILIKE ? OR head ILIKE ? OR towards ILIKE ? OR COALESCE(paid_to,'') ILIKE ? OR COALESCE(received_from,'') ILIKE ? OR COALESCE(ac_name,'') ILIKE ? OR COALESCE(block,'') ILIKE ? OR COALESCE(remarks,'') ILIKE ? OR CAST(amount AS TEXT) = ?)`,
    );
    args.push(like, like, like, like, like, like, like, like, clean(q.q, 20));
  }
  return { sql: w.length ? w.join(' AND ') : 'true', args };
}

// A voucher as sent, checked: the same rules as the old app.
function voucherOf(b, tn) {
  const type = clean(b.type, 20);
  if (!TYPES[type]) throw bad('Pick the voucher type: debit, credit or on account');
  const row = {
    type,
    date: clean(b.date, 10),
    head: clean(b.head, 250),
    ac_name: clean(b.ac_name, 250),
    received_from: clean(b.received_from, 250),
    paid_to: clean(b.paid_to, 250),
    vendor_id: clean(b.vendor_id, 50),
    recipient_phone: type === 'onaccount' ? clean(b.recipient_phone, 30) : '',
    reversal_date: type === 'onaccount' ? clean(b.reversal_date, 10) : '',
    towards: clean(b.towards, 500),
    block: clean(b.block, 250),
    amount: Math.round(Number(b.amount)),
    mode: clean(b.mode || 'Cash', 50),
    cheque: clean(b.cheque, 120),
    prep_by: clean(b.prep_by, 120),
    checked_by: clean(b.checked_by, 120),
    remarks: clean(b.remarks, 500),
  };
  if (!isDay(row.date)) throw bad('Pick the voucher date');
  if (!row.head) throw bad('Pick the account head');
  if (!row.towards) throw bad('Say what it is towards');
  if (!Number.isFinite(row.amount) || row.amount <= 0 || row.amount > 10000000000) throw bad('The amount must be a number above zero');
  if (!MODES.includes(row.mode)) throw bad('Pick how it was paid');
  if (type === 'onaccount' && !row.recipient_phone) throw bad("Give the receiver's phone number for an on-account voucher");
  if (row.recipient_phone && !/^[+0-9 ()-]{6,30}$/.test(row.recipient_phone)) throw bad("Check the receiver's phone number");
  if (row.reversal_date && !isDay(row.reversal_date)) throw bad('Pick the cleared date');
  if (row.reversal_date && row.reversal_date < row.date) throw bad('The cleared date cannot be before the voucher date');
  row.amt_words = clean(b.amt_words, 500) || inWords(row.amount);
  void tn;
  return row;
}

const COLS = [
  'type',
  'date',
  'head',
  'ac_name',
  'received_from',
  'paid_to',
  'vendor_id',
  'recipient_phone',
  'reversal_date',
  'towards',
  'block',
  'amount',
  'amt_words',
  'mode',
  'cheque',
  'prep_by',
  'checked_by',
  'remarks',
];

export const voucherFor = async (req, a, lock = false) => {
  const v = await one(`SELECT * FROM acc_vouchers WHERE id=? AND tenant_id=? AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`, req.params.id, req.tenantId);
  if (!v) throw notFound();
  const w = seeWhere(req, a);
  if (w.sql !== 'true' && v.created_by !== req.user.id && v.type !== 'onaccount') throw notFound();
  return v;
};

export function register() {
  S.get(
    '/accounts/access',
    wrap(async req => {
      const a = await access(req);
      // accounts staff in no ticket team open straight on Accounts
      const desk = req.user.role !== 'provider' || !a.staff || !a.on || !!(await one('SELECT 1 FROM service_members WHERE user_id=? LIMIT 1', req.user.id));
      return { on: !!a.on, admin: !!a.admin, use: !!a.use, can: a.can, desk };
    }),
  );

  S.get(
    '/accounts/vouchers',
    wrap(async req => {
      const a = await need(req);
      const f = filtersOf(req.query),
        w = seeWhere(req, a);
      const page = Math.max(1, Math.min(10000, parseInt(req.query.page, 10) || 1)),
        size = Math.max(1, Math.min(MOST, parseInt(req.query.size, 10) || PAGE));
      const where = `tenant_id=? AND deleted_at IS NULL AND ${w.sql} AND ${f.sql}`,
        args = [req.tenantId, ...w.args, ...f.args];
      const totals = await one(
        `SELECT count(*)::int n, COALESCE(sum(amount) FILTER (WHERE type='credit'),0)::bigint credit, COALESCE(sum(amount) FILTER (WHERE type='debit'),0)::bigint debit,
          COALESCE(sum(amount) FILTER (WHERE type='onaccount'),0)::bigint onaccount, count(*) FILTER (WHERE type='onaccount' AND COALESCE(reversal_date,'')='')::int pending
         FROM acc_vouchers WHERE ${where}`,
        ...args,
      );
      const rows = await all(
        `SELECT * FROM acc_vouchers WHERE ${where} ORDER BY date DESC, created_at DESC, id LIMIT ? OFFSET ?`,
        ...args,
        size,
        (page - 1) * size,
      );
      return {
        page,
        size,
        total: totals.n,
        sums: { credit: Number(totals.credit), debit: Number(totals.debit), onaccount: Number(totals.onaccount), pending: totals.pending },
        rows: rows.map(pub),
      };
    }),
  );

  S.get(
    '/accounts/vouchers/:id',
    wrap(async req => {
      const a = await need(req);
      return pub(await voucherFor(req, a));
    }),
  );

  S.post(
    '/accounts/vouchers',
    wrap(async req => {
      const a = await need(req, 'create_voucher');
      const row = voucherOf(req.body || {}, a.tenant);
      const made = await tx(async () => {
        const id = uid(),
          t = now(),
          voucher_no = await nextNo(a.tenant, row.type, row.date);
        await run(
          `INSERT INTO acc_vouchers (id, tenant_id, voucher_no, ${COLS.join(',')}, created_by, created_by_name, created_at, updated_by, updated_at)
           VALUES (?, ?, ?, ${COLS.map(() => '?').join(',')}, ?, ?, ?, ?, ?)`,
          id,
          req.tenantId,
          voucher_no,
          ...COLS.map(k => row[k] ?? null),
          req.user.id,
          req.user.name,
          t,
          req.user.id,
          t,
        );
        await audit(req, 'accounts.voucher.create', 'acc_voucher', id, { voucher_no, type: row.type, amount: row.amount, head: row.head });
        return one('SELECT * FROM acc_vouchers WHERE id=?', id);
      });
      return pub(made);
    }),
  );

  S.put(
    '/accounts/vouchers/:id',
    wrap(async req => {
      const a = await need(req);
      const row = voucherOf(req.body || {}, a.tenant);
      return pub(
        await tx(async () => {
          const v = await voucherFor(req, a, true);
          // Without "Edit vouchers" a person may only update an on-account voucher (to mark it cleared), and keep its type.
          if (!a.can.edit_voucher) {
            if (v.type !== 'onaccount' || row.type !== 'onaccount')
              throw forbid('Your Accounts access does not include editing vouchers. Ask the campus admin.');
          }
          if (!a.admin && v.created_by !== req.user.id && v.type !== 'onaccount') throw forbid('You can change only your own vouchers');
          if (row.type !== v.type) throw bad('A voucher keeps its type. Delete it and make a new one of the other type.');
          await run(
            `UPDATE acc_vouchers SET ${COLS.map(k => `${k}=?`).join(', ')}, updated_by=?, updated_at=? WHERE id=?`,
            ...COLS.map(k => row[k] ?? null),
            req.user.id,
            now(),
            v.id,
          );
          const changed = Object.fromEntries(COLS.filter(k => String(v[k] ?? '') !== String(row[k] ?? '')).map(k => [k, [v[k], row[k]]]));
          await audit(req, 'accounts.voucher.update', 'acc_voucher', v.id, { voucher_no: v.voucher_no, changed });
          return one('SELECT * FROM acc_vouchers WHERE id=?', v.id);
        }),
      );
    }),
  );

  S.delete(
    '/accounts/vouchers/:id',
    wrap(async req => {
      const a = await need(req, 'delete_voucher');
      await tx(async () => {
        const v = await voucherFor(req, a, true);
        if (!a.admin && v.created_by !== req.user.id && v.type !== 'onaccount') throw forbid('You can delete only your own vouchers');
        await run('UPDATE acc_vouchers SET deleted_at=?, deleted_by=?, updated_at=? WHERE id=? AND deleted_at IS NULL', now(), req.user.id, now(), v.id);
        await audit(req, 'accounts.voucher.delete', 'acc_voucher', v.id, { voucher_no: v.voucher_no, amount: Number(v.amount), head: v.head });
      });
      return { ok: true };
    }),
  );
}
