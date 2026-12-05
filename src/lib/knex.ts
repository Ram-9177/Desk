// The new-stack modules read and write through Knex. It runs on ONE Desk's own database pool (src/db.ts): one pool for
// the whole app, with its limits (a request waits at most 10 s for a connection, a query runs at most 30 s).
export { knex, db, type Knex } from '../db.ts';
import type { Knex } from 'knex';
export type Db = Knex | Knex.Transaction;
export const now = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();
// SQL true when the campus id in `col` is a campus of the same organisation as campus `tid` (db.ts's SAME_ORG, for Knex):
//   q.whereRaw(...sameOrg('u.tenant_id', tid))
export const sameOrg = (col: string, tid: string): [string, string[]] => [
  `?? IN (SELECT o2.id FROM tenants o2 WHERE o2.org_id=(SELECT o3.org_id FROM tenants o3 WHERE o3.id=?))`,
  [col, tid],
];
