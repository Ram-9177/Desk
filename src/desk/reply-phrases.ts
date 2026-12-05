import { one, run } from '../db.ts';
import { phrasesOf } from './ticket-kit.ts';
import { audit, bad, notFound, wrap } from '../core/http.ts';
import { isAdmin, may } from '../core/auth.ts';
import { tenantRow } from './domain.ts';
import { S } from '../core/sign-in.ts';
import { tidyFit } from './tickets.ts';

// ---------- ready-made reply sentences (good English with one tap), per campus and optionally per team ----------
const REPLY_STEPS = { in_progress: 'Work started', hold: 'On hold', open: 'Work resumed', closed: 'Closed', rejected: 'Rejected', note: 'Reply / update' };
const REPLY_DEFAULTS = {
  in_progress: [
    'We have checked the issue and work has started.',
    'Our technician is on the way to the location.',
    'We are looking into this and will update you shortly.',
    'The work will be completed today.',
  ],
  hold: [
    'We are waiting for a spare part. We will fix it as soon as it arrives.',
    'We are waiting for approval to go ahead.',
    'We need a vendor for this work and have contacted them.',
    'We could not reach you. Please reply with a convenient time.',
  ],
  open: ['The part has arrived and work has resumed.', 'Approval is received and work has resumed.', 'We are back on this and will update you soon.'],
  closed: [
    'The issue is fixed. Please check and let us know if anything is still wrong.',
    'The faulty part has been replaced and everything is working now.',
    'The work is completed and the area is cleaned up.',
    'Your request has been processed.',
  ],
  rejected: [
    'This is not handled by our team. Please raise it with the right department.',
    'This is already reported in another ticket, so we are closing this one.',
    'We need more details. Please raise a new ticket with a photo and the exact location.',
  ],
  note: [
    'Thank you for your patience.',
    'Could you please share a photo of the problem?',
    'Please let us know a convenient time to visit.',
    'We will update you as soon as there is progress.',
  ],
};
const phrasesFor = (tn, serviceId, parentId) => {
  const p = phrasesOf(tn);
  return Object.fromEntries(Object.keys(REPLY_STEPS).map(k => [k, p[serviceId]?.[k] || (parentId && p[parentId]?.[k]) || p['*']?.[k] || REPLY_DEFAULTS[k]]));
};
S.get(
  '/reply-phrases',
  wrap(async req => {
    const tn = await tenantRow(req.tenantId),
      sv = req.query.service ? await one('SELECT id, parent_id FROM services WHERE id=? AND tenant_id=?', req.query.service, req.tenantId) : null;
    return {
      steps: REPLY_STEPS,
      phrases: phrasesFor(tn, sv?.id, sv?.parent_id),
      defaults: REPLY_DEFAULTS,
      saved: isAdmin(req.user) ? phrasesOf(tn) : undefined,
    };
  }),
);
S.put(
  '/reply-phrases',
  may('services'),
  wrap(async req => {
    const tn = await tenantRow(req.tenantId),
      b = req.body || {},
      scope = b.scope || '*',
      p = phrasesOf(tn);
    if (scope !== '*' && !(await one('SELECT 1 AS x FROM services WHERE id=? AND tenant_id=?', scope, req.tenantId))) throw notFound();
    const mine = b.reset ? {} : { ...(p[scope] || {}) };
    for (const k of Object.keys(REPLY_STEPS)) {
      if (b.reset || !Array.isArray(b.phrases?.[k])) continue;
      const typed = b.phrases[k]
        .map(x =>
          String(x ?? '')
            .trim()
            .replace(/\s+/g, ' '),
        )
        .filter(Boolean);
      if (typed.some(x => x.length > 200)) throw bad('Each sentence: at most 200 characters');
      // tidied first, then doubles dropped ("done" and "Done." are one sentence)
      const list = [...new Map(typed.map(x => tidyFit(x, 200).text).map(x => [x.toLowerCase(), x])).values()];
      if (list.length > 12) throw bad(`${REPLY_STEPS[k]}: at most 12 sentences`);
      if (list.length) mine[k] = list;
      else delete mine[k];
    } // an emptied step follows the main team, the campus or the standard text again
    if (Object.keys(mine).length) p[scope] = mine;
    else delete p[scope];
    await run('UPDATE tenants SET reply_phrases=? WHERE id=?', JSON.stringify(p), req.tenantId);
    await audit(req, 'reply_phrases.update', 'tenant', req.tenantId, { scope, steps: Object.keys(b.phrases || {}), reset: !!b.reset });
    return { ok: true, saved: p[scope] || null };
  }),
);
