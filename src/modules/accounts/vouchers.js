import { all, now, one, run, tx, uid } from '../../db.js';
import { MAX_AMOUNT, MODES, TYPES, inWords, isDay, money, nextVoucherNo, str, voucherOut } from './core.js';
import { HttpErr, S, bad, notFound, wrap } from './ctx.js';
import { audit, forbid, need } from './access.js';

// which vouchers a person sees: everyone's (View all), else their own and every on-account voucher (shared, as before)
const scope = (a, req) => (a.can.view_all ? { sql: 'true', args: [] } : { sql: "(v.created_by=? OR v.type='onaccount')", args: [req.user.id] });
const mayEdit = (a, req, v) => a.can.edit_all || (a.can.edit_own && (v.created_by === req.user.id || v.type === 'onaccount'));

// the filters every list, total and download shares: dates, type, words, head, block, mode, on-account status, who, vendor
export function filters(a, req, q = req.query) {
  const w = ['v.tenant_id=?', 'v.deleted_at IS NULL'],
    args = [a.tenant.id];
  const sc = scope(a, req);
  w.push(sc.sql);
  args.push(...sc.args);
  if (isDay(q.from)) {
    w.push('v.date >= ?');
    args.push(q.from);
  }
  if (isDay(q.to)) {
    w.push('v.date <= ?');
    args.push(q.to);
  }
  if (q.type && TYPES[q.type]) {
    w.push('v.type = ?');
    args.push(q.type);
  }
  if (q.oa === 'pending') w.push("v.type='onaccount' AND (v.cleared_on IS NULL OR v.cleared_on='')");
  if (q.oa === 'cleared') w.push("v.type='onaccount' AND v.cleared_on > ''");
  for (const k of ['head', 'block', 'mode'])
    if (typeof q[k] === 'string' && q[k].trim()) {
      w.push(`lower(v.${k}) = lower(?)`);
      args.push(str(q[k], 250));
    }
  if (typeof q.vendor === 'string' && q.vendor.trim()) {
    w.push('lower(v.vendor_code) = lower(?)');
    args.push(str(q.vendor, 50));
  }
  if (typeof q.by === 'string' && q.by.trim()) {
    w.push('(v.created_by = ? OR v.created_by_name = ?)');
    args.push(q.by, q.by);
  }
  if (typeof q.q === 'string' && q.q.trim()) {
    const t = '%' + str(q.q, 100).replace(/[\\%_]/g, m => '\\' + m) + '%';
    w.push(
      `(v.voucher_no ILIKE ? OR v.paid_to ILIKE ? OR v.received_from ILIKE ? OR v.towards ILIKE ? OR v.head ILIKE ? OR v.recipient_phone ILIKE ? OR v.cheque ILIKE ? OR v.vendor_code ILIKE ? OR v.remarks ILIKE ?)`,
    );
    args.push(t, t, t, t, t, t, t, t, t);
  }
  return { where: w.join(' AND '), args };
}

