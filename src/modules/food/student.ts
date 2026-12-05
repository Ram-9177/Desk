import { all, insert, now, one, run, uid } from '../../db.ts';
import { dayIn } from '../../lib/merge.ts';
import { CATEGORY_CHIPS, FOOD_CATEGORIES, foodCategory, mealAt } from '../../../public/shared.js';
import { BACK_DAYS, addDays, chipsOf, foodService, goodChipsOf, localHM, mealsOf, realDay, str, windowsOf } from './core.ts';
import crypto from 'node:crypto';
import { kindOf } from '../../lib/images.ts';
import { HttpErr, P, bad, createTicket, limit, notFound, queueInfo, tenantBySlug, wrap } from './ctx.ts';
import { fmtDay } from './scheduled.ts';

export const tzOf = tn => tn.timezone || 'Asia/Kolkata';
const checkLocation = async (tn, id) => {
  const any = await one('SELECT 1 AS x FROM food_locations WHERE tenant_id=? AND active=1 LIMIT 1', tn.id);
  if (!id) {
    if (any) throw bad('Please pick the mess / canteen');
    return null;
  }
  const l = await one('SELECT id, name FROM food_locations WHERE id=? AND tenant_id=? AND active=1', id, tn.id);
  if (!l) throw bad('Please pick the mess / canteen');
  return l;
};
const checkMeal = async (tn, m) => {
  const x = (await mealsOf(tn.id)).find(y => y.key === m);
  if (!x) throw bad('Please pick the meal');
  return x;
};
// the day the meal was served: today or up to BACK_DAYS before (people rate later), never ahead
const checkDay = (tn, d) => {
  const today = dayIn(tzOf(tn), now());
  if (d == null || d === '') return today;
  if (!realDay(d) || d > today || d < addDays(today, -BACK_DAYS)) throw bad(`Pick a day from the last ${BACK_DAYS + 1} days`);
  return d;
};
const text = (v, label) => {
  if (v != null && typeof v !== 'string') throw bad(`${label}: write it as text`);
  return v;
};

