// The parts of ONE Desk the food desk uses (the app, its routers, helpers), handed in once by food() in food.js.
// Read-only for the food desk files: they import these names and use them when a request comes in.
export let app,
  P,
  S,
  wrap,
  bad,
  notFound,
  HttpErr,
  limit,
  tenantBySlug,
  createTicket,
  tenantRow,
  base,
  sendMail,
  SECRET,
  getSettings,
  providersFor,
  queueInfo,
  audit,
  d; // d: all of it, for the fields read as d.x
export const setCtx = v => {
  d = v;
  ({
    app,
    P,
    S,
    wrap,
    bad,
    notFound,
    HttpErr,
    limit,
    tenantBySlug,
    createTicket,
    tenantRow,
    base,
    sendMail,
    SECRET,
    getSettings,
    providersFor,
    queueInfo,
    audit,
  } = v);
};
