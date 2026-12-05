import { all, one } from '../../db.ts';
import { campusOn, canUse } from '../../../public/shared.js';
import * as L from './mail-logic.ts';
import { bad, base, notFound, sendMail, tenantRow } from './ctx.ts';
import { forbid, today } from './setup.ts';

/* ================= who may do what ================= */
export async function access(req) {
  // a mail role (admin / manager) is one per person, with no campus: it counts on their home campus only (a provider may open
  // the tenant's other campuses, where they are an officer of the mailboxes they are put on and nothing more)
  const u = req.user,
    tid = req.tenantId,
    own = await one('SELECT role FROM mail.user_roles WHERE user_id=?', u.id),
    extra = u.role === 'super_admin' || !tid || tid === u.tenant_id ? own : null;
  const admin = u.role === 'super_admin' || extra?.role === 'admin';
  // Mail switched off for this campus (Tenants → Features): nobody sees its mail, not even the super admin; every mail call answers 404
  if (tid && !campusOn(await tenantRow(tid), 'mail')) return { admin, manager: false, setup: false, chans: [], ids: [], role: null, campusOff: true };
  // a campus admin with Mail turned off (People → Features) is no mail manager: they see only the mailboxes they are an officer of
  const manager = admin || (u.role === 'tenant_admin' && canUse(u, 'mail')) || extra?.role === 'manager';
  const chans = tid
    ? await all(
        `SELECT c.*,
        (SELECT string_agg(DISTINCT o.role, ',') FROM mail.mailbox_officers o WHERE o.channel_id=c.id AND (o.user_id=? OR o.backup_user_id=?)) my_roles,
        (SELECT m.role FROM mail.channel_members m WHERE m.channel_id=c.id AND m.user_id=?) member
      FROM mail.channels c WHERE c.tenant_id=? ORDER BY c.address`,
        u.id,
        u.id,
        u.id,
        tid,
      )
    : [];
  // officers and members see only their own mailboxes, and only once they are live (shadow = sorting is being checked)
  const visible = manager ? chans : chans.filter(c => (c.my_roles || c.member) && c.mode === 'live');
  const setup = admin || (u.role === 'tenant_admin' && canUse(u, 'mail')); // mailbox settings for the campus (Microsoft and AI keys: admins only)
  return {
    admin,
    manager,
    setup,
    chans: visible,
    ids: visible.map(c => c.id),
    role: admin ? 'admin' : manager ? 'manager' : visible.length ? 'officer' : null,
  };
}
export const canWork = (a, ch) => a.manager || !!ch.my_roles || ['replier', 'hr'].includes(ch.member);
// a thread the person may open; anyone else gets 404 (not 403), so mailboxes are not revealed
export async function threadFor(req, ref, { work = false }: Obj = {}) {
  const a = await access(req),
    r = String(ref || '')
      .trim()
      .slice(0, 40);
  const t = !r
    ? null
    : /^\d+$/.test(r)
      ? await one('SELECT * FROM mail.threads WHERE ref_no=?', Number(r)) // links in alerts sent before mail numbers
      : await one('SELECT * FROM mail.threads WHERE upper(ref)=upper(?)', r); // SMRU-0001
  const ch = t && a.chans.find(c => c.id === t.channel_id);
  if (!ch) throw notFound();
  if (work && !canWork(a, ch)) throw forbid('You can read this mailbox but not reply from it');
  return { a, t, ch };
}
export const needSetup = async req => {
  const a = await access(req);
  if (!req.tenantId) throw bad('Pick a campus first');
  if (!a.setup) throw forbid();
  return a;
};
export const needAdmin = async req => {
  const a = await access(req);
  if (!a.admin) throw forbid('Only a super admin can manage the AI and Microsoft keys');
  return a;
};
// a person this campus may mark on leave: one of its own people, or an officer (or backup) of one of its mailboxes. Leave is
// per person, so a campus must not change it for the other campuses' officers. Takes the campus id twice.
export const OWN_PERSON = `(u.tenant_id=? OR EXISTS (SELECT 1 FROM mail.mailbox_officers o JOIN mail.channels c ON c.id=o.channel_id
    WHERE c.tenant_id=? AND (o.user_id=u.id OR o.backup_user_id=u.id)))`;
export const channelIn = async (req, id) => {
  const c = await one('SELECT * FROM mail.channels WHERE id=? AND tenant_id=?', id, req.tenantId);
  if (!c) throw notFound();
  return c;
};

/* ================= officers, leave, alerts ================= */
export async function officersOf(ch) {
  const rows = await all('SELECT role, user_id, backup_user_id FROM mail.mailbox_officers WHERE channel_id=? ORDER BY created_at', ch.id);
  const o: Obj = { nodal: [], escalation: [], backups: {} };
  for (const r of rows) {
    o[r.role].push(r.user_id);
    if (r.backup_user_id) o.backups[`${r.role}:${r.user_id}`] = r.backup_user_id;
  }
  const ids = [...new Set(rows.flatMap(r => [r.user_id, r.backup_user_id]).filter(Boolean))],
    day = today((await tenantRow(ch.tenant_id))?.timezone);
  o.onLeave = new Set(
    ids.length
      ? (await all('SELECT user_id FROM mail.officer_leave WHERE user_id = ANY(?::text[]) AND from_day<=? AND to_day>=?', ids, day, day)).map(r => r.user_id)
      : [],
  );
  // a deactivated officer (or backup) is treated as away
  if (ids.length) for (const r of await all('SELECT id FROM users WHERE id = ANY(?::text[]) AND is_active<>1', ids)) o.onLeave.add(r.id);
  return o;
}
export const managersOf = async tid => {
  const m = await all("SELECT u.id FROM mail.user_roles r JOIN users u ON u.id=r.user_id WHERE r.role='manager' AND u.tenant_id=? AND u.is_active=1", tid);
  return (m.length ? m : await all("SELECT id FROM users WHERE tenant_id=? AND role='tenant_admin' AND is_active=1", tid)).map(r => r.id);
};
export async function alert(tenantId, userIds, key, subject, lines, link) {
  const to = userIds.length ? (await all('SELECT email FROM users WHERE id = ANY(?::text[]) AND is_active=1', userIds)).map(r => r.email) : [];
  if (!to.length) return;
  const html =
    `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2937;max-width:560px">${lines.map(l => `<p>${L.escHtml(l)}</p>`).join('')}` +
    `${link ? `<p><a href="${L.escHtml(link)}" style="display:inline-block;background:#1E4B8F;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none">Open the mail</a></p>` : ''}<p style="color:#6b7280;font-size:13px">ONE Desk · Mail</p></div>`;
  try {
    await sendMail(tenantId, to, key, subject, html, lines.join('\n\n') + (link ? `\n\n${link}` : ''));
  } catch (e) {
    console.error('mail alert', e.message);
  }
}
export const threadLink = t => `${base()}/#/c/mail/t/${t.ref}`;
