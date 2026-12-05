// The parts of ONE Desk that Accounts uses (the app, its routers, helpers), handed in once by accounts() in accounts.js.
// Read-only for the accounts files: they import these names and use them when a request comes in.
export let app, S, wrap, mw, bad, notFound, HttpErr, limit, tenantRow, UPLOAD_DIR;
export const setCtx = d => {
  ({ app, S, wrap, mw, bad, notFound, HttpErr, limit, tenantRow, UPLOAD_DIR } = d);
};
