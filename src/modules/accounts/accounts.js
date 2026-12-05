// Accounts: entry point. The rules and tables are in core.js; each area's routes are in its own file below,
// registered in this order when the app starts (the order routes are added is the order Express tries them).
export * from './core.js';
import { setCtx } from './ctx.js';
import * as setup from './setup.js';
import * as vouchers from './vouchers.js';
import * as vendors from './vendors.js';
import * as reports from './reports.js';

export function accounts(d) {
  setCtx(d);
  setup.register();
  vouchers.register();
  vendors.register();
  reports.register();
}
