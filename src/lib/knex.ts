// The new-stack modules (Accounts, Leads …) read and write through Knex: one small pool beside the one the rest of
// ONE Desk uses, with the same limits: a request waits at most 10 s for a connection and a query runs at most 30 s.
// count() and numeric come back as numbers here too (the type parsers db.js sets are global to the pg driver).
import knexFactory, { type Knex } from 'knex';
import '../db.js'; // ONE Desk's own tables (tenants, users …) are made first: the modules' tables point at them

export const knex = knexFactory({
  client: 'pg',
  connection: {
    connectionString: process.env.DATABASE_URL || 'postgres://localhost/onedesk',
    statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 30000,
  } as Knex.PgConnectionConfig,
  pool: { min: 0, max: Number(process.env.KNEX_POOL_MAX) || 8 },
  acquireConnectionTimeout: 10000,
});
export type Db = Knex | Knex.Transaction;
export const now = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();
// SQL true when the campus id in `col` is a campus of the same organisation as campus `tid` (db.js's SAME_ORG, for Knex):
//   q.whereRaw(...sameOrg('u.tenant_id', tid))
export const sameOrg = (col: string, tid: string): [string, string[]] => [
  `?? IN (SELECT o2.id FROM tenants o2 WHERE o2.org_id=(SELECT o3.org_id FROM tenants o3 WHERE o3.id=?))`,
  [col, tid],
];