// Runs once at start, in order with the other food desk files (see food.js).
export function register() {
  // ---------- public: what the food screens need ----------
  P.get(
    '/:slug/food',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug),
        svc = await foodService(tn.id),
        list = await mealsOf(tn.id),
        w = windowsOf(list);
      // Before the day's first meal is served (after midnight, early morning) the form starts on yesterday's last meal: that is the one people still rate
      const hm = localHM(tzOf(tn)),
        today = dayIn(tzOf(tn), now()),
        early = list.length && !list.some(m => m.start <= hm),
        lastMeal = list.slice().sort((a, b) => (a.end < b.end ? 1 : -1))[0];
      return {
        service: svc ? { id: svc.id, code: svc.code, name: svc.name } : null,
        windows: w,
        meal_now: early ? lastMeal.key : mealAt(w as any, hm),
        day_now: early ? addDays(today, -1) : today,
        locations: await all('SELECT id, name FROM food_locations WHERE tenant_id=? AND active=1 ORDER BY sort_order, name', tn.id),
        meals: list.map(m => m.key),
        meal_list: list,
        chips: chipsOf(tn),
        good_chips: goodChipsOf(tn),
        categories: FOOD_CATEGORIES,
        today,
        back_days: BACK_DAYS,
      };
    }),
  );

  // Rate your meal: feedback only, never a ticket. One rating per meal per device a day.
  P.post(
    '/:slug/food/feedback',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug),
        b = req.body || {};
      if (b.website) throw bad('Rejected'); // honeypot
      if (!(await foodService(tn.id))) throw new HttpErr(404, 'NOT_FOUND', 'Food feedback is not open on this campus right now.'); // no Food team (or the Canteen switched off): nobody would read it
      limit('ff:' + req.ip, 1500); // a whole hostel can share one address; the real limit is one rating per meal per device a day
      const converted = b.converted_from_complaint === true,
        ml = await checkMeal(tn, b.meal),
        meal = ml.key,
        day = checkDay(tn, b.meal_date),
        loc = await checkLocation(tn, b.location_id);
      // a meal of today that has not been served yet cannot be rated (after midnight people mean yesterday's dinner)
      // (an hour's grace before the listed time: kitchens open early and the listed times are not exact)
      const early = hm => {
        const [h, m] = hm.split(':').map(Number),
          t = Math.max(0, h * 60 + m - 60);
        return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
      };
      if (day === dayIn(tzOf(tn), now()) && early(ml.start) > localHM(tzOf(tn)))
        throw bad(`${ml.name} has not been served yet today. If you mean an earlier day, pick that day.`);
      text(b.comment, 'Review');
      text(b.name, 'Name');
      const rating =
        b.rating == null || b.rating === ''
          ? null
          : typeof b.rating === 'number' || (typeof b.rating === 'string' && /^[1-5]$/.test(b.rating))
            ? Number(b.rating)
            : NaN;
      if (rating == null ? !converted : !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) throw bad('Please tap 1 to 5 stars');
      if (b.chips != null && (!Array.isArray(b.chips) || b.chips.some(c => typeof c !== 'string'))) throw bad('Pick from the listed choices');
      const chips = Array.isArray(b.chips) ? [...new Set(b.chips)] : [];
      const allowed = new Set([...chipsOf(tn), ...(converted ? Object.values(CATEGORY_CHIPS).flat() : [])]);
      if (chips.some(c => !allowed.has(c))) throw bad('Pick from the listed choices');
      const comment = str(b.comment, 1000);
      if (comment.length > 300) throw bad('Comment: at most 300 characters');
      if (converted && !comment && !chips.length && rating == null) throw bad('Write what happened');
      // one rating per meal per device a day. A request that names no device is counted as "this address with this browser",
      // so leaving the key out does not open the door to rating the same meal again and again.
      const device =
        typeof b.device_key === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(b.device_key)
          ? b.device_key
          : 'ip_' +
            crypto
              .createHash('sha256')
              .update(`${req.ip}|${req.get('user-agent') || ''}`)
              .digest('hex')
              .slice(0, 40);
      try {
        await insert('food_feedback', {
          id: uid(),
          tenant_id: tn.id,
          location_id: loc?.id,
          meal,
          rating,
          chips,
          comment: comment || null,
          requester_name: str(b.name, 80) || null,
          device_key: device,
          meal_date: day,
          converted_from_complaint: converted,
          created_at: now(),
        });
      } catch (e) {
        if (e.code === '23505')
          throw new HttpErr(
            409,
            'ALREADY_RATED',
            `You already rated ${ml.name.toLowerCase()} ${day === dayIn(tzOf(tn), now()) ? 'today' : 'on ' + fmtDay(day)}. Thank you!`,
          );
        throw e;
      }
      return { ok: true, message: 'Thanks! Your rating goes to the kitchen team.' };
    }),
  );

  // Report a problem: a normal ticket for the Food team (same-day reports of the same problem, meal and mess join one ticket). Photos are optional.
  P.post(
    '/:slug/food/complaint',
    wrap(async req => {
      const tn = await tenantBySlug(req.params.slug),
        b = req.body || {},
        svc = await foodService(tn.id);
      if (!svc) throw notFound();
      if (b.website) throw bad('Rejected');
      limit('ip:' + req.ip, 300);
      limit('c:' + (b.email || b.phone || ''), 12);
      const ml = await checkMeal(tn, b.meal),
        meal = ml.key,
        loc = await checkLocation(tn, b.location_id);
      if (!FOOD_CATEGORIES.some(c => c[0] === b.category)) throw bad('Please pick what the problem is');
      text(b.description, 'Description');
      text(b.name, 'Name');
      const description = str(b.description, 2000);
      if (!description) throw bad('Please describe the problem');
      if (b.files != null && (!Array.isArray(b.files) || b.files.some(f => !f || typeof f !== 'object'))) throw bad('Only photos (no other files)');
      const files = Array.isArray(b.files) ? b.files : [];
      for (const f of files)
        if (
          !['jpeg', 'png', 'gif', 'webp', 'heic'].includes(
            kindOf(
              Buffer.from(
                String(f.data || '')
                  .split(',')
                  .pop(),
                'base64',
              ),
            ),
          )
        )
          throw bad('Only photos (no other files)');
      const t = await createTicket(
        tn,
        {
          service_id: svc.id,
          name: str(b.name, 80),
          email: b.email,
          phone: b.phone,
          requestor_type: b.requestor_type || 'student',
          identifier: str(b.identifier, 60) || null,
          department: str(b.department, 80) || null,
          subject: `${foodCategory(b.category)} · ${ml.name}${loc ? ' · ' + loc.name : ''}`,
          description,
          location: loc?.name || 'Food service',
          form_data: { food_category: b.category, food_category_label: foodCategory(b.category), meal, meal_label: ml.name, food_location: loc?.name || '' },
          files,
          idempotency_key: b.idempotency_key,
          merge: b.merge,
          seen_notices: b.seen_notices,
        },
        { channel: 'portal', actor: { type: 'requestor', name: str(b.name, 80) }, food: true },
      );
      await run('UPDATE tickets SET food_location_id=?, meal=?, food_category=? WHERE id=? AND meal IS NULL', loc?.id || null, meal, b.category, t.id);
      return {
        ticket_no: t.own_no || t.ticket_no,
        tracking_token: t.own_token || t.tracking_token,
        due_at: t.due_at,
        merged: !!t.merged,
        affected_count: t.affected_count || 1, // a joiner gets their own number
        queue: t.status === 'open' ? await queueInfo(t) : null,
      }; // waiting in the team's daily queue: the screen says so, like any other ticket
    }),
  );
}
