import { all, one, now, uid, insert, run, tx } from '../db.ts';
import { canUse, campusOn } from '../../public/shared.js';
import { polish } from '../lib/polish.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { heicToJpeg, MIME, docKindOf, DOC_MIME, safeName, jpegClean } from '../lib/images.ts';
import { adminMay, isAdmin, myServiceIds } from '../core/auth.ts';
import { HttpErr, UUID, audit, bad, mw, notFound, wrap } from '../core/http.ts';
import { OPEN_TEAM, tenantRow } from './domain.ts';
import { FILE_KEY, NOTICE_AUD, dropFile, noticesOut, sendStored } from './notices-public.ts';
import { S } from '../core/sign-in.ts';
import { UPLOAD_DIR } from '../core/app.ts';

// ---------- notice board (staff side) ----------
// Admins: notices for any team or the whole campus. A team's providers: notices for their own team(s) (a main team's
// providers also for its sub-teams). Create, edit, publish, end, delete; files one at a time (images, PDF, Word, Excel).
const noticeTeams = async req =>
  !isAdmin(req.user)
    ? await myServiceIds(req.user, req.tenantId)
    : canUse(req.user, 'notices')
      ? (await all('SELECT id FROM services WHERE tenant_id=?', req.tenantId)).map(r => r.id)
      : []; // a campus admin without Notices: none
