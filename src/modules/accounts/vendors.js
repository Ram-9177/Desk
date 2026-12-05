import { all, now, one, run, tx, uid } from '../../db.js';
import { audit } from '../../core/http.js';
import { DEFAULT_PERMS, PKEYS, clean, isDay, json, permsOf } from './core.js';
import { need, needAdmin } from './access.js';
import { pub } from './vouchers.js';
import { S, bad, notFound, wrap } from './ctx.js';

// Vendor files (agreement, PAN, bank letter …) ride inside the vendor as data URLs, as in the old app: at most 5, 3 MB each.
const FILE_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/png',
  'image/jpeg',
];
const MOST_FILES = 5,
  MOST_FILE = 3 * 1024 * 1024;
const FIELDS = [
  'company_name',
  'vendor_name',
  'phone',
  'pan',
  'aadhaar',
  'email',
  'gst_number',
  'bank_account_details',
  'work_description',
  'amount_in_words',
  'period_start',
  'period_end',
  'auth_by',
  'auth_role',
  'auth_place',
  'remarks',
];
// The Aadhaar number is shown with its last four digits only; the full number is kept for the admin.
const masked = s => (s ? s.replace(/\d(?=(?:\D*\d){4})/g, 'X') : '');

function filesOf(list) {
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) throw bad('Attach the files again');
  if (list.length > MOST_FILES) throw bad(`Attach at most ${MOST_FILES} files to a vendor`);
  return list.map(f => {
    const name = clean(f?.name, 150) || 'file',
      m = /^data:([\w./+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(f?.data || ''));
    if (!m || !FILE_TYPES.includes(m[1])) throw bad(`${name}: attach a PDF, Word file or a JPEG/PNG picture`);
    if (m[2].length * 0.75 > MOST_FILE) throw bad(`${name} is over 3 MB`);
    return { name, type: m[1], data: f.data };
  });
}
function vendorOf(b) {
  const row = Object.fromEntries(FIELDS.map(k => [k, clean(b[k], k === 'work_description' || k === 'remarks' || k === 'bank_account_details' ? 1000 : 250)]));
  row.vendor_id = clean(b.vendor_id, 50);
  if (!row.vendor_id) throw bad('Give the vendor ID');
  if (!row.company_name && !row.vendor_name) throw bad("Give the company's or the vendor's name");
  const amt = Number(b.agreed_amount || 0);
  if (!Number.isFinite(amt) || amt < 0 || amt > 1e11) throw bad('The agreed amount must be a number');
  row.agreed_amount = Math.round(amt * 100) / 100;
  for (const k of ['period_start', 'period_end']) if (row[k] && !isDay(row[k])) throw bad('Pick the period dates');
  if (row.period_start && row.period_end && row.period_end < row.period_start) throw bad('The period ends before it starts');
  if (row.email && !/^[^@\s]+@[^@\s]+$/.test(row.email)) throw bad("Check the vendor's email");
  return row;
}
const show = (v, admin, withFiles = false) => {
  const d = json(v.data);
  return {
    id: v.id,
    vendor_id: v.vendor_id,
    ...Object.fromEntries(FIELDS.map(k => [k, v[k] || ''])),
    aadhaar: admin ? v.aadhaar || '' : masked(v.aadhaar),
    agreed_amount: Number(v.agreed_amount || 0),
    files: (d.files || []).map(f => (withFiles ? f : { name: f.name, type: f.type })),
    created_at: v.created_at,
    updated_at: v.updated_at,
  };
};

