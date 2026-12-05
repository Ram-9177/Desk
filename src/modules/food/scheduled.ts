import crypto from 'node:crypto';
import { chartPng } from '../../lib/chart.ts';
import { addDays, avg, esc, feedbackIn, foodService, goodChipsOf, localHM, mealsFor, realDay, summarize } from './core.ts';
import { all, now } from '../../db.ts';
import { dayIn } from '../../lib/merge.ts';
import { emailHead } from '../../lib/mailer.ts';
import { MEAL_NAMES } from '../../../public/shared.js';
import { HttpErr, SECRET, app, base, d, getSettings, notFound, providersFor, sendMail, tenantBySlug, wrap } from './ctx.ts';
import { tzOf } from './student.ts';

// ---------- scheduled reports (feedback only) ----------
// Charts are PNG images (Outlook shows no scripts or SVG), fetched by the mail app from a signed link.
const signChart = spec => {
  const p = Buffer.from(JSON.stringify(spec)).toString('base64url');
  return `${p}.${crypto
    .createHmac('sha256', SECRET)
    .update('chart:' + p)
    .digest('base64url')
    .slice(0, 22)}`;
};
const chartImg = (spec, alt) =>
  `<img src="${base()}/api/food-chart/${signChart(spec)}.png" width="520" alt="${esc(alt)}" style="display:block;width:100%;max-width:520px;height:auto;border:1px solid #eceef5;border-radius:10px;margin:6px 0">`;
const legend = (meals, s) =>
  `<p style="margin:2px 0 14px;font-size:12px;color:#5b5f73">${meals.map(m => `<span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${s.color[m]};margin:0 4px 0 10px"></span>${esc(s.name[m])}`).join('')}</p>`;
