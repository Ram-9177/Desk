// Food & catering. Students rate a meal (feedback: no ticket; it feeds the kitchen's scores, charts and reports) or
// report a serious problem (a complaint: a normal ONE Desk ticket for the food service, with the usual duplicate merge).
// Wired from server.js, which passes in its routers and helpers.
import { one, all } from '../../db.ts';
import { MEALS, DEFAULT_MEALS, MEAL_NAMES, MEAL_COLORS, MEAL_PALETTE, FOOD_CHIPS, DEFAULT_MEAL_WINDOWS } from '../../../public/shared.js';

export const BACK_DAYS = 6; // ratings for meals up to 6 days back (a week including today)
export const HM = /^([01]\d|2[0-3]):[0-5]\d$/,
  YMD = /^\d{4}-\d{2}-\d{2}$/;
export const str = (v, max) =>
  String(v ?? '')
    .trim()
    .slice(0, max);
export const localHM = (tz, d = new Date()) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
export const addDays = (ymd, n) => {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const realDay = d => typeof d === 'string' && YMD.test(d) && !isNaN(+new Date(d + 'T00:00:00Z')) && addDays(d, 0) === d; // a day that exists (not 30 Feb)
export const avg = a => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const mealWindows = async tid => ({
  ...DEFAULT_MEAL_WINDOWS,
  ...Object.fromEntries(
    (await all('SELECT meal, start_time, end_time FROM meal_windows WHERE tenant_id=?', tid)).map(r => [r.meal, [r.start_time, r.end_time]]),
  ),
});
// The campus's meals, in serving order: [{ key, name, color, start, end, active }]. Until the admin saves their own: breakfast,
// lunch and dinner, with any times saved earlier; and Snacks too on a campus that used it before meals became editable (it
// has a saved time or ratings for it), so an upgrade never takes a meal away. all: include switched-off meals (old ratings keep their name).
export async function mealsOf(tid, all_ = false) {
  let rows = await all('SELECT key, name, color, start_time, end_time, active FROM food_meals WHERE tenant_id=? ORDER BY sort_order, start_time', tid);
  if (!rows.length) {
    const w = await mealWindows(tid),
      had = new Set(
        (await all('SELECT meal FROM meal_windows WHERE tenant_id=? UNION SELECT meal FROM food_feedback WHERE tenant_id=?', tid, tid)).map(r => r.meal),
      );
    rows = MEALS.filter(m => DEFAULT_MEALS.includes(m) || had.has(m)).map(m => ({
      key: m,
      name: MEAL_NAMES[m],
      color: MEAL_COLORS[m],
      start_time: w[m][0],
      end_time: w[m][1],
      active: 1,
    }));
  }
  return rows
    .filter(r => all_ || r.active)
    .map((r, i) => ({
      key: r.key,
      name: r.name,
      color: r.color || MEAL_PALETTE[i % MEAL_PALETTE.length],
      start: r.start_time,
      end: r.end_time,
      active: !!r.active,
    }));
}
// The meals a summary shows: the active ones, plus any switched-off meal that still has feedback in it
export async function mealsFor(tid, rows) {
  const list = await mealsOf(tid, true),
    had = new Set(rows.map(r => r.meal));
  return [
    ...list.filter(m => m.active || had.has(m.key)),
    ...[...had]
      .filter(k => !list.some(m => m.key === k))
      .map((k, i) => ({ key: k, name: MEAL_NAMES[k] || k, color: MEAL_COLORS[k] || MEAL_PALETTE[(list.length + i) % MEAL_PALETTE.length], active: false })),
  ];
}
export const windowsOf = meals => Object.fromEntries(meals.map(m => [m.key, [m.start, m.end]]));
// "What stood out?" tags on the rating form, set by the admin
export const chipsOf = tn => {
  try {
    const c = JSON.parse(tn.food_chips || 'null');
    if (Array.isArray(c) && c.length) return c;
  } catch {
    /* default */
  }
  return FOOD_CHIPS;
};
// The tags that are praise ("Good food", "Tasty"): the admin marks them; every other tag counts as an issue. Until marked,
// a tag that starts with "Good" or carries a thumbs-up is praise.
export const goodChipsOf = tn => {
  const chips = chipsOf(tn);
  try {
    const g = JSON.parse(tn.food_chips_good || 'null');
    if (Array.isArray(g)) return g.filter(c => chips.includes(c));
  } catch {
    /* default */
  }
  return chips.filter(c => /^good\b|👍/i.test(c));
};
// the campus's food service; none when the campus has the Canteen switched off (Tenants → Features), so every food screen goes quiet
export const foodService = tid =>
  one(
    `SELECT * FROM services WHERE tenant_id=? AND is_active=1 AND form_schema::jsonb->>'form_type'='food'
  AND NOT coalesce((SELECT t.features_off FROM tenants t WHERE t.id=services.tenant_id), '[]')::jsonb @> '["canteen"]'::jsonb ORDER BY sort_order, name LIMIT 1`,
    tid,
  );

// ---------- aggregation (dashboard and reports share it) ----------
export async function feedbackIn(tid, from, to, location?) {
  return all(
    `SELECT f.*, l.name location FROM food_feedback f LEFT JOIN food_locations l ON l.id=f.location_id
    WHERE f.tenant_id=? AND f.meal_date>=? AND f.meal_date<=? ${location ? 'AND f.location_id=?' : ''} ORDER BY f.created_at DESC`,
    tid,
    from,
    to,
    ...(location ? [location] : []),
  );
}
const topChips = (rows, n = 3) =>
  Object.entries(rows.flatMap(r => r.chips || []).reduce((m, c) => ((m[c] = (m[c] || 0) + 1), m), {} as Obj))
    .sort((a: any, b: any) => b[1] - a[1])
    .slice(0, n)
    .map(([chip, count]) => ({ chip, count }));
// The words students use most in their reviews: phrases like "too salty" or "cold rice" and single words, with a few example reviews each
const STOP = new Set(
  (
    'a an and are as at be been but by can could did do does for from had has have he her him his i if in into is it its just me my of on or our ' +
    'so than that the their them then there these they this to too us was we were what when which while who will with would you your am also any all some ' +
    'food today meal served item items one got get very really please thank thanks ok okay much more less make made dont didnt cant isnt wasnt again still always every ' +
    'should because only like wont couldnt wouldnt thats being here about after before even give given need needs want take taken came come going went said told sir madam ' +
    'students student mess canteen kindly request hi hello yesterday tomorrow morning evening night day days time times lot bit little many few ' +
    // everyday Telugu and Hindi words written in English letters
    'undi chala tha thi hai hain bahut ki ka ko ke se mein nahi nahin ledu kadu inka kuda anni oka mee maa idi adi ante ani emi ela kya aur bhi par hota raha rahe gaya kar karo kuch ga lo ni nu tho kani'
  ).split(' '),
);
const LEAD = new Set(['not', 'no', 'too', 'very', 'less', 'more', 'over', 'under', 'half', 'un']); // kept as the first word of a phrase
// Words of any script (English, Telugu, Hindi…). A phrase never runs across a full stop or a comma ("Sambar too salty. Rice
// undercooked." is not "salty rice"). With five or more written reviews a word is listed from two mentions up.
export function keywords(rows, n = 12) {
  const words = new Map<any, any>(),
    phrases = new Map<any, any>(),
    seen = (m, k, r) => {
      const e = m.get(k) || { count: 0, rows: [] };
      e.count++;
      if (e.rows.length < 3) e.rows.push(r);
      m.set(k, e);
    };
  const written = rows.filter(r => r.comment),
    min = written.length >= 5 ? 2 : 1,
    ok = w => w.length >= 3 && w.length <= 24 && !STOP.has(w) && !LEAD.has(w);
  for (const r of written) {
    const once = new Set<any>();
    for (const part of r.comment
      .toLowerCase()
      .replace(/[’']/g, '')
      .split(/[.,;:!?()[\]"“”|/\\\n।-]+/)) {
      const t = part.match(/[\p{L}\p{M}]+/gu) || [];
      t.forEach((w, i) => {
        if (ok(w) && !once.has(w)) {
          once.add(w);
          seen(words, w, r);
        }
        const nx = t[i + 1];
        if (!nx || !ok(nx)) return;
        if (LEAD.has(w) || ok(w)) {
          const ph = w + ' ' + nx;
          if (!once.has(ph)) {
            once.add(ph);
            seen(phrases, ph, r);
          }
        }
      });
    }
  }
  const list = [...[...phrases].filter(([, e]) => e.count >= 2), ...[...words].filter(([, e]) => e.count >= min)].map(([word, e]) => ({
    word,
    count: e.count,
    phrase: word.includes(' '),
    rows: e.rows,
  }));
  // a word that only ever appears inside one of the kept phrases adds nothing
  const kept = list.filter(k => k.phrase || !list.some(p => p.phrase && p.count >= k.count && p.word.split(' ').includes(k.word)));
  return kept
    .sort((a, b) => b.count - a.count || b.phrase - a.phrase)
    .slice(0, n)
    .map(({ word, count, rows: ex }) => ({ word, count, examples: ex.map(r => ({ comment: r.comment, rating: r.rating, meal: r.meal })) }));
}
export function summarize(rows, from, to, meals: Obj[] = MEALS.map(m => ({ key: m, name: MEAL_NAMES[m], color: MEAL_COLORS[m] }))) {
  const KEYS = meals.map(m => m.key);
  const rated = rows.filter(r => r.rating != null),
    days: any[] = [];
  for (let d = from; d <= to && days.length < 400; d = addDays(d, 1)) days.push(d);
  const perMeal = Object.fromEntries(
    KEYS.map(m => {
      const r = rated.filter(x => x.meal === m);
      return [
        m,
        {
          avg: avg(r.map(x => x.rating)),
          mean: r.length ? r.reduce((t, x) => t + x.rating, 0) / r.length : null,
          count: r.length,
          entries: rows.filter(x => x.meal === m).length,
          chips: topChips(rows.filter(x => x.meal === m)),
          keywords: keywords(
            rows.filter(x => x.meal === m),
            5,
          ),
        },
      ];
    }),
  );
  return {
    from,
    to,
    total: rows.length,
    rated: rated.length,
    avg: avg(rated.map(r => r.rating)),
    per_meal: perMeal,
    days,
    meals: meals.map(({ key, name, color }) => ({ key, name, color })),
    keys: KEYS,
    name: Object.fromEntries(meals.map(m => [m.key, m.name])),
    color: Object.fromEntries(meals.map(m => [m.key, m.color])),
    counts: Object.fromEntries(KEYS.map(m => [m, days.map(d => rated.filter(r => r.meal === m && r.meal_date === d).length)])),
    series: Object.fromEntries(KEYS.map(m => [m, days.map(d => avg(rated.filter(r => r.meal === m && r.meal_date === d).map(r => r.rating)))])),
    rating_counts: Object.fromEntries(KEYS.map(m => [m, [1, 2, 3, 4, 5].map(s => rated.filter(r => r.meal === m && r.rating === s).length)])),
    chips: topChips(rows, 30),
    keywords: keywords(rows, 15),
    reviews: rows.filter(r => r.comment).length,
    comments: rows
      .filter(r => r.comment)
      .slice(0, 30)
      .map(r => ({
        at: r.created_at,
        meal: r.meal,
        meal_name: meals.find(m => m.key === r.meal)?.name || MEAL_NAMES[r.meal] || r.meal,
        meal_date: r.meal_date,
        rating: r.rating,
        location: r.location,
        comment: r.comment,
        name: r.requester_name,
        converted: r.converted_from_complaint,
      })),
  };
}
