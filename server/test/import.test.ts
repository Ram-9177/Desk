import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importAccounts, readDump } from '../scripts/import-accounts.js';
import { freshOffice, type Office } from './support.js';

// a made-up export, shaped as `wrangler d1 export` writes one
const DUMP = `PRAGMA defer_foreign_keys=TRUE;
CREATE TABLE vouchers (id INTEGER PRIMARY KEY AUTOINCREMENT,voucher_no TEXT,college TEXT NOT NULL,type TEXT NOT NULL CHECK(type IN ('debit','onaccount','credit')),date TEXT NOT NULL,head TEXT NOT NULL,ac_name TEXT,received_from TEXT,paid_to TEXT,recipient_phone TEXT,reversal_date TEXT,towards TEXT NOT NULL,amount INTEGER NOT NULL,amt_words TEXT,mode TEXT,cheque TEXT,prep_by TEXT,checked_by TEXT,remarks TEXT,created_by TEXT NOT NULL,created_at TEXT NOT NULL,updated_by TEXT,updated_at TEXT NOT NULL,deleted_at TEXT,deleted_by TEXT, block TEXT, vendor_id TEXT);
INSERT INTO "vouchers" VALUES(1,'SMGG-DV-2026-00001','smgg','debit','2026-04-02','Salaries',NULL,NULL,'Ramu',NULL,NULL,'April, it''s paid',2500,'Two Thousand Five Hundred Rupees Only','Cash',NULL,'kavya',NULL,NULL,'kavya','2026-04-02T05:00:00Z',NULL,'2026-04-02T05:00:00Z',NULL,NULL,'A Block',NULL);
INSERT INTO "vouchers" VALUES(2,'SMGG-CV-2026-00002','smgg','credit','03/04/2026','Fees',NULL,'Students',NULL,NULL,NULL,'Term fees',50000,NULL,'Cheque','777',NULL,NULL,NULL,'admin','2026-04-03T05:00:00Z',NULL,'2026-04-03T05:00:00Z',NULL,NULL,NULL,NULL);
INSERT INTO "vouchers" VALUES(3,'SMWEC-OA-2026-00003','smwec','onaccount','2026-04-04','Advance',NULL,NULL,'Raju','98765 43210',NULL,'Travel',700,NULL,'Cash',NULL,NULL,NULL,NULL,'admin_stmw','2026-04-04T05:00:00Z',NULL,'2026-04-04T05:00:00Z',NULL,NULL,NULL,NULL),(4,'SMGG-DV-2026-00004','smgg','debit','2026-04-05','Salaries',NULL,NULL,'X',NULL,NULL,'Wrong one',99,NULL,'Cash',NULL,NULL,NULL,NULL,'kavya','2026-04-05T05:00:00Z',NULL,'2026-04-05T06:00:00Z','2026-04-05T06:00:00Z','admin',NULL,NULL);
CREATE TABLE account_heads (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,name_norm TEXT NOT NULL,type TEXT NOT NULL DEFAULT 'common',college TEXT NOT NULL DEFAULT 'smgg',created_by TEXT NOT NULL,created_at TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,UNIQUE(name_norm,college));
INSERT INTO "account_heads" VALUES(1,'Salaries','salaries','debit','smgg','admin','2026-04-01',1);
CREATE TABLE vendors (id TEXT PRIMARY KEY,vendor_id TEXT NOT NULL,college TEXT NOT NULL DEFAULT 'smgg',company_name TEXT NOT NULL,vendor_name TEXT,phone TEXT,pan TEXT,aadhaar TEXT,email TEXT,gst_number TEXT,bank_account_details TEXT,work_description TEXT,agreed_amount REAL NOT NULL DEFAULT 0,amount_in_words TEXT,period_start TEXT,period_end TEXT,auth_by TEXT,auth_role TEXT,auth_place TEXT,remarks TEXT,data_json TEXT,created_by TEXT NOT NULL,created_at TEXT NOT NULL,updated_by TEXT,updated_at TEXT NOT NULL,deleted_at TEXT,deleted_by TEXT);
INSERT INTO "vendors" VALUES('v-1','V001','smgg','ABC Traders','Anil','99999',NULL,'1234 5678 9012',NULL,NULL,NULL,NULL,120000.0,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'{"files":[{"name":"pan.pdf","data":"data:application/pdf;base64,JVBERi0="}]}','admin','2026-04-01',NULL,'2026-04-01',NULL,NULL);
`;
let o: Office;
beforeAll(async () => {
  o = await freshOffice();
});
afterAll(async () => o.close());

describe('the Cloudflare backup comes into Accounts once', () => {
  it('reads the export: quotes, NULLs, several rows in one INSERT', () => {
    const d = readDump(DUMP);
    expect(d.rows.get('vouchers')).toHaveLength(4);
    expect(d.rows.get('vouchers')![0]!.towards).toBe("April, it's paid");
  });
  it('a dry run writes nothing; the real one keeps numbers, dates and amounts, and the totals match', async () => {
    const map = { smgg: 'SMGG', smwec: 'SMWEC' },
      users = { kavya: 'kavya@example.com' };
    await importAccounts(o.db, readDump(DUMP), map, users, false);
    expect(await o.db('acc_vouchers').count({ n: '*' }).first()).toMatchObject({ n: '0' });
    const { report, skipped } = await importAccounts(o.db, readDump(DUMP), map, users, true);
    expect(skipped).toEqual([]);
    expect(report.SMGG!.debit).toEqual({ file: [1, 2500], desk: [1, 2500] });
    expect(report.SMGG!.credit).toEqual({ file: [1, 50000], desk: [1, 50000] });
    expect(report.SMWEC!.onaccount).toEqual({ file: [1, 700], desk: [1, 700] });
    const v2 = await o.db('acc_vouchers').where({ voucher_no: 'SMGG-CV-2026-00002' }).first();
    expect([v2.date, v2.tenant_id, v2.mode, v2.cheque]).toEqual(['2026-04-03', 't-a', 'Cheque', '777']);
    expect((await o.db('acc_vouchers').where({ legacy_id: 1 }).first()).created_by).toBe('kavya');
    expect((await o.db('acc_vouchers').where({ legacy_id: 4 }).first()).deleted_at).toBeTruthy();
    const ven = await o.db('acc_vendors').where({ vendor_id: 'V001' }).first();
    expect(JSON.parse(ven.data).files[0].name).toBe('pan.pdf');
  });
  it('running it again adds nothing twice, and new vouchers number on after the old ones', async () => {
    await importAccounts(o.db, readDump(DUMP), { smgg: 'SMGG', smwec: 'SMWEC' }, {}, true);
    expect((await o.db('acc_vouchers').count({ n: '*' }).first())!.n).toBe('4');
    await o.turnOnAccounts('t-a');
    const t = await o.login('asha');
    await o.as(t).put('/accounts/code', { code: 'SMGG' });
    const made = await o.as(t).post('/accounts/vouchers', { type: 'debit', date: '2026-05-01', head: 'Salaries', towards: 'May', amount: 10 });
    expect(made.body.data.voucher_no).toBe('SMGG-DV-2026-00005');
  });
});
