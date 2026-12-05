// The leads link: the WhatsApp bot sends leads here, with the campus's leads key (no sign-in).
import crypto from 'node:crypto';
import express, { type Request } from 'express';
import { knex } from '../../lib/knex.ts';
import { MAX_BATCH, cfgOf, intake, type IntakeResult, isMeta, itemsOf, leadRef, normPhone, phoneText, sameKey } from './core.ts';
import { ctx } from './ctx.ts';
import type { Tenant } from './types.ts';

const keyOf = (req: Request) => String(req.get('x-leads-key') || (req.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.query.key || '');
const inTenant = (slug: unknown): Promise<Tenant | undefined> =>
  knex('tenants')
    .where({ slug: String(slug || '').toLowerCase(), is_active: 1 })
    .first()
    .catch(() => undefined);
const q1 = (req: Request, k: string) => {
  const hub = req.query.hub as Record<string, unknown> | undefined; // Express may read hub.verify_token as {hub: {verify_token}}
  return req.query['hub.' + k] ?? hub?.[k];
};

// Runs once at start, in order with the other leads files (see leads.ts).
export function register() {
  const { app, wrap, bad, notFound, HttpErr, limit } = ctx;
  // Meta checks the address when it is saved ("Verify and save"): hub.verify_token must be the leads key; the challenge goes back as it came
  app.get('/api/leads/in/:slug', async (req, res, next) => {
    try {
      const tn = await inTenant(req.params.slug),
        token = String(q1(req, 'verify_token') ?? keyOf(req));
      if (!tn || !sameKey(token, tn.leads_key)) return void res.status(403).type('text/plain').send('Wrong or missing leads key');
      const ch = q1(req, 'challenge');
      if (ch != null) return void res.type('text/plain').send(String(ch).slice(0, 200));
      res.json({ data: { ok: true, campus: tn.name, on: !!tn.leads_on } });
    } catch (e) {
      next(e);
    }
  });
  app.post(
    '/api/leads/in/:slug',
    express.urlencoded({ extended: false, limit: '1mb' }),
    wrap(async req => {
      limit('leadsin-ip:' + req.ip, 6000);
      const tn = await inTenant(req.params.slug);
      if (!tn) throw notFound();
      if (!sameKey(keyOf(req), tn.leads_key)) throw new HttpErr(401, 'UNAUTHORIZED', 'Wrong or missing leads key');
      if (!tn.leads_on) throw new HttpErr(403, 'OFF', 'Leads are switched off for this campus');
      const cfg = cfgOf(tn);
      if (cfg.app_secret && isMeta(req.body)) {
        // Meta signs each delivery with the app secret
        const sig = String(req.get('x-hub-signature-256') || ''),
          raw = (req as Request & { rawBody?: Buffer }).rawBody || '',
          want = 'sha256=' + crypto.createHmac('sha256', cfg.app_secret).update(raw).digest('hex');
        if (!sameKey(sig, want)) throw new HttpErr(401, 'UNAUTHORIZED', 'The X-Hub-Signature-256 does not match the app secret');
      }
      const items = itemsOf(req.body);
      if (items.length > MAX_BATCH) throw bad(`Send at most ${MAX_BATCH} leads at a time`);
      if (req.query.dry)
        return {
          dry: true,
          leads: items.map(it => {
            const p = normPhone(it.phone, cfg.country_code);
            return { ...it, phone: p, phone_text: phoneText(p) };
          }),
        };
      limit('leadsin:' + tn.id, 20000);
      const out: IntakeResult[] = [];
      for (const it of items) out.push(await intake(knex, tn, it, { source: 'whatsapp' }));
      const count = (...k: string[]) => out.filter(r => k.includes(r.result)).length;
      return {
        received: items.length,
        created: count('created'),
        added: count('added', 'reopened'),
        duplicate: count('duplicate'),
        skipped: count('skipped'),
        results: out.map(r => ({ result: r.result, lead: r.lead ? leadRef(r.lead.lead_no) : undefined, why: r.why })),
      };
    }),
  );
}
