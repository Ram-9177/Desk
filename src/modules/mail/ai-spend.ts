import { all, now, one, run } from '../../db.ts';
import * as L from './mail-logic.ts';
import { base } from './ctx.ts';
import { getSet, json, putSet } from './setup.ts';
import { aiCall, usage } from './ai-call.ts';
import { alert } from './access.ts';

// ---- the monthly AI budget (Settings → AI budget): a total, split across the mailboxes; each use is priced and counted ----
export const month = () => now().slice(0, 7);
export const budget = async () => ({
  monthly_usd: 0,
  split: 'equal',
  shares: {},
  warn_pct: 80,
  features: { sort: true, draft: true, check: true },
  ...json((await getSet('ai_budget')) || '{}', {}),
});
const costOf = (row, tin, tout) => {
  const c = json(row.config, {});
  return ((Number(c.priceIn) || 0) * tin) / 1e6 + ((Number(c.priceOut) || 0) * tout) / 1e6;
};
export const spentMonth = async (chId?) =>
  Number(
    (
      await one(
        `SELECT coalesce(sum(cost_usd),0) s FROM mail.ai_spend WHERE month=?${chId === undefined ? '' : ' AND channel_id=?'}`,
        month(),
        ...(chId === undefined ? [] : [chId]),
      )
    ).s,
  );
export async function boxLimit(b, chId) {
  if (!(b.monthly_usd > 0)) return null; // no total set: no limit
  if (b.split === 'custom') {
    const v = b.shares?.[chId];
    return v === undefined || v === null || v === '' ? null : Number(v);
  } // blank: only the total applies
  const n = (await one("SELECT count(*)::int n FROM mail.channels WHERE mode IN ('shadow','live')")).n;
  return b.monthly_usd / Math.max(1, n);
}
async function budgetState(chId) {
  const b = await budget(),
    total = await spentMonth(),
    lim = await boxLimit(b, chId),
    mine = chId ? await spentMonth(chId) : 0;
  if (b.monthly_usd > 0 && total >= b.monthly_usd)
    return { allowed: false, why: `This month's AI budget ($${b.monthly_usd}) is used up; it starts again next month` };
  if (lim !== null && chId && mine >= lim) return { allowed: false, why: `This mailbox's share of the AI budget ($${lim.toFixed(2)}) is used up this month` };
  return { allowed: true, total: { limit: b.monthly_usd || null, spent: total }, box: { limit: lim, spent: mine } };
}
async function spend(chId, row, purpose, tin, tout) {
  const cost = costOf(row, tin, tout);
  await run(
    `INSERT INTO mail.ai_spend (month, channel_id, provider, purpose, calls, tokens_in, tokens_out, cost_usd) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT (month, channel_id, provider, purpose) DO UPDATE SET calls=mail.ai_spend.calls+1, tokens_in=mail.ai_spend.tokens_in+excluded.tokens_in,
      tokens_out=mail.ai_spend.tokens_out+excluded.tokens_out, cost_usd=mail.ai_spend.cost_usd+excluded.cost_usd`,
    month(),
    chId || '',
    row.name,
    purpose,
    tin,
    tout,
    cost,
  );
  await usage(row.name, { tin, tout });
  budgetWarn(chId).catch(e => console.error('mail ai budget warn', e.message));
  return cost;
}
// once a month each: a note to the super admins when the total, or a mailbox's share, passes the warning mark
async function budgetWarn(chId) {
  const b = await budget();
  if (!(b.monthly_usd > 0)) return;
  const total = await spentMonth(),
    lim = await boxLimit(b, chId),
    mine = chId ? await spentMonth(chId) : 0,
    pct = (b.warn_pct || 80) / 100;
  const ch = chId && (await one('SELECT address, tenant_id FROM mail.channels WHERE id=?', chId)),
    admins = (await all("SELECT id FROM users WHERE role='super_admin' AND is_active=1")).map(r => r.id);
  const once = async (key, lines) => {
    if (await getSet(key)) return;
    await putSet(key, now());
    await alert(ch?.tenant_id || null, admins, 'mail_ai_budget', `[ONE Desk] AI budget: ${lines[0]}`, lines, `${base()}/#/c/mail/settings`);
  };
  if (total >= b.monthly_usd * pct)
    await once(`ai_warned:${month()}:total`, [
      `$${total.toFixed(2)} of this month's $${b.monthly_usd} is used (${Math.round((100 * total) / b.monthly_usd)} %).`,
      'At 100 % the AI pauses until next month: mail is still sorted by the rules (the rest waits in Review) and replies are written without drafts.',
    ]);
  if (lim && ch && mine >= lim * pct)
    await once(`ai_warned:${month()}:${chId}`, [
      `${ch.address} has used $${mine.toFixed(2)} of its $${lim.toFixed(2)} share this month.`,
      'Raise its share on Mail → Settings → AI budget if needed.',
    ]);
}
// every AI use goes through here: is it switched on, is there budget, then the providers in order; the cost is counted per mailbox
export async function aiRun(chId, purpose, system, user, maxTokens, parse) {
  const b = await budget();
  if (b.features?.[purpose] === false) return { off: 'Switched off on Mail → Settings → AI budget' };
  const st = await budgetState(chId);
  if (!st.allowed) return { off: st.why };
  const rows = await all("SELECT * FROM mail.integrations WHERE kind='ai' AND active=1 ORDER BY priority, created_at");
  if (!rows.length) return { off: 'No AI provider is set up' };
  for (const row of rows) {
    try {
      const o = await aiCall(row, system, user, maxTokens),
        value = parse(o.content);
      if (!value) throw new Error('The answer was not in the expected shape');
      const cost = await spend(chId, row, purpose, o.tin, o.tout);
      return { value, provider: row.name, cost };
    } catch (e) {
      console.warn(`mail ai (${purpose}): ${row.name} failed, trying the next one:`, e.message);
      await usage(row.name, { fail: 1 }).catch(() => {});
    }
  }
  return { off: 'The AI providers did not answer' };
}
export async function readMail(ch, subject, text) {
  const r = await aiRun(
    ch.id,
    'sort',
    L.MAIL_SYSTEM,
    `<mail>\nSubject: ${L.maskPII(subject)}\n${L.maskPII(text).slice(0, 1500)}\n</mail>`,
    300,
    L.parseReading,
  );
  return r.value ? { reading: r.value, provider: r.provider } : null; // switched off, over budget or failed: the rules decide, else Review
}
export const aiReady = async chId => {
  const b = await budget(),
    st = await budgetState(chId),
    any = !!(await one("SELECT 1 x FROM mail.integrations WHERE kind='ai' AND active=1 LIMIT 1"));
  return {
    draft: any && st.allowed && b.features?.draft !== false,
    check: any && st.allowed && b.features?.check !== false,
    why: !any ? 'No AI provider is set up' : st.allowed ? null : st.why,
  };
};
