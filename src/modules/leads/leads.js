// The leads: entry point. The rules and tables are in core.js; each area's routes are in its own file below,
// registered in this order when the app starts (the order routes are added is the order Express tries them).
export * from './core.js';
import { setCtx } from './ctx.js';
import * as intakeLink from './intake-link.js';
import * as setup from './setup.js';
import * as lists from './lists.js';
import * as reports from './reports.js';

export function leads(d) {
  setCtx(d);
  intakeLink.register();
  setup.register();
  lists.register();
  reports.register();
}
