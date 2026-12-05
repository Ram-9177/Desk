// Accounts reads and writes through the shared Knex pool of the new-stack modules (src/lib/knex.ts).
export { knex, now, uid } from '../../lib/knex.ts';
import type { knex } from '../../lib/knex.ts';
export type Db = typeof knex;
