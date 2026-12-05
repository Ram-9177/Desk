import { one, all, uid, now, insert } from '../db.ts';
import { DEFAULT_HOURS, FIELD_TYPES, FORM_TYPES, isOtherAnswer, fieldsOf, isEmail, MAX_FILES } from '../../public/shared.js';
import { calendar, DEFAULT_HOLD_REASONS, addWorking, workingBetween, POINTS } from '../lib/sla.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { kindOf, heicToJpeg, MIME, safeName, jpegClean } from '../lib/images.ts';
import { HttpErr, bad, notFound } from '../core/http.ts';
import { UPLOAD_DIR, fairStale } from '../core/app.ts';

// a team's providers also see its sub-teams

// ---------- domain ----------
export const tenantBySlug = async slug => {
  const t = await one('SELECT * FROM tenants WHERE slug=? AND is_active=1', slug);
  if (!t) throw notFound();
  return t;
};
// A team takes new tickets (and shows on the portal) when it is active and, for a sub-team, its main team is active too.
export const OPEN_TEAM = a =>
  `${a}.is_active=1 AND (${a}.parent_id IS NULL OR EXISTS (SELECT 1 FROM services mp WHERE mp.id=${a}.parent_id AND mp.is_active=1))`;
export const providersFor = async (tenantId, serviceId) =>
  await all(
    `SELECT u.id,u.name,u.email,u.phone FROM service_members m JOIN users u ON u.id=m.user_id
  WHERE m.tenant_id=? AND m.service_id=? AND u.is_active=1`,
    tenantId,
    serviceId,
  );
// The people who work a team's tickets: its own members. A sub-team with no members of its own is worked by its main team's.
export const handlersOf = async (tenantId, serviceId) => {
  const own = await providersFor(tenantId, serviceId);
  if (own.length) return own;
  const parent = (await one('SELECT parent_id FROM services WHERE id=?', serviceId))?.parent_id;
  return parent ? await providersFor(tenantId, parent) : [];
};
// Who is emailed about a team's ticket: the people who work it. With nobody at all, the campus admins, so no ticket waits unseen.
export const teamEmails = async (tenantId, serviceId) => {
  const h = await handlersOf(tenantId, serviceId);
  return (h.length ? h : await all("SELECT email FROM users WHERE tenant_id=? AND is_active=1 AND role='tenant_admin'", tenantId)).map(p => p.email);
};
export async function targetHours(tenantId, serviceId, priority) {
  const parent = serviceId ? (await one('SELECT parent_id FROM services WHERE id=?', serviceId))?.parent_id : null; // a sub-team uses its main team's SLA when it has none
  const r =
    (await one('SELECT target_hours h FROM sla_policies WHERE tenant_id=? AND service_id=? AND priority=?', tenantId, serviceId, priority)) ||
    (parent && (await one('SELECT target_hours h FROM sla_policies WHERE tenant_id=? AND service_id=? AND priority=?', tenantId, parent, priority))) ||
    (await one('SELECT target_hours h FROM sla_policies WHERE tenant_id=? AND service_id IS NULL AND priority=?', tenantId, priority));
  return r ? r.h : DEFAULT_HOURS[priority];
}
export const fmtIST = iso => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
export const addH = (iso, h) => new Date(new Date(iso).getTime() + h * 3600e3).toISOString();
export const tenantRow = async id => await one('SELECT * FROM tenants WHERE id=?', id);
// A campus row as the browser may have it: without the keys kept on it (the leads webhook key and Meta app secret, the print key's hash).
// Those have their own screens, for the people who manage them; every other answer that carries a campus row goes through here.
const TENANT_SECRETS = ['leads_key', 'leads_cfg', 'canteen_print_key_hash'];
export const tenantOut = t => (t ? Object.fromEntries(Object.entries(t).filter(([k]) => !TENANT_SECRETS.includes(k))) : t);
// A department's working hours: its own, else its main team's, else the campus's
export const teamHours = (tn, s) =>
  s?.work_days
    ? { ...tn, work_start: s.work_start, work_end: s.work_end, work_days: s.work_days }
    : s?.p_work_days
      ? { ...tn, work_start: s.p_work_start, work_end: s.p_work_end, work_days: s.p_work_days }
      : tn;
