// The parts of ONE Desk that Accounts uses (its signed-in router, helpers), handed in once by accounts() in accounts.ts.
import type { Ctx } from './types.ts';

export let ctx: Ctx;
export const setCtx = (c: Ctx) => {
  ctx = c;
};
