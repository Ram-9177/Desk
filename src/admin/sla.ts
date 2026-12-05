import { all, one, uid, run, tx, insert } from '../db.ts';
import { POINTS, POINT_RULES } from '../lib/sla.ts';
import { PRIORITIES, REQUESTOR_TYPES, DAILY_LIMITS } from '../../public/shared.js';
import { audit, bad, notFound, wrap } from '../core/http.ts';
import { holdReasons, svcHoursRow, teamHours, tenantRow } from '../desk/domain.ts';
import { dailyLimits } from '../desk/create-ticket.ts';
import { S } from '../core/sign-in.ts';
import { may } from '../core/auth.ts';
import { escHours } from './services.ts';

// SLA settings: working window, target hours per priority (working hours), hold reasons with their own SLA
S.get(
  '/sla',
  wrap(async req => {
    const tn = await tenantRow(req.tenantId);
    return {
      work_start: tn.work_start,
      work_end: tn.work_end,
      work_days: String(tn.work_days).split(',').filter(Boolean).map(Number),
      targets: Object.fromEntries(
        (await all('SELECT priority,target_hours FROM sla_policies WHERE tenant_id=? AND service_id IS NULL', req.tenantId)).map(x => [
          x.priority,
          x.target_hours,
        ]),
      ),
      escalate_after_days: tn.escalate_after_days ?? 0,
      escalate_holds: !!tn.escalate_holds,
      hold_reasons: holdReasons(tn),
      daily_limits: dailyLimits(tn),
      point_rules: POINT_RULES.map(r => ({ ...r, upTo: r.upTo === Infinity ? null : r.upTo })),
      points: POINTS,
    };
  }),
);
// A department's own SLA settings: working hours and days, time to close by priority, escalation. Empty = the campus's.
S.get(
  '/sla/service/:id',
  may('sla'),
  wrap(async req => {
    const sv = await one('SELECT * FROM services WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
    if (!sv) throw notFound();
    const tn = await tenantRow(req.tenantId),
      r = await svcHoursRow(sv.id),
      eff = teamHours(tn, r);
    const pol = async sid =>
      Object.fromEntries(
        (await all('SELECT priority,target_hours FROM sla_policies WHERE tenant_id=? AND service_id IS NOT DISTINCT FROM ?', req.tenantId, sid)).map(x => [
          x.priority,
          x.target_hours,
        ]),
      );
    const parent = sv.parent_id ? await one('SELECT id, name, escalate_after_hours FROM services WHERE id=?', sv.parent_id) : null;
    return {
      id: sv.id,
      name: sv.name,
      parent: parent?.name || null,
      own_hours: !!sv.work_days,
      inherited_from: !sv.work_days && r.p_work_days ? parent?.name : null,
      work_start: eff.work_start,
      work_end: eff.work_end,
      work_days: String(eff.work_days).split(',').filter(Boolean).map(Number),
      targets: await pol(sv.id),
      base_targets: { ...(await pol(null)), ...(parent ? await pol(parent.id) : {}) },
      escalate_after_hours: sv.escalate_after_hours,
      base_escalate_after_hours: parent?.escalate_after_hours ?? null,
      campus_escalate_after_days: tn.escalate_after_days ?? 0,
      escalate_holds: sv.escalate_holds,
      base_escalate_holds: !!(r.p_escalate_holds ?? tn.escalate_holds),
    };
  }),
);
S.put(
  '/sla/service/:id',
  may('sla'),
  wrap(async req => {
    const sv = await one('SELECT * FROM services WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
    if (!sv) throw notFound();
    const b = req.body || {},
      hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    let ws = null,
      we = null,
      wd = null;
    if (b.own_hours) {
      if (!hhmm.test(b.work_start) || !hhmm.test(b.work_end) || b.work_end <= b.work_start) throw bad('Working hours must be like 09:00 – 17:00');
      const days = [...new Set<number>((b.work_days || []).map(Number))].filter(d => d >= 0 && d <= 6).sort();
      if (!days.length) throw bad('Pick at least one working day');
      [ws, we, wd] = [b.work_start, b.work_end, days.join(',')];
    }
    const tg: Obj = {};
    for (const p of PRIORITIES) {
      const v = b.targets?.[p];
      if (v === '' || v == null) continue;
      const n = Number(v);
      if (!(n > 0 && n <= 5000)) throw bad('Time to close: working hours above 0 (empty = campus setting)');
      tg[p] = n;
    }
    const eh = escHours(b.escalate_after_hours),
      holds = b.escalate_holds == null || b.escalate_holds === '' ? null : b.escalate_holds ? 1 : 0;
    await tx(async () => {
      await run('UPDATE services SET work_start=?, work_end=?, work_days=?, escalate_after_hours=?, escalate_holds=? WHERE id=?', ws, we, wd, eh, holds, sv.id);
      await run('DELETE FROM sla_policies WHERE tenant_id=? AND service_id=?', req.tenantId, sv.id);
      for (const [p, h] of Object.entries(tg))
        await insert('sla_policies', { id: uid(), tenant_id: req.tenantId, service_id: sv.id, priority: p, target_hours: h });
    });
    await audit(req, 'sla.service', 'service', sv.id, b);
    return { ok: true };
  }),
);
S.put(
  '/sla',
  may('sla'),
  wrap(async req => {
    const b = req.body,
      hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!hhmm.test(b.work_start) || !hhmm.test(b.work_end) || b.work_end <= b.work_start) throw bad('Working hours must be like 09:00 – 17:00');
    const days = [...new Set<number>((b.work_days || []).map(Number))].filter(d => d >= 0 && d <= 6);
    if (!days.length) throw bad('Pick at least one working day');
    // nothing is dropped silently: a hold reason without a name, or a target that is not above 0, is said so
    if (!Array.isArray(b.hold_reasons) || b.hold_reasons.some(r => !r || !String(r.label || '').trim()))
      throw bad('Each hold reason needs a name (remove the empty row, or give it one)');
    for (const p of PRIORITIES)
      if (
        b.targets &&
        b.targets[p] !== undefined &&
        b.targets[p] !== null &&
        b.targets[p] !== '' &&
        !(Number(b.targets[p]) > 0 && Number(b.targets[p]) <= 2000)
      )
        throw bad(`Target for ${p}: hours above 0`);
    const reasons = (b.hold_reasons || [])
      .filter(r => String(r.label || '').trim())
      .map((r, i) => ({
        key:
          String(r.key || r.label)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .slice(0, 30) || 'r' + i,
        label: String(r.label).trim().slice(0, 60),
        hours: Number(r.hours),
      }));
    if (!reasons.length || reasons.some(r => !(r.hours > 0))) throw bad('Each hold reason needs a name and hours above 0');
    if (new Set(reasons.map(r => r.key)).size !== reasons.length) throw bad('Hold reasons must have different names');
    await tx(async () => {
      await run(
        'UPDATE tenants SET work_start=?, work_end=?, work_days=?, hold_reasons=? WHERE id=?',
        b.work_start,
        b.work_end,
        days.join(','),
        JSON.stringify(reasons),
        req.tenantId,
      );
      if (b.daily_limits) {
        const lim = Object.fromEntries(REQUESTOR_TYPES.map(t => [t, Number(b.daily_limits[t] ?? DAILY_LIMITS[t])]));
        if (Object.values(lim).some(v => !(Number.isInteger(v) && v >= 1 && v <= 100))) throw bad('Daily limits must be whole numbers from 1 to 100');
        await run('UPDATE tenants SET daily_limits=? WHERE id=?', JSON.stringify(lim), req.tenantId);
      }
      if (b.escalate_after_days !== undefined) {
        const d = Number(b.escalate_after_days);
        if (!(d >= 0 && d <= 60)) throw bad('Escalate after must be between 0 and 60 working days');
        await run('UPDATE tenants SET escalate_after_days=?, escalate_holds=? WHERE id=?', d, b.escalate_holds ? 1 : 0, req.tenantId);
      }
      for (const p of PRIORITIES)
        if (Number(b.targets?.[p]) > 0) {
          await run('DELETE FROM sla_policies WHERE tenant_id=? AND service_id IS NULL AND priority=?', req.tenantId, p);
          await insert('sla_policies', { id: uid(), tenant_id: req.tenantId, service_id: null, priority: p, target_hours: Number(b.targets[p]) });
        }
    });
    await audit(req, 'sla.update', 'sla', null, b);
    return { ok: true };
  }),
);