export const svcHoursRow = id =>
  one(
    `SELECT s.id, s.work_start, s.work_end, s.work_days, s.escalate_holds, p.work_start p_work_start, p.work_end p_work_end, p.work_days p_work_days, p.escalate_holds p_escalate_holds
  FROM services s LEFT JOIN services p ON p.id=s.parent_id WHERE s.id=?`,
    id,
  );
export const calFor = async (tn, serviceId) => calendar(teamHours(tn, serviceId ? await svcHoursRow(serviceId) : null));
export const calOf = async (tenantId, serviceId) => calFor(await tenantRow(tenantId), serviceId);
export const holdReasons = tn => {
  try {
    return JSON.parse(tn.hold_reasons) || DEFAULT_HOLD_REASONS;
  } catch {
    return DEFAULT_HOLD_REASONS;
  }
};
export const dueFrom = async (tenantId, startIso, minutes, serviceId) => addWorking(await calOf(tenantId, serviceId), startIso, minutes);
export async function award(t, userId, points, reason) {
  if (userId) {
    await insert('provider_points', { id: uid(), tenant_id: t.tenant_id, user_id: userId, ticket_id: t.id, points, reason, created_at: now() });
    fairStale(t.tenant_id);
  }
}
// Leaving hold: shift the due time by the working time held, and penalise a hold that ran past its own SLA.
export async function leaveHold(t, ts) {
  const held = workingBetween(await calOf(t.tenant_id, t.service_id), t.hold_started_at, ts);
  if (t.hold_due_at && ts > t.hold_due_at) await award(t, t.hold_by, POINTS.holdBreach, 'Hold ran past its hold SLA');
  // a suggestion has no target to move; a hold of no working time (put on hold and resumed outside working hours) leaves the target where it is
  return { held, due: t.due_at ? (held > 0 ? addWorking(await calOf(t.tenant_id, t.service_id), t.due_at, held) : t.due_at) : null };
}

// Validate and normalise a service's custom form (built in the admin's field builder).
export function cleanSchema(fs) {
  const fields = Array.isArray(fs?.fields) ? fs.fields : [],
    keys = new Set<any>();
  if (fields.length > 30) throw bad('At most 30 questions per service');
  const out = fields.map((f, i) => {
    const label = String(f.label || '')
      .trim()
      .slice(0, 80);
    if (!label) throw bad(`Question ${i + 1} needs a label`);
    if (!FIELD_TYPES.includes(f.type)) throw bad(`"${label}" has an unknown answer type`);
    const key =
      String(f.key || label)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40) || 'q' + (i + 1);
    if (keys.has(key)) throw bad(`Two questions share the key "${key}"`);
    keys.add(key);
    if (/^(loc|stu)_/.test(key)) throw bad(`"${label}" uses a reserved name; rename the question`);
    const o: Obj = { key, label, type: f.type, required: !!f.required };
    if (['select', 'multi_select'].includes(f.type)) {
      o.options = [...new Set((f.options || []).map(x => String(x).trim()).filter(Boolean))].slice(0, 50);
      if (o.options.length < 2) throw bad(`"${label}" needs at least two choices`);
    } else if (f.placeholder) o.placeholder = String(f.placeholder).trim().slice(0, 120);
    return o;
  });
  const list = a => [...new Set((Array.isArray(a) ? a : []).map(x => String(x).trim()).filter(Boolean))].slice(0, 100);
  const form_type = FORM_TYPES[fs?.form_type] ? fs.form_type : 'general';
  return {
    ...(fs?.icon ? { icon: String(fs.icon).slice(0, 20) } : {}),
    form_type,
    lists: {
      block: list(fs?.lists?.block),
      floor: list(fs?.lists?.floor ?? ['Ground floor', '1st floor', '2nd floor', '3rd floor', '4th floor']),
      branch: list(fs?.lists?.branch),
    },
    fields: out,
  };
}

export function buildFormCheck(schema, data: Obj = {}, skip: (f: Obj) => boolean = () => false) {
  const errs: Obj = {},
    missing: any[] = [];
  for (const f of fieldsOf(schema)) {
    if (skip(f)) continue;
    const v = data[f.key];
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
    if (f.required && empty) {
      missing.push(f.label);
      errs[f.key] = `Please fill in: ${f.label}`;
      continue;
    }
    if (empty) continue;
    const why =
      f.type === 'number' && isNaN(Number(v))
        ? 'must be a number'
        : f.type === 'email' && !isEmail(String(v).trim())
          ? 'not a valid email'
          : f.type === 'select' && !(f.options || []).includes(v) && !isOtherAnswer(f.options, v)
            ? 'pick one of the options'
            : f.type === 'multi_select' && (!Array.isArray(v) || v.some(x => !(f.options || []).includes(x)))
              ? 'pick from the options'
              : '';
    if (why) errs[f.key] = `${f.label}: ${why}`;
  }
  if (!Object.keys(errs).length) return;
  // one line the person can act on: the boxes still empty, then anything filled in wrongly
  const wrong = Object.values(errs).filter(m => !m.startsWith('Please fill in: '));
  throw bad([missing.length ? `Please fill in: ${missing.join(', ')}` : '', ...wrong].filter(Boolean).join('. '), errs);
}

