import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { now } from '../db.js';
import { ROOT, app } from './app.js';

// also checks the database

// ---------- version: the commit this process started from, and the one checked out now ----------
// Reads .git directly (no process spawned per request). restart_needed = pulled but not restarted yet.
const gitHead = () => {
  try {
    const head = fs.readFileSync(path.join(ROOT, '.git/HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head; // detached, e.g. after a rollback checkout
    const ref = head.slice(5);
    try {
      return fs.readFileSync(path.join(ROOT, '.git', ref), 'utf8').trim();
    } catch {
      return (
        fs
          .readFileSync(path.join(ROOT, '.git/packed-refs'), 'utf8')
          .split('\n')
          .find(l => l.endsWith(' ' + ref))
          ?.split(' ')[0] || null
      );
    }
  } catch {
    return null;
  }
};
const RUNNING = (() => {
  let subject = null,
    committed_at = null;
  try {
    [subject, committed_at] = execFileSync('git', ['log', '-1', '--format=%s%n%cI'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n');
  } catch {
    /* not a git checkout */
  }
  return { commit: gitHead()?.slice(0, 7) ?? null, subject, committed_at, started_at: now() };
})();
app.get('/api/version', (_q, r) => {
  const on_disk = gitHead()?.slice(0, 7) ?? null;
  r.set('Cache-Control', 'no-store').json({ ...RUNNING, on_disk, restart_needed: !!on_disk && on_disk !== RUNNING.commit });
});
