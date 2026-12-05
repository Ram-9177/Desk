// Bring the old St. Mary's Voucher System (Cloudflare D1 database "st-marys-vouchers") into ONE Desk's Accounts.
// Reads the D1 export (the .sql file from the Cloudflare backup: d1/st-marys-vouchers.sql), checks everything, and
// writes nothing unless told to:
//   node --env-file=.env tools/import-accounts.ts <dump.sql> [map.json]            a dry run: what would come in, and what is missing
//   node --env-file=.env tools/import-accounts.ts <dump.sql> [map.json] --apply    bring it in (one transaction: all or nothing)
// Running it again brings in only what is new (vouchers by their old id, vendors by their number, heads and blocks by name),
// so it can be run once now and once more on the day the old system is switched off.
// map.json (optional) says which ONE Desk campus each old college is, and which ONE Desk person each old username is:
//   { "colleges": { "smgg": "CHEBROLU", "smwec": "BUDAMPADU", "smhyd": "HYDERABAD" },
//     "users": { "admin": "accounts@smru.edu.in", "user2": "clerk@smru.edu.in" } }
// An old user given a ONE Desk person gets the nearest Accounts role (with their old permissions added or taken away) on
// each campus they had; their vouchers show them as the one who entered them. Vouchers of an unmapped user keep the old name.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2),
  apply = args.includes('--apply'),
  files = args.filter(a => !a.startsWith('--'));
const [dumpPath, mapPath] = files;
if (!dumpPath || !fs.existsSync(dumpPath)) {
  console.log('Usage: node --env-file=.env tools/import-accounts.ts <st-marys-vouchers.sql> [map.json] [--apply]');
  process.exit(1);
}
type Row = Record<string, any>;
const map: Row = mapPath ? JSON.parse(fs.readFileSync(mapPath, 'utf8')) : {};
const COLLEGES: Record<string, string> = { smgg: 'CHEBROLU', smwec: 'BUDAMPADU', smhyd: 'HYDERABAD', ...(map.colleges || {}) };
const USERS: Record<string, string> = Object.fromEntries(Object.entries(map.users || {}).map(([k, v]) => [String(k).toLowerCase(), String(v).toLowerCase()]));
// the print header each college had in the old system (used where the campus has not set its own yet)
const HEADER: Record<string, { code: string; name: string; lines: string; logo: string }> = {
  smgg: {
    code: 'SMGG',
    name: "St. Mary's Group of Institutions Guntur",
    lines:
      "( Formerly St. Mary Engineering College, St. Mary's PG Centre, St. Mary's College of Pharmacy)\n(Joseph Sriharsha & Mary Indraja Educational Society)\nCHEBROLU (Vill & Mdl), Guntur Dist – 522 212",
    logo: 'smgg',
  },
  smwec: {
    code: 'SMWEC',
    name: "St. Mary's Women's Engineering College",
    lines:
      '(Approved by AICTE, Permitted by Govt. of A.P. & Affiliated to JNTU KAKINADA)\n(Joseph Sriharsha & Mary Indraja Educational Society)\nBUDAMPADU VILLAGE, Guntur Rural, Guntur (Dt) - 522 017, A.P., INDIA',
    logo: 'smwec',
  },
  smhyd: {
    code: 'SMHYD',
    name: "St. Mary's Engineering College",
    lines:
      "(Approved by AICTE, Affiliated to JNTU HYDERABAD & Accredited by NAAC with 'A' Grade)\n(Joseph Sriharsha & Mary Indraja Educational Society)\nDeshmukhi (V), Near Ramoji Film City, Greater HYDERABAD – 508 284",
    logo: 'smgg',
  },
};
const MAIN_ADMINS = ['admin', 'admin_stmw', 'admin_smhyd', 'baji']; // the old system's main administrators (every permission, every college)
const OLD_DEFAULT: Record<string, string> = {
  admin:
    'view_dashboard,view_analytics,create_voucher,view_own_vouchers,view_all_vouchers,edit_voucher,print_voucher,export_excel,cash_book,link_excel,printer_setup,account_heads,view_vendor_ledger,manage_vendors,create_users,reset_passwords,block_users',
  user: 'create_voucher,view_own_vouchers,print_voucher,view_vendor_ledger',
};

