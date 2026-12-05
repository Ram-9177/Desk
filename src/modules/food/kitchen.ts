import { all, insert, now, one, run, tx, uid } from '../../db.ts';
import { HM, chipsOf, feedbackIn, foodService, goodChipsOf, mealsFor, mealsOf, realDay, str, summarize, windowsOf } from './core.ts';
import { dayIn } from '../../lib/merge.ts';
import { FOOD_CHIPS, MEAL_NAMES, MEAL_PALETTE, foodCategory } from '../../../public/shared.js';
import { HttpErr, S, audit, bad, d, notFound, tenantRow, wrap } from './ctx.ts';
import { tzOf } from './student.ts';

// ---------- staff: kitchen dashboard (food providers and admins) ----------
const foodAccess = async req => {
  d.adminMay(req, 'food'); // a campus admin with Food scores turned off
  const svc = await foodService(req.tenantId);
  if (!svc) throw new HttpErr(404, 'NOT_FOUND', 'No food service on this campus yet. Set a service’s form type to Food.');
  if (
    req.user.role === 'provider' &&
    !(await one(
      `SELECT 1 AS x FROM service_members m JOIN services s ON s.id=m.service_id
      WHERE m.user_id=? AND s.tenant_id=? AND s.form_schema::jsonb->>'form_type'='food'`,
      req.user.id,
      req.tenantId,
    ))
  )
    throw new HttpErr(403, 'FORBIDDEN', 'Only the food team and admins see food scores');
  return svc;
};
const range = (req, tn) => {
  const today = dayIn(tzOf(tn), now()),
    q = req.query;
  const to = realDay(q.to) ? q.to : today,
    from = realDay(q.from) ? q.from : today;
  if (from > to) throw bad('From must be on or before To');
  if ((+new Date(to + 'T00:00:00Z') - +new Date(from + 'T00:00:00Z')) / 864e5 > 400) throw bad('Pick dates at most 400 days apart');
  return { from, to, today };
};
// Complaints (tickets, not feedback) raised in the period: how many, still open, by problem and by meal (one joined into another counts there only)
const complaintSplit = async (svc, from, to, loc, meals) => {
  const rows = await all(
    `SELECT status, meal, food_category FROM tickets WHERE service_id=? AND joined_into IS NULL AND created_date>=? AND created_date<=? ${loc ? 'AND food_location_id=?' : ''}`,
    svc.id,
    from,
    to,
    ...(loc ? [loc] : []),
  );
  // a ticket without a food category or meal (entered by staff, or from before the team became Food) is "Not given"
  const by = f =>
    Object.entries(
      rows.reduce((m, r) => {
        const k = f(r) || '-';
        m[k] = (m[k] || 0) + 1;
        return m;
      }, {} as Obj),
    ).sort((a: any, b: any) => b[1] - a[1]);
  return {
    total: rows.length,
    open: rows.filter(r => ['open', 'in_progress', 'hold'].includes(r.status)).length,
    closed: rows.filter(r => r.status === 'closed').length,
    rejected: rows.filter(r => r.status === 'rejected').length,
    by_category: by(r => r.food_category).map(([k, n]) => ({ key: k, label: k === '-' ? 'Not given' : foodCategory(k), count: n })),
    by_meal: by(r => r.meal).map(([k, n]) => ({
      key: k,
      label: k === '-' ? 'Not given' : meals.find(m => m.key === k)?.name || MEAL_NAMES[k] || k,
      count: n,
    })),
  };
};

