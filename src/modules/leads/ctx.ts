// The parts of ONE Desk that Leads uses (the app, its signed-in router, helpers), handed in once by leads() in leads.ts.
import type { Ctx } from './types.ts';

export let ctx: Ctx;
export const setCtx = (c: Ctx) => {
  ctx = c;
};
