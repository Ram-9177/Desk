import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DOC_MIME, MIME, SHOWN, docKindOf, safeName } from '../../lib/file-kinds.ts';
import { AGREEMENT, financials, inWords, nextVendorCode, today, vendorOut, vendorPayments, vendorsOf } from './core.ts';
import { knex, now, uid } from './db.ts';
import { ctx } from './ctx.ts';
import { cached, touch } from './cache.ts';
import { audit, need, type Ready } from './access.ts';
import { fileIn, read, vendorIn } from './schemas.ts';
import type { Vendor } from './types.ts';

const FILE_KEY = /^[a-f0-9]{36}\.[a-z0-9]{1,12}$/;
const MAX_FILES = 3,
  MAX_FILE = 10 * 1024 * 1024;
export const dropFile = (key: string) => fs.rmSync(path.join(ctx.UPLOAD_DIR, key), { force: true });
interface Doc {
  buf: Buffer;
  kind: string;
  name: string;
}
// read one agreement file (PDF, Word or a photo): what it is comes from what is inside it, never from its name
export const readFile = (name: unknown, data: unknown): Doc => {
  const buf = Buffer.from(
      String(data || '')
        .split(',')
        .pop() || '',
      'base64',
    ),
    kind = docKindOf(buf) as string | null;
  if (!buf.length) throw ctx.bad('That file is empty. Pick it again.');
  if (!kind || !['pdf', 'doc', 'docx', 'jpeg', 'png'].includes(kind))
    throw ctx.bad('Only PDF, Word (.doc, .docx), JPEG or PNG files can be attached. Save the file as PDF and add that.');
  if (buf.length > MAX_FILE) throw new ctx.HttpErr(413, 'TOO_LARGE', 'Each file must be under 10 MB');
  return { buf, kind, name: safeName(name, kind) };
};
// store a file read above, at most MAX_FILES per vendor (one upload at a time per vendor, so the limit holds)
export const storeFile = async (tenantId: string, vendorId: string, f: Doc) => {
  const key = crypto.randomBytes(18).toString('hex') + '.' + (f.kind === 'jpeg' ? 'jpg' : f.kind);
  fs.mkdirSync(ctx.UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(ctx.UPLOAD_DIR, key), f.buf);
  try {
    return await knex.transaction(async trx => {
      await trx('accounts_vendors').where('id', vendorId).forUpdate().first();
      const { n } = (await trx('accounts_vendor_files').where('vendor_id', vendorId).count({ n: '*' }).first()) as { n: string };
      if (Number(n) >= MAX_FILES) throw ctx.bad(`A vendor can have at most ${MAX_FILES} agreement files. Remove one first.`);
      const row = {
        id: uid(),
        tenant_id: tenantId,
        vendor_id: vendorId,
        file_name: f.name,
        mime_type: (MIME as Record<string, string>)[f.kind] || (DOC_MIME as Record<string, string>)[f.kind],
        size_bytes: f.buf.length,
        storage_key: key,
        created_at: now(),
      };
      await trx('accounts_vendor_files').insert(row);
      return row;
    });
  } catch (e) {
    dropFile(key);
    throw e;
  }
};

const readVendor = (body: unknown, old?: Vendor) => {
  const v = read(vendorIn, body, ctx.bad);
  if (!v.company_name && !v.contact_name) throw ctx.bad('Type the vendor’s company name or the vendor’s name');
  if (!v.phone) throw ctx.bad('Type the vendor’s phone number');
  if (v.period_start && v.period_end && v.period_end < v.period_start) throw ctx.bad('The agreement ends before it starts');
  return {
    ...v,
    period_start: v.period_start || null,
    period_end: v.period_end || null,
    closed: v.closed === undefined ? (old?.closed ?? null) : v.closed,
    amt_words: inWords(v.agreed),
  };
};

