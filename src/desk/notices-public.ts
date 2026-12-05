import { all, now, one, run } from '../db.ts';
import { campusOn } from '../../public/shared.js';
import fs from 'node:fs';
import path from 'node:path';
import { SHOWN } from '../lib/images.ts';
import { OPEN_TEAM, tenantBySlug, tenantRow } from './domain.ts';
import { UUID, mw, notFound, wrap } from '../core/http.ts';
import { P } from './public.ts';
import { allow } from '../core/auth.ts';
import { UPLOAD_DIR, app } from '../core/app.ts';

// ---------- notice board (public side) ----------
// A notice belongs to a team (service) or the whole campus. Live = published, started, not ended, not deleted, and its
// team is still on the portal (a deactivated team's notices are kept, but students don't see them).
export const NOTICE_AUD = ['all', 'student', 'faculty', 'staff', 'parent', 'visitor'];
const isNotice = n => `coalesce(${n}.kind,'notice')='notice'`,
  isPolicy = n => `${n}.kind='policy'`;
export const liveNotice =
  n => `${n}.deleted_at IS NULL AND ${n}.status='published' AND (${n}.starts_at IS NULL OR ${n}.starts_at<=?) AND (${n}.ends_at IS NULL OR ${n}.ends_at>?)
  AND (${n}.service_id IS NULL OR EXISTS (SELECT 1 FROM services sv WHERE sv.id=${n}.service_id AND ${OPEN_TEAM('sv')}))`;
const NOTICE_ORDER = n => `${n}.important DESC, coalesce(${n}.starts_at, ${n}.published_at, ${n}.created_at) DESC`; // important first, then the newest (by when it went up, not when it was drafted)
const noticeFor = q => (NOTICE_AUD.includes(q) && q !== 'all' ? q : null); // "I'm a student": notices for everyone plus that group
// What the public sees of each notice, with its files (one query for all of them). Students see which team posted it,
// never the staff member's name; the team's own pages (staff = true) show the person.
export const noticesOut = async (rows, staff = false) => {
  if (!rows.length) return [];
  const files = await all(
    'SELECT notice_id, file_name, mime_type, size_bytes, storage_key FROM notice_files WHERE notice_id = ANY(?::text[]) ORDER BY created_at',
    rows.map(r => r.id),
  );
  return rows.map(n => ({
    id: n.id,
    kind: n.kind || 'notice',
    title: n.title,
    body: n.body,
    audience: n.audience,
    important: !!n.important,
    starts_at: n.starts_at,
    ends_at: n.ends_at,
    team: n.team || 'Whole campus',
    team_code: n.team_code || null,
    service_id: n.service_id,
    posted_by: staff ? n.created_by_name : n.team ? `${n.team} team` : 'Campus administration',
    created_at: n.created_at,
    published_at: n.published_at,
    files: files
      .filter(f => f.notice_id === n.id)
      .map(f => ({
        name: f.file_name,
        type: f.mime_type,
        size: f.size_bytes,
        key: f.storage_key,
        url: staff ? `/api/notices/${n.id}/files/${f.storage_key}` : `/api/notice-files/${f.storage_key}`,
      })),
  }));
};
// the board: every live notice of the campus (optionally only those for one group of people), important first
P.get(
  '/:slug/notices',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      n = now(),
      aud = noticeFor(req.query.for);
    if (!campusOn(tn, 'notices')) return []; // Notice board switched off for this campus
    const rows = await all(
      `SELECT x.*, s.name team FROM notices x LEFT JOIN services s ON s.id=x.service_id WHERE x.tenant_id=? AND ${isNotice('x')} AND ${liveNotice('x')}${aud ? " AND x.audience IN ('all', ?)" : ''}
    ORDER BY ${NOTICE_ORDER('x')} LIMIT 100`,
      tn.id,
      n,
      n,
      ...(aud ? [aud] : []),
    );
    return noticesOut(rows);
  }),
);
// before raising a ticket for a team: its live notices (a sub-team also shows its main team's), for this kind of requester
P.get(
  '/:slug/notices/for/:serviceId',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      n = now();
    if (!campusOn(tn, 'notices')) return [];
    const sv = UUID.test(req.params.serviceId)
      ? await one(`SELECT id, parent_id FROM services s WHERE s.id=? AND s.tenant_id=? AND ${OPEN_TEAM('s')}`, req.params.serviceId, tn.id)
      : null;
    if (!sv) return [];
    const aud = noticeFor(req.query.for); // "I'm a student": notices for everyone and for students
    const rows = await all(
      `SELECT x.*, s.name team FROM notices x LEFT JOIN services s ON s.id=x.service_id WHERE x.tenant_id=? AND x.service_id IN (?, ?) AND ${isNotice('x')} AND ${liveNotice('x')}${aud ? " AND x.audience IN ('all', ?)" : ''}
    ORDER BY ${NOTICE_ORDER('x')} LIMIT 11`,
      tn.id,
      sv.id,
      sv.parent_id || sv.id,
      n,
      n,
      ...(aud ? [aud] : []),
    ); // the pop-up shows 10; the 11th only tells it that there are more
    return noticesOut(rows);
  }),
);
// a team's policies (its own, its main team's and the campus's), shown on the raise form; ?for=student narrows by group
P.get(
  '/:slug/policies/for/:serviceId',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      n = now();
    if (!campusOn(tn, 'policies')) return [];
    const sv = UUID.test(req.params.serviceId)
      ? await one(`SELECT id, parent_id FROM services s WHERE s.id=? AND s.tenant_id=? AND ${OPEN_TEAM('s')}`, req.params.serviceId, tn.id)
      : null;
    if (!sv) return [];
    const aud = noticeFor(req.query.for);
    const rows = await all(
      `SELECT x.*, s.name team FROM notices x LEFT JOIN services s ON s.id=x.service_id WHERE x.tenant_id=? AND (x.service_id IN (?, ?) OR x.service_id IS NULL) AND ${isPolicy('x')} AND ${liveNotice('x')}${aud ? " AND x.audience IN ('all', ?)" : ''}
    ORDER BY (x.service_id IS NULL), x.title LIMIT 30`,
      tn.id,
      sv.id,
      sv.parent_id || sv.id,
      n,
      n,
      ...(aud ? [aud] : []),
    );
    return noticesOut(rows);
  }),
);
P.get(
  '/:slug/notices/:id',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      n = now();
    const r = UUID.test(req.params.id)
      ? await one(
          `SELECT x.*, s.name team, s.code team_code FROM notices x LEFT JOIN services s ON s.id=x.service_id WHERE x.id=? AND x.tenant_id=? AND ${liveNotice('x')}`,
          req.params.id,
          tn.id,
          n,
          n,
        )
      : null;
    if (!r || !campusOn(tn, r.kind === 'policy' ? 'policies' : 'notices')) throw notFound();
    return (await noticesOut([r]))[0];
  }),
);
// Counts for the team: shown (views) and "This answers my question" (answered); "raised" is counted when the ticket is made.
// Only live notices count, each once per request, and never more answers than views. A whole hostel can share one
// address, so the limits per address are wide; past them a hit is quietly not counted.
P.post(
  '/:slug/notices/seen',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      n = now(),
      answered = req.body?.outcome === 'answered';
    const ids = [...new Set<string>((Array.isArray(req.body?.ids) ? req.body.ids : []).slice(0, 30).map(String))].filter(x => UUID.test(x)).slice(0, 10);
    if (!allow('nseen:' + req.ip, 1500)) return { ok: true };
    for (const id of ids) {
      if (!allow(`nseen:${answered ? 'a' : 'v'}:${id}:${req.ip}`, answered ? 40 : 200)) continue;
      await run(
        `UPDATE notices x SET ${answered ? 'answered=LEAST(x.answered+1, x.views)' : 'views=x.views+1'} WHERE x.id=? AND x.tenant_id=? AND ${liveNotice('x')}`,
        id,
        tn.id,
        n,
        n,
      );
    }
    return { ok: true };
  }),
);

