import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { all, insert, now, one, run, tx, uid } from '../../db.js';
import { DOC_MIME, MIME, SHOWN, docKindOf, safeName } from '../../lib/images.js';
import { AGREEMENT, MAX_AMOUNT, financials, inWords, isDay, money, nextVendorCode, str, today, vendorOut, vendorPayments, vendorsOf } from './core.js';
import { HttpErr, S, UPLOAD_DIR, bad, mw, notFound, wrap } from './ctx.js';
import { audit, need } from './access.js';

const FILE_KEY = /^[a-f0-9]{36}\.[a-z0-9]{1,12}$/;
const MAX_FILES = 3,
  MAX_FILE = 10 * 1024 * 1024;
export const dropFile = key => {
  try {
    fs.rmSync(path.join(UPLOAD_DIR, key), { force: true });
  } catch {
    /* already gone */
  }
};
// read one agreement file (PDF, Word or a photo): what it is comes from what is inside it, never from its name
export const readFile = (name, data) => {
  const buf = Buffer.from(
      String(data || '')
        .split(',')
        .pop(),
      'base64',
    ),
    kind = docKindOf(buf);
  if (!buf.length) throw bad('That file is empty. Pick it again.');
  if (!kind || !['pdf', 'doc', 'docx', 'jpeg', 'png'].includes(kind))
    throw bad('Only PDF, Word (.doc, .docx), JPEG or PNG files can be attached. Save the file as PDF and add that.');
  if (buf.length > MAX_FILE) throw new HttpErr(413, 'TOO_LARGE', 'Each file must be under 10 MB');
  return { buf, kind, name: safeName(name, kind) };
};
// store a file read above, at most MAX_FILES per vendor (one upload at a time per vendor, so the limit holds)
export const storeFile = async (tenantId, vendorId, f) => {
  const key = crypto.randomBytes(18).toString('hex') + '.' + (f.kind === 'jpeg' ? 'jpg' : f.kind);
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_DIR, key), f.buf);
  try {
    return await tx(async () => {
      await one('SELECT id FROM accounts_vendors WHERE id=? FOR UPDATE', vendorId);
      if ((await one('SELECT count(*)::int n FROM accounts_vendor_files WHERE vendor_id=?', vendorId)).n >= MAX_FILES)
        throw bad(`A vendor can have at most ${MAX_FILES} agreement files. Remove one first.`);
      return insert('accounts_vendor_files', {
        id: uid(),
        tenant_id: tenantId,
        vendor_id: vendorId,
        file_name: f.name,
        mime_type: MIME[f.kind] || DOC_MIME[f.kind],
        size_bytes: f.buf.length,
        storage_key: key,
        created_at: now(),
      });
    });
  } catch (e) {
    dropFile(key);
    throw e;
  }
};

async function readVendor(b, old) {
  const v = {
    company_name: str(b.company_name, 250),
    contact_name: str(b.contact_name, 250),
    phone: str(b.phone, 40),
    pan: str(b.pan, 20).toUpperCase(),
    aadhaar: str(b.aadhaar, 20).replace(/\s/g, ''),
    email: str(b.email, 120),
    address: str(b.address, 500),
    gst_number: str(b.gst_number, 20).toUpperCase(),
    bank_details: str(b.bank_details, 500),
    work: str(b.work, 1000),
    agreed: money(b.agreed),
    period_start: String(b.period_start || ''),
    period_end: String(b.period_end || ''),
    auth_by: str(b.auth_by, 120),
    auth_role: str(b.auth_role, 120),
    auth_place: str(b.auth_place, 120),
    remarks: str(b.remarks, 1000),
    closed: ['completed', 'terminated'].includes(b.closed) ? b.closed : null,
  };
  if (!v.company_name && !v.contact_name) throw bad('Type the vendor’s company name or the vendor’s name');
  if (!v.phone) throw bad('Type the vendor’s phone number');
  if (v.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(v.pan)) throw bad('The PAN looks wrong: 5 letters, 4 numbers, 1 letter (e.g. ABCDE1234F)');
  if (v.aadhaar && !/^\d{12}$/.test(v.aadhaar)) throw bad('Aadhaar is 12 numbers');
  if (v.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) throw bad('The email address looks wrong');
  if (!(v.agreed >= 0) || v.agreed > MAX_AMOUNT) throw bad('Type the agreed amount');
  for (const k of ['period_start', 'period_end']) if (v[k] && !isDay(v[k])) throw bad('Pick the agreement dates again');
  if (v.period_start && v.period_end && v.period_end < v.period_start) throw bad('The agreement ends before it starts');
  v.amt_words = inWords(v.agreed);
  if (old && b.closed === undefined) v.closed = old.closed;
  return v;
}

