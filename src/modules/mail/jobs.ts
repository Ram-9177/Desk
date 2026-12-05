import { all, now, one, run, tx, uid } from '../../db.ts';
import { campusOn } from '../../../public/shared.js';
import { MAIL_ON } from './core.ts';
import { tenantRow } from './ctx.ts';
import { FAST, GRAPH, env, json, notifyUrl } from './setup.ts';
import { clientState, graph, graphReady, mbox } from './graph.ts';
import { ingest } from './ingest.ts';
import { applicant } from './hr.ts';
import { keepAttachments } from './attachments.ts';
import { deliver } from './apps.ts';
import { recover, sendDue } from './send.ts';
import { backupDue } from './backup.ts';
import { slaTick } from './sla.ts';

/* ================= jobs (in this process, from Postgres) ================= */
export const enqueue = (kind, payload, dedupe_key = null, delayMs = 0) =>
  run(
    `INSERT INTO mail.jobs (id, kind, payload, dedupe_key, run_after, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`,
    uid(),
    kind,
    JSON.stringify(payload),
    dedupe_key,
    new Date(Date.now() + delayMs).toISOString(),
    now(),
  );
async function catchup(ch) {
  // anything a missed notification left behind (a restart, a network blip): read the inbox since the last sync
  const since = ch.last_synced_at || new Date(Date.now() - 864e5).toISOString(),
    started = now();
  let url = `${mbox(ch.address)}/mailFolders/inbox/messages?$select=id,receivedDateTime&$orderby=receivedDateTime asc&$top=50&$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}`;
  let last = null;
  for (let page = 0; url && page < 20; page++) {
    const r = await graph('GET', url);
    for (const m of r.value || []) {
      last = m.receivedDateTime || last;
      if (!(await one('SELECT 1 x FROM mail.inbound_emails WHERE provider_message_id=?', m.id)))
        await enqueue('ingest', { channel_id: ch.id, message_id: m.id }, `ingest:${m.id}`);
    }
    url = r['@odata.nextLink'] ? r['@odata.nextLink'].replace(GRAPH, '') : null;
  }
  // more than 1000 waiting: carry on from the last one read in the next round (nothing is skipped); otherwise up to now, with a little overlap
  const upTo = url && last ? last : new Date(Date.parse(started) - 5 * 60e3).toISOString();
  await run('UPDATE mail.channels SET last_synced_at=?, last_error=NULL WHERE id=?', upTo, ch.id);
  if (url && last)
    await run('UPDATE mail.jobs SET dedupe_key=NULL WHERE dedupe_key=?', `catchup:${ch.id}`).then(() =>
      enqueue('catchup', { channel_id: ch.id }, `catchup:${ch.id}:more`, 1000),
    );
}
async function runJob(j) {
  if (j.kind === 'plugin') return deliver(json(j.payload, {}));
  const p = json(j.payload, {}),
    ch = p.channel_id && (await one('SELECT * FROM mail.channels WHERE id=?', p.channel_id));
  if (!ch || ch.mode === 'off') return;
  const tn = await tenantRow(ch.tenant_id);
  if (!tn?.is_active || !campusOn(tn, 'mail')) return; // a campus switched off, or its Mail desk off: its mailboxes rest too
  if (j.kind === 'ingest') return ingest(ch, p.message_id);
  if (j.kind === 'catchup') return catchup(ch);
  if (j.kind === 'hr') return applicant(ch, p);
  if (j.kind === 'files') return keepAttachments(ch, p);
}
// several workers read mail at the same time (MAIL_WORKERS, default 6): a burst of mail reaches the officers in minutes, not
// an hour. Each job is taken by one worker only (SKIP LOCKED); two mails of one conversation still make one thread (ingest locks it).
let WORKERS; // set in register() below, in the original order

