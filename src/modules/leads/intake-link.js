import { one } from '../../db.js';
import { MAX_BATCH, cfgOf, intake, isMeta, itemsOf, leadRef, normPhone, phoneText, sameKey } from './core.js';
import crypto from 'node:crypto';
import express from 'express';
import { HttpErr, app, bad, limit, notFound, wrap } from './ctx.js';

// ================= the leads link: the WhatsApp bot sends leads here =================
const keyOf = req => String(req.get('x-leads-key') || (req.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.query.key || '');
const inTenant = slug => one('SELECT * FROM tenants WHERE slug=? AND is_active=1', String(slug || '').toLowerCase()).catch(() => null);

// Runs once at start, in order with the other leads files (see leads.js).
export function register() {
  // Meta checks the address when it is saved ("Verify and save"): hub.verify_token must be the leads key; the challenge goes back as it came
  app.get('/api/leads/in/:slug', async (req, res, next) => {
    try {
      const tn = await inTenant(req.params.slug),
        token = String(req.query['hub.verify_token'] ?? req.query.hub?.verify_token ?? keyOf(req));
      if (!tn || !sameKey(token, tn.leads_key)) return res.status(403).type('text/plain').send('Wrong or missing leads key');
      const ch = req.query['hub.challenge'] ?? req.query.hub?.challenge;
      if (ch != null) return res.type('text/plain').send(String(ch).slice(0, 200));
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
          want =
            'sha256=' +
            crypto
              .createHmac('sha256', cfg.app_secret)
              .update(req.rawBody || '')
              .digest('hex');
        if (!sameKey(sig, want)) throw new HttpErr(401, 'UNAUTHORIZED', 'The X-Hub-Signature-256 does not match the app secret');
      }
      const items = itemsOf(req.body);
      if (items.length > MAX_BATCH) throw bad(`Send at most ${MAX_BATCH} leads at a time`);
      if (req.query.dry)
        return {
          dry: true,
          leads: items.map(it => ({ ...it, phone: normPhone(it.phone, cfg.country_code), phone_text: phoneText(normPhone(it.phone, cfg.country_code)) })),
        };
      limit('leadsin:' + tn.id, 20000);
      const res = [];
      for (const it of items) res.push(await intake(tn, it, { source: 'whatsapp' }));
      const count = k => res.filter(r => r.result === k).length;
      return {
        received: items.length,
        created: count('created'),
        added: count('added') + count('reopened'),
        duplicate: count('duplicate'),
        skipped: count('skipped'),
        results: res.map(r => ({ result: r.result, lead: r.lead ? leadRef(r.lead.lead_no) : undefined, why: r.why })),
      };
    }),
  );
}