export function register() {
  S.get(
    '/accounts/vendors',
    wrap(async req => {
      const a = await need(req, 'view_vendor_ledger', 'manage_vendors');
      const q = clean(req.query.q, 80),
        like = '%' + q.replace(/[\\%_]/g, c => '\\' + c) + '%';
      const rows = await all(
        `SELECT v.*, (SELECT COALESCE(sum(amount),0) FROM acc_vouchers x WHERE x.tenant_id=v.tenant_id AND x.deleted_at IS NULL AND lower(x.vendor_id)=lower(v.vendor_id) AND x.type<>'credit')::bigint paid
         FROM acc_vendors v WHERE v.tenant_id=? AND v.deleted_at IS NULL ${q ? 'AND (v.vendor_id ILIKE ? OR v.company_name ILIKE ? OR v.vendor_name ILIKE ? OR v.phone ILIKE ?)' : ''}
         ORDER BY lower(v.vendor_id) LIMIT 500`,
        req.tenantId,
        ...(q ? [like, like, like, like] : []),
      );
      return rows.map(v => ({ ...show(v, a.admin), paid: Number(v.paid) }));
    }),
  );

  // one vendor: their details, files and every payment made to them
  S.get(
    '/accounts/vendors/:id',
    wrap(async req => {
      const a = await need(req, 'view_vendor_ledger', 'manage_vendors');
      const v = await one('SELECT * FROM acc_vendors WHERE id=? AND tenant_id=? AND deleted_at IS NULL', req.params.id, req.tenantId);
      if (!v) throw notFound();
      const vouchers = await all(
        `SELECT * FROM acc_vouchers WHERE tenant_id=? AND deleted_at IS NULL AND lower(vendor_id)=lower(?) ORDER BY date DESC, created_at DESC LIMIT 1000`,
        req.tenantId,
        v.vendor_id,
      );
      return { ...show(v, a.admin, true), vouchers: vouchers.map(pub) };
    }),
  );

  S.post(
    '/accounts/vendors',
    wrap(async req => {
      await need(req, 'manage_vendors');
      const row = vendorOf(req.body || {}),
        files = filesOf(req.body?.files) || [];
      if (await one('SELECT 1 FROM acc_vendors WHERE tenant_id=? AND lower(vendor_id)=lower(?) AND deleted_at IS NULL', req.tenantId, row.vendor_id))
        throw bad('A vendor with this ID is already in the list');
      const id = uid(),
        t = now();
      await run(
        `INSERT INTO acc_vendors (id, tenant_id, vendor_id, ${FIELDS.join(',')}, agreed_amount, data, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, ?, ${FIELDS.map(() => '?').join(',')}, ?, ?, ?, ?, ?, ?)`,
        id,
        req.tenantId,
        row.vendor_id,
        ...FIELDS.map(k => row[k]),
        row.agreed_amount,
        JSON.stringify({ files }),
        req.user.id,
        t,
        req.user.id,
        t,
      );
      await audit(req, 'accounts.vendor.add', 'acc_vendor', id, { vendor_id: row.vendor_id, name: row.company_name || row.vendor_name });
      return { id };
    }),
  );

  S.put(
    '/accounts/vendors/:id',
    wrap(async req => {
      const a = await need(req, 'manage_vendors');
      const row = vendorOf(req.body || {}),
        files = filesOf(req.body?.files);
      await tx(async () => {
        const v = await one('SELECT * FROM acc_vendors WHERE id=? AND tenant_id=? AND deleted_at IS NULL FOR UPDATE', req.params.id, req.tenantId);
        if (!v) throw notFound();
        if (row.vendor_id.toLowerCase() !== v.vendor_id.toLowerCase())
          if (
            await one(
              'SELECT 1 FROM acc_vendors WHERE tenant_id=? AND lower(vendor_id)=lower(?) AND deleted_at IS NULL AND id<>?',
              req.tenantId,
              row.vendor_id,
              v.id,
            )
          )
            throw bad('A vendor with this ID is already in the list');
        // someone who sees only the masked Aadhaar sends it back masked: keep the full number then
        if (!a.admin && row.aadhaar === masked(v.aadhaar)) row.aadhaar = v.aadhaar;
        const data = json(v.data);
        if (files !== undefined) data.files = files;
        await run(
          `UPDATE acc_vendors SET vendor_id=?, ${FIELDS.map(k => `${k}=?`).join(', ')}, agreed_amount=?, data=?, updated_by=?, updated_at=? WHERE id=?`,
          row.vendor_id,
          ...FIELDS.map(k => row[k]),
          row.agreed_amount,
          JSON.stringify(data),
          req.user.id,
          now(),
          v.id,
        );
        await audit(req, 'accounts.vendor.update', 'acc_vendor', v.id, { vendor_id: row.vendor_id });
      });
      return { ok: true };
    }),
  );

  S.delete(
    '/accounts/vendors/:id',
    wrap(async req => {
      await need(req, 'manage_vendors');
      const r = await run(
        'UPDATE acc_vendors SET deleted_at=?, deleted_by=? WHERE id=? AND tenant_id=? AND deleted_at IS NULL',
        now(),
        req.user.id,
        req.params.id,
        req.tenantId,
      );
      if (!r.changes) throw notFound();
      await audit(req, 'accounts.vendor.remove', 'acc_vendor', req.params.id);
      return { ok: true };
    }),
  );

  // ---------- the Accounts staff (campus admins) ----------
  S.get(
    '/accounts/staff',
    wrap(async req => {
      const a = await needAdmin(req);
      const staff = Object.fromEntries((await all('SELECT user_id, perms FROM acc_staff WHERE tenant_id=?', a.tenant.id)).map(r => [r.user_id, permsOf(r)]));
      const people = await all(
        `SELECT id, name, email FROM users WHERE role='provider' AND is_active=1 AND tenant_id IN (SELECT o2.id FROM tenants o2 WHERE o2.org_id=(SELECT org_id FROM tenants WHERE id=?)) ORDER BY lower(name) LIMIT 2000`,
        a.tenant.id,
      );
      return {
        code: a.tenant.accounts_code || '',
        campus_code: a.tenant.code || '',
        defaults: DEFAULT_PERMS,
        people: people.map(p => ({ ...p, on: !!staff[p.id], perms: staff[p.id] || [] })),
      };
    }),
  );
  // give one person Accounts work, change what they may do, or take them off (perms: null)
  S.put(
    '/accounts/staff/:userId',
    wrap(async req => {
      const a = await needAdmin(req);
      const u = await one(
        `SELECT id, name FROM users WHERE id=? AND role='provider' AND is_active=1 AND tenant_id IN (SELECT o2.id FROM tenants o2 WHERE o2.org_id=(SELECT org_id FROM tenants WHERE id=?))`,
        req.params.userId,
        a.tenant.id,
      );
      if (!u) throw bad('Pick an active service provider of this campus’s group. Add people in People first.');
      const before = await one('SELECT perms FROM acc_staff WHERE tenant_id=? AND user_id=?', a.tenant.id, u.id);
      if (req.body?.perms === null) {
        await run('DELETE FROM acc_staff WHERE tenant_id=? AND user_id=?', a.tenant.id, u.id);
        await audit(req, 'accounts.staff.remove', 'user', u.id, { before: permsOf(before) });
        return { on: false, perms: [] };
      }
      const perms = [...new Set((Array.isArray(req.body?.perms) ? req.body.perms : DEFAULT_PERMS).map(String))].filter(k => PKEYS.includes(k));
      if (!perms.length) throw bad('Tick at least one thing they may do, or take them off the staff');
      await run(
        `INSERT INTO acc_staff (tenant_id, user_id, perms, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET perms=EXCLUDED.perms, updated_at=EXCLUDED.updated_at`,
        a.tenant.id,
        u.id,
        JSON.stringify(perms),
        now(),
        now(),
      );
      await audit(req, before ? 'accounts.staff.change' : 'accounts.staff.add', 'user', u.id, { before: permsOf(before), after: perms });
      return { on: true, perms };
    }),
  );
  // the start of this campus's voucher numbers (SMGG, SMWEC …); set once, before the first voucher
  S.put(
    '/accounts/code',
    wrap(async req => {
      const a = await needAdmin(req);
      const code = clean(req.body?.code, 12).toUpperCase();
      if (!/^[A-Z0-9]{2,12}$/.test(code)) throw bad('Use 2 to 12 letters or digits, like SMGG');
      await run('UPDATE tenants SET accounts_code=? WHERE id=?', code, a.tenant.id);
      await audit(req, 'accounts.code', 'tenant', a.tenant.id, { before: a.tenant.accounts_code || '', after: code });
      return { code };
    }),
  );
}