const canNotice = async (req, serviceId) => (serviceId ? (await noticeTeams(req)).includes(serviceId) : isAdmin(req.user) && canUse(req.user, 'notices'));
const loadNotice = async req => {
  const x = UUID.test(req.params.id) ? await one('SELECT * FROM notices WHERE id=? AND tenant_id=? AND deleted_at IS NULL', req.params.id, req.tenantId) : null;
  if (!x || !(await canNotice(req, x.service_id))) throw notFound();
  return x;
};
const NOTICE_MAX = { title: 120, body: 3000 };
// the name of a sub-team's main team when it is that main team which is deactivated (the sub-team itself is on)
const MAIN_OFF = '(SELECT mo.name FROM services mo WHERE mo.id=s.parent_id AND mo.is_active<>1 AND s.is_active=1)';
// A date and time as the editor sends it: full ISO with a zone, a real calendar day, a sensible year
const noticeTime = (v, label) => {
  if (v === '' || v == null) return null;
  const m = typeof v === 'string' && /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(v),
    d = m ? new Date(v) : null;
  if (!d || isNaN(+d) || +m[1] < 2020 || +m[1] > 2100 || new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDate() !== +m[3])
    throw bad(`${label}: pick a date and time`);
  return d.toISOString();
};
// A notice's text is tidied like a reply (typing slips, short forms, capitals) unless the poster wants it exactly as typed
const tidyNotice = (typed, isTitle) => {
  const t = polish(typed).text;
  return isTitle && !/[.!?]$/.test(typed) ? t.replace(/\.$/, '') : t;
};
const noticeTyped = b => ({
  title: String(b.title ?? '')
    .trim()
    .replace(/\s+/g, ' '),
  body: String(b.body ?? '').trim(),
});
const noticeBody = async (req, b, cur = null) => {
  const has = k => b[k] !== undefined && b[k] !== null,
    ts = now(),
    typed = noticeTyped(b);
  // Text is checked and tidied only when it is new or was changed: ending, publishing or re-saving a notice never trips
  // over text that was saved earlier, and never rewrites it a second time.
  const text = (k, label, need?) => {
    if (cur && (!has(k) || typed[k] === (cur[k] || ''))) return cur[k] || '';
    if (need && !typed[k]) throw bad(need);
    if (typed[k].length > NOTICE_MAX[k]) throw bad(`${label}: at most ${NOTICE_MAX[k]} characters`);
    return b.as_typed || !typed[k] ? typed[k] : tidyNotice(typed[k], k === 'title');
  };
  const title = text('title', 'Title', 'Write a title'),
    body = text('body', 'Message');
  const service_id = b.service_id === undefined ? (cur?.service_id ?? null) : b.service_id ? String(b.service_id) : null;
  if (!cur || service_id !== cur.service_id) {
    // a new notice, or one being moved: the team must be this campus's, on the portal, and one this person posts for
    const sv =
      service_id && UUID.test(service_id)
        ? await one(
            `SELECT s.is_active, (${OPEN_TEAM('s')})::int open, ${MAIN_OFF} main_off FROM services s WHERE s.id=? AND s.tenant_id=?`,
            service_id,
            req.tenantId,
          )
        : null;
    if (service_id && !sv) throw notFound();
    if (!(await canNotice(req, service_id)))
      throw new HttpErr(403, 'FORBIDDEN', service_id ? 'You can post only for your own team' : 'Only admins post for the whole campus');
    if (sv && !sv.open)
      throw bad(
        sv.is_active
          ? `That team's main team (${sv.main_off}) is deactivated, so students would not see it. Activate ${sv.main_off} first, or pick another team.`
          : 'That team is deactivated, so students would not see it. Activate the team first, or pick another.',
      );
  }
  const status = ['draft', 'published'].includes(b.status) ? b.status : cur?.status || 'draft',
    kind = (b.kind ?? cur?.kind) === 'policy' ? 'policy' : 'notice';
  if (has('audience') && !NOTICE_AUD.includes(b.audience)) throw bad(`Pick who the ${kind} is for`);
  const audience = has('audience') ? b.audience : cur?.audience || 'all';
  if (!campusOn(await tenantRow(req.tenantId), kind === 'policy' ? 'policies' : 'notices'))
    throw new HttpErr(403, 'FORBIDDEN', `${kind === 'policy' ? 'Policies are' : 'The notice board is'} switched off for this campus`);
  // when it went up: the board lists and dates a notice by this, so a draft published today is today's notice
  const wasUp = cur && cur.status === 'published' && !(cur.ends_at && cur.ends_at <= ts);
  const published_at = status === 'published' ? (wasUp ? cur.published_at || cur.created_at : ts) : (cur?.published_at ?? null);
  if (kind === 'policy')
    return { kind, title, body, service_id, audience, important: 0, starts_at: null, ends_at: b.end_now ? ts : null, status, published_at }; // a policy stands until removed
  const starts_at = b.starts_at === undefined ? (cur?.starts_at ?? null) : noticeTime(b.starts_at, 'Show from');
  const ends_at = b.end_now ? ts : b.ends_at === undefined ? (cur?.ends_at ?? null) : noticeTime(b.ends_at, 'Until');
  if (!b.end_now && starts_at && ends_at && ends_at <= starts_at) throw bad('Until must be after Show from');
  // an Until that is already over would publish a notice nobody sees: refused when the notice goes up now or its Until
  // is changed. A notice that has already ended keeps its Until, so its text and files can still be corrected.
  const sameUntil = cur && (ends_at || '').slice(0, 16) === (cur.ends_at || '').slice(0, 16),
    goesUp = !cur || cur.status !== 'published';
  if (status === 'published' && !b.end_now && ends_at && ends_at <= ts && (goesUp || !sameUntil))
    throw bad('Until is already past. Pick a later time, or leave it empty.');
  return { kind, title, body, service_id, audience, important: (b.important ?? cur?.important) ? 1 : 0, starts_at, ends_at, status, published_at };
};
// what the poster gets back: the saved text, and whether tidying changed what they typed (the editor then offers "use my text")
const noticeSaved = (v, b, cur) => {
  const t = noticeTyped(b),
    ch = k => b[k] != null && (!cur || t[k] !== (cur[k] || '')) && v[k] !== t[k];
  return { title: v.title, body: v.body, tidied: ch('title') || ch('body') };
};
const noticeState = (x, n) =>
  x.status === 'draft'
    ? 'draft'
    : x.ends_at && x.ends_at <= n
      ? 'ended'
      : x.starts_at && x.starts_at > n
        ? 'scheduled'
        : x.service_id && !x.team_active
          ? 'off'
          : 'live';
