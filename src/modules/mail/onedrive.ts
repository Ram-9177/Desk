import fs from 'node:fs';
import { now, one, run } from '../../db.ts';
import * as L from './mail-logic.ts';
import { HttpErr, S, bad, wrap } from './ctx.ts';
import { GRAPH, KEY, audit, getSet, json, notifyUrl, putSet, str } from './setup.ts';
import { dropToken, graph, loadMs, mbox, ms, token } from './graph.ts';
import { needAdmin } from './access.ts';

/* ================= Connections (super admin, on screen): Microsoft 365 and OneDrive ================= */
// OneDrive: one account's OneDrive (e.g. hr@) holds the resumes and CVs, in one folder; files are read through ONE Desk, never shared publicly
export const drive = async () => {
  const v = await getSet('onedrive');
  return v ? json(v, null) : null;
};
const drivePath = (d, rel?) =>
  `${mbox(d.account)}/drive/root:/${[d.folder, ...String(rel || '').split('/')].filter(Boolean).map(encodeURIComponent).join('/')}`;
async function ensureFolder(d) {
  try {
    return await graph('GET', `${drivePath(d)}?$select=id,name,webUrl`);
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  let parent = `${mbox(d.account)}/drive/root`,
    made = null;
  for (const part of d.folder.split('/').filter(Boolean)) {
    try {
      made = await graph('POST', `${parent}/children`, { name: part, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' });
    } catch (e) {
      if (e.status !== 409) throw e;
      made = await graph('GET', `${parent}:/${encodeURIComponent(part)}?$select=id`).catch(() =>
        graph('GET', `${parent}/children?$filter=name eq '${part.replace(/'/g, "''")}'`).then(r => r.value?.[0]),
      );
    }
    parent = `${mbox(d.account)}/drive/items/${made.id}`;
  }
  return made;
}
// put a file in the folder (small files; resumes are well under 4 MB): returns its OneDrive item id
export async function storePut(rel, buf, mime) {
  const d = await drive();
  if (!d?.account) throw new HttpErr(503, 'DRIVE_NOT_SET', 'OneDrive is not connected yet: a super admin connects it on Mail → Settings');
  const r = await drivePutAt(d.account, `${d.folder}/${rel}`, buf, mime, 'rename');
  return { externalId: r.id, path: `${d.folder}/${rel}`, size: r.size };
}
// put a file at a path in the account's OneDrive (folders are made as needed): up to 4 MB in one go, larger ones in 10 MB pieces.
// src: a Buffer, or { file, size } on this server's disk (a database copy can be large: it is read piece by piece, never held whole)
export const rootPath = (account, full) => `${mbox(account)}/drive/root:/${String(full).split('/').filter(Boolean).map(encodeURIComponent).join('/')}`;
export async function drivePutAt(account, full, src, mime, conflict = 'replace') {
  const size = Buffer.isBuffer(src) ? src.length : src.size;
  if (Buffer.isBuffer(src) && size <= 4 * 1024 * 1024) {
    const r = await fetch(`${GRAPH}${rootPath(account, full)}:/content?@microsoft.graph.conflictBehavior=${conflict}`, {
      method: 'PUT',
      signal: AbortSignal.timeout(120000),
      headers: { authorization: 'Bearer ' + (await token()), 'content-type': mime || 'application/octet-stream' },
      body: src as any, // a Buffer here (checked above)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(`OneDrive: ${j.error?.message || r.status}`), { status: r.status });
    return j;
  }
  const sess = await graph('POST', `${rootPath(account, full)}:/createUploadSession`, { item: { '@microsoft.graph.conflictBehavior': conflict } });
  const PIECE = 32 * 327680,
    fh = Buffer.isBuffer(src) ? null : await fs.promises.open(src.file, 'r'); // 10 MB, a multiple of 320 KB as OneDrive asks
  try {
    for (let at = 0; at < size; at += PIECE) {
      const n = Math.min(PIECE, size - at),
        piece = fh ? Buffer.alloc(n) : src.subarray(at, at + n);
      if (fh) await fh.read(piece, 0, n, at);
      const r = await fetch(sess.uploadUrl, {
        method: 'PUT',
        signal: AbortSignal.timeout(300000),
        headers: { 'content-length': String(n), 'content-range': `bytes ${at}-${at + n - 1}/${size}` },
        body: piece,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        fetch(sess.uploadUrl, { method: 'DELETE' }).catch(() => {});
        throw Object.assign(new Error(`OneDrive: ${j.error?.message || r.status}`), { status: r.status });
      }
      if (at + n >= size) return j;
    }
  } finally {
    await fh?.close();
  }
}
export const storeRemove = id => drive().then(d => graph('DELETE', `${mbox(d.account)}/drive/items/${encodeURIComponent(id)}`));
const msOut = async () => {
  const t = json((await getSet('ms365_test')) || 'null', null);
  return {
    connected: !!ms,
    source: ms?.source || null,
    tenant_id: ms?.tenantId || '',
    client_id: ms?.clientId || '',
    has_secret: !!ms?.clientSecret,
    notify_url: notifyUrl(),
    last_test: t,
  };
};
const driveOut = async () => {
  const d = await drive();
  return d
    ? {
        connected: !!d.account,
        account: d.account,
        folder: d.folder,
        files_folder: d.files_folder || 'Mail files',
        web_url: d.web_url || null,
        last_test: d.last_test || null,
      }
    : { connected: false };
};
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  S.get(
    '/maildesk/connections',
    wrap(async req => {
      await needAdmin(req);
      return {
        ms365: await msOut(),
        onedrive: await driveOut(),
        permissions: {
          mail: ['Mail.ReadWrite', 'Mail.Send'],
          onedrive: ['Files.ReadWrite.All'],
        },
      };
    }),
  );
  S.put(
    '/maildesk/connections/ms365',
    wrap(async req => {
      await needAdmin(req);
      const b = req.body || {},
        cur = ms?.source === 'app' ? ms : {};
      const tenantId = str(b.tenant_id, 64),
        clientId = str(b.client_id, 64),
        clientSecret = str(b.client_secret, 400) || cur.clientSecret;
      if (!GUID.test(tenantId)) throw bad("Directory (tenant) ID: the 36-character ID on the app's Overview page in Entra");
      if (!GUID.test(clientId)) throw bad("Application (client) ID: the 36-character ID on the app's Overview page in Entra");
      if (!clientSecret) throw bad('Client secret: the Value of a secret under Certificates & secrets (not its Secret ID)');
      await putSet('ms365', L.seal(KEY, { tenantId, clientId, clientSecret }));
      await run("DELETE FROM mail.settings WHERE key='ms365_test'");
      await loadMs();
      audit(req, 'key_replace', 'connection', 'ms365', { tenant_id: tenantId, client_id: clientId });
      return msOut();
    }),
  );
  S.delete(
    '/maildesk/connections/ms365',
    wrap(async req => {
      await needAdmin(req);
      await run("DELETE FROM mail.settings WHERE key IN ('ms365','ms365_test')");
      await loadMs();
      audit(req, 'setting_change', 'connection', 'ms365', { disconnected: true });
      return msOut();
    }),
  );
  S.post(
    '/maildesk/connections/ms365/test',
    wrap(async req => {
      await needAdmin(req);
      const steps: any[] = [];
      try {
        dropToken();
        await token();
        steps.push({ ok: true, text: 'Signed in to Microsoft 365 with the app' });
      } catch (e) {
        steps.push({ ok: false, text: e.message });
      }
      const box =
        str(req.body?.mailbox, 320).toLowerCase() ||
        (await one('SELECT address FROM mail.channels WHERE tenant_id=? ORDER BY created_at LIMIT 1', req.tenantId))?.address;
      if (steps[0].ok && box) {
        try {
          const r = await graph('GET', `${mbox(box)}/mailFolders/inbox?$select=totalItemCount,unreadItemCount`);
          steps.push({ ok: true, text: `Read the inbox of ${box}: ${r.totalItemCount ?? '?'} mails (Mail.ReadWrite works)` });
        } catch (e) {
          steps.push({
            ok: false,
            text: `${box}: ${e.status === 403 ? 'access denied. Add Mail.ReadWrite and Mail.Send (Application) and click Grant admin consent; if mail access is limited to some mailboxes, include this one' : e.status === 404 ? 'no such mailbox in this Microsoft 365' : e.message}`,
          });
        }
      }
      const res = { ok: steps.every(x => x.ok), steps, at: now() };
      await putSet('ms365_test', JSON.stringify(res));
      return res;
    }),
  );
  S.put(
    '/maildesk/connections/onedrive',
    wrap(async req => {
      await needAdmin(req);
      const b = req.body || {},
        account = str(b.account, 320).toLowerCase(),
        folder = str(b.folder, 200).replace(/^\/+|\/+$/g, '') || 'Resumes';
      if (!L.isEmail(account)) throw bad('OneDrive account: the email of the account whose OneDrive keeps the files, e.g. hr@smru.edu.in');
      if (/[\\:*?"<>|#%]|\.\./.test(folder)) throw bad('Folder: letters, numbers, spaces and / only');
      const files_folder = L.safeName(b.files_folder || 'Mail files');
      await putSet('onedrive', JSON.stringify({ account, folder, files_folder }));
      audit(req, 'setting_change', 'connection', 'onedrive', { account, folder, files_folder });
      return driveOut();
    }),
  );
  S.delete(
    '/maildesk/connections/onedrive',
    wrap(async req => {
      await needAdmin(req);
      await run("DELETE FROM mail.settings WHERE key='onedrive'");
      audit(req, 'setting_change', 'connection', 'onedrive', { disconnected: true });
      return driveOut();
    }),
  );
  S.post(
    '/maildesk/connections/onedrive/test',
    wrap(async req => {
      await needAdmin(req);
      const d = await drive();
      if (!d?.account) throw bad('Save the OneDrive account first');
      const steps: any[] = [];
      const step = async (text, fn, why) => {
        if (steps.some(x => !x.ok)) return;
        try {
          const r = await fn();
          steps.push({ ok: true, text: typeof text === 'function' ? text(r) : text });
          return r;
        } catch (e) {
          steps.push({ ok: false, text: why(e) });
        }
      };
      const denied = e =>
        e.status === 403 || e.status === 401 ? 'access denied. Add Files.ReadWrite.All (Application) to the app and click Grant admin consent' : e.message;
      await step(
        r => `Opened the OneDrive of ${d.account}${r?.quota?.remaining ? ` (${Math.round(r.quota.remaining / 1073741824)} GB free)` : ''}`,
        () => graph('GET', `${mbox(d.account)}/drive?$select=id,quota`),
        e => (e.status === 404 ? `${d.account} has no OneDrive yet: sign in once at office.com with that account, or check the address` : denied(e)),
      );
      const f = await step(`Folder "${d.folder}" is ready`, () => ensureFolder(d), denied);
      const put = await step('Saved a test file', () => storePut('.onedesk-test.txt', Buffer.from(`ONE Desk test ${now()}`), 'text/plain'), denied);
      await step('Removed the test file', () => storeRemove(put.externalId), denied);
      const res = { ok: steps.every(x => x.ok), steps, at: now() };
      await putSet('onedrive', JSON.stringify({ ...d, web_url: f?.webUrl || d.web_url || null, last_test: res }));
      return res;
    }),
  );
  void storePut;
}
