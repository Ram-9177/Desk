import type { Knex } from 'knex';
import * as m001 from './migrations/001_accounts.js';

const LIST: [string, { up: (k: Knex) => Promise<void>; down: (k: Knex) => Promise<void> }][] = [['001_accounts', m001]];

/** The new server's own migrations: only new tables. Kept apart from the old Desk (its table is knex_migrations_v2). */
export async function migrate(db: Knex): Promise<void> {
  await db.migrate.latest({
    tableName: 'knex_migrations_v2',
    migrationSource: {
      getMigrations: async () => LIST.map((m) => m[0]),
      getMigrationName: (n: string) => n,
      getMigration: async (n: string) => LIST.find((m) => m[0] === n)![1],
    },
  });
}