export function register() {
  // the vendor list with each vendor's ledger figures (agreed, paid, balance, agreement status)
  S.get(
    '/accounts/vendors',
    wrap(async req => {
      const a = await need(req, 'vendors_view'),
        t = today(a.tenant.timezone);
      const pays = await vendorPayments(a.tenant.id);
      return {
        vendors: (await vendorsOf(a.tenant.id)).map(v => vendorOut(v, financials(v, pays, t))),
        agreement: AGREEMENT,
        can_manage: a.can.vendors_manage,
      };
    }),
  );
  const loadVendor = async (a, id) => {
    const v = await one('SELECT * FROM accounts_vendors WHERE id=? AND tenant_id=? AND deleted_at IS NULL', id, a.tenant.id);
    if (!v) throw notFound();
    return v;
  };
  // one vendor: details, the agreement files and the ledger (every payment, oldest first, with the balance after each)
  S.get(
    '/accounts/vendors/:id',
    wrap(async req => {
      const a = await need(req, 'vendors_view'),
        v = await loadVendor(a, req.params.id);
      const pays = await vendorPayments(a.tenant.id),
        fin = financials(v, pays, today(a.tenant.timezone));
      const start = v.period_start || String(v.created_at).slice(0, 10);
      let bal = Number(v.agreed || 0);
      const ledger = pays
        .filter(p => p.vendor_code.toLowerCase() === v.vendor_code.toLowerCase())
        .map(p => {
          const counted = !start || p.date >= start;
          if (counted) bal = money(bal - Number(p.amount));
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
      const files = await all(
        'SELECT file_name, mime_type, size_bytes, storage_key, created_at FROM accounts_vendor_files WHERE vendor_id=? ORDER BY created_at',
        v.id,
      );
      return { ...vendorOut(v, fin), ledger, files, can_manage: a.can.vendors_manage };
    }),
  );
  S.post(
    '/accounts/vendors',
    wrap(async req => {
      const a = await need(req, 'vendors_manage'),
        b = req.body || {},
        v = await readVendor(b);
      const raw = Array.isArray(b.files) ? b.files.slice(0, MAX_FILES + 1) : [];
      if (raw.length > MAX_FILES) throw bad(`At most ${MAX_FILES} agreement files`);
      const files = raw.map(f => readFile(f?.name, f?.data)); // every file checked before anything is saved
      const id = uid();
      const code = await tx(async () => {
        const c = await nextVendorCode(a.tenant);
        await insert('accounts_vendors', {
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
      await audit(req, 'vendor.create', 'vendor', id, { vendor_code: code, name: v.company_name || v.contact_name, agreed: v.agreed });
      return vendorOut(await loadVendor(a, id));
    }),
  );
  S.put(
    '/accounts/vendors/:id',
    wrap(async req => {
      const a = await need(req, 'vendors_manage'),
        old = await loadVendor(a, req.params.id),
        v = await readVendor(req.body || {}, old);
      const sets = Object.keys(v);
      await run(
        `UPDATE accounts_vendors SET ${sets.map(k => `${k}=?`).join(', ')}, updated_by_name=?, updated_at=? WHERE id=?`,
        ...sets.map(k => v[k]),
        req.user.name,
        now(),
        old.id,
      );
      const changed = sets.filter(k => String(v[k] ?? '') !== String(k === 'agreed' ? Number(old[k]) : (old[k] ?? '')));
      await audit(req, 'vendor.edit', 'vendor', old.id, { vendor_code: old.vendor_code, changed });
      return vendorOut(await loadVendor(a, old.id));
    }),
  );
  // a vendor taken off the list: its vouchers keep the vendor code, and its files are kept until it is gone for good
  S.delete(
    '/accounts/vendors/:id',
    wrap(async req => {
      const a = await need(req, 'vendors_manage'),
        v = await loadVendor(a, req.params.id);
      await run('UPDATE accounts_vendors SET deleted_at=?, deleted_by_name=? WHERE id=?', now(), req.user.name, v.id);
      await audit(req, 'vendor.delete', 'vendor', v.id, { vendor_code: v.vendor_code, name: v.company_name || v.contact_name });
      return { ok: true };
    }),
  );
  S.post(
    '/accounts/vendors/:id/files',
    wrap(async req => {
      const a = await need(req, 'vendors_manage'),
        v = await loadVendor(a, req.params.id);
      const f = await storeFile(a.tenant.id, v.id, readFile(req.body?.name, req.body?.data));
      await audit(req, 'vendor.file_add', 'vendor', v.id, { vendor_code: v.vendor_code, file: f.file_name });
      return { name: f.file_name, key: f.storage_key };
    }),
  );
  S.get(
    '/accounts/vendors/:id/files/:key',
    mw(async (req, res) => {
      const a = await need(req, 'vendors_view'),
        v = await loadVendor(a, req.params.id);
      const f = FILE_KEY.test(req.params.key)
        ? await one('SELECT * FROM accounts_vendor_files WHERE vendor_id=? AND storage_key=?', v.id, req.params.key)
        : null;
      if (!f) throw notFound();
      res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
      if (!Object.values(SHOWN).includes(f.mime_type) && f.mime_type !== 'application/pdf') res.attachment(f.file_name);
      res.type(f.mime_type).sendFile(path.resolve(UPLOAD_DIR, f.storage_key), err => {
        if (err && !res.headersSent) res.status(404).end();
      });
    }),
  );
  S.delete(
    '/accounts/vendors/:id/files/:key',
    wrap(async req => {
      const a = await need(req, 'vendors_manage'),
        v = await loadVendor(a, req.params.id);
      const f = FILE_KEY.test(req.params.key)
        ? await one('DELETE FROM accounts_vendor_files WHERE vendor_id=? AND storage_key=? RETURNING file_name, storage_key', v.id, req.params.key)
        : null;
      if (!f) throw notFound();
      dropFile(f.storage_key);
      await audit(req, 'vendor.file_remove', 'vendor', v.id, { vendor_code: v.vendor_code, file: f.file_name });
      return { ok: true };
    }),
  );
}
