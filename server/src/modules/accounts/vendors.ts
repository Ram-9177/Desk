import crypto from 'node:crypto';
import express from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { audit } from '../../audit.js';
import { now } from '../../db/knex.js';
import { bad, notFound, parse, wrap } from '../../http.js';
import { need, needAdmin } from './access.js';
import { DEFAULT_PERMS, PKEYS, clean, isDay, json, permsOf, type Perm } from './core.js';
import { pub, type VoucherRow } from './vouchers.js';

// Vendor files (agreement, PAN, bank letter …) ride inside the vendor as data URLs, as in the old app: at most 5, 3 MB each.
const FILE_TYPES = ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/png', 'image/jpeg'];
const MOST_FILES = 5,
  MOST_FILE = 3 * 1024 * 1024;
const FIELDS = ['company_name', 'vendor_name', 'phone', 'pan', 'aadhaar', 'email', 'gst_number', 'bank_account_details', 'work_description', 'amount_in_words', 'period_start', 'period_end', 'auth_by', 'auth_role', 'auth_place', 'remarks'] as const;
const LONG = new Set(['work_description', 'remarks', 'bank_account_details']);
/** The Aadhaar number shows its last four digits only; the full number is for the campus admin. */
export const masked = (s: string | null | undefined) => (s ? s.replace(/\d(?=(?:\D*\d){4})/g, 'X') : '');
type File = { name: string; type: string; data: string };