app.use('/api/public', P);
// Send a stored upload: pictures and PDFs open in the browser, other files download. A file missing from the disk is a plain 404.
export const dropFile = key => {
  try {
    fs.rmSync(path.join(UPLOAD_DIR, key), { force: true });
  } catch {
    /* already gone */
  }
}; // a stored upload nothing points to any more
export const FILE_KEY = /^[a-f0-9]{36}(\.[a-z0-9]{0,12})?$/; // 18 random bytes, then the type (files from the first versions may have none)
export const sendStored = (res, f, cache) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': cache });
  if (!Object.values(SHOWN).includes(f.mime_type) && f.mime_type !== 'application/pdf') res.attachment(f.file_name);
  res.type(f.mime_type).sendFile(path.resolve(UPLOAD_DIR, f.storage_key), err => {
    if (err && !res.headersSent) res.status(404).end();
  });
};
// A notice's (or policy's) file is public only while it is live, its campus is on and the campus has that feature on.
// Staff open the files of drafts, scheduled and ended ones through /api/notices/:id/files/:key, signed in.
app.get(
  '/api/notice-files/:key',
  mw(async (req, res) => {
    const n = now(),
      f = FILE_KEY.test(req.params.key)
        ? await one(
            `SELECT f.*, x.kind, x.tenant_id FROM notice_files f JOIN notices x ON x.id=f.notice_id JOIN tenants tn ON tn.id=x.tenant_id
    WHERE f.storage_key=? AND tn.is_active=1 AND ${liveNotice('x')}`,
            req.params.key,
            n,
            n,
          )
        : null;
    if (!f || !campusOn(await tenantRow(f.tenant_id), f.kind === 'policy' ? 'policies' : 'notices')) return res.status(404).end();
    sendStored(res, f, 'private, max-age=300'); // short: a notice that ends takes its files with it
  }),
);
app.get(
  '/api/files/:key',
  mw(async (req, res) => {
    const a = FILE_KEY.test(req.params.key) ? await one('SELECT * FROM attachments WHERE storage_key=?', req.params.key) : null;
    if (!a) return res.status(404).end();
    // the key is the permission (it is in the ticket and its emails); a stored file never changes, so it may be kept
    sendStored(res, a, 'private, max-age=31536000, immutable');
  }),
);
app.get(
  '/api/health',
  mw(async (_q, r) => {
    await one('SELECT 1');
    r.json({ ok: true });
  }),
);