S.get(
  '/notices',
  wrap(async req => {
    adminMay(req, 'notices');
    const teams = await noticeTeams(req),
      n = now(),
      admin = isAdmin(req.user);
    // every notice that is live, scheduled or a draft (so each can always be ended or edited here), then the 200 that ended last
    const sel = `SELECT x.*, s.name team, (${OPEN_TEAM('s')})::int team_active, ${MAIN_OFF} main_off, (SELECT count(*)::int FROM notice_files f WHERE f.notice_id=x.id) files FROM notices x LEFT JOIN services s ON s.id=x.service_id
    WHERE x.tenant_id=? AND x.deleted_at IS NULL AND (${admin ? 'TRUE' : 'FALSE'} OR x.service_id = ANY(?::text[]))`,
      over = "x.status='published' AND x.ends_at IS NOT NULL AND x.ends_at<=?";
    const rows = [
      ...(await all(`${sel} AND NOT (${over}) ORDER BY coalesce(x.updated_at, x.created_at) DESC LIMIT 2000`, req.tenantId, teams, n)),
      ...(await all(`${sel} AND ${over} ORDER BY x.ends_at DESC LIMIT 200`, req.tenantId, teams, n)),
    ];
    const svcs = await all(
      `SELECT s.id, s.name, s.parent_id FROM services s WHERE s.tenant_id=? AND ${OPEN_TEAM('s')} ${admin ? '' : 'AND s.id = ANY(?::text[])'} ORDER BY s.sort_order, s.name`,
      req.tenantId,
      ...(admin ? [] : [teams]),
    );
    const tnr = await tenantRow(req.tenantId),
      kinds = [campusOn(tnr, 'notices') && 'notice', campusOn(tnr, 'policies') && 'policy'].filter(Boolean);
    return {
      kinds,
      can_campus: admin,
      teams: svcs,
      notices: rows
        .filter(x => kinds.includes(x.kind || 'notice'))
        .map(x => ({
          ...x,
          team: x.team || 'Whole campus',
          team_active: !x.service_id || !!x.team_active,
          important: !!x.important,
          state: noticeState(x, n),
        })),
    };
  }),
);
S.get(
  '/notices/:id',
  wrap(async req => {
    const x = await loadNotice(req),
      sv = x.service_id ? await one(`SELECT s.name, (${OPEN_TEAM('s')})::int open, ${MAIN_OFF} main_off FROM services s WHERE s.id=?`, x.service_id) : null;
    return {
      ...(await noticesOut([{ ...x, team: sv?.name }], true))[0],
      status: x.status,
      views: x.views,
      answered: x.answered,
      raised: x.raised,
      team_active: !sv || !!sv.open,
      main_off: sv?.main_off || null,
      state: noticeState({ ...x, team_active: sv?.open }, now()),
    };
  }),
);
S.post(
  '/notices',
  wrap(async req => {
    const b = req.body || {},
      v = await noticeBody(req, b),
      ts = now();
    const x = await insert('notices', {
      id: uid(),
      tenant_id: req.tenantId,
      ...v,
      created_by: req.user.id,
      created_by_name: req.user.name,
      updated_by_name: req.user.name,
      created_at: ts,
      updated_at: ts,
    });
    await audit(req, 'notice.create', 'notice', x.id, { title: v.title, service_id: v.service_id, status: v.status });
    return { id: x.id, ...noticeSaved(v, b, null) };
  }),
);
S.patch(
  '/notices/:id',
  wrap(async req => {
    const cur = await loadNotice(req),
      b = { ...req.body },
      v = await noticeBody(req, b, cur);
    await run(
      'UPDATE notices SET kind=?, title=?, body=?, service_id=?, audience=?, important=?, starts_at=?, ends_at=?, status=?, published_at=?, updated_by_name=?, updated_at=? WHERE id=?',
      v.kind,
      v.title,
      v.body,
      v.service_id,
      v.audience,
      v.important,
      v.starts_at,
      v.ends_at,
      v.status,
      v.published_at,
      req.user.name,
      now(),
      cur.id,
    );
    // what changed, for the audit page (old → new; the message itself is not copied there)
    const changed: Obj = Object.fromEntries(
      ['kind', 'title', 'service_id', 'audience', 'important', 'starts_at', 'ends_at', 'status']
        .filter(k => (cur[k] ?? null) !== (v[k] ?? null))
        .map(k => [k, [cur[k] ?? null, v[k] ?? null]]),
    );
    if ((cur.body || '') !== v.body) changed.message = true;
    await audit(req, 'notice.update', 'notice', cur.id, { title: v.title, status: v.status, changed });
    return { ok: true, ...noticeSaved(v, b, cur) };
  }),
);
// Deleting is for good: the notice leaves every list (its row is kept for the audit trail) and its files are removed
S.delete(
  '/notices/:id',
  wrap(async req => {
    const x = await loadNotice(req),
      files = await all('SELECT storage_key FROM notice_files WHERE notice_id=?', x.id);
    await tx(async () => {
      await run('DELETE FROM notice_files WHERE notice_id=?', x.id);
      await run('UPDATE notices SET deleted_at=?, updated_by_name=? WHERE id=?', now(), req.user.name, x.id);
    });
    for (const f of files) dropFile(f.storage_key);
    await audit(req, 'notice.delete', 'notice', x.id, { title: x.title, files: files.length });
    return { ok: true };
  }),
);
// One file per request (up to 10 MB): photos (HEIC becomes JPEG), PDF, Word, Excel; at most 3 per notice, 5 per policy.
// What a file is comes from its bytes; the name it is stored under ends in that type.
S.post(
  '/notices/:id/files',
  wrap(async req => {
    const x = await loadNotice(req),
      f = req.body || {},
      maxF = x.kind === 'policy' ? 5 : 3;
    let buf = Buffer.from(
        String(f.data || '')
          .split(',')
          .pop(),
        'base64',
      ),
      kind = docKindOf(buf);
    if (!buf.length) throw bad('That file is empty. Pick it again.');
    if (['tiff', 'bmp', 'avif'].includes(kind)) throw bad('This kind of picture is not supported. Save it as JPEG or PNG and add it again.');
    if (kind === 'macro') throw bad('Word and Excel files with macros are not accepted. Save the file as PDF and add that.');
    if (!kind) throw bad('Only photos, PDF, Word or Excel files. This file is none of these, or it is damaged: save it as PDF and add that.');
    if (buf.length > 10 * 1024 * 1024) throw new HttpErr(413, 'TOO_LARGE', `${safeName(f.name, kind)} is too large: each file must be under 10 MB`);
    if (kind === 'heic')
      try {
        buf = await heicToJpeg(buf);
        kind = 'jpeg';
      } catch {
        throw bad('This photo could not be read. Try a JPEG or PNG.');
      }
    else if (kind === 'jpeg') buf = jpegClean(buf); // a notice is public: its photos go up without the place they were taken or the phone's details
    const name = safeName(f.name, kind),
      key = crypto.randomBytes(18).toString('hex') + '.' + (kind === 'jpeg' ? 'jpg' : kind);
    fs.writeFileSync(path.join(UPLOAD_DIR, key), buf);
    try {
      await tx(async () => {
        // one upload at a time per notice, so the limit holds when several arrive together
        await one('SELECT id FROM notices WHERE id=? FOR UPDATE', x.id);
        if ((await one('SELECT count(*)::int n FROM notice_files WHERE notice_id=?', x.id)).n >= maxF)
          throw bad(`At most ${maxF} files per ${x.kind === 'policy' ? 'policy' : 'notice'}`);
        await insert('notice_files', {
          id: uid(),
          tenant_id: req.tenantId,
          notice_id: x.id,
          file_name: name,
          mime_type: MIME[kind] || DOC_MIME[kind],
          size_bytes: buf.length,
          storage_key: key,
          created_at: now(),
        });
        await run('UPDATE notices SET updated_at=?, updated_by_name=? WHERE id=?', now(), req.user.name, x.id);
      });
    } catch (e) {
      dropFile(key);
      throw e;
    }
    await audit(req, 'notice.file_add', 'notice', x.id, { title: x.title, file: name });
    return { ok: true, name, key };
  }),
);
// the team opens a notice's files here, also while it is a draft, scheduled or ended (students get them only while it is live)
S.get(
  '/notices/:id/files/:key',
  mw(async (req, res) => {
    const x = await loadNotice(req);
    const f = FILE_KEY.test(req.params.key) ? await one('SELECT * FROM notice_files WHERE notice_id=? AND storage_key=?', x.id, req.params.key) : null;
    if (!f) throw notFound();
    sendStored(res, f, 'private, no-store');
  }),
);
S.delete(
  '/notices/:id/files/:key',
  wrap(async req => {
    const x = await loadNotice(req);
    const f = FILE_KEY.test(req.params.key)
      ? await one('DELETE FROM notice_files WHERE notice_id=? AND storage_key=? RETURNING file_name, storage_key', x.id, req.params.key)
      : null;
    if (!f) throw notFound();
    dropFile(f.storage_key);
    await run('UPDATE notices SET updated_at=?, updated_by_name=? WHERE id=?', now(), req.user.name, x.id);
    await audit(req, 'notice.file_remove', 'notice', x.id, { title: x.title, file: f.file_name });
    return { ok: true };
  }),
);