const h2 = t => `<p style="margin:22px 0 8px;font-size:12px;font-weight:700;letter-spacing:.6px;color:#8b8fa8;text-transform:uppercase">${t}</p>`;
const stars = v => (v == null ? '—' : `${v.toFixed(1)} ★`);
export const fmtDay = ymd => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const mealTable =
  s => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #eceef5;border-radius:12px;border-collapse:separate">
    ${s.keys
      .map(
        (
          m,
          i,
        ) => `<tr><td style="padding:9px 14px;${i ? 'border-top:1px solid #f0f1f6;' : ''}"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${s.color[m]};margin-right:8px"></span><b>${esc(s.name[m])}</b></td>
      <td style="padding:9px 14px;font-size:16px;font-weight:700;${i ? 'border-top:1px solid #f0f1f6;' : ''}">${stars(s.per_meal[m].avg)}</td>
      <td style="padding:9px 14px;color:#8b8fa8;font-size:13px;${i ? 'border-top:1px solid #f0f1f6;' : ''}">${s.per_meal[m].count} rating${s.per_meal[m].count === 1 ? '' : 's'}${s.per_meal[m].chips.length ? ' · ' + esc(s.per_meal[m].chips.map(c => c.chip).join(', ')) : ''}</td></tr>`,
      )
      .join('')}</table>`;
const said = (s, n) =>
  s.keywords?.length
    ? `<p style="margin:0;font-size:14px;line-height:1.8">${s.keywords
        .slice(0, n)
        .map(
          k =>
            `<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 10px;border-radius:99px;background:#f4f2ff;color:#4a1fb8">${esc(k.word)} <span style="color:#8b8fa8">${k.count}</span></span>`,
        )
        .join('')}</p>`
    : '<p style="color:#8b8fa8;font-size:14px">No written reviews.</p>';
const issues = (list, n) =>
  list.length
    ? `<ol style="margin:0;padding-left:20px;font-size:14px;line-height:1.7">${list
        .slice(0, n)
        .map(c => `<li>${esc(c.chip)} <span style="color:#8b8fa8">(${c.count})</span></li>`)
        .join('')}</ol>`
    : '<p style="color:#8b8fa8;font-size:14px">No issues tagged.</p>';
const comments = (list, n) =>
  list.length
    ? list
        .slice(0, n)
        .map(
          c => `<p style="margin:0 0 8px;padding:10px 12px;background:#f6f7fb;border-radius:10px;font-size:14px;line-height:1.5">“${esc(c.comment)}”
    <br><span style="color:#8b8fa8;font-size:12px">${esc(c.meal_name)}${c.rating ? ` · ${c.rating} ★` : ''}${c.location ? ` · ${esc(c.location)}` : ''}${c.converted ? ' · sent as feedback instead of a complaint' : ''}</span></p>`,
        )
        .join('')
    : '<p style="color:#8b8fa8;font-size:14px">No comments.</p>';
const arrow = (a, b) =>
  a == null || b == null
    ? ''
    : a > b
      ? ` <span style="color:#1a9a56">▲ ${(a - b).toFixed(1)}</span>`
      : a < b
        ? ` <span style="color:#e5484d">▼ ${(b - a).toFixed(1)}</span>`
        : ' <span style="color:#8b8fa8">= same</span>';

// The report for one campus and period: { subject, html, text, to, empty }
export async function buildReport(tn, period, refDay) {
  const today = refDay || dayIn(tzOf(tn), now()),
    svc = await foodService(tn.id);
  const [from, to] = period === 'daily' ? [today, today] : period === 'weekly' ? [addDays(today, -6), today] : [today.slice(0, 8) + '01', today];
  const rows = await feedbackIn(tn.id, from, to),
    meals = await mealsFor(tn.id, rows),
    s = summarize(rows, from, to, meals),
    title = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }[period];
  const span = from === to ? fmtDay(from) : `${fmtDay(from)} – ${fmtDay(to)}`,
    link = `${base()}/#/c/food?from=${from}&to=${to}`;
  const subject = `[Food] ${title} feedback report · ${tn.name} · ${span}`,
    to_ = svc ? (await providersFor(tn.id, svc.id)).map(p => p.email) : [];
  let body;
  const good = new Set(goodChipsOf(tn)),
    bad_ = s.chips.filter(c => !good.has(c.chip)); // tags that are praise are not issues
  // Daily: ratings that came in after the last report for an earlier day (late at night, or filed under "Yesterday") are listed too, so none is missed
  const since = period === 'daily' ? getSettings()[`food_report_at:${tn.id}`] || new Date(Date.now() - 864e5).toISOString() : null;
  const late = since
    ? await all(
        `SELECT f.*, l.name location FROM food_feedback f LEFT JOIN food_locations l ON l.id=f.location_id WHERE f.tenant_id=? AND f.meal_date<? AND f.created_at>? ORDER BY f.created_at`,
        tn.id,
        today,
        since,
      )
    : [];
  const lateHtml = late.length
    ? `${h2(`Came in since the last report, for earlier days (${late.length})`)}${late
        .slice(0, 30)
        .map(
          c =>
            `<p style="margin:0 0 8px;padding:10px 12px;background:#f6f7fb;border-radius:10px;font-size:14px;line-height:1.5">${c.rating ? `<b>${c.rating} ★</b> · ` : ''}${esc(s.name[c.meal] || MEAL_NAMES[c.meal] || c.meal)} of ${esc(fmtDay(c.meal_date))}${c.location ? ` · ${esc(c.location)}` : ''}${c.comment ? `<br>“${esc(c.comment)}”` : ''}</p>`,
        )
        .join('')}`
    : '';
  // the cells under the bar chart: four to a row, however many meals the campus has
  const cells = (list, cell) => {
    const rows_: any[] = [];
    for (let i = 0; i < list.length; i += 4) rows_.push(list.slice(i, i + 4));
    return rows_
      .map(
        r =>
          `<tr>${r.map(m => `<td align="center" width="${Math.floor(100 / Math.min(4, list.length))}%" style="font-size:12px;color:#5b5f73;padding-bottom:6px">${cell(m)}</td>`).join('')}</tr>`,
      )
      .join('');
  };
  if (!s.total)
    body = `<p style="font-size:15px;line-height:1.55">No feedback received for ${esc(span)}.</p>${lateHtml}<p style="font-size:14px;color:#5b5f73">Ask students to tap <b>Food → Share feedback</b> after each meal; it takes 10 seconds.</p>`;
  else if (period === 'daily')
    body = `<p style="font-size:15px">Today: <b>${stars(s.avg)}</b> from ${s.rated} rating${s.rated === 1 ? '' : 's'}${s.total > s.rated ? ` (+${s.total - s.rated} converted complaint${s.total - s.rated === 1 ? '' : 's'})` : ''}.</p>
      ${h2('Score per meal')}${mealTable(s)}
      ${h2('Number of ratings per meal')}${chartImg({ type: 'bar', labels: s.keys, colors: s.keys.map(m => s.color[m]), series: [{ color: '#1e4b8f', values: s.keys.map(m => s.per_meal[m].count) }] }, 'Number of ratings per meal')}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin-bottom:14px">${cells(s.keys, m => `<b style="color:${s.color[m]}">${esc(s.name[m])}</b><br>${s.per_meal[m].count} · ${stars(s.per_meal[m].avg)}`)}</table>
      ${h2('Top 3 issues')}${issues(bad_, 3)}${h2('Words used most in reviews')}${said(s, 10)}${h2('Comments')}${comments(s.comments, 15)}${lateHtml}`;
  else if (period === 'weekly') {
    const ranked = s.keys.filter(m => s.per_meal[m].avg != null).sort((a, b) => s.per_meal[b].avg - s.per_meal[a].avg);
    // "Needs work" only when two or more meals were rated and the lowest is really low (never the same meal as "Best")
    const low = ranked.length > 1 && s.per_meal[ranked.at(-1)].avg < 3.5 ? ranked.at(-1) : null;
    body = `<p style="font-size:15px">This week: <b>${stars(s.avg)}</b> from ${s.rated} rating${s.rated === 1 ? '' : 's'}.${ranked.length ? ` Best: <b>${esc(s.name[ranked[0]])}</b> (${stars(s.per_meal[ranked[0]].avg)}).` : ''}${low ? ` Needs work: <b>${esc(s.name[low])}</b> (${stars(s.per_meal[low].avg)}).` : ''}</p>
      ${h2('Daily score per meal')}${chartImg({ type: 'line', labels: s.days, max: 5, series: s.keys.map(m => ({ color: s.color[m], values: s.series[m] })) }, 'Daily score per meal')}
      <p style="margin:0;font-size:12px;color:#8b8fa8">${fmtDay(from)} → ${fmtDay(to)} · scale 0 to 5 ★</p>${legend(s.keys, s)}
      ${h2('Score per meal')}${mealTable(s)}${h2('Recurring issues')}${issues(bad_, 5)}${h2('Words used most in reviews')}${said(s, 10)}${h2('Comments')}${comments(s.comments, 10)}`;
  } else {
    const prev = addDays(from, -1),
      pf = prev.slice(0, 8) + '01',
      p = summarize(await feedbackIn(tn.id, pf, prev), pf, prev, meals);
    const weeks: any[] = [];
    for (let w = from; w <= to; w = addDays(w, 7)) weeks.push([w, addDays(w, 6) > to ? to : addDays(w, 6)]);
    // each week's point is the average of that week's ratings (not of its daily averages: a day with one rating must not weigh like a day with fifty)
    const wk = m => weeks.map(([a, b]) => avg(rows.filter(r => r.meal === m && r.rating != null && r.meal_date >= a && r.meal_date <= b).map(r => r.rating)));
    const moved = s.keys.filter(m => s.per_meal[m].avg != null && p.per_meal[m].avg != null).map(m => [m, s.per_meal[m].avg - p.per_meal[m].avg]);
    body = `<p style="font-size:15px">This month: <b>${stars(s.avg)}</b> from ${s.rated} rating${s.rated === 1 ? '' : 's'}. Last month: ${stars(p.avg)}${arrow(s.avg, p.avg)}.</p>
      ${h2('Weekly trend per meal')}${chartImg({ type: 'line', labels: weeks.map(w => w[0]), max: 5, series: s.keys.map(m => ({ color: s.color[m], values: wk(m) })) }, 'Weekly trend per meal')}
      <p style="margin:0;font-size:12px;color:#8b8fa8">Week by week, ${fmtDay(from)} → ${fmtDay(to)} · scale 0 to 5 ★</p>${legend(s.keys, s)}
      ${h2('This month vs last month')}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #eceef5;border-radius:12px">${s.keys
        .map(
          (m, i) =>
            `<tr><td style="padding:9px 14px;${i ? 'border-top:1px solid #f0f1f6;' : ''}"><b>${esc(s.name[m])}</b></td><td style="padding:9px 14px;${i ? 'border-top:1px solid #f0f1f6;' : ''}">${stars(s.per_meal[m].avg)}${arrow(s.per_meal[m].avg, p.per_meal[m].avg)}</td><td style="padding:9px 14px;color:#8b8fa8;font-size:13px;${i ? 'border-top:1px solid #f0f1f6;' : ''}">last month ${stars(p.per_meal[m].avg)}</td></tr>`,
        )
        .join('')}</table>
      ${
        moved.length
          ? `<p style="font-size:14px">Improved: <b>${esc(
              moved
                .filter(x => x[1] > 0)
                .map(x => s.name[x[0]])
                .join(', ') || 'none',
            )}</b> · Declined: <b>${esc(
              moved
                .filter(x => x[1] < 0)
                .map(x => s.name[x[0]])
                .join(', ') || 'none',
            )}</b></p>`
          : ''
      }
      ${h2('Most repeated issues')}${issues(bad_, 5)}`;
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;background:#f3f4fb;font-family:'Segoe UI',Arial,sans-serif;color:#1c1d2e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4fb;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #eceef5">
${emailHead(tn.name)}
<tr><td style="padding:24px 24px 10px"><div style="font:700 12px Consolas,monospace;color:#8b8fa8;letter-spacing:.5px">${title.toUpperCase()} FOOD FEEDBACK · ${esc(span.toUpperCase())}</div>
<h1 style="font-size:20px;margin:6px 0 12px">${esc(svc?.name || 'Food service')}</h1>${body}
<p style="margin:22px 0 8px"><a href="${esc(link)}" style="display:inline-block;background:#1e4b8f;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">View full report</a></p></td></tr>
<tr><td style="padding:14px 24px;background:#fafbfe;color:#8b8fa8;font-size:12px">Feedback only (no tickets). Complaints arrive as tickets in your ONE Desk queue.</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${subject}\n\n${
    s.total
      ? `Average ${stars(s.avg)} from ${s.rated} ratings.\n${s.keys.map(m => `${s.name[m]}: ${stars(s.per_meal[m].avg)} (${s.per_meal[m].count})`).join('\n')}\nTop issues: ${
          bad_
            .slice(0, 3)
            .map(c => c.chip)
            .join(', ') || 'none'
        }`
      : `No feedback received for ${span}.`
  }${late.length ? `\n${late.length} more came in since the last report, for earlier days.` : ''}\n\nView full report: ${link}`;
  return { tenant: tn.slug, period, from, until: to, subject, html, text, to: to_, empty: !s.total && !late.length, summary: s }; // to: who it is mailed to
}
// GET /api/reports/food/daily|weekly|monthly?tenant=<slug>[&date=YYYY-MM-DD][&format=json], with the report key
// (header X-Report-Key or ?key=). Power Automate fetches this and mails `html` to `to`.
const reportKey = () => process.env.FOOD_REPORT_KEY || getSettings().food_report_key || '';
// ONE Desk also sends them itself at 10:00 PM campus time (daily; weekly on Sunday; monthly on the month's last day),
// unless FOOD_REPORT_AUTOSEND=0 (when Power Automate sends them instead).
async function sendDue() {
  if (process.env.FOOD_REPORT_AUTOSEND === '0') return;
  for (const tn of await all('SELECT * FROM tenants WHERE is_active=1')) {
    try {
      // one campus's trouble never holds up the reports of the campuses after it
      const tz = tzOf(tn),
        hm = localHM(tz);
      if (hm < '22:00' || hm > '22:30') continue;
      const day = dayIn(tz, now()),
        dow = new Date(day + 'T12:00:00Z').getUTCDay(),
        last = addDays(day, 1).slice(8) === '01';
      for (const period of ['daily', ...(dow === 0 ? ['weekly'] : []), ...(last ? ['monthly'] : [])]) {
        const k = `food_report:${tn.id}:${period}`;
        if (getSettings()[k] === day) continue;
        await d.setSetting(k, day);
        const r = await buildReport(tn, period, day);
        if (r.to.length) await sendMail(tn.id, r.to, `food_${period}`, r.subject, r.html, r.text);
        if (period === 'daily') await d.setSetting(`food_report_at:${tn.id}`, now());
      }
    } catch (e) {
      console.error('food report', tn.code, e.message);
    }
  }
}

// Runs once at start, in order with the other food desk files (see food.js).
export function register() {
  app.get('/api/food-chart/:token.png', (req, res) => {
    const [p, s] = String(req.params.token).split('.');
    if (
      !p ||
      !s ||
      crypto
        .createHmac('sha256', SECRET)
        .update('chart:' + p)
        .digest('base64url')
        .slice(0, 22) !== s
    )
      return res.status(404).end();
    let spec;
    try {
      spec = JSON.parse(Buffer.from(p, 'base64url').toString());
    } catch {
      return res.status(404).end();
    }
    res.set('Cache-Control', 'public, max-age=31536000, immutable').type('png').send(chartPng(spec));
  });
  app.get(
    '/api/reports/food/:period',
    wrap(async (req, res) => {
      const key = reportKey();
      if (!key) throw new HttpErr(503, 'NOT_CONFIGURED', 'Set FOOD_REPORT_KEY on the server first');
      const sent = String(req.get('x-report-key') || req.query.key || '');
      const A = Buffer.from(sent),
        B = Buffer.from(key);
      if (A.length !== B.length || !crypto.timingSafeEqual(A, B)) throw new HttpErr(401, 'UNAUTHORIZED', 'Wrong report key');
      if (!['daily', 'weekly', 'monthly'].includes(req.params.period)) throw notFound();
      const tn = await tenantBySlug(String(req.query.tenant || ''));
      const r = await buildReport(tn, req.params.period, realDay(req.query.date) ? req.query.date : null);
      if (req.query.format === 'json') {
        const { summary, ...rest } = r;
        return rest;
      }
      // the report is a page of pictures and text only: no script may run on it, whatever a name or a comment contains
      res
        .set('Content-Security-Policy', "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; font-src https: data:")
        .type('html')
        .send(r.html);
    }),
  );
  setInterval(() => sendDue().catch(e => console.error('food report', e.message)), 60e3).unref?.();
}
