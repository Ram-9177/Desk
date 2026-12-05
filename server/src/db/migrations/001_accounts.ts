import type { Knex } from 'knex';

/** Accounts (the St. Mary's voucher system) in ONE Desk: its tables, beside the desk's own. Only new tables; nothing of the desk changes. */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS accounts_code TEXT;
CREATE TABLE IF NOT EXISTS acc_staff (tenant_id TEXT NOT NULL REFERENCES tenants(id), user_id TEXT NOT NULL REFERENCES users(id), perms TEXT NOT NULL DEFAULT '[]',
  created_at TEXT, updated_at TEXT, PRIMARY KEY (tenant_id, user_id));
CREATE TABLE IF NOT EXISTS acc_counters (tenant_id TEXT NOT NULL, k TEXT NOT NULL, last INT NOT NULL, PRIMARY KEY (tenant_id, k));
CREATE TABLE IF NOT EXISTS acc_vouchers (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), voucher_no TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('debit','credit','onaccount')), date TEXT NOT NULL, head TEXT NOT NULL, ac_name TEXT, received_from TEXT, paid_to TEXT,
  vendor_id TEXT, recipient_phone TEXT, reversal_date TEXT, towards TEXT NOT NULL, block TEXT, amount BIGINT NOT NULL CHECK (amount > 0), amt_words TEXT,
  mode TEXT NOT NULL DEFAULT 'Cash', cheque TEXT, prep_by TEXT, checked_by TEXT, remarks TEXT,
  created_by TEXT, created_by_name TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL, deleted_at TEXT, deleted_by TEXT,
  legacy_id INT, UNIQUE (tenant_id, voucher_no));
CREATE INDEX IF NOT EXISTS accv_date ON acc_vouchers(tenant_id, date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS accv_by ON acc_vouchers(tenant_id, created_by) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS accv_legacy ON acc_vouchers(tenant_id, legacy_id) WHERE legacy_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS acc_heads (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, name_norm TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'common' CHECK (type IN ('debit','credit','onaccount','common')), active INT NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT,
  UNIQUE (tenant_id, name_norm));
CREATE TABLE IF NOT EXISTS acc_blocks (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, name_norm TEXT NOT NULL,
  active INT NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT, UNIQUE (tenant_id, name_norm));
CREATE TABLE IF NOT EXISTS acc_vendors (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), vendor_id TEXT NOT NULL,
  company_name TEXT, vendor_name TEXT, phone TEXT, pan TEXT, aadhaar TEXT, email TEXT, gst_number TEXT, bank_account_details TEXT, work_description TEXT,
  agreed_amount NUMERIC(14,2) NOT NULL DEFAULT 0, amount_in_words TEXT, period_start TEXT, period_end TEXT, auth_by TEXT, auth_role TEXT, auth_place TEXT,
  remarks TEXT, data TEXT NOT NULL DEFAULT '{}', created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL, deleted_at TEXT, deleted_by TEXT,
  legacy_id TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS accven_id ON acc_vendors(tenant_id, lower(vendor_id)) WHERE deleted_at IS NULL;
`);
}
export async function down(knex: Knex): Promise<void> {
  await knex.raw('DROP TABLE IF EXISTS acc_vendors, acc_blocks, acc_heads, acc_vouchers, acc_counters, acc_staff');
}
