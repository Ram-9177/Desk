// The parts of ONE Desk the canteen uses (the app, its routers, helpers), handed in once by canteen() in canteen.js.
// Read-only for the canteen files: they import these names and use them when a request comes in.
export let app, P, S, wrap, bad, notFound, HttpErr, limit, tenantBySlug, tenantRow, base, sendMail, SECRET;
export const setCtx = d => {
  ({ app, P, S, wrap, bad, notFound, HttpErr, limit, tenantBySlug, tenantRow, base, sendMail, SECRET } = d);
};
