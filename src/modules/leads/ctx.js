// The parts of ONE Desk the leads uses (the app, its routers, helpers), handed in once by leads() in leads.js.
// Read-only for the leads files: they import these names and use them when a request comes in.
export let app, S, wrap, bad, notFound, HttpErr, limit, tenantRow, base;
export const setCtx = d => {
  ({ app, S, wrap, bad, notFound, HttpErr, limit, tenantRow, base } = d);
};
