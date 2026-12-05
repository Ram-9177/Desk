import * as L from './mail-logic.ts';
import { now, run } from '../../db.ts';
import { guardedFetch } from '../../lib/netguard.ts';
import { Anthropic } from './core.ts';
import { KEY, json } from './setup.ts';

export const ACTIVE = L.ACTIVE_THREAD;

/* ================= AI with fallback (any OpenAI-compatible API, or Claude) ================= */
export const CLAUDE_URL = 'https://api.anthropic.com',
  CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'],
  CLAUDE_FALLBACK_MODELS = ['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1']; // the ones that take fallbacks: 'default'
// the JSON in a model's answer: as it is, or inside a ```json block, or between the first { and the last }
const jsonIn = t => {
  const s = String(t || '').trim(),
    f = /```(?:json)?\s*([\s\S]*?)```/i.exec(s),
    body = f ? f[1].trim() : s,
    a = body.indexOf('{'),
    z = body.lastIndexOf('}');
  return a >= 0 && z > a ? body.slice(a, z + 1) : body;
};
export async function usage(provider, { tin = 0, tout = 0, fail = 0 }: Obj = {}) {
  await run(
    `INSERT INTO mail.ai_usage (day, provider, calls, tokens_in, tokens_out, failures) VALUES (?, ?, 1, ?, ?, ?)
      ON CONFLICT (day, provider) DO UPDATE SET calls=mail.ai_usage.calls+1, tokens_in=mail.ai_usage.tokens_in+excluded.tokens_in, tokens_out=mail.ai_usage.tokens_out+excluded.tokens_out, failures=mail.ai_usage.failures+excluded.failures`,
    now().slice(0, 10),
    provider,
    tin,
    tout,
    fail,
  );
}
// ---- one call to an OpenAI-compatible API (OpenAI, Groq, xAI, a local Ollama …) ----
export async function aiCall(row, system, user, maxTokens) {
  const cfg = json(row.config, {}),
    sec = L.unseal(KEY, row.secret_enc);
  if (!cfg.baseURL || !cfg.model || !sec.apiKey) throw new Error('Not set up: address, model and key are needed');
  if (cfg.provider === 'anthropic') return claudeCall(cfg, sec.apiKey, system, user, maxTokens);
  const r = await guardedFetch(String(cfg.baseURL).replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: { authorization: 'Bearer ' + sec.apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: cfg.model,
      ...(cfg.reasoningEffort ? { reasoning_effort: cfg.reasoningEffort } : {}),
      ...(cfg.noTemperature ? {} : { temperature: 0.2 }),
      max_completion_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
  return { content: j.choices?.[0]?.message?.content, tin: j.usage?.prompt_tokens || 0, tout: j.usage?.completion_tokens || 0 };
}
// ---- one call to Claude (Anthropic's Messages API, official SDK) ----
// Current Claude models always think before they answer, so the request leaves room for that (thinking is billed as output);
// effort (low … max) sets how much: low by default, enough to sort and draft mail. A model that can fall back to another
// Claude model when it declines a request does so (server-side fallbacks); a decline that stands is a failure, and the next
// provider in the list is tried.
async function claudeCall(cfg, apiKey, system, user, maxTokens) {
  const client = new (await Anthropic())({ apiKey, baseURL: cfg.baseURL || CLAUDE_URL, timeout: 60000, maxRetries: 1, fetch: guardedFetch });
  const effort = CLAUDE_EFFORTS.includes(cfg.reasoningEffort) ? cfg.reasoningEffort : 'low';
  const fallbacks = CLAUDE_FALLBACK_MODELS.some(m => cfg.model === m) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {};
  const r = await client.beta.messages.create({
    model: cfg.model,
    max_tokens: Math.max(4096, maxTokens),
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { effort },
    ...fallbacks,
  });
  if (r.stop_reason === 'refusal') throw new Error(`Claude declined this request${r.stop_details?.category ? ` (${r.stop_details.category})` : ''}`);
  const text = r.content
    .filter(b => b.type === 'text')
    .map(b => b.text)
    .join('');
  return {
    content: jsonIn(text),
    tin: (r.usage?.input_tokens || 0) + (r.usage?.cache_read_input_tokens || 0) + (r.usage?.cache_creation_input_tokens || 0),
    tout: r.usage?.output_tokens || 0,
  };
}
export const askAi = async (row, subject, text) => {
  const o = await aiCall(row, L.MAIL_SYSTEM, `<mail>\nSubject: ${L.maskPII(subject)}\n${L.maskPII(text).slice(0, 1500)}\n</mail>`, 300);
  const reading = L.parseReading(o.content);
  if (!reading) throw new Error('The answer was not in the expected shape');
  return { reading, tin: o.tin, tout: o.tout };
};
