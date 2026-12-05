// The food desk: entry point. The rules and tables are in core.js; each area's routes are in its own file below,
// registered in this order when the app starts (the order routes are added is the order Express tries them).
export * from './core.ts';
import { setCtx } from './ctx.ts';
import * as student from './student.ts';
import * as kitchen from './kitchen.ts';
import * as scheduled from './scheduled.ts';
import { buildReport } from './scheduled.ts';

export function food(d) {
  setCtx(d);
  student.register();
  kitchen.register();
  scheduled.register();
  return { buildReport };
}
