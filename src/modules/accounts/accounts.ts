// Accounts: entry point. The rules and tables are in core.ts; each area's routes are in its own file below,
// registered in this order when the app starts (the order routes are added is the order Express tries them).
// The first part of ONE Desk on the new stack (TypeScript, Knex, Zod, Redis): Node runs these files as they are.
export * from './core.ts';
import { setCtx } from './ctx.ts';
import * as setup from './setup.ts';
import * as vouchers from './vouchers.ts';
import * as vendors from './vendors.ts';
import * as reports from './reports.ts';
import type { Ctx } from './types.ts';

export function accounts(c: Ctx) {
  setCtx(c);
  setup.register();
  vouchers.register();
  vendors.register();
  reports.register();
}