export function register() {
  const { S, wrap, mw, bad, notFound } = ctx;
  const loadVendor = async (a: Ready, id: string): Promise<Vendor> => {
    const v = await knex('accounts_vendors').where({ id, tenant_id: a.tenant.id }).whereNull('deleted_at').first();
    if (!v) throw notFound();
    return v;
  };
  // the vendor list with each vendor's ledger figures (agreed, paid, balance, agreement status)
  S.get(
    '/accounts/vendors',
    wrap(async req => {
      const a = await need(req, 'vendors_view'),
        t = today(a.tenant.timezone || undefined);
      const list = await cached(a.tenant.id, `vendors:${t}`, async () => {
        const pays = await vendorPayments(a.tenant.id);
        return (await vendorsOf(a.tenant.id)).map(v => vendorOut(v, financials(v, pays, t)));
      });
      return { vendors: list, agreement: AGREEMENT, can_manage: a.can.vendors_manage };
    }),
  );
  // one vendor: details, the agreement files and the ledger (every payment, oldest first, with the balance after each)
  S.get(
    '/accounts/vendors/:id',
    wrap(async req => {
      const a = await need(req, 'vendors_view'),
        v = await loadVendor(a, String(req.params.id));
      const pays = await vendorPayments(a.tenant.id),
        fin = financials(v, pays, today(a.tenant.timezone || undefined));
      const start = v.period_start || String(v.created_at).slice(0, 10);
      let bal = Number(v.agreed || 0);
      const ledger = pays
        .filter(p => p.vendor_code.toLowerCase() === v.vendor_code.toLowerCase())
        .map(p => {
          const counted = !start || p.date >= start;
          if (counted) bal = Math.round((bal - Number(p.amount)) * 100) / 100;
          return {
            id: p.id,
            voucher_no: p.voucher_no,
            date: p.date,
            amount: Number(p.amount),
            towards: p.towards,
            mode: p.mode,
            cheque: p.cheque,
            counted,
            balance: counted ? bal : null,
          };
        });
      const files = await knex('accounts_vendor_files')
        .select('file_name', 'mime_type', 'size_bytes', 'storage_key', 'created_at')
        .where('vendor_id', v.id)
        .orderBy('created_at');
      return { ...vendorOut(v, fin), ledger, files, can_manage: a.can.vendors_manage };
    }),
  );
  S.post(
    '/accounts/vendors',
    wrap(async req => {
      const a = await need(req, 'vendors_manage'),
        v = readVendor(req.body);
      const raw: unknown[] = Array.isArray(req.body?.files) ? req.body.files.slice(0, MAX_FILES + 1) : [];
      if (raw.length > MAX_FILES) throw bad(`At most ${MAX_FILES} agreement files`);
      const files = raw.map(f => {
        const x = read(fileIn, f, bad);
        return readFile(x.name, x.data);
      }); // every file checked before anything is saved
      const id = uid();
      const code = await knex.transaction(async trx => {
        const c = await nextVendorCode(a.tenant, trx);
        await trx('accounts_vendors').insert({
          id,
          tenant_id: a.tenant.id,
          vendor_code: c,
          ...v,
          created_by_name: req.user.name,
          created_at: now(),
          updated_at: now(),
        });
        return c;
      });
      for (const f of files) await storeFile(a.tenant.id, id, f);
      await touch(a.tenant.id);
      await audit(req, 'vendor.create', 'vendor', id, { vendor_code: code, name: v.company_name || v.contact_name, agreed: v.agreed });
      return vendorOut(await loadVendor(a, id));
    }),
  );
  S.put(
    '/accounts/vendors/:id',
    wrap(async req => {
      const a = await need(req, 'vendors_manage'),
        old = await loadVendor(a, String(req.params.id)),
        v = readVendor(req.body, old);
      await knex('accounts_vendors')
        .where('id', old.id)
        .update({ ...v, updated_by_name: req.user.name, updated_at: now() });
      const changed = (Object.keys(v) as (keyof typeof v)[]).filter(
        k => String(v[k] ?? '') !== String(k === 'agreed' ? Number(old[k]) : ((old as any)[k] ?? '')),
      );
      await touch(a.tenant.id);
      await audit(req, 'vendor.edit', 'vendor', old.id, { vendor_code: old.vendor_code, changed });
      return vendorOut(await loadVendor(a, old.id));
    }),
  );
  // a vendor taken off the list: its vouchers keep the vendor code, and its files are kept
  S.delete(
    '/accounts/vendors/:id',
    wrap(async req => {
      const a = await need(req, 'vendors_manage'),
        v = await loadVendor(a, String(req.params.id));
      await knex('accounts_vendors').where('id', v.id).update({ deleted_at: now(), deleted_by_name: req.user.name });
      await touch(a.tenant.id);
      await audit(req, 'vendor.delete', 'vendor', v.id, { vendor_code: v.vendor_code, name: v.company_name || v.contact_name });
      return { ok: true };
    }),
  );
  S.post(
    '/accounts/vendors/:id/files',
    wrap(async req => {
      const a = await need(req, 'vendors_manage'),
        v = await loadVendor(a, String(req.params.id));
      const x = read(fileIn, req.body, bad);
      const f = await storeFile(a.tenant.id, v.id, readFile(x.name, x.data));
      await audit(req, 'vendor.file_add', 'vendor', v.id, { vendor_code: v.vendor_code, file: f.file_name });
      return { name: f.file_name, key: f.storage_key };
    }),
  );
  S.get(
    '/accounts/vendors/:id/files/:key',
    mw(async (req, res) => {
      const a = await need(req, 'vendors_view'),
        v = await loadVendor(a, String(req.params.id));
      const f = FILE_KEY.test(String(req.params.key))
        ? await knex('accounts_vendor_files').where({ vendor_id: v.id, storage_key: req.params.key }).first()
        : null;
      if (!f) throw notFound();
      res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
      if (!Object.values(SHOWN as Record<string, string>).includes(f.mime_type) && f.mime_type !== 'application/pdf') res.attachment(f.file_name);
      res.type(f.mime_type).sendFile(path.resolve(ctx.UPLOAD_DIR, f.storage_key), err => {
        if (err && !res.headersSent) res.status(404).end();
      });
    }),
  );
  S.delete(
    '/accounts/vendors/:id/files/:key',
    wrap(async req => {
      const a = await need(req, 'vendors_manage'),
        v = await loadVendor(a, String(req.params.id));
      const [f] = FILE_KEY.test(String(req.params.key))
        ? await knex('accounts_vendor_files').where({ vendor_id: v.id, storage_key: req.params.key }).del().returning(['file_name', 'storage_key'])
        : [];
      if (!f) throw notFound();
      dropFile(f.storage_key);
      await audit(req, 'vendor.file_remove', 'vendor', v.id, { vendor_code: v.vendor_code, file: f.file_name });
      return { ok: true };
    }),
  );
}
