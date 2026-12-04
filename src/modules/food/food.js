// The food desk: entry point. The rules and tables are in core.js; each area's routes are in its own file below,
// registered in this order when the app starts (the order routes are added is the order Express tries them).
export * from './core.js';
import { setCtx } from './ctx.js';
import * as student from './student.js';
import * as kitchen from './kitchen.js';
import * as scheduled from './scheduled.js';
import { buildReport } from './scheduled.js';

export function food(d) {
  setCtx(d);
  student.register();
  kitchen.register();
  scheduled.register();
  return { buildReport };
}
