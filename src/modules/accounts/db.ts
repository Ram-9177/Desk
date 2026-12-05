// Accounts reads and writes through Knex (its own small pool, beside the one the rest of ONE Desk uses), with the same
// limits: a request waits at most 10 s for a connection and a query runs at most 30 s.
import knexFactory from 'knex';
import '../../db.js'; // ONE Desk's own tables (tenants, users …) are made first: the Accounts tables point at them

export const knex = knexFactory({
  client: 'pg',
  connection: {
    connectionString: process.env.DATABASE_URL || 'postgres://localhost/onedesk',
    statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 30000,
  } as any,
  pool: { min: 0, max: 5 },
  acquireConnectionTimeout: 10000,
});
export type Db = typeof knex;
export const now = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();
