// The parts of ONE Desk the mail desk uses (the app, its routers, helpers), handed in once by mail() in mail.js.
// Read-only for the mail desk files: they import these names and use them when a request comes in.
export let app, S, wrap, bad, notFound, HttpErr, limit, tenantRow, base, sendMail, SECRET, createTicket, workOf;
export const setCtx = d => {
  ({ app, S, wrap, bad, notFound, HttpErr, limit, tenantRow, base, sendMail, SECRET, createTicket, workOf } = d);
};
