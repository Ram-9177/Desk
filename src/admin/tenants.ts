import { all, uid, now, one, insert, run, tx, sameOrg } from '../db.ts';
import { DEFAULT_HOURS, CAMPUS_FEATURES, CAMPUS_OPT_IN, isFood } from '../../public/shared.js';
import { HttpErr, audit, bad, forbid, notFound, oneLine, req_, tzOk, wrap } from '../core/http.ts';
import { role, workOf } from '../core/auth.ts';
import { tenantOut } from '../desk/domain.ts';
import { S } from '../core/sign-in.ts';

// tenants (super admin)
// ---- tenants (organisations): each has campuses; people of a tenant work on any of its campuses ----
const orgCode = c => {
  const code = String(c || '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(code)) throw bad('Tenant code: 2–10 letters or digits, e.g. SMRU');
  return code;
};
S.get(
  '/orgs',
  role('super_admin'),
  wrap(async () => {
    const orgs = await all('SELECT * FROM orgs ORDER BY name'),
      tns = await all('SELECT * FROM tenants ORDER BY name');
    return orgs.map(o => ({ ...o, campuses: tns.filter(t => t.org_id === o.id).map(tenantOut) }));
  }),
);
S.post(
  '/orgs',
  role('super_admin'),
  wrap(async req => {
    const b = req.body,
      code = orgCode(b.code),
      name = oneLine(b.name, 120);
    req_(name, 'Name required');
    if (await one('SELECT 1 FROM orgs WHERE code=?', code)) throw new HttpErr(409, 'CONFLICT', 'A tenant with that code already exists');
    const o = await insert('orgs', { id: uid(), code, name, is_active: 1, created_at: now() });
    await audit({ user: req.user, tenantId: null }, 'org.create', 'org', o.id, b);
    return o;
  }),
);
S.patch(
  '/orgs/:id',
  role('super_admin'),
  wrap(async req => {
    const o = await one('SELECT * FROM orgs WHERE id=?', req.params.id);
    if (!o) throw notFound();
    const b = req.body;
    const name = b.name !== undefined ? oneLine(b.name, 120) : o.name;
    req_(name, 'Name required');
    await run('UPDATE orgs SET name=? WHERE id=?', name, o.id);
    await audit({ user: req.user, tenantId: null }, 'org.update', 'org', o.id, b);
    return await one('SELECT * FROM orgs WHERE id=?', o.id);
  }),
);
const orgFor = async (b, code, name) => {
  // the tenant a new campus goes in: the one named, else a tenant of its own (same code and name)
  if (b.org_id) {
    if (!(await one('SELECT 1 FROM orgs WHERE id=?', b.org_id))) throw bad('Unknown tenant');
    return b.org_id;
  }
  let c = code,
    i = 1;
  while (await one('SELECT 1 FROM orgs WHERE code=?', c)) c = code.slice(0, 8) + ++i;
  return (await insert('orgs', { id: uid(), code: c, name, is_active: 1, created_at: now() })).id;
};
// A campus moves to another tenant only when nobody links it to its old tenant: people from its other campuses working here,
// or people whose home is here working on its other campuses (their home campus decides their tenant)
async function movable(t) {
  const here = await all(
    `SELECT DISTINCT u.name FROM users u WHERE u.tenant_id<>? AND u.id IN (SELECT user_id FROM service_members WHERE tenant_id=? UNION SELECT e.user_id FROM service_escalations e JOIN services s ON s.id=e.service_id WHERE s.tenant_id=?
      UNION SELECT user_id FROM lead_callers WHERE tenant_id=? UNION SELECT user_id FROM canteen_managers WHERE tenant_id=?)`,
    t.id,
    t.id,
    t.id,
    t.id,
    t.id,
  );
  const away = (
    await Promise.all(
      (await all("SELECT id, name, tenant_id FROM users WHERE tenant_id=? AND is_active=1 AND role='provider'", t.id)).map(async u =>
        (await workOf(u)).length > 1 ? u.name : null,
      ),
    )
  ).filter(Boolean);
  const names = [...new Set([...here.map(r => r.name), ...away])];
  if (names.length)
    throw new HttpErr(
      409,
      'CONFLICT',
      `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} work${names.length === 1 ? 's' : ''} on this campus and another campus of its tenant. Take them off one of them first.`,
    );
}
S.post(
  '/tenants',
  role('super_admin'),
  wrap(async req => {
    const b = req.body;
    req_(b.code, 'Code required');
    req_(b.name, 'Name required');
    req_(b.slug, 'Slug required');
    const code = String(b.code).trim().toUpperCase(),
      slug = String(b.slug).trim().toLowerCase();
    if (!/^[A-Z0-9]{2,10}$/.test(code)) throw bad('Code: 2–10 letters or digits, e.g. SMRU');
    if (!/^[a-z0-9-]{2,30}$/.test(slug)) throw bad('Slug: lowercase letters, digits and hyphens, e.g. smru');
    if (await one('SELECT 1 FROM tenants WHERE code=? OR slug=?', code, slug))
      throw new HttpErr(409, 'CONFLICT', 'A campus with that code or slug already exists');
    b.code = code;
    b.slug = slug;
    if (b.timezone !== undefined && b.timezone !== null && !tzOk(b.timezone)) throw bad('Unknown time zone. Use a name like Asia/Kolkata.');
    if (b.org_id && !(await one('SELECT 1 FROM orgs WHERE id=?', b.org_id))) throw bad('Unknown tenant');
    return await tx(async () => {
      // the campus, its tenant and any reused departments: all or nothing
      const t = await insert('tenants', {
        id: uid(),
        org_id: await orgFor(b, code, String(b.name).trim()),
        code: b.code.toUpperCase(),
        name: b.name,
        slug: b.slug.toLowerCase(),
        timezone: b.timezone || 'Asia/Kolkata',
        show_provider_contact: b.show_provider_contact === false ? 0 : 1,
        reopen_window_days: Number(b.reopen_window_days) || 7,
        is_active: 1,
      });
      for (const [p, h] of Object.entries(DEFAULT_HOURS))
        await insert('sla_policies', { id: uid(), tenant_id: t.id, service_id: null, priority: p, target_hours: h });
      await audit({ user: req.user, tenantId: t.id }, 'tenant.create', 'tenant', t.id, b);
      if (b.copy_from && Array.isArray(b.service_ids) && b.service_ids.length) await copyDepts(req, b.copy_from, t.id, b.service_ids); // a new campus reusing another campus's departments
      return t; // (logged in the new campus's own log, not the one that happens to be selected)
    });
  }),
);
S.patch(
  '/tenants/:id',
  role('super_admin'),
  wrap(async req => {
    const b = req.body,
      t = await one('SELECT * FROM tenants WHERE id=?', req.params.id);
    if (!t) throw notFound();
    // a time zone the server does not know would stop every clock of this campus (targets, the morning brief, the food reports)
    if (b.timezone !== undefined && b.timezone !== null && !tzOk(b.timezone)) throw bad('Unknown time zone. Use a name like Asia/Kolkata.');
    if (b.org_id !== undefined && !(await one('SELECT 1 FROM orgs WHERE id=?', b.org_id))) throw bad('Unknown tenant');
    if (b.org_id !== undefined && b.org_id !== t.org_id) await movable(t);
    await run(
      'UPDATE tenants SET name=?, timezone=?, show_provider_contact=?, reopen_window_days=?, is_active=?, org_id=? WHERE id=?',
      b.name ?? t.name,
      b.timezone ?? t.timezone,
      b.show_provider_contact ?? t.show_provider_contact,
      b.reopen_window_days ?? t.reopen_window_days,
      b.is_active ?? t.is_active,
      b.org_id ?? t.org_id,
      t.id,
    );
    if (b.features_off !== undefined || b.features_on !== undefined) {
      // switch parts of the app on or off for this whole campus
      const list = v => [...new Set((Array.isArray(v) ? v : []).map(String))];
      const off = list(b.features_off),
        on = list(b.features_on);
      if ([...off, ...on].some(k => !CAMPUS_FEATURES.some(f => f[0] === k))) throw bad('Unknown feature');
      // most features are on unless in features_off; the ones off until turned on (Mail desk) are on only when in features_on,
      // so features_off: [] ("all back on") never turns the Mail desk on by accident; naming it in features_off turns it off
      if (b.features_off !== undefined) {
        const keep = off.filter(k => !CAMPUS_OPT_IN.includes(k));
        await run('UPDATE tenants SET features_off=? WHERE id=?', keep.length ? JSON.stringify(keep) : null, t.id);
      }
      let was: any[] = [];
      try {
        was = JSON.parse(t.features_on || '[]');
      } catch {
        /* none */
      }
      const nowOn = (b.features_on !== undefined ? on : was).filter(k => CAMPUS_OPT_IN.includes(k) && !off.includes(k));
      await run('UPDATE tenants SET features_on=? WHERE id=?', nowOn.length ? JSON.stringify(nowOn) : null, t.id);
    }
    if (b.org_id !== undefined && b.org_id !== t.org_id) await run('UPDATE services SET dept_key=id WHERE tenant_id=?', t.id); // its departments are no longer copies of the old tenant's
    await audit({ user: req.user, tenantId: t.id }, 'tenant.update', 'tenant', t.id, b);
    return tenantOut(await one('SELECT * FROM tenants WHERE id=?', t.id));
  }),
);
// Reuse departments of another campus of the same tenant (super admin): each with its sub-teams, form, SLA targets, hours,
// daily cap and escalation timing, linked to the original by its dept_key. Not copied: the people, the escalation person, notices.
export async function copyDepts(req, fromId, toId, ids) {
  if (req.user.role !== 'super_admin') throw forbid();
  if (!fromId || fromId === toId || !(await sameOrg(fromId, toId))) throw bad('Pick another campus of the same tenant to reuse departments from');
  const want = [...new Set(Array.isArray(ids) ? ids.map(String) : [])];
  if (!want.length) throw bad('Pick the departments to reuse');
  const tops = await all('SELECT * FROM services WHERE tenant_id=? AND id = ANY(?::text[]) AND parent_id IS NULL', fromId, want);
  if (tops.length !== want.length) throw bad('Pick main departments of that campus (their sub-teams come with them)');
  const subs = await all(
      'SELECT * FROM services WHERE tenant_id=? AND parent_id = ANY(?::text[])',
      fromId,
      tops.map(t => t.id),
    ),
    list = [...tops, ...subs];
  const taken = await all(
    'SELECT code FROM services WHERE tenant_id=? AND code = ANY(?::text[])',
    toId,
    list.map(x => x.code),
  );
  if (taken.length) throw new HttpErr(409, 'CONFLICT', `This campus already has ${taken.map(x => x.code).join(', ')}. Rename or remove it there first.`);
  const food = list.find(x => isFood(JSON.parse(x.form_schema || '{}')) && x.is_active);
  if (food && (await one(`SELECT 1 FROM services WHERE tenant_id=? AND is_active=1 AND form_schema::jsonb->>'form_type'='food'`, toId)))
    throw bad(`This campus already has a Food team, so ${food.name} can't be added`);
  const made: any[] = [],
    map: Obj = {};
  await tx(async () => {
    for (const x of list) {
      const id = uid();
      map[x.id] = id;
      made.push(
        await insert('services', {
          id,
          tenant_id: toId,
          code: x.code,
          name: x.name,
          description: x.description,
          form_schema: x.form_schema,
          is_active: x.is_active,
          sort_order: x.sort_order,
          escalation_user_id: null,
          daily_cap: x.daily_cap,
          parent_id: x.parent_id ? map[x.parent_id] : null,
          escalate_after_hours: x.escalate_after_hours,
          work_start: x.work_start,
          work_end: x.work_end,
          work_days: x.work_days,
          escalate_holds: x.escalate_holds,
          dept_key: x.dept_key || x.id,
        }),
      );
      for (const p of await all('SELECT priority, target_hours FROM sla_policies WHERE service_id=?', x.id))
        await insert('sla_policies', { id: uid(), tenant_id: toId, service_id: id, priority: p.priority, target_hours: p.target_hours });
    }
  });
  await audit({ user: req.user, tenantId: toId }, 'service.reuse', 'service', null, { from: fromId, codes: list.map(x => x.code) });
  return made;
}