// Runs once at start, in order with the other food desk files (see food.js).
export function register() {
  S.get(
    '/food/access',
    wrap(async req => {
      try {
        const s = await foodAccess(req);
        return { ok: true, service: { id: s.id, name: s.name } };
      } catch {
        return { ok: false };
      }
    }),
  );
  S.get(
    '/food/dashboard',
    wrap(async req => {
      const svc = await foodAccess(req),
        tn = await tenantRow(req.tenantId),
        { from, to, today } = range(req, tn),
        loc = req.query.location || null;
      const tr = await feedbackIn(tn.id, today, today, loc),
        pr = await feedbackIn(tn.id, from, to, loc),
        meals = await mealsFor(tn.id, [...tr, ...pr]);
      return {
        service: { id: svc.id, name: svc.name },
        meals,
        good_chips: goodChipsOf(tn),
        today: summarize(tr, today, today, meals),
        period: summarize(pr, from, to, meals),
        locations: await all('SELECT id, name, active FROM food_locations WHERE tenant_id=? ORDER BY sort_order, name', tn.id),
        complaints: (await one(`SELECT count(*)::int n FROM tickets WHERE service_id=? AND status IN ('open','in_progress','hold')`, svc.id)).n,
        complaint_split: await complaintSplit(svc, from, to, loc, meals),
      };
    }),
  );
  // One meal's feedback for the period: its cumulative summary and every entry (newest first, 50 a page; filter by stars or written reviews)
  S.get(
    '/food/meal',
    wrap(async req => {
      await foodAccess(req);
      const tn = await tenantRow(req.tenantId),
        { from, to } = range(req, tn),
        q = req.query;
      const all_ = (await feedbackIn(tn.id, from, to, q.location || null)).filter(r => r.meal === q.meal),
        meals = await mealsFor(tn.id, all_);
      const meal = meals.find(m => m.key === q.meal) || (await mealsOf(tn.id, true)).find(m => m.key === q.meal);
      if (!meal) throw notFound();
      const stars = Number(q.stars) || 0,
        written = q.written === '1';
      const list = all_.filter(r => (!stars || r.rating === stars) && (!written || r.comment));
      // "Show more" names the last row it showed: the next page starts right after it, also when new feedback arrived meanwhile
      const after = q.after ? list.findIndex(r => r.id === q.after) : -1,
        off = after >= 0 ? after + 1 : Math.max(0, Number(q.offset) || 0);
      return {
        meal: { key: meal.key, name: meal.name, color: meal.color },
        from,
        to,
        summary: summarize(all_, from, to, [meal]),
        total: list.length,
        offset: off,
        rows: list.slice(off, off + 50).map(r => ({
          id: r.id,
          at: r.created_at,
          day: r.meal_date,
          rating: r.rating,
          chips: r.chips || [],
          comment: r.comment,
          name: r.requester_name,
          location: r.location,
          converted: r.converted_from_complaint,
        })),
      };
    }),
  );
  S.get('/food/feedback.csv', async (req, res, next) => {
    try {
      await foodAccess(req);
      const tn = await tenantRow(req.tenantId),
        { from, to } = range(req, tn);
      const rows = await feedbackIn(tn.id, from, to, req.query.location || null),
        names = Object.fromEntries((await mealsFor(tn.id, rows)).map(m => [m.key, m.name]));
      const cols = [
        'meal_date',
        'meal',
        'meal_key',
        'location',
        'rating',
        'chips',
        'comment',
        'requester_name',
        'converted_from_complaint',
        'sent_at_campus_time',
        'created_at',
      ];
      const at = iso => new Date(iso).toLocaleString('sv-SE', { timeZone: tzOf(tn) }).slice(0, 16);
      // typed text that starts with = + - @ would run as a formula when the file is opened in a spreadsheet: an apostrophe makes it text
      const cell = v => {
        const x = String(Array.isArray(v) ? v.join('; ') : (v ?? ''));
        return `"${(/^[=+\-@\t\r]/.test(x) ? "'" + x : x).replace(/"/g, '""')}"`;
      };
      const line = r =>
        cols
          .map(c => cell(c === 'meal' ? names[r.meal] || r.meal : c === 'meal_key' ? r.meal : c === 'sent_at_campus_time' ? at(r.created_at) : r[c]))
          .join(',');
      res
        .type('text/csv')
        .attachment(`food-feedback-${from}-to-${to}.csv`)
        .send('\ufeff' + [cols.join(','), ...rows.map(line)].join('\n'));
    } catch (e) {
      next(e);
    }
  });
  // admin: messes / canteens and meal times
  S.get(
    '/food/settings',
    wrap(async req => {
      d.adminMay(req, 'food');
      const tn = await tenantRow(req.tenantId);
      return {
        windows: windowsOf(await mealsOf(req.tenantId)),
        meals: await mealsOf(req.tenantId, true),
        chips: chipsOf(tn),
        good_chips: goodChipsOf(tn),
        default_chips: FOOD_CHIPS,
        locations: await all('SELECT id, name, active, sort_order FROM food_locations WHERE tenant_id=? ORDER BY sort_order, name', req.tenantId),
      };
    }),
  );
  // Everything is checked first and then saved together: either all of it is in, or nothing changed.
  S.put(
    '/food/settings',
    wrap(async req => {
      if (req.user.role === 'provider') throw new HttpErr(403, 'FORBIDDEN', 'Only admins change food settings');
      d.adminMay(req, 'food');
      const b = req.body || {},
        tn = await tenantRow(req.tenantId),
        obj = x => x && typeof x === 'object' && !Array.isArray(x);
      // meals: the full list [{ key?, name, start, end, color?, active }]; windows: { key: [from, to] } (times only)
      const old = await mealsOf(req.tenantId, true);
      const gone: any[] = [];
      let meals = old.map(m => ({ ...m }));
      if (b.meals !== undefined) {
        if (!Array.isArray(b.meals) || !b.meals.length) throw bad('Keep at least one meal');
        if (b.meals.length > 20) throw bad('At most 20 meals');
        const keys = new Set<any>(),
          next: any[] = [];
        for (const x of b.meals) {
          if (!obj(x) || typeof x.name !== 'string') throw bad('Every meal needs a name');
          const name = x.name.trim().replace(/\s+/g, ' ');
          if (!name) throw bad('Every meal needs a name');
          if (name.length > 40) throw bad(`“${name.slice(0, 20)}…”: a meal name has at most 40 characters`);
          let key = old.some(m => m.key === x.key)
            ? x.key
            : name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '_')
                .replace(/^_|_$/g, '')
                .slice(0, 24) || 'meal';
          if (keys.has(key)) {
            if (old.some(m => m.key === x.key)) throw bad('Two meals are the same');
            let i = 2;
            while (keys.has(key + '_' + i)) i++;
            key += '_' + i;
          }
          keys.add(key);
          next.push({
            key,
            name,
            start: x.start,
            end: x.end,
            color: /^#[0-9a-fA-F]{6}$/.test(x.color || '') ? x.color : old.find(m => m.key === key)?.color || null,
            active: x.active !== false && x.active !== 0,
          });
        }
        if (new Set(next.map(m => m.name.toLowerCase())).size !== next.length) throw bad('Two meals have the same name');
        if (!next.some(m => m.active)) throw bad('Keep at least one meal switched on');
        // a removed meal that has ratings or complaints is only switched off (they keep its name); one that was never used is deleted
        for (const m of old)
          if (!keys.has(m.key)) {
            const used =
              (await one('SELECT 1 AS x FROM food_feedback WHERE tenant_id=? AND meal=? LIMIT 1', req.tenantId, m.key)) ||
              (await one('SELECT 1 AS x FROM tickets WHERE tenant_id=? AND meal=? LIMIT 1', req.tenantId, m.key));
            if (used) next.push({ ...m, active: false });
            else gone.push(m.key);
          }
        meals = next;
      }
      if (b.windows !== undefined) {
        if (!obj(b.windows)) throw bad('Meal times must be given per meal');
        for (const [k, w] of Object.entries(b.windows)) {
          const m = meals.find(x => x.key === k);
          if (m && Array.isArray(w)) [m.start, m.end] = w;
        }
      }
      for (const m of meals)
        if (typeof m.start !== 'string' || typeof m.end !== 'string' || !HM.test(m.start) || !HM.test(m.end) || m.start >= m.end)
          throw bad(`${m.name}: times as HH:MM, start before end`);
      // in serving order (by start time), switched-off meals last; a new meal takes a colour no other meal has
      meals.sort((x, y) => +y.active - +x.active || (x.start < y.start ? -1 : x.start > y.start ? 1 : 0));
      for (const m of meals)
        if (!m.color || meals.some(o => o !== m && o.color === m.color && meals.indexOf(o) < meals.indexOf(m)))
          m.color = MEAL_PALETTE.find(c => !meals.some(o => o !== m && o.color === c)) || m.color || MEAL_PALETTE[meals.indexOf(m) % MEAL_PALETTE.length];
      let chips, good;
      if (b.chips !== undefined) {
        if (!Array.isArray(b.chips) || b.chips.some(x => typeof x !== 'string')) throw bad('Tags must be a list of words');
        chips = [...new Set(b.chips.map(x => str(x, 30)).filter(Boolean))];
        if (!chips.length) throw bad('Keep at least one tag');
        if (chips.length > 20) throw bad('At most 20 tags');
      }
      if (b.good_chips !== undefined) {
        if (!Array.isArray(b.good_chips) || b.good_chips.some(x => typeof x !== 'string')) throw bad('Tags must be a list of words');
        good = [...new Set(b.good_chips.map(x => str(x, 30)))].filter(c => (chips || chipsOf(tn)).includes(c));
      }
      if (b.locations !== undefined && (!Array.isArray(b.locations) || b.locations.some(l => !obj(l) || typeof l.name !== 'string')))
        throw bad('Every location needs a name');
      const names = (b.locations || []).map(l => str(l.name, 80));
      if (names.some(n => !n)) throw bad('Every location needs a name');
      if (new Set(names.map(n => n.toLowerCase())).size !== names.length) throw bad('Two locations have the same name');
      await tx(async () => {
        await one('SELECT pg_advisory_xact_lock(hashtext(?)) AS x', 'food-settings:' + req.tenantId); // two admins saving at once: one after the other
        if (chips) await run('UPDATE tenants SET food_chips=? WHERE id=?', JSON.stringify(chips), req.tenantId);
        if (good || chips)
          await run(
            'UPDATE tenants SET food_chips_good=? WHERE id=?',
            JSON.stringify(good || goodChipsOf({ ...tn, food_chips: JSON.stringify(chips) })),
            req.tenantId,
          );
        if (b.meals !== undefined || b.windows !== undefined) {
          await run('DELETE FROM food_meals WHERE tenant_id=?', req.tenantId);
          for (const [i, m] of meals.entries())
            await insert('food_meals', {
              id: uid(),
              tenant_id: req.tenantId,
              key: m.key,
              name: m.name,
              color: m.color,
              start_time: m.start,
              end_time: m.end,
              sort_order: i,
              active: m.active ? 1 : 0,
            });
        }
        if (b.locations) {
          // names may swap in one save: every row first gets a name no other row can have
          const mine: any[] = [];
          for (const l of b.locations)
            mine.push(l.id && (await one('SELECT id FROM food_locations WHERE id=? AND tenant_id=?', l.id, req.tenantId)) ? l.id : null);
          for (const id of mine.filter(Boolean)) await run('UPDATE food_locations SET name=? WHERE id=?', '\u0001' + id, id);
          for (const [i, l] of b.locations.entries()) {
            const on = l.active === false || l.active === 0 ? 0 : 1;
            if (mine[i]) await run('UPDATE food_locations SET name=?, active=?, sort_order=? WHERE id=?', names[i], on, i, mine[i]);
            else await insert('food_locations', { id: uid(), tenant_id: req.tenantId, name: names[i], active: on, sort_order: i });
          }
        }
      });
      await audit(req, 'food.settings', 'tenant', req.tenantId, {
        meals: b.meals !== undefined || b.windows !== undefined ? meals.filter(m => m.active).map(m => m.name) : undefined,
        removed: gone.length ? gone : undefined,
        tags: chips,
        places: b.locations ? names : undefined,
      });
      return { ok: true };
    }),
  );
}
