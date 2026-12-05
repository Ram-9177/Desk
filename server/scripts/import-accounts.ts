/**
 * Brings the old voucher system's data (the Cloudflare D1 database "st-marys-vouchers") into Accounts, once.
 *
 *   npx wrangler d1 export st-marys-vouchers --remote --output vouchers.sql      (on a PC signed in to Cloudflare)
 *   npm run import:accounts -- vouchers.sql --map smgg=SMGG --map smwec=SMWEC    (on the server: a dry run, changes nothing)
 *   npm run import:accounts -- vouchers.sql --map smgg=SMGG --map smwec=SMWEC --apply
 *
 * --map <college>=<campus code>   which ONE Desk campus each old college's books go to (smgg, smwec, smhyd)
 * --user <old username>=<email>   optional: an old username's vouchers become that Desk person's own
 *
 * Vouchers keep their numbers, dates and amounts; deleted ones come in marked deleted. Heads, blocks and vendors
 * (with their files) come in too. Running it again adds nothing twice (each old row is known by its old id).
 * At the end it prints, per campus, the count and the total of each voucher type in the file and in Accounts:
 * they must be the same before the old system is switched off.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Knex } from 'knex';
import { readConfig } from '../src/config.js';
import { connect } from '../src/db/knex.js';
import { migrate } from '../src/db/migrate.js';

type Val = string | number | null | undefined;
export interface Dump {
  columns: Map<string, string[]>;
  rows: Map<string, Record<string, Val>[]>;
}

/** Reads an SQLite dump (what `wrangler d1 export` writes): the columns of each table, then its rows. */
export function readDump(sql: string): Dump {
  const columns = new Map<string, string[]>(),
    rows = new Map<string, Record<string, Val>[]>();
  const name = (s: string) => s.replace(/^["'`[]|["'`\]]$/g, '');
  for (const m of sql.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?([`"[\]\w]+)\s*\(([\s\S]*?)\);/gi)) {
    const cols: string[] = [];
    let depth = 0,
      cur = '';
    for (const ch of m[2]!) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        cols.push(cur);
        cur = '';
      } else cur += ch;
    }
    cols.push(cur);
    columns.set(
      name(m[1]!),
      cols
        .map((c) => c.trim())
        .filter((c) => c && !/^(PRIMARY|UNIQUE|CHECK|FOREIGN|CONSTRAINT)\b/i.test(c))
        .map((c) => name(c.split(/\s+/)[0]!)),
    );
  }
  let i = 0;
  const re = /INSERT INTO\s+([`"[\]\w]+)\s*(\(([^)]*)\))?\s*VALUES\s*/gi;
  for (let m = re.exec(sql); m; m = re.exec(sql)) {
    const table = name(m[1]!),
      cols = m[3] ? m[3].split(',').map((c) => name(c.trim())) : (columns.get(table) ?? []);
    i = re.lastIndex;
    // one or more (…) tuples
    for (;;) {
      while (/\s/.test(sql[i]!)) i++;
      if (sql[i] !== '(') break;
      i++;
      const vals: Val[] = [];
      for (;;) {
        while (/\s/.test(sql[i]!)) i++;
        if (sql[i] === "'") {
          let s = '';
          i++;
          for (;;) {
            if (sql[i] === "'" && sql[i + 1] === "'") {
              s += "'";
              i += 2;
            } else if (sql[i] === "'") {
              i++;
              break;
            } else s += sql[i++];
          }
          vals.push(s);
        } else {
          const start = i;
          while (sql[i] !== ',' && sql[i] !== ')') i++;
          const raw = sql.slice(start, i).trim();
          vals.push(/^null$/i.test(raw) ? null : Number.isFinite(Number(raw)) ? Number(raw) : raw);
        }
        while (/\s/.test(sql[i]!)) i++;
        if (sql[i] === ',') i++;
        else if (sql[i] === ')') {
          i++;
          break;
        }
      }
      const row = Object.fromEntries(cols.map((c, k) => [c, vals[k] ?? null]));
      rows.set(table, [...(rows.get(table) ?? []), row]);
      while (/\s/.test(sql[i]!)) i++;
      if (sql[i] === ',') i++;
      else break;
    }
    re.lastIndex = i;
  }
  return { columns, rows };
}

const s = (v: Val) => (v == null ? '' : String(v)).trim();
const college = (v: Val) => (s(v) === 'smg' ? 'smgg' : s(v).toLowerCase() || 'smgg');
const isoDay = (v: Val) => {
  const t = s(v).replace(/\//g, '-');
  const p = t.split('-');
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  if (p.length === 3 && p[2]!.length === 4) return `${p[2]}-${p[1]!.padStart(2, '0')}-${p[0]!.padStart(2, '0')}`;
  return t;
};
const norm = (v: Val) => s(v).replace(/\s+/g, ' ').toLowerCase();

export async function importAccounts(db: Knex, dump: Dump, map: Record<string, string>, users: Record<string, string>, apply: boolean) {
  const tenants = new Map<string, { id: string; code: string }>();
  for (const [old, code] of Object.entries(map)) {
    const t = await db('tenants').whereRaw('upper(code)=upper(?)', [code]).first('id', 'code');
    if (!t) throw new Error(`No campus with the code ${code} (for ${old}). Check --map.`);
    tenants.set(old, t);
  }
  const people = new Map<string, { id: string; name: string }>();
  for (const [old, email] of Object.entries(users)) {
    const u = await db('users').whereRaw('lower(email)=lower(?)', [email]).first('id', 'name');
    if (!u) throw new Error(`No Desk person with the email ${email} (for ${old}). Check --user.`);
    people.set(old, u);
  }
  const report: Record<string, Record<string, { file: [number, number]; desk: [number, number] }>> = {};
  const skipped: string[] = [];
  const t0 = new Date().toISOString();

  await db.transaction(async (trx) => {
    for (const h of dump.rows.get('account_heads') ?? []) {
      const tn = tenants.get(college(h.college));
      if (!tn) continue;
      await trx('acc_heads')
        .insert({ id: crypto.randomUUID(), tenant_id: tn.id, name: s(h.name), name_norm: norm(h.name), type: ['debit', 'credit', 'onaccount'].includes(s(h.type)) ? s(h.type) : 'common', active: Number(h.active ?? 1) ? 1 : 0, created_by: null, created_at: s(h.created_at) || t0 })
        .onConflict(['tenant_id', 'name_norm'])
        .ignore();
    }
    for (const b of dump.rows.get('blocks') ?? []) {
      const tn = tenants.get(college(b.college));
      if (!tn) continue;
      await trx('acc_blocks')
        .insert({ id: crypto.randomUUID(), tenant_id: tn.id, name: s(b.name), name_norm: norm(b.name), active: Number(b.active ?? 1) ? 1 : 0, created_by: null, created_at: s(b.created_at) || t0 })
        .onConflict(['tenant_id', 'name_norm'])
        .ignore();
    }
    for (const v of dump.rows.get('vendors') ?? []) {
      const tn = tenants.get(college(v.college));
      if (!tn) continue;
      if (await trx('acc_vendors').where({ tenant_id: tn.id, legacy_id: s(v.id) }).first('id')) continue;
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(s(v.data_json) || '{}');
      } catch {
        /* a broken data_json: the vendor comes in without its files */
      }
      const files = Array.isArray(data.files) ? data.files : Array.isArray(data.documents) ? data.documents : [];
      await trx('acc_vendors').insert({
        id: crypto.randomUUID(),
        tenant_id: tn.id,
        legacy_id: s(v.id),
        vendor_id: s(v.vendor_id) || s(v.id),
        company_name: s(v.company_name),
        vendor_name: s(v.vendor_name),
        phone: s(v.phone),
        pan: s(v.pan),
        aadhaar: s(v.aadhaar),
        email: s(v.email),
        gst_number: s(v.gst_number),
        bank_account_details: s(v.bank_account_details),
        work_description: s(v.work_description),
        agreed_amount: Number(v.agreed_amount ?? 0) || 0,
        amount_in_words: s(v.amount_in_words),
        period_start: isoDay(v.period_start),
        period_end: isoDay(v.period_end),
        auth_by: s(v.auth_by),
        auth_role: s(v.auth_role),
        auth_place: s(v.auth_place),
        remarks: s(v.remarks),
        data: JSON.stringify({ files, legacy: true }),
        created_by: null,
        created_at: s(v.created_at) || t0,
        updated_at: s(v.updated_at) || t0,
        deleted_at: v.deleted_at ? s(v.deleted_at) : null,
      });
    }
    for (const v of dump.rows.get('vouchers') ?? []) {
      const tn = tenants.get(college(v.college));
      if (!tn) {
        skipped.push(`voucher ${s(v.voucher_no) || v.id}: college ${college(v.college)} has no --map`);
        continue;
      }
      const type = s(v.type),
        amount = Math.round(Number(v.amount));
      if (!['debit', 'credit', 'onaccount'].includes(type) || !(amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(isoDay(v.date))) {
        skipped.push(`voucher ${s(v.voucher_no) || v.id}: type, amount or date cannot be read`);
        continue;
      }
      const r = (report[tn.code] ??= {});
      const line = (r[type] ??= { file: [0, 0], desk: [0, 0] });
      if (!v.deleted_at) line.file = [line.file[0] + 1, line.file[1] + amount];
      if (await trx('acc_vouchers').where({ tenant_id: tn.id, legacy_id: Number(v.id) }).first('id')) continue;
      const who = people.get(s(v.created_by));
      await trx('acc_vouchers').insert({
        id: crypto.randomUUID(),
        tenant_id: tn.id,
        legacy_id: Number(v.id),
        voucher_no: s(v.voucher_no) || `${tn.code}-OLD-${v.id}`,
        type,
        date: isoDay(v.date),
        head: s(v.head) || '(no head)',
        ac_name: s(v.ac_name),
        received_from: s(v.received_from),
        paid_to: s(v.paid_to),
        vendor_id: s(v.vendor_id),
        recipient_phone: s(v.recipient_phone),
        reversal_date: v.reversal_date ? isoDay(v.reversal_date) : '',
        towards: s(v.towards) || '(not given)',
        block: s(v.block),
        amount,
        amt_words: s(v.amt_words),
        mode: s(v.mode) || 'Cash',
        cheque: s(v.cheque),
        prep_by: s(v.prep_by),
        checked_by: s(v.checked_by),
        remarks: s(v.remarks),
        created_by: who?.id ?? null,
        created_by_name: who?.name ?? s(v.created_by),
        created_at: s(v.created_at) || t0,
        updated_at: s(v.updated_at) || t0,
        deleted_at: v.deleted_at ? s(v.deleted_at) : null,
      });
    }
    for (const tn of tenants.values()) {
      const r = (report[tn.code] ??= {});
      const got = await trx('acc_vouchers').where({ tenant_id: tn.id }).whereNull('deleted_at').whereNotNull('legacy_id').groupBy('type').select('type', trx.raw('count(*)::int AS n'), trx.raw('sum(amount)::bigint AS total'));
      for (const g of got as { type: string; n: number; total: string }[]) (r[g.type] ??= { file: [0, 0], desk: [0, 0] }).desk = [g.n, Number(g.total)];
    }
    if (!apply) throw Object.assign(new Error('dry run'), { dryRun: true });
  }).catch((e: { dryRun?: boolean }) => {
    if (!e.dryRun) throw e;
  });
  return { report, skipped };
}

// ---- the command ----
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.match(/^--(map|user)$/));
  const pairs = (flag: string) =>
    Object.fromEntries(
      args
        .flatMap((a, i) => (a === flag ? [args[i + 1] ?? ''] : []))
        .map((p) => p.split('='))
        .map(([k, v]) => [String(k).toLowerCase(), String(v)]),
    );
  if (!file || !fs.existsSync(file)) {
    console.error('Give the export file: npm run import:accounts -- vouchers.sql --map smgg=SMGG [--apply]');
    process.exit(1);
  }
  const cfg = readConfig();
  const db = connect(cfg.DATABASE_URL, 2);
  await migrate(db);
  const apply = args.includes('--apply');
  const { report, skipped } = await importAccounts(db, readDump(fs.readFileSync(file, 'utf8')), pairs('--map'), pairs('--user'), apply);
  console.log(apply ? 'Imported.' : 'Dry run: nothing was written. Add --apply to write.');
  for (const [code, types] of Object.entries(report))
    for (const [type, l] of Object.entries(types))
      console.log(`${code} ${type.padEnd(9)} file: ${l.file[0]} vouchers, Rs ${l.file[1]}   Accounts: ${l.desk[0]} vouchers, Rs ${l.desk[1]}   ${l.file[0] === l.desk[0] && l.file[1] === l.desk[1] ? 'same' : apply ? 'DIFFERENT' : '(dry run)'}`);
  if (skipped.length) console.log(`Not brought in (${skipped.length}):\n- ` + skipped.join('\n- '));
  await db.destroy();
}