// What a saved voucher must have, read from the form (the same checks the old system made)
async function readVoucher(a, b) {
  const type = String(b.type || '');
  if (!TYPES[type]) throw bad('Pick the voucher type: Debit, On account or Credit');
  const v = {
    type,
    date: String(b.date || ''),
    head: str(b.head, 250),
    ac_name: str(b.ac_name, 250),
    received_from: type === 'credit' ? str(b.received_from, 250) : '',
    paid_to: type !== 'credit' ? str(b.paid_to, 250) : '',
    vendor_code: type === 'debit' ? str(b.vendor_code, 50) || null : null,
    recipient_phone: type === 'onaccount' ? str(b.recipient_phone, 30) : '',
    cleared_on: type === 'onaccount' && b.cleared_on ? String(b.cleared_on) : '',
    towards: str(b.towards, 500),
    block: str(b.block, 250),
    amount: money(b.amount),
    mode: MODES.includes(b.mode) ? b.mode : 'Cash',
    cheque: str(b.cheque, 120),
    prep_by: str(b.prep_by, 120),
    checked_by: str(b.checked_by, 120),
    remarks: str(b.remarks, 500),
  };
  if (type === 'credit') {
    v.head ||= 'Credit';
    v.ac_name ||= 'Credit';
  }
  if (type === 'onaccount') v.head ||= 'On Account';
  if (!isDay(v.date)) throw bad('Pick the voucher date');
  if (!v.head) throw bad('Pick or type the account head');
  if (type === 'credit' && !v.received_from) throw bad('Type who the money was received from');
  if (type !== 'credit' && !v.paid_to) throw bad('Type who the money was paid to');
  if (!v.towards) throw bad('Type what it is for (Towards)');
  if (!(v.amount > 0) || v.amount > MAX_AMOUNT) throw bad('Type an amount above zero');
  if (type === 'onaccount' && !/^[+\d][\d\s-]{6,}$/.test(v.recipient_phone)) throw bad('Type the receiver’s phone number (needed for on-account vouchers)');
  if (v.cleared_on && !isDay(v.cleared_on)) throw bad('Pick the cleared date again');
  if (v.cleared_on && v.cleared_on < v.date) throw bad('The cleared date cannot be before the voucher date');
  if (v.vendor_code) {
    const ven = await one(
      'SELECT vendor_code FROM accounts_vendors WHERE tenant_id=? AND lower(vendor_code)=lower(?) AND deleted_at IS NULL',
      a.tenant.id,
      v.vendor_code,
    );
    if (!ven) throw bad(`No vendor ${v.vendor_code} on this campus. Pick one from the list.`);
    v.vendor_code = ven.vendor_code; // as the vendor list writes it
  }
  v.amt_words = inWords(v.amount);
  return v;
}