const Files = z
  .array(z.object({ name: z.string().optional(), data: z.string() }))
  .max(MOST_FILES, `Attach at most ${MOST_FILES} files to a vendor`)
  .transform((list) =>
    list.map((f): File => {
      const name = clean(f.name, 150) || 'file',
        m = /^data:([\w./+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(f.data);
      if (!m || !FILE_TYPES.includes(m[1]!)) throw bad(`${name}: attach a PDF, Word file or a JPEG/PNG picture`);
      if (m[2]!.length * 0.75 > MOST_FILE) throw bad(`${name} is over 3 MB`);
      return { name, type: m[1]!, data: f.data };
    }),
  );
const Vendor = z
  .record(z.unknown())
  .transform((b) => {
    const row: Record<string, string | number> = Object.fromEntries(FIELDS.map((k) => [k, clean(b[k], LONG.has(k) ? 1000 : 250)]));
    row.vendor_id = clean(b.vendor_id, 50);
    if (!row.vendor_id) throw bad('Give the vendor ID');
    if (!row.company_name && !row.vendor_name) throw bad("Give the company's or the vendor's name");
    const amt = Number(b.agreed_amount ?? 0);
    if (!Number.isFinite(amt) || amt < 0 || amt > 1e11) throw bad('The agreed amount must be a number');
    row.agreed_amount = Math.round(amt * 100) / 100;
    for (const k of ['period_start', 'period_end']) if (row[k] && !isDay(row[k])) throw bad('Pick the period dates');
    if (row.period_start && row.period_end && row.period_end < row.period_start) throw bad('The period ends before it starts');
    if (row.email && !/^[^@\s]+@[^@\s]+$/.test(String(row.email))) throw bad("Check the vendor's email");
    return row;
  });
type VendorRow = Record<(typeof FIELDS)[number] | 'id' | 'vendor_id' | 'data' | 'created_at' | 'updated_at', string | null> & { agreed_amount: string | number; paid?: string | number };
const show = (v: VendorRow, admin: boolean, withFiles = false) => {
  const files = (json(v.data).files as File[] | undefined) ?? [];
  return {
    id: v.id,
    vendor_id: v.vendor_id,
    ...Object.fromEntries(FIELDS.map((k) => [k, v[k] ?? ''])),
    aadhaar: admin ? (v.aadhaar ?? '') : masked(v.aadhaar),
    agreed_amount: Number(v.agreed_amount ?? 0),
    files: files.map((f) => (withFiles ? f : { name: f.name, type: f.type })),
    created_at: v.created_at,
    updated_at: v.updated_at,
  };
};
const sameGroup = (db: Knex, tenantId: string) => db('tenants').select('id').where('org_id', db('tenants').select('org_id').where({ id: tenantId }));

export function vendorRoutes(db: Knex) {
  const r = express.Router();
  r.get(
    '/accounts/vendors',
    wrap(async (req) => {
      const a = await need(db, req, 'view_vendor_ledger', 'manage_vendors');
      const q = clean(req.query.q, 80),
        like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
      const rows = (await db('acc_vendors as v')
        .where('v.tenant_id', a.tenant.id)
        .whereNull('v.deleted_at')
        .modify((x) => {
          if (q) void x.andWhere((w) => void w.whereILike('v.vendor_id', like).orWhereILike('v.company_name', like).orWhereILike('v.vendor_name', like).orWhereILike('v.phone', like));
        })
        .orderByRaw('lower(v.vendor_id)')
        .limit(500)
        .select(
          'v.*',
          db.raw("(SELECT COALESCE(sum(amount),0) FROM acc_vouchers x WHERE x.tenant_id=v.tenant_id AND x.deleted_at IS NULL AND lower(x.vendor_id)=lower(v.vendor_id) AND x.type<>'credit')::bigint AS paid"),
        )) as VendorRow[];
      return rows.map((v) => ({ ...show(v, a.admin), paid: Number(v.paid) }));
    }),
  );
  r.get(
    '/accounts/vendors/:id',
    wrap(async (req) => {
      const a = await need(db, req, 'view_vendor_ledger', 'manage_vendors');
      const v = (await db('acc_vendors').where({ id: req.params.id, tenant_id: a.tenant.id }).whereNull('deleted_at').first()) as VendorRow | undefined;
      if (!v) throw notFound();
      const vouchers = (await db('acc_vouchers')
        .where({ tenant_id: a.tenant.id })
        .whereNull('deleted_at')
        .whereRaw('lower(vendor_id)=lower(?)', [v.vendor_id])
        .orderBy([{ column: 'date', order: 'desc' }, { column: 'created_at', order: 'desc' }])
        .limit(1000)) as VoucherRow[];
      return { ...show(v, a.admin, true), vouchers: vouchers.map(pub) };
    }),
  );
  const taken = (tenantId: string, vendorId: string, not?: string) =>
    db('acc_vendors')
      .where({ tenant_id: tenantId })
      .whereNull('deleted_at')
      .whereRaw('lower(vendor_id)=lower(?)', [vendorId])
      .modify((x) => {
        if (not) void x.whereNot('id', not);
      })
      .first('id');
  r.post(
    '/accounts/vendors',
    wrap(async (req) => {
      const a = await need(db, req, 'manage_vendors');
      const row = parse(Vendor, req.body ?? {}),
        files = req.body?.files === undefined ? [] : parse(Files, req.body.files);
      if (await taken(a.tenant.id, String(row.vendor_id))) throw bad('A vendor with this ID is already in the list');
      const id = crypto.randomUUID(),
        t = now();
      await db('acc_vendors').insert({ id, tenant_id: a.tenant.id, ...row, data: JSON.stringify({ files }), created_by: req.user.id, created_at: t, updated_by: req.user.id, updated_at: t });
      await audit(db, req, 'accounts.vendor.add', 'acc_vendor', id, { vendor_id: row.vendor_id, name: row.company_name || row.vendor_name });
      return { id };
    }),
  );
  r.put(
    '/accounts/vendors/:id',
    wrap(async (req) => {
      const a = await need(db, req, 'manage_vendors');
      const row = parse(Vendor, req.body ?? {}),
        files = req.body?.files === undefined ? undefined : parse(Files, req.body.files);
      await db.transaction(async (trx) => {
        const v = (await trx('acc_vendors').where({ id: req.params.id, tenant_id: a.tenant.id }).whereNull('deleted_at').forUpdate().first()) as VendorRow | undefined;
        if (!v) throw notFound();
        if (await taken(a.tenant.id, String(row.vendor_id), v.id!)) throw bad('A vendor with this ID is already in the list');
        // someone who sees only the masked Aadhaar sends it back masked: the full number stays
        if (!a.admin && row.aadhaar === masked(v.aadhaar)) row.aadhaar = v.aadhaar ?? '';
        const data = json(v.data);
        if (files !== undefined) data.files = files;
        await trx('acc_vendors').where({ id: v.id }).update({ ...row, data: JSON.stringify(data), updated_by: req.user.id, updated_at: now() });
        await audit(trx, req, 'accounts.vendor.update', 'acc_vendor', v.id, { vendor_id: row.vendor_id });
      });
      return { ok: true };
    }),
  );
  r.delete(
    '/accounts/vendors/:id',
    wrap(async (req) => {
      const a = await need(db, req, 'manage_vendors');
      const n = await db('acc_vendors').where({ id: req.params.id, tenant_id: a.tenant.id }).whereNull('deleted_at').update({ deleted_at: now(), deleted_by: req.user.id });
      if (!n) throw notFound();
      await audit(db, req, 'accounts.vendor.remove', 'acc_vendor', req.params.id ?? null);
      return { ok: true };
    }),
  );

  // ---------- the Accounts staff, and the voucher number start (campus admins) ----------
  r.get(
    '/accounts/staff',
    wrap(async (req) => {
      const a = await needAdmin(db, req);
      const staff = new Map<string, Perm[]>((await db('acc_staff').where({ tenant_id: a.tenant.id })).map((x: { user_id: string; perms: string }) => [x.user_id, permsOf(x)]));
      const people = await db('users').where({ role: 'provider', is_active: 1 }).whereIn('tenant_id', sameGroup(db, a.tenant.id)).orderByRaw('lower(name)').limit(2000).select('id', 'name', 'email');
      return {
        code: a.tenant.accounts_code ?? '',
        campus_code: a.tenant.code ?? '',
        defaults: DEFAULT_PERMS,
        people: people.map((p: { id: string }) => ({ ...p, on: staff.has(p.id), perms: staff.get(p.id) ?? [] })),
      };
    }),
  );
  r.put(
    '/accounts/staff/:userId',
    wrap(async (req) => {
      const a = await needAdmin(db, req);
      const u = await db('users').where({ id: req.params.userId, role: 'provider', is_active: 1 }).whereIn('tenant_id', sameGroup(db, a.tenant.id)).first('id');
      if (!u) throw bad('Pick an active service provider of this campus’s group. Add people in People first.');
      const before = await db('acc_staff').where({ tenant_id: a.tenant.id, user_id: u.id }).first('perms');
      if (req.body?.perms === null) {
        await db('acc_staff').where({ tenant_id: a.tenant.id, user_id: u.id }).delete();
        await audit(db, req, 'accounts.staff.remove', 'user', u.id, { before: permsOf(before) });
        return { on: false, perms: [] };
      }
      const asked = parse(z.array(z.string()).max(50).optional(), req.body?.perms) ?? DEFAULT_PERMS;
      const perms = [...new Set(asked)].filter((k): k is Perm => PKEYS.includes(k as Perm));
      if (!perms.length) throw bad('Tick at least one thing they may do, or take them off the staff');
      await db('acc_staff')
        .insert({ tenant_id: a.tenant.id, user_id: u.id, perms: JSON.stringify(perms), created_at: now(), updated_at: now() })
        .onConflict(['tenant_id', 'user_id'])
        .merge(['perms', 'updated_at']);
      await audit(db, req, before ? 'accounts.staff.change' : 'accounts.staff.add', 'user', u.id, { before: permsOf(before), after: perms });
      return { on: true, perms };
    }),
  );
  r.put(
    '/accounts/code',
    wrap(async (req) => {
      const a = await needAdmin(db, req);
      const code = clean(req.body?.code, 12).toUpperCase();
      if (!/^[A-Z0-9]{2,12}$/.test(code)) throw bad('Use 2 to 12 letters or digits, like SMGG');
      await db('tenants').where({ id: a.tenant.id }).update({ accounts_code: code });
      await audit(db, req, 'accounts.code', 'tenant', a.tenant.id, { before: a.tenant.accounts_code ?? '', after: code });
      return { code };
    }),
  );
  return r;
}