// ---------- 1. read the old database ----------
const old = new DatabaseSync(':memory:');
// a D1 export also carries SQLite's and Cloudflare's own tables (sqlite_sequence, _cf_KV): those lines are left out
const sql = fs
  .readFileSync(dumpPath, 'utf8')
  .split('\n')
  .filter(l => !/^\s*(INSERT INTO|DELETE FROM|CREATE TABLE)\s+"?(sqlite_sequence|_cf_)/i.test(l))
  .join('\n');
try {
  old.exec(sql);
} catch (e: any) {
  console.log(`The file could not be read as a D1 export: ${e.message}`);
  process.exit(1);
}
const has = (t: string) => !!old.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
const rows = (t: string, where = ''): Row[] => (has(t) ? old.prepare(`SELECT * FROM ${t} ${where}`).all() : []);
const col = (x: unknown): string => {
  const c = String(x || 'smgg').toLowerCase();
  return c === 'smg' ? 'smgg' : c === 'smh' ? 'smhyd' : c;
};
const vouchers = rows('vouchers'),
  heads = rows('account_heads', 'WHERE active=1'),
  blocks = rows('blocks', 'WHERE active=1'),
  vendors = rows('vendors'),
  users = rows('users'),
  logs = rows('audit_logs');
console.log(
  `Old database: ${vouchers.length} vouchers, ${heads.length} heads, ${blocks.length} blocks, ${vendors.length} vendors, ${users.length} users, ${logs.length} history lines`,
);

// ---------- 2. match it to ONE Desk ----------
const { knex, uid, now } = await import('../src/modules/accounts/db.ts');
const { pool } = await import('../src/db.js');
const { PERM_KEYS, ROLES, inWords } = await import('../src/modules/accounts/core.ts');
// every query goes through Knex; inside the import, through its one transaction
let db: any = knex;
const one = async (sql: string, ...a: unknown[]): Promise<any> => (await db.raw(sql, a)).rows[0];
const all = async (sql: string, ...a: unknown[]): Promise<any[]> => (await db.raw(sql, a)).rows;
const run = async (sql: string, ...a: unknown[]) => ({ changes: (await db.raw(sql, a)).rowCount as number });
const insert = (t: string, row: Record<string, unknown>) => db(t).insert(row);
const tx = (fn: () => Promise<void>) =>
  knex.transaction(async (trx: any) => {
    db = trx;
    try {
      await fn();
    } finally {
      db = knex;
    }
  });
const end = async () => {
  await knex.destroy();
  await pool.end();
};
const tenants: Record<string, Row> = {},
  problems: string[] = [];
for (const c of new Set([...vouchers, ...heads, ...blocks, ...vendors].map(r => col(r.college)))) {
  const code = COLLEGES[c];
  const tn = code ? await one('SELECT * FROM tenants WHERE upper(code)=upper(?) OR lower(slug)=lower(?)', code, code) : null;
  if (!tn) problems.push(`Old college "${c}" has no ONE Desk campus${code ? ` (looked for ${code})` : ''}: add it to map.json "colleges"`);
  else tenants[c] = tn;
}
const people: Record<string, Row> = {};
for (const [u, email] of Object.entries(USERS)) {
  const p = await one('SELECT id, name, email, role, tenant_id, is_active FROM users WHERE lower(email)=?', email);
  if (!p) problems.push(`Old user "${u}": no ONE Desk person with the email ${email}`);
  else if (!p.is_active) problems.push(`Old user "${u}": ${email} is switched off in ONE Desk`);
  else if (p.role === 'super_admin') people[u] = { ...p, sa: true };
  else people[u] = p;
}
const oldName = (x: unknown): string => {
  const u = String(x || '').toLowerCase();
  return u === 'admin' || u === 'admin_stmw' || u === 'admin_smhyd' ? 'admin1' : u === 'user2' ? 'admin2' : u === 'user3' ? 'admin3' : u;
};
const personOf = (u: unknown): Row | null => people[String(u || '').toLowerCase()] || people[oldName(u)] || null;
const unmapped = [...new Set(vouchers.map(v => String(v.created_by || '').toLowerCase()).filter(u => u && !personOf(u)))];

// old permissions → Accounts permissions, and the nearest role
const PERM: Record<string, string[]> = {
  view_dashboard: ['dashboard'],
  view_analytics: ['dashboard'],
  create_voucher: ['create'],
  view_all_vouchers: ['view_all'],
  delete_voucher: ['delete'],
  print_voucher: ['print'],
  export_excel: ['export'],
  cash_book: ['cash_book'],
  account_heads: ['masters'],
  view_vendor_ledger: ['vendors_view'],
  manage_vendors: ['vendors_view', 'vendors_manage'],
  view_audit: ['audit'],
  create_users: ['people'],
  manage_permissions: ['people'],
  reset_passwords: ['people'],
  block_users: ['people'],
  create_admin: ['people'],
  manage_colleges: ['setup'],
  change_admin_key: ['setup'],
};
const accessOf = (u: Row): { perms: string[]; colleges: string[] } => {
  if (MAIN_ADMINS.includes(String(u.username).toLowerCase())) return { perms: PERM_KEYS, colleges: Object.keys(tenants) };
  const list = String(u.permissions || OLD_DEFAULT[u.role] || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const admin = u.role === 'admin' || u.custom_role === 'head';
  const p = new Set(list.flatMap(k => PERM[k] || []));
  if (list.includes('edit_voucher')) {
    p.add('edit_own');
    if (admin) p.add('edit_all');
  }
  if (admin) p.add('view_all');
  const colleges = String(u.college_access || u.college || 'smgg')
    .split(',')
    .map(col)
    .filter(c => tenants[c]);
  return { perms: PERM_KEYS.filter(k => p.has(k)), colleges: colleges.includes('*') ? Object.keys(tenants) : colleges };
};
const nearest = (perms: string[]) => {
  let best: { role: keyof typeof ROLES; add: string[]; remove: string[]; cost: number } = { role: 'viewer', add: [], remove: [], cost: Infinity };
  for (const [role, r] of Object.entries(ROLES)) {
    const add = perms.filter(k => !(r.perms as string[]).includes(k)),
      remove = r.perms.filter(k => !perms.includes(k)),
      cost = add.length + remove.length;
    if (cost < best.cost) best = { role: role as keyof typeof ROLES, add, remove, cost };
  }
  return best;
};

// ---------- 3. what would come in ----------
const byCollege: Record<string, Row> = {};
for (const v of vouchers) {
  const c = col(v.college);
  const b = (byCollege[c] ||= { vouchers: 0, deleted: 0, amount: 0, heads: 0, blocks: 0, vendors: 0 });
  if (v.deleted_at) b.deleted++;
  else {
    b.vouchers++;
    b.amount += Number(v.amount || 0);
  }
}
for (const [t, k] of [
  [heads, 'heads'],
  [blocks, 'blocks'],
  [vendors.filter(v => !v.deleted_at), 'vendors'],
] as [Row[], string][])
  for (const r of t) (byCollege[col(r.college)] ||= { vouchers: 0, deleted: 0, amount: 0, heads: 0, blocks: 0, vendors: 0 })[k]++;
console.log('\nBy college (old → ONE Desk campus):');
for (const [c, b] of Object.entries(byCollege))
  console.log(
    `  ${c.padEnd(6)} → ${(tenants[c]?.code || '??? not found').padEnd(12)} ${b.vouchers} vouchers (₹${b.amount.toLocaleString('en-IN')}), ${b.deleted} deleted (kept hidden), ${b.heads} heads, ${b.blocks} blocks, ${b.vendors} vendors`,
  );
console.log('\nPeople (old username → ONE Desk person → Accounts role):');
for (const u of users) {
  const p = personOf(u.username),
    a = accessOf(u),
    r = nearest(a.perms);
  console.log(
    `  ${oldName(u.username).padEnd(14)} ${u.status === 'blocked' ? '(blocked) ' : ''}→ ${p ? p.email : 'not mapped'} → ${p ? (p.sa ? 'super admin (Admin everywhere already)' : `${ROLES[r.role].name}${r.add.length ? ' +' + r.add.join(' +') : ''}${r.remove.length ? ' −' + r.remove.join(' −') : ''} on ${a.colleges.map(c => tenants[c].code).join(', ') || 'no campus'}`) : '—'}`,
  );
}
if (unmapped.length) console.log(`\nVouchers entered by people not mapped (they keep the old name as "entered by"): ${unmapped.map(oldName).join(', ')}`);
if (problems.length) console.log('\nTo fix first:\n  ' + problems.join('\n  '));
if (!apply) {
  console.log(`\nDry run: nothing was written. ${problems.length ? 'Fix the points above, then run' : 'Run'} again with --apply to bring it in.`);
  await end();
  process.exit(problems.length ? 1 : 0);
}
if (problems.length) {
  console.log('\nNot applied: fix the points above first.');
  await end();
  process.exit(1);
}

// ---------- 4. bring it in (all or nothing) ----------
const UPLOAD_DIR = process.env.UPLOAD_DIR || 'data/uploads';
const written: string[] = [];
const stats = { vouchers: 0, skipped: 0, heads: 0, blocks: 0, vendors: 0, files: 0, roles: 0, history: 0 };
const norm = (s: unknown) =>
  String(s || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
const iso = (x: unknown): string => {
  const s = String(x || '')
    .trim()
    .replace(/\//g, '-');
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const p = s.split('-');
  return p.length === 3 && p[2].length === 4 ? `${p[2]}-${p[1].padStart(2, '0')}-${p[0].padStart(2, '0')}` : '';
};
try {
  await tx(async () => {
    const maxOld = Math.max(0, ...vouchers.map(v => Number(v.id) || 0));
    for (const [c, tn] of Object.entries(tenants)) {
      const hd = HEADER[c] || { code: c.toUpperCase(), name: tn.name, lines: '', logo: 'smgg' };
      await run(
        `INSERT INTO accounts_settings (tenant_id, voucher_code, inst_name, inst_lines, logo, last_no, updated_at) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT (tenant_id) DO UPDATE SET last_no=GREATEST(accounts_settings.last_no, excluded.last_no),
          voucher_code=CASE WHEN accounts_settings.inst_lines IS NULL OR accounts_settings.inst_lines='' THEN excluded.voucher_code ELSE accounts_settings.voucher_code END,
          inst_name=CASE WHEN accounts_settings.inst_lines IS NULL OR accounts_settings.inst_lines='' THEN excluded.inst_name ELSE accounts_settings.inst_name END,
          logo=CASE WHEN accounts_settings.inst_lines IS NULL OR accounts_settings.inst_lines='' THEN excluded.logo ELSE accounts_settings.logo END,
          inst_lines=CASE WHEN accounts_settings.inst_lines IS NULL OR accounts_settings.inst_lines='' THEN excluded.inst_lines ELSE accounts_settings.inst_lines END`,
        tn.id,
        hd.code,
        hd.name,
        hd.lines,
        hd.logo,
        maxOld, // numbers were counted across all colleges: new ones go on after the highest old one, so none repeats
        now(),
      );
    }
    for (const [list, table, typed] of [
      [heads, 'accounts_heads', true],
      [blocks, 'accounts_blocks', false],
    ] as [Row[], string, boolean][])
      for (const r of list) {
        const tn = tenants[col(r.college)],
          name = String(r.name || '').trim();
        if (!name) continue;
        const res = await run(
          `INSERT INTO ${table} (id, tenant_id, name, name_norm, ${typed ? 'type,' : ''} active, created_by_name, created_at) VALUES (?,?,?,?,${typed ? '?,' : ''}1,?,?) ON CONFLICT (tenant_id, name_norm) DO NOTHING`,
          uid(),
          tn.id,
          name,
          norm(name),
          ...(typed ? [['debit', 'onaccount', 'credit', 'common'].includes(r.type) ? r.type : 'common'] : []),
          oldName(r.created_by),
          r.created_at || now(),
        );
        stats[typed ? 'heads' : 'blocks'] += res.changes;
      }
    for (const v of vendors) {
      const tn = tenants[col(v.college)],
        code = String(v.vendor_id || v.id).trim();
      if (await one('SELECT 1 x FROM accounts_vendors WHERE tenant_id=? AND lower(vendor_code)=lower(?)', tn.id, code)) continue;
      let extra: Row = {};
      try {
        extra = JSON.parse(v.data_json || '{}') || {};
      } catch {
        /* none */
      }
      const id = uid(),
        st = String(extra.agreementStatus || extra.status || '').toLowerCase();
      await insert('accounts_vendors', {
        id,
        tenant_id: tn.id,
        vendor_code: code,
        company_name: v.company_name,
        contact_name: v.vendor_name,
        phone: v.phone,
        pan: v.pan,
        aadhaar: v.aadhaar,
        email: v.email,
        address: extra.address || extra.vendorAddress || null,
        gst_number: v.gst_number,
        bank_details: v.bank_account_details,
        work: v.work_description,
        agreed: Number(v.agreed_amount || 0),
        amt_words: v.amount_in_words || inWords(v.agreed_amount),
        period_start: iso(v.period_start) || null,
        period_end: iso(v.period_end) || null,
        auth_by: v.auth_by,
        auth_role: v.auth_role,
        auth_place: v.auth_place,
        remarks: v.remarks,
        closed: ['completed', 'terminated'].includes(st) ? st : null,
        extra: JSON.stringify({ legacy: { id: v.id, created_by: v.created_by } }),
        created_by_name: oldName(v.created_by),
        created_at: v.created_at || now(),
        updated_by_name: oldName(v.updated_by),
        updated_at: v.updated_at || v.created_at || now(),
        deleted_at: v.deleted_at || null,
        deleted_by_name: v.deleted_by ? oldName(v.deleted_by) : null,
      });
      stats.vendors++;
      // the agreement files were kept inside the vendor's record; they become stored files
      for (const f of (extra.agreement?.files || extra.files || []).slice(0, 3)) {
        const m = /^data:([^;]*);base64,(.*)$/s.exec(String(f.dataUrl || ''));
        if (!m) continue;
        const buf = Buffer.from(m[2], 'base64'),
          ext =
            (String(f.name).split('.').pop() || 'bin')
              .toLowerCase()
              .replace(/[^a-z0-9]/g, '')
              .slice(0, 5) || 'bin';
        const key = crypto.randomBytes(18).toString('hex') + '.' + ext;
        fs.mkdirSync(UPLOAD_DIR, { recursive: true });
        fs.writeFileSync(path.join(UPLOAD_DIR, key), buf);
        written.push(key);
        await insert('accounts_vendor_files', {
          id: uid(),
          tenant_id: tn.id,
          vendor_id: id,
          file_name: String(f.name || 'agreement').slice(0, 200),
          mime_type: m[1] || 'application/octet-stream',
          size_bytes: buf.length,
          storage_key: key,
          created_at: v.created_at || now(),
        });
        stats.files++;
      }
    }
    const TYPE_CODE: Record<string, string> = { debit: 'DV', onaccount: 'OA', credit: 'CV' };
    for (const v of vouchers) {
      const tn = tenants[col(v.college)];
      if (await one('SELECT 1 x FROM accounts_vouchers WHERE tenant_id=? AND legacy_id=?', tn.id, v.id)) {
        stats.skipped++;
        continue;
      }
      const p = personOf(v.created_by),
        type = ['debit', 'onaccount', 'credit'].includes(v.type) ? v.type : 'debit';
      const no =
        v.voucher_no ||
        `${(HEADER[col(v.college)]?.code || 'ACC').toUpperCase()}-${TYPE_CODE[type]}-${String(v.created_at || v.date).slice(0, 4)}-${String(v.id).padStart(5, '0')}`;
      await insert('accounts_vouchers', {
        id: uid(),
        tenant_id: tn.id,
        voucher_no: no,
        type,
        date: iso(v.date) || String(v.created_at).slice(0, 10),
        head: v.head || (type === 'credit' ? 'Credit' : type === 'onaccount' ? 'On Account' : ''),
        ac_name: v.ac_name,
        received_from: v.received_from,
        paid_to: v.paid_to,
        vendor_code: v.vendor_id ? String(v.vendor_id).trim() : null,
        recipient_phone: v.recipient_phone,
        cleared_on: iso(v.reversal_date) || '',
        towards: v.towards || '',
        block: v.block,
        amount: Math.max(0.01, Number(v.amount || 0)),
        amt_words: v.amt_words || inWords(v.amount),
        mode: v.mode || 'Cash',
        cheque: v.cheque,
        prep_by: v.prep_by,
        checked_by: v.checked_by,
        remarks: v.remarks,
        created_by: p && !p.sa ? p.id : null,
        created_by_name: p ? p.name : oldName(v.created_by),
        created_at: v.created_at || now(),
        updated_by_name: v.updated_by ? personOf(v.updated_by)?.name || oldName(v.updated_by) : null,
        updated_at: v.updated_at || v.created_at || now(),
        deleted_at: v.deleted_at || null,
        deleted_by_name: v.deleted_by ? personOf(v.deleted_by)?.name || oldName(v.deleted_by) : null,
        legacy_id: v.id,
        legacy_college: col(v.college),
      });
      stats.vouchers++;
    }
    // roles for the people mapped (never lowering a role someone was already given in ONE Desk)
    for (const u of users) {
      const p = personOf(u.username);
      if (!p || p.sa || u.status === 'blocked') continue;
      const a = accessOf(u),
        r = nearest(a.perms);
      for (const c of a.colleges) {
        const res = await run(
          `INSERT INTO accounts_members (tenant_id, user_id, role, add_perms, remove_perms, created_at, created_by, updated_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
          tenants[c].id,
          p.id,
          r.role,
          JSON.stringify(r.add),
          JSON.stringify(r.remove),
          now(),
          null,
          now(),
        );
        stats.roles += res.changes;
      }
    }
    // the old history, kept as it was (who, what, when), once
    const seen = new Set(
      (await all("SELECT meta FROM audit_logs WHERE action LIKE 'accounts.legacy.%'")).map((r: Row) => JSON.parse(r.meta || '{}').legacy_id),
    );
    const home = Object.values(tenants)[0];
    for (const l of logs) {
      if (seen.has(l.id)) continue;
      let d: Row = {};
      try {
        d = JSON.parse(l.details || '{}') || {};
      } catch {
        d = { text: l.details };
      }
      const c = col(d.college || ''),
        tn = tenants[c] || home;
      await insert('audit_logs', {
        id: uid(),
        tenant_id: tn.id,
        actor_id: null,
        action: 'accounts.legacy.' + String(l.action || 'event').slice(0, 60),
        entity: 'accounts_' + String(l.entity_type || 'old').slice(0, 40),
        entity_id: l.entity_id || null,
        meta: JSON.stringify({ legacy_id: l.id, legacy_actor: oldName(l.actor), ...(typeof d === 'object' ? d : { text: String(d) }) }),
        created_at: l.created_at || now(),
      });
      stats.history++;
    }
    await insert('audit_logs', {
      id: uid(),
      tenant_id: home?.id || null,
      actor_id: null,
      action: 'accounts.import',
      entity: 'accounts_import',
      entity_id: path.basename(dumpPath),
      meta: JSON.stringify({ by: 'import tool', ...stats }),
      created_at: now(),
    });
  });
} catch (e: any) {
  for (const k of written) fs.rmSync(path.join(UPLOAD_DIR, k), { force: true });
  console.error('\nNothing was imported (all or nothing):', e.message);
  await end();
  process.exit(1);
}
console.log(
  `\nImported: ${stats.vouchers} vouchers (${stats.skipped} already there), ${stats.heads} heads, ${stats.blocks} blocks, ${stats.vendors} vendors with ${stats.files} files, ${stats.roles} roles, ${stats.history} history lines.`,
);
// the check: every old voucher is there, with the same total, per campus
for (const [c, tn] of Object.entries(tenants)) {
  const o = vouchers.filter(v => col(v.college) === c && !v.deleted_at),
    n = await one(
      'SELECT count(*)::int n, coalesce(sum(amount),0)::float s FROM accounts_vouchers WHERE tenant_id=? AND legacy_id IS NOT NULL AND deleted_at IS NULL',
      tn.id,
    );
  const os = o.reduce((s, v) => s + Number(v.amount || 0), 0);
  console.log(
    `  ${tn.code}: old ${o.length} vouchers ₹${os.toLocaleString('en-IN')} — in ONE Desk ${n.n} ₹${n.s.toLocaleString('en-IN')} ${o.length === n.n && Math.abs(os - n.s) < 0.01 ? '✓' : '✗ DIFFERENT'}`,
  );
}
console.log('\nNext: the super admin turns Accounts on for these campuses (Tenants → Features), then checks Accounts → People.');
await end();