// Plain running number per campus: 0001, 0002, ... (year 0 = one counter that never resets)
export const normNo = no => {
  const s = String(no).trim();
  return /^\d+$/.test(s) ? s.padStart(4, '0') : s.toUpperCase();
};
export async function nextTicketNo(tenant) {
  const r = await one(
    `INSERT INTO ticket_counters (tenant_id,year,last_number) VALUES (?,0,1)
    ON CONFLICT (tenant_id,year) DO UPDATE SET last_number=ticket_counters.last_number+1 RETURNING last_number`,
    tenant.id,
  );
  return String(r.last_number).padStart(4, '0');
}

export async function addEvent(t, actor, type, o: Obj = {}) {
  fairStale(t.tenant_id); // whatever happened to a ticket, the Fair Score board is worked out afresh next time
  return (
    await insert('ticket_events', {
      tenant_id: t.tenant_id,
      ticket_id: t.id,
      actor_type: actor.type,
      actor_id: actor.id,
      actor_name: actor.name,
      event_type: type,
      from_value: o.from,
      to_value: o.to,
      body: o.body,
      is_internal: o.internal ? 1 : 0,
      meta: JSON.stringify(o.meta || {}),
      created_at: now(),
    })
  ).id;
}

// files arrive as [{name, type, data(base64 dataURL), source}]
const TICKET_FILES = ['jpeg', 'png', 'gif', 'webp', 'heic', 'pdf'];
export async function saveFiles(t, eventId, files = [], byType) {
  if (!Array.isArray(files)) return;
  if (files.length > MAX_FILES) throw bad(`You can attach at most ${MAX_FILES} photos or files`);
  for (const f of files) {
    if (!f || typeof f !== 'object' || typeof f.data !== 'string') throw bad('Only photos or PDF files');
    // the bytes decide what a file is (not its name or the browser's word); HEIC photos become JPEG, so every browser and email app shows them
    let buf = Buffer.from(String(f.data).split(',').pop(), 'base64'),
      kind = kindOf(buf),
      name = String(f.name || 'file').slice(0, 120);
    // photos and PDFs only. A file that merely starts like a TIFF, BMP or AVIF used to be kept and offered for download under
    // whatever name it came with (timetable.html, fix.bat): those kinds are not taken any more.
    if (!kind || !TICKET_FILES.includes(kind)) throw bad('Only photos (JPG, PNG, GIF, WebP, HEIC) or PDF files');
    const max = kind === 'heic' ? 12 : 5; // the app shrinks other photos on the phone; HEIC is shrunk here
    if (buf.length > max * 1024 * 1024) throw new HttpErr(413, 'TOO_LARGE', `${name} is too large: each file must be under ${max} MB`);
    if (kind === 'heic')
      try {
        buf = await heicToJpeg(buf);
        kind = 'jpeg';
      } catch (e) {
        console.error(`photo ${name}: ${e.message}`);
      }
    else if (kind === 'jpeg') buf = jpegClean(buf); // without the place it was taken and the phone's details
    name = safeName(name, kind); // the name always ends the way the file really is (photo.jpg, never photo.jpg.exe)
    const key = crypto.randomBytes(18).toString('hex') + '.' + (kind === 'jpeg' ? 'jpg' : kind);
    fs.writeFileSync(path.join(UPLOAD_DIR, key), buf);
    await insert('attachments', {
      id: uid(),
      tenant_id: t.tenant_id,
      ticket_id: t.id,
      event_id: eventId,
      uploaded_by_type: byType,
      source: ['camera', 'gallery', 'file'].includes(f.source) ? f.source : 'file',
      file_name: name,
      mime_type: MIME[kind],
      size_bytes: buf.length,
      stamped_at: f.source === 'camera' ? now() : null,
      storage_key: key,
      created_at: now(),
    });
  }
}
