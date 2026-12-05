// Leads: entry point. The tables and rules are in core.ts (reading what bots send in reading.ts); each area's routes are
// in its own file below, registered in this order when the app starts (the order routes are added is the order Express tries them).
export * from './core.ts';
import { setCtx } from './ctx.ts';
import * as intakeLink from './intake-link.ts';
import * as setup from './setup.ts';
import * as lists from './lists.ts';
import * as reports from './reports.ts';
import type { Ctx } from './types.ts';

export function leads(d: Ctx) {
  setCtx(d);
  intakeLink.register();
  setup.register();
  lists.register();
  reports.register();
}
