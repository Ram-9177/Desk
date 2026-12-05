import { all, run, one } from '../db.ts';
import { workingBetween } from '../lib/sla.ts';
import { FAIR_KEEP_MS, fairKept, fairStale } from '../core/app.ts';
import { calFor, targetHours, tenantRow } from './domain.ts';
import { audit, bad, wrap } from '../core/http.ts';
import { isAdmin, may } from '../core/auth.ts';
import { S } from '../core/sign-in.ts';

// ---------- Fair Score: rank providers fairly across busy and quiet teams (per campus) ----------
// Every measure is relative to the provider's OWN team, so a heavy, slow flow (Maintenance) and a light, quick one (Exams)
// compete on equal terms. For each provider, over the last `window_days` (default 30):
//   work time of a ticket  = working minutes from when it reached the team to closing, minus time on hold.
//                            "Reached the team": raised, landed from the queue, moved in from another team, or reopened;
//                            whichever came last (time with another team, and time it sat closed, is nobody's work time).
//                            Work done outside working hours counts the minutes it took, never as slower than the team's usual.
//   team usual time        = median work time of the team's tickets of that priority, closed in the last `baseline_days` (90)
//                            (falls back to the team's median, then the campus median, when there are fewer than 3 tickets)
//   pace of a ticket       = work time ÷ team usual time (1.0 = the team's normal; capped at 3)
//   Pace      P = (1.5 − average pace) × 100, kept to 0–100      (0.5 → 100, 1.0 → 50, 1.5 or slower → 0)
//   On time   O = share closed within the team's own SLA × 100
//   Done right D = (1 − (accepted reopens + holds past their limit) ÷ closed) × 100
//   Load      L = min(work hours ÷ team average work hours, 1.5) ÷ 1.5 × 100
//   Fair Score = (40 P + 30 O + 15 D + 15 L) ÷ 100                    (weights changeable per campus)
// Averages are smoothed: each provider is counted as if they also had k = 5 tickets at their team's level, so 1–2 lucky
// tickets can't top the board. Ranked only with at least `min_tickets` (5) closed in the window.
// A ticket someone raised and closed themselves is left out of Pace and of the team's usual time (a one-minute ticket of
// one's own must not make colleagues look slow); if it was an internal ticket it is not counted at all.
// Someone who works in several teams is compared, ticket by ticket, with the team that ticket belongs to.
const FAIR_DEFAULTS = { weights: { pace: 40, on_time: 30, done_right: 15, load: 15 }, min_tickets: 5, window_days: 30, baseline_days: 90, k: 5 };
const fairCfg = tn => {
  let c: Obj = {};
  try {
    c = JSON.parse(tn.fair_cfg || '{}') || {};
  } catch {
    /* defaults */
  }
  return { ...FAIR_DEFAULTS, ...c, weights: { ...FAIR_DEFAULTS.weights, ...(c.weights || {}) } };
};
const median = a => {
  if (!a.length) return null;
  const b = [...a].sort((x, y) => x - y),
    m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
};
const r1 = v => Math.round(v * 10) / 10,
  clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export async function fairScores(tid) {
  const kept = fairKept.get(tid);
  if (kept && Date.now() - kept.at < FAIR_KEEP_MS) return kept.v;
  const tn = await tenantRow(tid),
    cfg = fairCfg(tn),
    nowMs = Date.now(),
    k = cfg.k,
    cals: Obj = {};
  const calOfSvc = async sid => (cals[sid] ??= await calFor(tn, sid));
  const since = d => new Date(nowMs - d * 864e5).toISOString(),
    baseDays = Math.max(cfg.baseline_days, cfg.window_days); // the usual time never looks back less far than the ranking
  const rows = await all(
    `SELECT t.id, t.service_id, t.priority, t.created_at, t.lands_at, t.work_from, t.work_held, t.closed_at, t.due_at, t.held_minutes, t.closed_by, t.created_by_user_id, s.name service
    FROM tickets t JOIN services s ON s.id=t.service_id WHERE t.tenant_id=? AND t.status='closed' AND t.closed_by IS NOT NULL AND coalesce(t.kind,'issue')<>'suggestion' AND t.closed_at>=?
      AND (coalesce(t.is_internal,0)<>1 OR coalesce(t.created_by_user_id,'')<>t.closed_by)`,
    tid,
    since(baseDays),
  );
  for (const t of rows) {
    const cal = await calOfSvc(t.service_id),
      start = t.work_from || t.lands_at || t.created_at,
      held = t.work_from ? t.work_held || 0 : t.held_minutes || 0;
    let w = workingBetween(cal, start, t.closed_at) - held;
    // no working time on the clock (an evening or holiday job, a queued ticket taken before its day): the minutes it took
    if (w < 1) {
      const from = start <= t.closed_at ? start : t.created_at;
      t.off = true;
      w = Math.min((Date.parse(t.closed_at) - Date.parse(from)) / 6e4, cal.end - cal.start);
    }
    t.work = Math.max(1, Math.round(w));
    t.self = !!t.created_by_user_id && t.created_by_user_id === t.closed_by;
  }
  // the team's usual time, per priority
  const base = rows.filter(t => !t.self),
    campusMed = median(base.map(t => t.work)) || 60,
    usual: Obj = {};
  const usualOf = t => {
    const key = t.service_id + '|' + t.priority;
    if (usual[key] != null) return usual[key];
    const sp = base.filter(x => x.service_id === t.service_id && x.priority === t.priority),
      s_ = base.filter(x => x.service_id === t.service_id);
    return (usual[key] = sp.length >= 3 ? median(sp.map(x => x.work)) : s_.length >= 3 ? median(s_.map(x => x.work)) : campusMed);
  };
  for (const t of rows) if (t.off) t.work = Math.max(1, Math.min(t.work, Math.round(usualOf(t)))); // …never slower than the team's usual
  const win = rows.filter(t => t.closed_at >= since(cfg.window_days));
  for (const t of win) {
    t.pace = Math.min(3, t.work / usualOf(t));
    t.on = t.due_at ? t.closed_at <= t.due_at : null;
  }
  // each team in the window: its tickets, how many were on time, its misses, and the hours of everyone who closed its tickets
  const NONE = { onRate: 0.8, badRate: 0, avgH: 0 },
    teams: Obj = {},
    team = id => (teams[id] ??= { tickets: [], bad: 0, hours: new Map<any, any>(), ...NONE });
  for (const t of win) {
    const tm = team(t.service_id);
    tm.tickets.push(t);
    tm.hours.set(t.closed_by, (tm.hours.get(t.closed_by) || 0) + t.work / 60);
  }
  // misses: accepted reopens and holds past their limit, in the window, counted for the person and for the ticket's team
  const bad: Obj = {};
  for (const m of await all(
    `SELECT p.user_id, t.service_id, count(*)::int n FROM provider_points p LEFT JOIN tickets t ON t.id=p.ticket_id WHERE p.tenant_id=? AND p.created_at>=?
    AND p.reason IN ('Requestor reopened the ticket','Hold ran past its hold SLA') GROUP BY p.user_id, t.service_id`,
    tid,
    since(cfg.window_days),
  )) {
    bad[m.user_id] = (bad[m.user_id] || 0) + m.n;
    if (m.service_id) team(m.service_id).bad += m.n;
  }
  for (const tm of Object.values(teams)) {
    const due = tm.tickets.filter(t => t.on !== null);
    tm.onRate = due.length ? due.filter(t => t.on).length / due.length : NONE.onRate;
    tm.badRate = tm.tickets.length ? tm.bad / tm.tickets.length : 0;
    tm.avgH = tm.hours.size ? [...tm.hours.values()].reduce((a, h) => a + h, 0) / tm.hours.size : 0;
  }
  const people = await all(
    `SELECT u.id, u.name FROM users u WHERE (u.tenant_id=? OR EXISTS (SELECT 1 FROM service_members m2 WHERE m2.user_id=u.id AND m2.tenant_id=?)) AND u.is_active=1 AND ((u.role='provider' AND NOT EXISTS (SELECT 1 FROM canteen_managers c JOIN tenants ct ON ct.id=c.tenant_id WHERE c.user_id=u.id AND c.tenant_id=u.tenant_id AND ct.canteen_on=1) AND NOT EXISTS (SELECT 1 FROM lead_callers lc JOIN tenants lt ON lt.id=lc.tenant_id WHERE lc.user_id=u.id AND lc.tenant_id=u.tenant_id AND lt.leads_on=1)) OR EXISTS (SELECT 1 FROM service_members m WHERE m.user_id=u.id)) ORDER BY u.name`,
    tid,
    tid,
  );
  const mine = Object.fromEntries(people.map(p => [p.id, []]));
  for (const t of win) mine[t.closed_by]?.push(t);
  // the team shown beside a name: where they closed most tickets (equal: by name), else the first team they are in
  const firstSvc = Object.fromEntries(
    (
      await all(
        `SELECT DISTINCT ON (m.user_id) m.user_id, s.id, s.name FROM service_members m JOIN services s ON s.id=m.service_id WHERE m.tenant_id=? ORDER BY m.user_id, s.name, s.id`,
        tid,
      )
    ).map(r => [r.user_id, r]),
  );
  const homeOf = p => {
    const c: Obj = {};
    for (const t of mine[p.id]) (c[t.service_id] ??= { id: t.service_id, name: t.service, n: 0 }).n++;
    const top = Object.values(c).sort((x, y) => y.n - x.n || x.name.localeCompare(y.name) || x.id.localeCompare(y.id))[0];
    return top ? { id: top.id, name: top.name } : firstSvc[p.id] ? { id: firstSvc[p.id].id, name: firstSvc[p.id].name } : { id: null, name: 'No team yet' };
  };
  const W = cfg.weights,
    wsum = Math.max(1, W.pace + W.on_time + W.done_right + W.load);
  const out = people.map(p => {
    const T = mine[p.id],
      n = T.length,
      home = homeOf(p),
      paced = T.filter(t => !t.self),
      due = T.filter(t => t.on !== null),
      onN = due.filter(t => t.on).length,
      miss = bad[p.id] || 0;
    // what this person's team does on average; for someone in several teams, in the mix of their own tickets
    const mix = f => (n ? T.reduce((a, t) => a + f(teams[t.service_id]), 0) / n : f(teams[home.id] || NONE));
    const teamOn = mix(tm => tm.onRate),
      teamBad = mix(tm => tm.badRate),
      teamAvgH = mix(tm => tm.avgH);
    const pace = (paced.reduce((a, t) => a + t.pace, 0) + k * 1) / (paced.length + k);
    const onRate = (onN + k * teamOn) / (due.length + k);
    const doneRate = 1 - Math.min(1, (miss + k * teamBad) / (n + k));
    const hours = T.reduce((a, t) => a + t.work, 0) / 60;
    const P = clamp((1.5 - pace) * 100, 0, 100),
      O = onRate * 100,
      D = doneRate * 100,
      L = teamAvgH ? (Math.min(hours / teamAvgH, 1.5) / 1.5) * 100 : 0;
    const usualH = paced.length ? median(paced.map(t => usualOf(t))) / 60 : null,
      ownH = paced.length ? median(paced.map(t => t.work)) / 60 : null;
    return {
      id: p.id,
      name: p.name,
      team: home.name,
      team_id: home.id,
      tickets: n,
      eligible: n >= cfg.min_tickets,
      pace: r1(pace * 100) / 100,
      on_time_pct: Math.round(onRate * 100),
      on_time_count: onN,
      on_time_of: due.length,
      reopens_holds: miss,
      hours: r1(hours),
      team_avg_hours: r1(teamAvgH),
      typical_hours: ownH == null ? null : r1(ownH),
      team_typical_hours: usualH == null ? null : r1(usualH),
      parts: { pace: Math.round(P), on_time: Math.round(O), done_right: Math.round(D), load: Math.round(L) },
      score: r1((W.pace * P + W.on_time * O + W.done_right * D + W.load * L) / wsum),
    };
  });
  const ranked: Obj[] = out.filter(x => x.eligible).sort((a, b) => b.score - a.score || b.tickets - a.tickets || a.name.localeCompare(b.name));
  ranked.forEach((x, i) => {
    x.rank = i && ranked[i - 1].score === x.score ? ranked[i - 1].rank : i + 1;
  }); // equal scores share a place: 1, 2, 3, 3, 5
  // Departments ranked against each other with the SAME math as people (same four parts, weights, smoothing and minimum
  // tickets). The one difference: a team can't be compared with "its own team", so its pace is measured against its own
  // SLA target for each ticket's priority (1.0 = used exactly the target time), which keeps long-job and quick teams fair.
  //   Pace      P = (1.5 − average of work time ÷ SLA target) × 100, kept to 0–100
  //   On time   O = share closed within the department's SLA × 100
  //   Done right D = (1 − (accepted reopens + holds past their limit) ÷ closed) × 100
  //   Load      L = min(work hours ÷ the average department's work hours, 1.5) ÷ 1.5 × 100
  //   Score = (W.pace P + W.on_time O + W.done_right D + W.load L) ÷ ΣW, smoothed with k tickets at the campus's level
  // Points = the lifetime points its providers earned on its tickets in the window. Members (admins only) = who is in the team.
  const tgt: Obj = {},
    targetOf = async t => (tgt[t.service_id + '|' + t.priority] ??= (await targetHours(tid, t.service_id, t.priority)) * 60);
  const svcs = await all(`SELECT s.id, s.name, s.parent_id FROM services s WHERE s.tenant_id=? AND s.is_active=1 ORDER BY s.sort_order, s.name`, tid);
  const openBy = Object.fromEntries(
    (
      await all(
        `SELECT service_id, count(*)::int n FROM tickets WHERE tenant_id=? AND status IN ('open','in_progress','hold') AND coalesce(kind,'issue')<>'suggestion' GROUP BY service_id`,
        tid,
      )
    ).map(r => [r.service_id, r.n]),
  );
  const ptsBy: Obj = {},
    badBy: Obj = {};
  for (const r of await all(
    `SELECT t.service_id, sum(pp.points)::int pts, count(*) FILTER (WHERE pp.reason IN ('Requestor reopened the ticket','Hold ran past its hold SLA'))::int bad
      FROM provider_points pp JOIN tickets t ON t.id=pp.ticket_id WHERE pp.tenant_id=? AND pp.created_at>=? GROUP BY t.service_id`,
    tid,
    since(cfg.window_days),
  )) {
    ptsBy[r.service_id] = r.pts;
    badBy[r.service_id] = r.bad;
  }
  const memberRows = await all(
    `SELECT m.service_id, u.id, u.name, u.role, u.last_login_at FROM service_members m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=? AND u.is_active=1 ORDER BY u.name`,
    tid,
  );
  const scoreOf = Object.fromEntries(out.map(x => [x.id, x]));
  for (const t of win) t.sla = Math.min(3, t.work / (await targetOf(t)));
  const winOn = win.filter(t => t.on !== null),
    campusOn = winOn.length ? winOn.filter(t => t.on).length / winOn.length : 0.8;
  const campusBad = win.length ? Object.values(badBy as Obj).reduce((a, b) => a + b, 0) / win.length : 0;
  const hoursBy = Object.fromEntries(svcs.map(sv => [sv.id, win.filter(t => t.service_id === sv.id).reduce((a, t) => a + t.work, 0) / 60]));
  const busy = Object.values(hoursBy as Obj).filter(h => h > 0),
    avgH = busy.length ? busy.reduce((a, b) => a + b, 0) / busy.length : 0;
  const depts: any[] = [];
  for (const sv of svcs) {
    const ts = win.filter(t => t.service_id === sv.id),
      n = ts.length,
      open = openBy[sv.id] || 0,
      mem = memberRows.filter(m => m.service_id === sv.id);
    if (!n && !open && !mem.length) continue;
    const onT = ts.filter(t => t.on !== null),
      bad_ = badBy[sv.id] || 0;
    const pace = (ts.reduce((a, t) => a + t.sla, 0) + k * 1) / (n + k);
    const onRate = (onT.filter(t => t.on).length + k * campusOn) / (onT.length + k);
    const doneRate = 1 - Math.min(1, (bad_ + k * campusBad) / (n + k));
    const P = clamp((1.5 - pace) * 100, 0, 100),
      O = onRate * 100,
      D = doneRate * 100,
      L = avgH ? (Math.min(hoursBy[sv.id] / avgH, 1.5) / 1.5) * 100 : 0;
    const members: Obj[] = mem
      .map(m => {
        const c = ts.filter(t => t.closed_by === m.id).length,
          sc = scoreOf[m.id];
        return {
          id: m.id,
          name: m.name,
          closed: c,
          active: c > 0,
          score: sc?.eligible ? sc.score : null,
          parts: sc?.parts || null,
          tickets: sc?.tickets || 0,
          last_login_at: m.last_login_at,
        };
      })
      // ranked inside the team by Fair Score (1, 2, 3 …); people without enough closed tickets follow, unranked
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.closed - a.closed || a.name.localeCompare(b.name));
    members.forEach((m, i) => {
      m.rank = m.score != null ? i + 1 : null;
    });
    depts.push({
      id: sv.id,
      name: sv.name,
      sub: !!sv.parent_id,
      tickets: n,
      open,
      eligible: n >= cfg.min_tickets,
      hours: r1(hoursBy[sv.id]),
      points: ptsBy[sv.id] || 0,
      sla_used: r1(pace * 100) / 100,
      on_time_pct: Math.round(O),
      reopens_holds: bad_,
      size: mem.length,
      active_count: members.filter(m => m.active).length,
      members,
      parts: { pace: Math.round(P), on_time: Math.round(O), done_right: Math.round(D), load: Math.round(L) },
      score: r1((W.pace * P + W.on_time * O + W.done_right * D + W.load * L) / wsum),
    });
  }
  const dr = depts.filter(d => d.eligible).sort((a, b) => b.score - a.score || b.tickets - a.tickets);
  dr.forEach((d, i) => {
    d.rank = i + 1;
  });
  const v = {
    cfg,
    departments: [...dr, ...depts.filter(d => !d.eligible).sort((a, b) => b.tickets - a.tickets)],
    rows: [...ranked, ...out.filter(x => !x.eligible).sort((a, b) => b.tickets - a.tickets || a.name.localeCompare(b.name))],
  };
  fairKept.set(tid, { at: Date.now(), v });
  return v;
}
S.get(
  '/fair',
  wrap(async req => {
    const f = await fairScores(req.tenantId),
      admin = isAdmin(req.user);
    // everyone sees the department ranking; who is in each team (and who is active) only for admins
    const departments = f.departments.map(({ members, ...d }) => (admin ? { ...d, members } : d));
    return { ...f, departments, me: f.rows.find(x => x.id === req.user.id) || null };
  }),
);
S.put(
  '/fair',
  may('sla'),
  wrap(async req => {
    const b = req.body || {},
      cur = fairCfg(await tenantRow(req.tenantId)),
      w = { ...cur.weights };
    // only whole numbers, as numbers or digits: an emptied box is told so, never quietly saved as 0
    const whole = (v, lo, hi, label) => {
      const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,4}$/.test(v.trim()) ? Number(v) : NaN;
      if (!(Number.isInteger(n) && n >= lo && n <= hi)) throw bad(`${label}: a whole number ${lo} to ${hi}`);
      return n;
    };
    const extra = Object.keys(b).filter(x => !['weights', 'min_tickets', 'window_days', 'baseline_days'].includes(x));
    if (extra.length) throw bad(`Not a Fair Score setting: ${extra.join(', ')}`);
    if (b.weights !== undefined) {
      if (!b.weights || typeof b.weights !== 'object' || Array.isArray(b.weights) || Object.keys(b.weights).some(x => !(x in w)))
        throw bad('Weights: pace, on_time, done_right and load, each a whole number 0 to 100');
      for (const kk of Object.keys(b.weights)) w[kk] = whole(b.weights[kk], 0, 100, 'Weights');
    }
    if (!Object.values(w as Obj).some(v => v > 0)) throw bad('At least one weight above 0');
    const num = (v, lo, hi, def, label) => (v === undefined ? def : whole(v, lo, hi, label));
    const c = {
      weights: w,
      min_tickets: num(b.min_tickets, 1, 100, cur.min_tickets, 'Minimum tickets'),
      window_days: num(b.window_days, 7, 365, cur.window_days, 'Ranking window (days)'),
      baseline_days: num(b.baseline_days, 14, 730, cur.baseline_days, 'Team usual time from (days)'),
      k: cur.k,
    };
    if (c.baseline_days < c.window_days)
      throw bad(`“Team usual time from” (${c.baseline_days} days) must look back at least as far as the ranking window (${c.window_days} days)`);
    await run('UPDATE tenants SET fair_cfg=? WHERE id=?', JSON.stringify(c), req.tenantId);
    fairStale(req.tenantId);
    await audit(req, 'fair.update', 'tenant', req.tenantId, c);
    return { ok: true, cfg: c };
  }),
);
S.get(
  '/points',
  wrap(async req => ({
    me: (await one('SELECT coalesce(sum(points),0) total FROM provider_points WHERE tenant_id=? AND user_id=?', req.tenantId, req.user.id)).total,
    history: await all(
      `SELECT p.points, p.reason, p.created_at, t.ticket_no, t.id ticket_id FROM provider_points p LEFT JOIN tickets t ON t.id=p.ticket_id
    WHERE p.tenant_id=? AND p.user_id=? ORDER BY p.created_at DESC LIMIT 15`,
      req.tenantId,
      req.user.id,
    ),
    leaderboard: await all(
      `SELECT u.id, u.name, coalesce((SELECT sum(points) FROM provider_points p WHERE p.user_id=u.id AND p.tenant_id=?),0) points,
      (SELECT count(*) FROM tickets t WHERE t.closed_by=u.id AND t.status='closed') closed,
      (SELECT round(100.0*count(*) FILTER (WHERE t.closed_at<=t.due_at)/greatest(1,count(*))) FROM tickets t WHERE t.closed_by=u.id AND t.status='closed' AND t.due_at IS NOT NULL) on_time
    FROM users u WHERE (u.tenant_id=? OR EXISTS (SELECT 1 FROM service_members m2 WHERE m2.user_id=u.id AND m2.tenant_id=?)) AND u.is_active=1 AND ((u.role='provider' AND NOT EXISTS (SELECT 1 FROM canteen_managers c JOIN tenants ct ON ct.id=c.tenant_id WHERE c.user_id=u.id AND c.tenant_id=u.tenant_id AND ct.canteen_on=1) AND NOT EXISTS (SELECT 1 FROM lead_callers lc JOIN tenants lt ON lt.id=lc.tenant_id WHERE lc.user_id=u.id AND lc.tenant_id=u.tenant_id AND lt.leads_on=1)) OR EXISTS (SELECT 1 FROM service_members m WHERE m.user_id=u.id))
    ORDER BY points DESC, closed DESC`,
      req.tenantId,
      req.tenantId,
      req.tenantId,
    ),
  })),
);
