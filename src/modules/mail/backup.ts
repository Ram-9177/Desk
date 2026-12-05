import { all, now, run } from '../../db.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as L from './mail-logic.ts';
import { HttpErr, S, bad, base, wrap } from './ctx.ts';
import { audit, getSet, json, putSet } from './setup.ts';
import { graph, mbox, token } from './graph.ts';
import { alert, needAdmin } from './access.ts';
import { drive, drivePutAt, rootPath } from './onedrive.ts';

/* ================= Backups to OneDrive (Settings, super admin): the database and the desk's photos, every night ================= */
// The desk's own backup (README) keeps copies on the same server; this sends them off it. A database copy (pg_dump) a night,
// kept N days; the photos folder mirrored (each photo sent once). It runs beside the mail work, never in its way.
const UPLOAD_DIR = process.env.UPLOAD_DIR || 'data/uploads';
const backupCfg = async () => ({
  on: false,
  at: '02:00',
  keep_days: 30,
  photos: true,
  folder: 'ONE Desk backups',
  ...json((await getSet('backup')) || '{}', {}),
});
const istNow = () => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date())
      .map(x => [x.type, x.value]),
  );
  return { day: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
};
let backingUp = false;
async function backupNow(reason = 'scheduled') {
  if (backingUp) return { ok: false, steps: [{ ok: false, text: 'A backup is already running' }] };
  backingUp = true;
  const steps: any[] = [],
    cfg = await backupCfg(),
    d = await drive(),
    day = istNow().day,
    started = now();
  const step = async (text, fn) => {
    if (steps.some(x => !x.ok)) return;
    try {
      const r = await fn();
      steps.push({ ok: true, text: typeof text === 'function' ? text(r) : text });
      return r;
    } catch (e) {
      steps.push({ ok: false, text: e.message });
    }
  };
  // the copy of the whole database waits for its upload in a folder only this server's own user can open (made for this run,
  // with a name nobody can guess or put there first), not as a readable file in the shared temp folder
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-backup-')),
    tmp = path.join(tmpDir, `onedesk-${day}.dump`);
  try {
    await step('OneDrive is connected', async () => {
      if (!d?.account) throw new Error('OneDrive is not connected: connect it on Mail → Settings first');
      await token();
    });
    const size = await step(
      sz => `Database copied (${(sz / 1048576).toFixed(1)} MB)`,
      () =>
        new Promise((ok, no) => {
          const pr = spawn(
            process.env.PG_DUMP || 'pg_dump',
            ['-Fc', '--no-owner', '-f', tmp, '--dbname', process.env.DATABASE_URL || 'postgres://localhost/onedesk'],
            { stdio: ['ignore', 'ignore', 'pipe'] },
          );
          let err = '';
          pr.stderr.on('data', x => (err += x));
          pr.on('error', (e: Obj) =>
            no(new Error(e.code === 'ENOENT' ? 'pg_dump is not installed on the server: sudo apt install postgresql-client' : e.message)),
          );
          pr.on('close', c => (c === 0 ? ok(fs.statSync(tmp).size) : no(new Error(`pg_dump failed: ${err.slice(0, 200)}`))));
        }),
    );
    await step(`Database copy saved to OneDrive: ${cfg.folder}/database/onedesk-${day}.dump`, () =>
      drivePutAt(d.account, `${cfg.folder}/database/onedesk-${day}.dump`, { file: tmp, size }, 'application/octet-stream', 'replace'),
    );
    if (cfg.photos)
      await step(
        n => (n ? `${n} new photo${n === 1 ? '' : 's'} saved` : 'Photos already up to date'),
        async () => {
          let n = 0;
          const done = new Map((await all('SELECT key, size_bytes FROM mail.backup_files')).map(r => [r.key, Number(r.size_bytes)]));
          for (const key of fs.existsSync(UPLOAD_DIR) ? fs.readdirSync(UPLOAD_DIR) : []) {
            const st = fs.statSync(path.join(UPLOAD_DIR, key));
            if (!st.isFile() || done.get(key) === st.size) continue;
            await drivePutAt(
              d.account,
              `${cfg.folder}/uploads/${key}`,
              st.size <= 4 * 1024 * 1024 ? fs.readFileSync(path.join(UPLOAD_DIR, key)) : { file: path.join(UPLOAD_DIR, key), size: st.size },
              'application/octet-stream',
              'replace',
            );
            await run(
              'INSERT INTO mail.backup_files (key, size_bytes, uploaded_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET size_bytes=excluded.size_bytes, uploaded_at=excluded.uploaded_at',
              key,
              st.size,
              now(),
            );
            n++;
          }
          return n;
        },
      );
    await step(
      n => (n ? `${n} copy older than ${cfg.keep_days} days removed` : `Copies kept for ${cfg.keep_days} days`),
      async () => {
        const cut = new Date(Date.now() - cfg.keep_days * 864e5).toISOString().slice(0, 10);
        let n = 0;
        const list = await graph('GET', `${rootPath(d.account, `${cfg.folder}/database`)}:/children?$select=id,name&$top=999`).catch(e => {
          if (e.status === 404) return { value: [] };
          throw e;
        });
        for (const it of list.value || []) {
          const m = /^onedesk-(\d{4}-\d{2}-\d{2})\.dump$/.exec(it.name);
          if (m && m[1] < cut) {
            await graph('DELETE', `${mbox(d.account)}/drive/items/${encodeURIComponent(it.id)}`);
            n++;
          }
        }
        return n;
      },
    );
  } finally {
    fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    backingUp = false;
  }
  const res = { ok: steps.every(x => x.ok), steps, at: now(), started, day, reason };
  await putSet('backup_last', JSON.stringify(res));
  if (!res.ok) {
    const admins = (await all("SELECT id FROM users WHERE role='super_admin' AND is_active=1")).map(r => r.id),
      bad_ = steps.find(x => !x.ok);
    await alert(
      null,
      admins,
      'mail_backup_failed',
      "[ONE Desk] Last night's backup to OneDrive failed",
      [`The backup did not finish: ${bad_?.text}`, 'It is tried again within the hour. "Back up now" on Mail → Settings tries at once.'],
      `${base()}/#/c/mail/settings`,
    );
  }
  return res;
}
// checked with the other background rounds: due once a day at the set time; a failed one is tried again an hour later (3 tries a day)
export async function backupDue() {
  const cfg = await backupCfg();
  if (!cfg.on || backingUp) return;
  const n = istNow(),
    last = json((await getSet('backup_last')) || 'null', null),
    tries = json((await getSet('backup_tries')) || '{}', {});
  if (n.hm < cfg.at || (last?.day === n.day && last.ok)) return;
  if (tries.day === n.day && (tries.n >= 3 || Date.now() - Date.parse(tries.at) < 3600e3)) return;
  await putSet('backup_tries', JSON.stringify({ day: n.day, n: (tries.day === n.day ? tries.n : 0) + 1, at: now() }));
  backupNow().catch(e => console.error('backup', e.message));
}

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  S.get(
    '/maildesk/backup',
    wrap(async req => {
      await needAdmin(req);
      return { ...(await backupCfg()), last: json((await getSet('backup_last')) || 'null', null), running: backingUp, drive: !!(await drive())?.account };
    }),
  );
  S.put(
    '/maildesk/backup',
    wrap(async req => {
      await needAdmin(req);
      const b = req.body || {},
        cur = await backupCfg();
      const v = {
        on: 'on' in b ? !!b.on : cur.on,
        at: 'at' in b ? String(b.at) : cur.at,
        keep_days: 'keep_days' in b ? Number(b.keep_days) : cur.keep_days,
        photos: 'photos' in b ? !!b.photos : cur.photos,
        folder: 'folder' in b ? L.safeName(b.folder) : cur.folder,
      };
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v.at)) throw bad('Time: HH:MM, e.g. 02:00');
      if (!(Number.isInteger(v.keep_days) && v.keep_days >= 1 && v.keep_days <= 365)) throw bad('Keep copies: 1 to 365 days');
      if (v.on && !(await drive())?.account) throw bad('Connect OneDrive first (the card above)');
      await putSet('backup', JSON.stringify(v));
      audit(req, 'setting_change', 'backup', null, v);
      return v;
    }),
  );
  S.post(
    '/maildesk/backup/run',
    wrap(async req => {
      await needAdmin(req);
      if (backingUp) throw new HttpErr(409, 'RUNNING', 'A backup is already running');
      backupNow('by hand').catch(e => console.error('backup', e.message));
      audit(req, 'backup_now', 'backup', null);
      return { started: true };
    }),
  );
}
