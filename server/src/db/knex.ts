import knex, { type Knex } from 'knex';

/** One pool to the ONE Desk database. Queries use the tables the JavaScript Desk made, and the new ones of migrations/. */
export function connect(url: string, max = 10): Knex {
  return knex({ client: 'pg', connection: url, pool: { min: 0, max } });
}
export const now = (): string => new Date().toISOString();