let busy = 0;
export async function work() {
  const n = WORKERS - busy;
  if (n <= 0) return;
  busy += n;
  await Promise.all(
    Array.from({ length: n }, () =>
      workLane().finally(() => {
        busy--;
      }),
    ),
  );
}
async function workLane() {
  try {
    for (let i = 0; i < 100; i++) {
      const j = await tx(async () => {
        const r = await one("SELECT * FROM mail.jobs WHERE state='queued' AND run_after<=? ORDER BY run_after LIMIT 1 FOR UPDATE SKIP LOCKED", now());
        if (r) await run("UPDATE mail.jobs SET state='running', attempts=attempts+1, run_after=? WHERE id=?", now(), r.id);
        return r;
      });
      if (!j) break;
      try {
        await runJob(j);
        await run("UPDATE mail.jobs SET state='done', finished_at=?, dedupe_key=NULL WHERE id=?", now(), j.id);
      } catch (e) {
        const final = j.attempts + 1 >= 5;
        await run(
          'UPDATE mail.jobs SET state=?, last_error=?, run_after=?, finished_at=?, dedupe_key=? WHERE id=?',
          final ? 'failed' : 'queued',
          String(e.message).slice(0, 500),
          new Date(Date.now() + 30e3 * 2 ** j.attempts).toISOString(),
          final ? now() : null,
          final ? null : j.dedupe_key,
          j.id,
        );
        if (j.kind === 'catchup' || final)
          await run('UPDATE mail.channels SET last_error=? WHERE id=?', String(e.message).slice(0, 300), json(j.payload, {}).channel_id);
        console.error('mail job', j.kind, e.message);
      }
    }
  } catch (e) {
    console.error('mail worker', e.message);
  }
}
// Graph subscription per mailbox in shadow or live mode: made when switched on, renewed a day before it runs out
let subbing; // set in register() below, in the original order
// one subscription change per mailbox at a time (switching on and the background round could both make one)
export async function subscribe(ch) {
  if (!graphReady() || subbing.has(ch.id)) return;
  subbing.add(ch.id);
  try {
    await subscribeNow((await one('SELECT * FROM mail.channels WHERE id=?', ch.id)) || ch);
  } finally {
    subbing.delete(ch.id);
  }
}
async function subscribeNow(ch) {
  const exp = new Date(Date.now() + 2.5 * 864e5).toISOString();
  try {
    if (ch.graph_sub_id) {
      try {
        await graph('PATCH', `/subscriptions/${encodeURIComponent(ch.graph_sub_id)}`, { expirationDateTime: exp });
        return run('UPDATE mail.channels SET sub_expires_at=?, last_error=NULL WHERE id=?', exp, ch.id);
      } catch (e) {
        console.warn('mail renew failed, making a new subscription', ch.address, e.message);
        await graph('DELETE', `/subscriptions/${encodeURIComponent(ch.graph_sub_id)}`).catch(() => {});
      }
    }
    const s = await graph('POST', '/subscriptions', {
      changeType: 'created',
      notificationUrl: notifyUrl(),
      resource: `users/${ch.address}/mailFolders('inbox')/messages`,
      expirationDateTime: exp,
      clientState,
    });
    await run('UPDATE mail.channels SET graph_sub_id=?, sub_expires_at=?, last_error=NULL WHERE id=?', s.id, s.expirationDateTime || exp, ch.id);
  } catch (e) {
    await run('UPDATE mail.channels SET last_error=? WHERE id=?', String(e.message).slice(0, 300), ch.id);
    console.error('mail subscribe', ch.address, e.message);
  }
}
export async function unsubscribe(ch) {
  if (ch.graph_sub_id && graphReady())
    await graph('DELETE', `/subscriptions/${encodeURIComponent(ch.graph_sub_id)}`).catch(e => console.warn('mail unsubscribe', e.message));
  await run('UPDATE mail.channels SET graph_sub_id=NULL, sub_expires_at=NULL WHERE id=?', ch.id);
}
async function housekeeping() {
  try {
    await recover(15 * 60e3);
    await backupDue().catch(e => console.error('mail backup check', e.message));
    for (const ch of await all(
      `SELECT c.* FROM mail.channels c JOIN tenants n ON n.id=c.tenant_id AND n.is_active=1 AND ${MAIL_ON} WHERE c.mode IN ('shadow','live')`,
    )) {
      if (!ch.sub_expires_at || Date.parse(ch.sub_expires_at) < Date.now() + 864e5) await subscribe(ch);
      if (graphReady()) await enqueue('catchup', { channel_id: ch.id }, `catchup:${ch.id}`);
    }
    await run("DELETE FROM mail.jobs WHERE state='done' AND finished_at<?", new Date(Date.now() - 7 * 864e5).toISOString());
  } catch (e) {
    console.error('mail housekeeping', e.message);
  }
}
let T; // set in register() below, in the original order

export const safe = fn => () =>
  Promise.resolve()
    .then(fn)
    .catch(e => console.error('mail timer', e.message));

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  // several workers read mail at the same time (MAIL_WORKERS, default 6): a burst of mail reaches the officers in minutes, not
  // an hour. Each job is taken by one worker only (SKIP LOCKED); two mails of one conversation still make one thread (ingest locks it).
  WORKERS = Math.max(1, Math.min(16, Math.floor(Number(env.MAIL_WORKERS) || 6)));
  // Graph subscription per mailbox in shadow or live mode: made when switched on, renewed a day before it runs out
  subbing = new Set<any>();
  T = FAST ? { work: 300, sla: 1000, house: 3000 } : { work: 2000, sla: 60e3, house: 5 * 60e3 }; // a slip here never stops the server
  setInterval(safe(work), T.work).unref();
  setInterval(safe(sendDue), FAST ? 300 : 2000).unref(); // replies never wait behind a long batch of new mail
  setInterval(() => slaTick().catch(e => console.error('mail sla tick', e.message)), T.sla).unref();
  setInterval(safe(housekeeping), T.house).unref();
  setTimeout(safe(housekeeping), FAST ? 500 : 15e3).unref();
}
