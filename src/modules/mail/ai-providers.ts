import { urlAllowed } from '../../lib/netguard.ts';
import * as L from './mail-logic.ts';
import { insert, now, one, run, uid } from '../../db.ts';
import { S, bad, notFound, wrap } from './ctx.ts';
import { KEY, audit, json, str } from './setup.ts';
import { CLAUDE_URL, askAi } from './ai-call.ts';
import { needAdmin } from './access.ts';

// AI providers (keys sealed with AES-256-GCM; a key is never sent back)
const aiFields = (b, partial) => {
  const f: Obj = {};
  if (!partial || 'name' in b) {
    f.name = str(b.name, 120);
    if (!f.name) throw bad('Name required');
  }
  if (!partial || 'provider' in b || 'baseURL' in b || 'model' in b || 'reasoningEffort' in b || 'noTemperature' in b || 'priceIn' in b || 'priceOut' in b) {
    // openai: any OpenAI-compatible API (/chat/completions, a Bearer key); anthropic: Claude's own Messages API (its key header)
    const provider = str(b.provider, 20) || 'openai';
    if (!['openai', 'anthropic'].includes(provider)) throw bad('Provider: OpenAI-compatible or Anthropic (Claude)');
    const u0 = str(b.baseURL, 300) || (provider === 'anthropic' ? CLAUDE_URL : ''),
      u = provider === 'anthropic' ? u0.replace(/\/v1\/?$/, '').replace(/\/+$/, '') : u0; // the Anthropic SDK adds /v1 itself
    if (!/^https?:\/\/\S+$/.test(u)) throw bad(provider === 'anthropic' ? `API address, e.g. ${CLAUDE_URL}` : 'API address, e.g. https://api.openai.com/v1');
    if (!urlAllowed(u)) throw bad('The API address must be on the internet, not this server or a private network');
    const m = str(b.model, 120);
    if (!m) throw bad('Model required');
    const price = v => {
      if (v === '' || v == null) return undefined;
      const n = Number(v);
      if (!(n >= 0 && n <= 1000)) throw bad('Price: US$ per 1 million tokens, 0 to 1000');
      return n;
    };
    f.config = JSON.stringify({
      provider,
      baseURL: u,
      model: m,
      reasoningEffort: str(b.reasoningEffort, 20) || undefined,
      noTemperature: !!b.noTemperature,
      priceIn: price(b.priceIn),
      priceOut: price(b.priceOut),
    });
  }
  if ('priority' in b) {
    f.priority = Number(b.priority);
    if (!Number.isInteger(f.priority) || f.priority < 1 || f.priority > 99) throw bad('Order: 1 to 99');
  }
  if ('active' in b) f.active = b.active ? 1 : 0;
  if (b.apiKey) f.secret_enc = L.seal(KEY, { apiKey: String(b.apiKey).trim() });
  return f;
};

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  S.post(
    '/maildesk/integrations',
    wrap(async req => {
      await needAdmin(req);
      const f = aiFields(req.body, false);
      const r = await insert('mail.integrations', {
        id: uid(),
        kind: 'ai',
        provider: 'openai-compatible',
        priority: 1,
        active: 0,
        ...f,
        created_at: now(),
        updated_at: now(),
      });
      audit(req, 'key_replace', 'integration', r.id, { name: r.name });
      return { id: r.id };
    }),
  );
  S.patch(
    '/maildesk/integrations/:id',
    wrap(async req => {
      await needAdmin(req);
      const i = await one('SELECT * FROM mail.integrations WHERE id=?', req.params.id);
      if (!i) throw notFound();
      const f = aiFields({ ...json(i.config, {}), ...req.body }, true);
      if (!['baseURL', 'model', 'reasoningEffort', 'noTemperature', 'priceIn', 'priceOut'].some(k => k in req.body)) delete f.config;
      if (!Object.keys(f).length) throw bad('Nothing to change');
      await run(
        `UPDATE mail.integrations SET ${Object.keys(f)
          .map(k => `${k}=?`)
          .join(', ')}, updated_at=? WHERE id=?`,
        ...Object.values(f),
        now(),
        i.id,
      );
      audit(req, f.secret_enc ? 'key_replace' : 'setting_change', 'integration', i.id);
      return { ok: true };
    }),
  );
  S.delete(
    '/maildesk/integrations/:id',
    wrap(async req => {
      await needAdmin(req);
      await run('DELETE FROM mail.integrations WHERE id=?', req.params.id);
      audit(req, 'setting_change', 'integration', req.params.id, { deleted: true });
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/integrations/:id/test',
    wrap(async req => {
      await needAdmin(req);
      const i = await one('SELECT * FROM mail.integrations WHERE id=?', req.params.id);
      if (!i) throw notFound();
      let msg;
      try {
        const o = await askAi(i, 'Test', 'Hello, what are the B.Tech fees for 2027?');
        msg = `Works: sorted the test mail as ${L.LANE_NAMES[o.reading.lane]} (${o.reading.category})`;
      } catch (e) {
        msg = `Failed: ${e.message}`;
      }
      await run('UPDATE mail.integrations SET last_test_at=?, last_test_result=? WHERE id=?', now(), msg.slice(0, 255), i.id);
      return { ok: msg.startsWith('Works'), message: msg };
    }),
  );
}
