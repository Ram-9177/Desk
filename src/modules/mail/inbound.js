import { one } from '../../db.js';
import { MAIL_ON } from './core.js';
import { app } from './ctx.js';
import { clientState } from './graph.js';
import { enqueue, work } from './jobs.js';

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  /* ================= Graph notifications (no sign-in: checked by clientState) ================= */
  app.post('/api/inbound/graph', async (req, res) => {
    if (req.query.validationToken) return res.type('text/plain').send(String(req.query.validationToken)); // Graph checks the address when subscribing
    res.status(202).end(); // answer at once; the work happens in the job loop
    try {
      for (const n of Array.isArray(req.body?.value) ? req.body.value.slice(0, 200) : []) {
        if (!clientState || clientState !== (n.clientState || '')) {
          console.warn('mail webhook: clientState does not match, ignored');
          continue;
        }
        // a campus with the Mail desk off: ignored (when it is turned on again, the catch-up round reads what came meanwhile)
        const ch = await one(
          `SELECT c.id FROM mail.channels c JOIN tenants n ON n.id=c.tenant_id AND ${MAIL_ON} WHERE c.graph_sub_id=? AND c.mode IN ('shadow','live')`,
          String(n.subscriptionId || ''),
        );
        const mid = n.resourceData?.id || /messages\/([^/]+)$/i.exec(n.resource || '')?.[1];
        if (ch && mid) await enqueue('ingest', { channel_id: ch.id, message_id: mid }, `ingest:${mid}`);
      }
      setImmediate(work);
    } catch (e) {
      console.error('mail webhook', e.message);
    }
  });
}