export function register() {
  S.get(
    '/accounts/vouchers',
    wrap(async req => {
      const a = await need(req),
        { where, args } = filters(a, req);
      const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100)),
        offset = Math.max(0, Number(req.query.offset) || 0);
      const rows = await all(
        `SELECT v.* FROM accounts_vouchers v WHERE ${where} ORDER BY v.date DESC, v.voucher_no DESC LIMIT ? OFFSET ?`,
        ...args,
        limit,
        offset,
      );
      const t = await one(
        `SELECT count(*)::int n, coalesce(sum(amount) FILTER (WHERE type='debit'),0)::float debit, coalesce(sum(amount) FILTER (WHERE type='credit'),0)::float credit,
        coalesce(sum(amount) FILTER (WHERE type='onaccount'),0)::float onaccount,
        count(*) FILTER (WHERE type='onaccount' AND (cleared_on IS NULL OR cleared_on=''))::int oa_pending
        FROM accounts_vouchers v WHERE ${where}`,
        ...args,
      );
      return {
        vouchers: rows.map(v => ({ ...voucherOut(v), can_edit: mayEdit(a, req, v), can_delete: a.can.delete && mayEdit(a, req, v) })),
        totals: t,
        more: offset + rows.length < t.n,
      };
    }),
  );
  const load = async (a, req) => {
    const f = filters(a, req, {});
    const v = await one(`SELECT v.* FROM accounts_vouchers v WHERE v.id=? AND ${f.where}`, req.params.id, ...f.args);
    if (!v) throw notFound();
    return v;
  };
  S.get(
    '/accounts/vouchers/:id',
    wrap(async req => {
      const a = await need(req),
        v = await load(a, req);
      return { ...voucherOut(v), can_edit: mayEdit(a, req, v), can_delete: a.can.delete && mayEdit(a, req, v) };
    }),
  );
  S.post(
    '/accounts/vouchers',
    wrap(async req => {
      const a = await need(req, 'create'),
        v = await readVoucher(a, req.body || {});
      const row = await tx(async () => {
        const id = uid(),
          voucher_no = await nextVoucherNo(a.tenant, v.type, v.date);
        await run(
          `INSERT INTO accounts_vouchers (id, tenant_id, voucher_no, type, date, head, ac_name, received_from, paid_to, vendor_code, recipient_phone, cleared_on,
          towards, block, amount, amt_words, mode, cheque, prep_by, checked_by, remarks, created_by, created_by_name, created_at, updated_by_name, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          id,
          a.tenant.id,
          voucher_no,
          v.type,
          v.date,
          v.head,
          v.ac_name,
          v.received_from,
          v.paid_to,
          v.vendor_code,
          v.recipient_phone,
          v.cleared_on,
          v.towards,
          v.block,
          v.amount,
          v.amt_words,
          v.mode,
          v.cheque,
          v.prep_by,
          v.checked_by,
          v.remarks,
          req.user.id,
          req.user.name,
          now(),
          req.user.name,
          now(),
        );
        return one('SELECT * FROM accounts_vouchers WHERE id=?', id);
      });
      await audit(req, 'voucher.create', 'voucher', row.id, { voucher_no: row.voucher_no, type: row.type, amount: Number(row.amount), head: row.head });
      return { ...voucherOut(row), can_edit: true, can_delete: a.can.delete };
    }),
  );
  S.put(
    '/accounts/vouchers/:id',
    wrap(async req => {
      const a = await need(req, ['edit_own', 'edit_all']),
        b = req.body || {};
      const old = await load(a, req);
      if (!mayEdit(a, req, old)) throw forbid('You can edit only your own vouchers');
      if (b.updated_at && b.updated_at !== (old.updated_at || old.created_at))
        throw new HttpErr(409, 'CHANGED', `${old.updated_by_name || 'Someone'} changed this voucher after you opened it. Open it again to see the changes.`);
      const v = await readVoucher(a, b);
      if (v.type !== old.type && !a.can.edit_all) throw forbid('Only someone who may edit every voucher can change a voucher’s type');
      await run(
        `UPDATE accounts_vouchers SET type=?, date=?, head=?, ac_name=?, received_from=?, paid_to=?, vendor_code=?, recipient_phone=?, cleared_on=?, towards=?, block=?,
        amount=?, amt_words=?, mode=?, cheque=?, prep_by=?, checked_by=?, remarks=?, updated_by_name=?, updated_at=? WHERE id=? AND tenant_id=?`,
        v.type,
        v.date,
        v.head,
        v.ac_name,
        v.received_from,
        v.paid_to,
        v.vendor_code,
        v.recipient_phone,
        v.cleared_on,
        v.towards,
        v.block,
        v.amount,
        v.amt_words,
        v.mode,
        v.cheque,
        v.prep_by,
        v.checked_by,
        v.remarks,
        req.user.name,
        now(),
        old.id,
        a.tenant.id,
      );
      const changed = Object.keys(v).filter(k => k !== 'amt_words' && String(v[k] ?? '') !== String(k === 'amount' ? Number(old[k]) : (old[k] ?? '')));
      await audit(req, 'voucher.edit', 'voucher', old.id, {
        voucher_no: old.voucher_no,
        changed,
        ...(changed.includes('amount') ? { amount_was: Number(old.amount), amount: v.amount } : {}),
      });
      const row = await one('SELECT * FROM accounts_vouchers WHERE id=?', old.id);
      return { ...voucherOut(row), can_edit: mayEdit(a, req, row), can_delete: a.can.delete && mayEdit(a, req, row) };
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
      await run('UPDATE accounts_vouchers SET cleared_on=?, updated_by_name=?, updated_at=? WHERE id=?', d, req.user.name, now(), v.id);
      await audit(req, d ? 'voucher.clear' : 'voucher.unclear', 'voucher', v.id, { voucher_no: v.voucher_no, date: d || null });
      return voucherOut(await one('SELECT * FROM accounts_vouchers WHERE id=?', v.id));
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
      await run('UPDATE accounts_vouchers SET deleted_at=?, deleted_by_name=? WHERE id=?', now(), req.user.name, v.id);
      await audit(req, 'voucher.delete', 'voucher', v.id, { voucher_no: v.voucher_no, amount: Number(v.amount), type: v.type, reason: why || undefined });
      return { ok: true };
    }),
  );
}
