import { one, SAME_ORG, now, all, run, tx, uid, insert } from '../db.ts';
import { PRIORITIES } from '../../public/shared.js';
import { HttpErr, audit, bad, notFound, req_, wrap } from '../core/http.ts';
import { addEvent, cleanSchema, providersFor } from '../desk/domain.ts';
import { notify, ticketVars } from '../core/notify.ts';
import { actorOf, phrasesOf } from '../desk/ticket-kit.ts';
import { escalationOfficers } from '../desk/escalation.ts';
import { S } from '../core/sign-in.ts';
import { may } from '../core/auth.ts';
import { copyDepts } from './tenants.ts';
import { dropFile } from '../desk/notices-public.ts';

// The escalation person must be an active provider or campus admin of this campus.
async function escalationUser(req, id) {
  if (!id) return null;
  if (
    !(await one(
      `SELECT 1 FROM users WHERE id=? AND is_active=1 AND ((role='provider' AND ${SAME_ORG('tenant_id')}) OR (role='tenant_admin' AND tenant_id=?))`,
      id,
      req.tenantId,
      req.tenantId,
    ))
  )
    throw bad('Pick an escalation person from this campus’s providers');
  return id;
}
// A sub-team sits under one top-level team of the same campus (one level deep: Maintenance → Electrical)
async function parentTeam(req, id, selfId) {
  if (!id) return null;
  const p = await one('SELECT id, parent_id FROM services WHERE id=? AND tenant_id=?', id, req.tenantId);
  if (!p || p.id === selfId) throw bad('Pick a main team from this campus');
  if (p.parent_id) throw bad('A sub-team cannot have its own sub-teams; pick a main team');
  if (selfId && (await one('SELECT 1 AS x FROM services WHERE parent_id=?', selfId))) throw bad('This team has sub-teams, so it cannot become a sub-team');
  return p.id;
}
// Escalation officers: any number of this campus's providers or admins; the first is also kept as escalation_user_id
async function setEscalations(req, sid, ids) {
  ids = [...new Set(ids.filter(Boolean))];
  for (const id of ids) await escalationUser(req, id);
  await tx(async () => {
    await run('DELETE FROM service_escalations WHERE service_id=?', sid);
    for (const id of ids) await run('INSERT INTO service_escalations (service_id, user_id) VALUES (?, ?)', sid, id);
    await run('UPDATE services SET escalation_user_id=? WHERE id=?', ids[0] || null, sid);
  });
  // tickets of this team (and its sub-teams that have no officers of their own) already escalated and still open move to the new officers
  if (!ids.length) return;
  const to = await one('SELECT id, name, email FROM users WHERE id=?', ids[0]);
  const open = await all(
    `SELECT t.* FROM tickets t JOIN services s ON s.id=t.service_id WHERE t.escalated_at IS NOT NULL AND t.status IN ('open','in_progress','hold')
    AND t.escalated_to IS DISTINCT FROM ? AND (s.id=? OR (s.parent_id=? AND NOT EXISTS (SELECT 1 FROM service_escalations e WHERE e.service_id=s.id)))`,
    to.id,
    sid,
    sid,
  );
  for (const t of open) {
    await tx(async () => {
      await run('UPDATE tickets SET escalated_to=?, updated_at=? WHERE id=?', to.id, now(), t.id);
      await addEvent(t, actorOf(req), 'escalated', { to: to.name, body: 'Escalation officers changed by the admin.', internal: true });
    });
    const officers = await all(`SELECT u.email FROM users u WHERE u.id IN (${ids.map(() => '?').join()}) AND u.is_active=1`, ...ids);
    await notify(
      t,
      officers.map(o => o.email),
      'escalated',
      await ticketVars(t, { escalated_to_name: to.name, note: 'The escalation officers for this team were changed; this ticket is now with you.' }),
    );
  }
}
// Escalate after: working hours past the target (0 = the moment it is missed; empty = the campus setting)
export const escHours = v => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  if (!(n >= 0 && n <= 2000)) throw bad('Escalate after: working hours, 0 to 2000 (empty = campus setting)');
  return n;
};
// Tickets a day the team takes in (0 or empty = no limit); the rest wait in its queue
const dailyCap = v => {
  const n = v === '' || v == null ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw bad('Tickets a day: a whole number (0 or empty = no limit)');
  return n;
};
S.get(
  '/services',
  wrap(async req =>
    Promise.all(
      (await all('SELECT * FROM services WHERE tenant_id=? ORDER BY sort_order,name', req.tenantId)).map(async s => ({
        ...s,
        form_schema: JSON.parse(s.form_schema),
        members: await providersFor(req.tenantId, s.id),
        queue: await one('SELECT count(*)::int waiting, min(queue_day) next_day FROM tickets WHERE service_id=? AND queued=1', s.id),
        escalation_users: await escalationOfficers(s.id),
        linked:
          (
            await one(
              `SELECT string_agg(t.code, ', ' ORDER BY t.code) c FROM services x JOIN tenants t ON t.id=x.tenant_id WHERE x.dept_key=? AND x.id<>? AND ${SAME_ORG('x.tenant_id')}`,
              s.dept_key || s.id,
              s.id,
              req.tenantId,
            )
          )?.c || '', // the same department on other campuses
        escalation_user: s.escalation_user_id ? (await one('SELECT id, name FROM users WHERE id=? AND is_active=1', s.escalation_user_id)) || null : null,
        sla: Object.fromEntries(
          (await all('SELECT priority,target_hours FROM sla_policies WHERE tenant_id=? AND service_id=?', req.tenantId, s.id)).map(x => [
            x.priority,
            x.target_hours,
          ]),
        ),
      })),
    ),
  ),
);
// One Food team per campus: the two cards, the kitchen dashboard and the food reports all belong to "the" Food team
const oneFoodTeam = async (req, schema, active, selfId) => {
  if (schema?.form_type !== 'food' || !Number(active)) return;
  const o = await one(
    `SELECT name FROM services WHERE tenant_id=? AND is_active=1 AND id<>? AND form_schema::jsonb->>'form_type'='food' LIMIT 1`,
    req.tenantId,
    selfId || '',
  );
  if (o) throw bad(`This campus already has a Food team (${o.name}). There can be only one: change that team, or deactivate it first.`);
};
S.post(
  '/services',
  may('services'),
  wrap(async req => {
    const b = req.body;
    req_(b.code, 'Code required');
    req_(b.name, 'Name required');
    b.code = String(b.code).trim().toUpperCase();
    if (!/^[A-Z0-9-]{2,12}$/.test(b.code)) throw bad('Code: 2–12 letters or digits (no spaces), e.g. ADM');
    if (await one('SELECT 1 FROM services WHERE tenant_id=? AND code=?', req.tenantId, b.code)) throw new HttpErr(409, 'CONFLICT', 'Code exists');
    await oneFoodTeam(req, cleanSchema(b.form_schema), 1, null);
    const sid = uid(),
      s = await insert('services', {
        id: sid,
        dept_key: sid,
        tenant_id: req.tenantId,
        code: b.code,
        name: b.name,
        description: b.description,
        form_schema: JSON.stringify(cleanSchema(b.form_schema)),
        is_active: 1,
        sort_order: Number(b.sort_order) || 0,
        escalation_user_id: await escalationUser(req, b.escalation_user_id),
        daily_cap: dailyCap(b.daily_cap),
        parent_id: await parentTeam(req, b.parent_id, null),
        escalate_after_hours: escHours(b.escalate_after_hours),
      });
    if (Array.isArray(b.escalation_user_ids)) await setEscalations(req, s.id, b.escalation_user_ids);
    else if (b.escalation_user_id) await setEscalations(req, s.id, [b.escalation_user_id]);
    if (b.sla)
      for (const p of PRIORITIES)
        if (Number(b.sla[p]) > 0)
          await insert('sla_policies', { id: uid(), tenant_id: req.tenantId, service_id: s.id, priority: p, target_hours: Number(b.sla[p]) });
    await audit(req, 'service.create', 'service', s.id, b);
    return s;
  }),
);
S.patch(
  '/services/:id',
  may('services'),
  wrap(async req => {
    const s = await one('SELECT * FROM services WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
    if (!s) throw notFound();
    const b = req.body;
    // on or off, nothing else (2 or -1 looked active to staff and hid the team from the portal); a name is never blank
    if (b.is_active !== undefined) {
      if (![0, 1, true, false].includes(b.is_active)) throw bad('is_active must be 1 (active) or 0 (inactive)');
      b.is_active = b.is_active ? 1 : 0;
    }
    if (b.name !== undefined) {
      if (typeof b.name !== 'string' || !b.name.trim()) throw bad('Name required');
      b.name = b.name.trim();
    }
    await oneFoodTeam(req, b.form_schema ? cleanSchema(b.form_schema) : JSON.parse(s.form_schema || '{}'), b.is_active ?? s.is_active, s.id);
    await run(
      'UPDATE services SET name=?, description=?, form_schema=?, is_active=?, sort_order=? WHERE id=?',
      b.name ?? s.name,
      b.description ?? s.description,
      b.form_schema ? JSON.stringify(cleanSchema(b.form_schema)) : s.form_schema,
      b.is_active ?? s.is_active,
      b.sort_order ?? s.sort_order,
      s.id,
    );
    if (b.escalation_user_id !== undefined && !Array.isArray(b.escalation_user_ids)) await setEscalations(req, s.id, [b.escalation_user_id]);
    if (b.daily_cap !== undefined) await run('UPDATE services SET daily_cap=? WHERE id=?', dailyCap(b.daily_cap), s.id);
    if (b.escalate_after_hours !== undefined) await run('UPDATE services SET escalate_after_hours=? WHERE id=?', escHours(b.escalate_after_hours), s.id);
    if (b.parent_id !== undefined) await run('UPDATE services SET parent_id=? WHERE id=?', await parentTeam(req, b.parent_id, s.id), s.id);
    if (Array.isArray(b.escalation_user_ids)) await setEscalations(req, s.id, b.escalation_user_ids);
    if (b.sla)
      for (const p of PRIORITIES) {
        await run('DELETE FROM sla_policies WHERE tenant_id=? AND service_id=? AND priority=?', req.tenantId, s.id, p);
        if (Number(b.sla[p]) > 0)
          await insert('sla_policies', { id: uid(), tenant_id: req.tenantId, service_id: s.id, priority: p, target_hours: Number(b.sla[p]) });
      }
    // a reused department: also give its copies on the tenant's other campuses the new name, description and form
    // (their people, SLA targets, hours and escalation stay each campus's own); super admin only
    if (b.sync_linked && req.user.role === 'super_admin') {
      const n = await one('SELECT name, description, form_schema FROM services WHERE id=?', s.id);
      await run(
        `UPDATE services SET name=?, description=?, form_schema=? WHERE dept_key=? AND id<>? AND ${SAME_ORG('tenant_id')}`,
        n.name,
        n.description,
        n.form_schema,
        s.dept_key || s.id,
        s.id,
        req.tenantId,
      );
    }
    await audit(req, 'service.update', 'service', s.id, b);
    return { ok: true };
  }),
);
S.post(
  '/services/copy',
  wrap(async req => await copyDepts(req, req.body.from_tenant, req.tenantId, req.body.service_ids)),
);
// Delete a team for good: only when it never had a ticket and has no sub-teams (otherwise deactivate it, which keeps its history)
S.delete(
  '/services/:id',
  may('services'),
  wrap(async req => {
    const s = await one('SELECT * FROM services WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
    if (!s) throw notFound();
    const { n } = await one('SELECT count(*)::int n FROM tickets WHERE service_id=?', s.id);
    if (n)
      throw new HttpErr(
        409,
        'IN_USE',
        `${s.name} has ${n} ticket${n === 1 ? '' : 's'}, so it can't be deleted. Deactivate it instead: it leaves the portal and its tickets stay.`,
      );
    const subs = await all('SELECT name FROM services WHERE parent_id=?', s.id);
    if (subs.length) throw new HttpErr(409, 'IN_USE', `${s.name} has sub-teams (${subs.map(x => x.name).join(', ')}). Move or delete them first.`);
    // the team's notices (and their files) go with it: a notice belongs to its team
    const files = await all('SELECT f.storage_key FROM notice_files f JOIN notices x ON x.id=f.notice_id WHERE x.service_id=?', s.id);
    const notices = (await one('SELECT count(*)::int n FROM notices WHERE service_id=? AND deleted_at IS NULL', s.id)).n;
    await tx(async () => {
      await run('DELETE FROM notice_files WHERE notice_id IN (SELECT id FROM notices WHERE service_id=?)', s.id);
      await run('DELETE FROM notices WHERE service_id=?', s.id);
      for (const t of ['service_members', 'service_escalations', 'sla_policies']) await run(`DELETE FROM ${t} WHERE service_id=?`, s.id);
      await run('DELETE FROM services WHERE id=?', s.id);
      // ready-made reply sentences saved for this team
      const tn = await one('SELECT reply_phrases FROM tenants WHERE id=?', req.tenantId),
        p = phrasesOf(tn || {});
      if (p[s.id]) {
        delete p[s.id];
        await run('UPDATE tenants SET reply_phrases=? WHERE id=?', JSON.stringify(p), req.tenantId);
      }
    });
    for (const f of files) dropFile(f.storage_key);
    await audit(req, 'service.delete', 'service', s.id, { code: s.code, name: s.name, notices });
    return { ok: true, notices };
  }),
);
S.put(
  '/services/:id/members',
  may('services'),
  wrap(async req => {
    const s = await one('SELECT * FROM services WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
    if (!s) throw notFound();
    const ids = [...new Set(req.body.user_ids || [])];
    for (const id of ids)
      if (
        !(await one(
          `SELECT 1 FROM users WHERE id=? AND is_active=1 AND ((role='provider' AND ${SAME_ORG('tenant_id')}) OR (role='tenant_admin' AND tenant_id=?))`,
          id,
          req.tenantId,
          req.tenantId,
        ))
      )
        throw notFound();
    await tx(async () => {
      await run('DELETE FROM service_members WHERE service_id=?', s.id);
      for (const id of ids) await insert('service_members', { id: uid(), tenant_id: req.tenantId, service_id: s.id, user_id: id, created_at: now() });
    });
    await audit(req, 'service.members', 'service', s.id, { user_ids: ids });
    return await providersFor(req.tenantId, s.id);
  }),
);
