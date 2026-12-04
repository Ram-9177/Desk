import { $, esc, fmt, toast } from '../ui/base.js';
import { I, S, api, emptyState, tile, ymdLabel } from '../ui/components.js';
import { ticketCard } from './queue.js';

// ================= Kitchen dashboard: Complaints (the ticket queue) and Feedback & Scores =================
const svgLine = (days, series, meals, h = 200) => {
  const w = 640,
    p = 28,
    n = days.length,
    X = i => p + (n < 2 ? (w - 2 * p) / 2 : ((w - 2 * p) * i) / (n - 1)),
    Y = v => h - p - (v / 5) * (h - 2 * p);
  return `<svg viewBox="0 0 ${w} ${h}" class="fchart" role="img" aria-label="Average score per meal over time">${[1, 2, 3, 4, 5].map(v => `<line x1="${p}" x2="${w - p}" y1="${Y(v)}" y2="${Y(v)}" class="g"/><text x="4" y="${Y(v) + 4}">${v}★</text>`).join('')}
    ${meals
      .map(({ key: m, color }) => {
        const pts = series[m].map((v, i) => (v == null ? null : [X(i), Y(v)]));
        return `<polyline fill="none" stroke="${color}" stroke-width="2.5" points="${pts
          .filter(Boolean)
          .map(q => q.join(','))
          .join(' ')}"/>${pts
          .filter(Boolean)
          .map(q => `<circle cx="${q[0]}" cy="${q[1]}" r="3.5" fill="${color}"/>`)
          .join('')}`;
      })
      .join('')}
    ${days.length <= 14 ? days.map((d, i) => `<text x="${X(i)}" y="${h - 6}" text-anchor="middle">${d.slice(8)}/${d.slice(5, 7)}</text>`).join('') : `<text x="${p}" y="${h - 6}">${days[0]}</text><text x="${w - p}" y="${h - 6}" text-anchor="end">${days.at(-1)}</text>`}</svg>`;
};
const hbars = (rows, colorOf) => {
  const max = Math.max(1, ...rows.map(r => r[1]));
  return rows.length
    ? rows
        .map(
          ([l, v]) => `<div class="hbar"><span>${esc(l)}</span><div><i style="width:${(100 * v) / max}%;background:${colorOf(l)}"></i></div><b>${v}</b></div>`,
        )
        .join('')
    : '<p class="muted small">Nothing yet.</p>';
};
const legendHtml = meals => `<div class="flegend">${meals.map(m => `<span><i style="background:${m.color}"></i>${esc(m.name)}</span>`).join('')}</div>`;
// One meal: its cumulative numbers for the period and every feedback entry, filterable by stars or written reviews
async function mealView(main, tabs, st, rng, back, onTab) {
  const f = { stars: 0, written: false },
    rows = [];
  let d;
  const fetchPage = async off => {
    const qs = new URLSearchParams({
      meal: st.meal,
      from: rng.from,
      to: rng.to,
      offset: off,
      ...(off && rows.length ? { after: rows.at(-1).id } : {}),
      ...(rng.location ? { location: rng.location } : {}),
      ...(f.stars ? { stars: f.stars } : {}),
      ...(f.written ? { written: 1 } : {}),
    });
    d = await api('/food/meal?' + qs);
    if (!off) rows.length = 0;
    rows.push(...d.rows);
  };
  const day = ymd => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const paint = () => {
    const s = d.summary,
      x = s.per_meal[d.meal.key],
      dist = s.rating_counts[d.meal.key],
      happy = x.count ? Math.round((100 * (dist[3] + dist[4])) / x.count) : null;
    main.innerHTML = `${tabs}<button type="button" class="linkbtn mv-back" id="mvb">${I('back', 16)} All meals</button>
      <div class="mv-h" style="--mc:${d.meal.color}"><h2><i class="mdot" style="background:${d.meal.color}"></i>${esc(d.meal.name)} · all feedback</h2><span class="muted small">${d.from === d.to ? day(d.from) : `${day(d.from)} → ${day(d.to)}`}</span></div>
      <div class="mv-sum"><div class="card"><span class="muted small">Average</span><b class="fm-avg ${x.avg != null && x.avg < 3 ? 'hot' : ''}">${x.avg == null ? '—' : x.avg.toFixed(1) + ' ★'}</b>
          <div class="fov-n"><span><b>${x.count}</b> rating${x.count === 1 ? '' : 's'}</span><span><b>${happy == null ? '—' : happy + '%'}</b> happy</span><span><b>${s.reviews}</b> written</span>${s.total > s.rated ? `<span><b>${s.total - s.rated}</b> from complaints</span>` : ''}</div></div>
        <div class="card"><span class="muted small">Stars</span><div class="sdist" style="margin-top:8px">${[4, 3, 2, 1, 0].map(i => `<div><span>${i + 1}★</span><i><b style="width:${x.count ? Math.round((100 * dist[i]) / x.count) : 0}%;background:${['#D92D20', '#F79009', '#FDB022', '#66C61C', '#17B26A'][i]}"></b></i><em>${dist[i]}</em></div>`).join('')}</div></div>
        <div class="card"><span class="muted small">Tags picked</span><div class="fm-tags">${x.chips.map(c => `<span class="plate">${esc(c.chip)} ${c.count}</span>`).join('') || '<span class="muted small">None</span>'}</div>
          <span class="muted small" style="display:block;margin-top:10px">Words in reviews</span><div class="kwcloud" style="margin-top:6px">${
            s.keywords
              .slice(0, 10)
              .map(k => `<span class="kw" style="--w:13px;cursor:default">${esc(k.word)} <span>${k.count}</span></span>`)
              .join('') || '<span class="muted small">No written reviews</span>'
          }</div></div></div>
      <div class="card mv-list"><div class="mv-f"><div class="tabs">${[
        [0, 'All'],
        [5, '5★'],
        [4, '4★'],
        [3, '3★'],
        [2, '2★'],
        [1, '1★'],
      ]
        .map(
          ([k, l]) =>
            `<button type="button" class="tab ${f.stars === k ? 'on' : ''}" data-st="${k}">${l}${k ? ` <span class="cnt">${dist[k - 1]}</span>` : ''}</button>`,
        )
        .join('')}</div>
          <label class="chk"><input type="checkbox" id="mvw" ${f.written ? 'checked' : ''}> Only with a written review</label></div>
        <div class="muted small" style="margin:10px 0 4px">${d.total} entr${d.total === 1 ? 'y' : 'ies'}, newest first</div>
        ${
          rows
            .map(
              r => `<div class="mv-row"><div class="mv-st">${r.rating ? `<b class="${r.rating <= 2 ? 'hot' : ''}">${'★'.repeat(r.rating)}<span>${'★'.repeat(5 - r.rating)}</span></b>` : '<span class="tag">From a complaint</span>'}<span class="muted small">${day(r.day)}${r.location ? ' · ' + esc(r.location) : ''}${r.name ? ' · ' + esc(r.name) : ''}</span></div>
          ${r.comment ? `<div class="mv-c">“${esc(r.comment)}”</div>` : ''}${r.chips.length ? `<div class="fm-tags">${r.chips.map(c => `<span class="plate">${esc(c)}</span>`).join('')}</div>` : ''}</div>`,
            )
            .join('') || emptyState('Nothing here', 'No feedback matches this filter.')
        }
        ${rows.length < d.total ? `<p style="text-align:center"><button type="button" class="btn" id="mvmore">Show more (${d.total - rows.length} left)</button></p>` : ''}</div>`;
    $('#mvb').onclick = back;
    main.querySelectorAll('[data-t]').forEach(b => (b.onclick = () => onTab(b.dataset.t)));
    main.querySelectorAll('[data-st]').forEach(
      b =>
        (b.onclick = async () => {
          f.stars = Number(b.dataset.st);
          await fetchPage(0);
          paint();
        }),
    );
    $('#mvw').onchange = async e => {
      f.written = e.target.checked;
      await fetchPage(0);
      paint();
    };
    if ($('#mvmore'))
      $('#mvmore').onclick = async () => {
        await fetchPage(rows.length);
        paint();
      };
  };
  await fetchPage(0);
  paint();
}
const tagChip = (c, good) =>
  `<span class="tagc ${good ? 'good' : ''}" data-tag="${esc(c)}"><button type="button" class="tg-mv" data-l aria-label="Move ${esc(c)} left">‹</button><b>${esc(c)}</b><button type="button" class="tg-gd" data-g aria-pressed="${good ? 'true' : 'false'}" title="Praise or issue?">${good ? '👍 praise' : 'issue'}</button><button type="button" class="tg-mv" data-r aria-label="Move ${esc(c)} right">›</button><button type="button" class="tg-x" data-x aria-label="Remove ${esc(c)}">${I('x', 14)}</button></span>`;
export async function foodPage(main, { admin }) {
  // what was chosen (tab, dates, mess, opened meal) is kept per campus: another campus has other messes and meals
  const KEY = 'foodf:' + (S.tenant || ''),
    read = () => {
      try {
        return JSON.parse(sessionStorage.getItem(KEY) || 'null');
      } catch {
        return null;
      }
    };
  const st = read() || { tab: 'scores', range: 'week' },
    q = new URLSearchParams(location.hash.split('?')[1] || '');
  const ymd = v => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null); // a date from a link or from memory is used only when it is a date
  if (ymd(q.get('from'))) {
    Object.assign(st, { range: 'custom', from: q.get('from'), to: ymd(q.get('to')) || q.get('from'), tab: 'scores' });
    delete st.meal;
  }
  if (!ymd(st.from)) delete st.from;
  if (!ymd(st.to)) delete st.to; // a report link opens the overview for its dates
  const save = () => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(st));
    } catch {
      /* kept for this visit only */
    }
  };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
    back = n => {
      const d = new Date(today + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() - n);
      return d.toISOString().slice(0, 10);
    };
  const span = () =>
    st.range === 'day'
      ? [today, today]
      : st.range === 'week'
        ? [back(6), today]
        : st.range === 'month'
          ? [back(29), today]
          : [st.from || back(6), st.to || today];
  const draw = async () => {
    const [from, to] = span(),
      qs = new URLSearchParams({ from, to, ...(st.location ? { location: st.location } : {}) }).toString();
    const d = await api('/food/dashboard?' + qs),
      pr = d.period,
      ML = d.meals,
      mName = k => ML.find(m => m.key === k)?.name || k,
      good = new Set(d.good_chips || []);
    // a mess or meal remembered from before that this campus does not have (any more) is dropped
    if (st.location && !d.locations.some(l => l.id === st.location)) {
      delete st.location;
      save();
      return draw();
    }
    if (st.meal && !ML.some(m => m.key === st.meal)) {
      delete st.meal;
      save();
    }
    const tabs = `<div class="tabs" data-subnav>${[['scores', 'Feedback & Scores'], ['complaints', `Complaints${d.complaints ? ` (${d.complaints})` : ''}`], ...(admin ? [['settings', 'Meals, places & tags']] : [])].map(([k, l]) => `<button class="tab ${st.tab === k ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')}</div>`;
    if (st.tab === 'complaints') {
      const [rows, services] = await Promise.all([api(`/tickets?service=${d.service.id}&status=all`), api('/services')]);
      main.innerHTML = `${tabs}<p class="muted small">Serious problems students reported. Each is a normal ticket: open it to act on it.</p><div class="tgrid">${rows.map(r => ticketCard(r, services)).join('') || '<div class="empty card" style="grid-column:1/-1"><p><b>No complaints.</b></p></div>'}</div>`;
      main.querySelectorAll('.tcard').forEach(c => (c.onclick = () => (location.hash = '#/c/t/' + c.dataset.id)));
    } else if (st.tab === 'settings') {
      const fs = await api('/food/settings');
      const mealRow = (
        m = {},
      ) => `<div class="mealrow" data-key="${esc(m.key || '')}"><input name="mname" value="${esc(m.name || '')}" placeholder="e.g. Brunch" required maxlength="40" aria-label="Meal name">
          <input type="time" name="mstart" value="${m.start || '12:00'}" required aria-label="From"><input type="time" name="mend" value="${m.end || '13:00'}" required aria-label="To">
          <label class="chk"><input type="checkbox" name="mact" ${m.active === false ? '' : 'checked'}> Shown</label><button type="button" class="iconbtn mdel" aria-label="Remove meal">${I('x', 16)}</button></div>`;
      main.innerHTML = `${tabs}<form id="fset" class="card" style="max-width:720px"><b>Meals</b><div class="muted small">The meals students pick when they share feedback or report a problem, with their serving times (campus time). The form starts on the meal being served, or the one just finished. Meals are listed in serving order (by their From time). Untick a meal to hide it; removing one deletes it if it was never rated, otherwise it is hidden and its old ratings stay in the reports.</div>
        <div class="mealhd muted small"><span>Name</span><span>From</span><span>To</span><span></span><span></span></div><div id="meals">${fs.meals.map(mealRow).join('')}</div>
        <p><button type="button" class="btn soft" id="addmeal">${I('plus', 16)} Add meal</button></p>
        <b style="display:block;margin-top:18px">Feedback tags</b><div class="muted small">The “What stood out?” choices students tap on the feedback form. Add your own, remove the ones you don't want, and use ‹ › to set the order. Up to 20. Tap <b>issue</b> on a tag that is praise (Tasty, Good food): praise is not counted under “Needs attention” or “Top issues”.</div>
        <div class="tagedit" id="tags">${fs.chips.map(c => tagChip(c, (fs.good_chips || []).includes(c))).join('')}</div>
        <div class="tagadd"><input id="tagnew" maxlength="30" placeholder="New tag, e.g. Too spicy" aria-label="New tag"><button type="button" class="btn soft" id="tagaddb">${I('plus', 16)} Add tag</button></div>
        <div class="muted small" id="tagn"></div>
        <b style="display:block;margin-top:18px">Messes and canteens</b><div class="muted small">Students pick one when they share feedback or report. Untick to hide one without losing its history.</div>
        <div id="locs">${fs.locations.map(l => `<div class="row locrow" data-id="${l.id}"><div><input name="lname" value="${esc(l.name)}" required></div><div style="flex:0 0 auto;align-self:center"><label style="margin:0;font-weight:400"><input type="checkbox" name="lact" ${l.active ? 'checked' : ''}> Shown</label></div></div>`).join('')}</div>
        <p><button type="button" class="btn soft" id="addloc">${I('plus', 16)} Add mess / canteen</button></p>
        <div class="err" id="ferr"></div><p><button class="btn primary">Save</button></p></form>`;
      // feedback tags: add (button or Enter), remove (×), move left/right; at most 20, 30 characters each
      const tagsSync = () => {
        const n = main.querySelectorAll('#tags .tagc').length;
        $('#tagn').textContent = `${n} of 20 tags · shown on the form in this order`;
        $('#tagaddb').disabled = n >= 20;
        main.querySelectorAll('#tags .tagc').forEach(t => {
          t.querySelector('[data-x]').onclick = () => {
            t.remove();
            tagsSync();
          };
          t.querySelector('[data-g]').onclick = e => {
            const on = !t.classList.contains('good');
            t.classList.toggle('good', on);
            e.currentTarget.textContent = on ? '👍 praise' : 'issue';
            e.currentTarget.setAttribute('aria-pressed', on);
          };
          t.querySelector('[data-l]').onclick = () => {
            if (t.previousElementSibling) t.parentNode.insertBefore(t, t.previousElementSibling);
            tagsSync();
          };
          t.querySelector('[data-r]').onclick = () => {
            if (t.nextElementSibling) t.parentNode.insertBefore(t.nextElementSibling, t);
            tagsSync();
          };
        });
      };
      const addTag = () => {
        const v = $('#tagnew').value.trim().replace(/\s+/g, ' ');
        if (!v) return;
        if ([...main.querySelectorAll('#tags .tagc')].some(x => x.dataset.tag.toLowerCase() === v.toLowerCase())) return toast('That tag is already there');
        if (main.querySelectorAll('#tags .tagc').length >= 20) return toast('At most 20 tags');
        $('#tags').insertAdjacentHTML('beforeend', tagChip(v));
        $('#tagnew').value = '';
        $('#tagnew').focus();
        tagsSync();
      };
      $('#tagaddb').onclick = addTag;
      $('#tagnew').onkeydown = e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          addTag();
        }
      };
      tagsSync();
      const wireDel = () => main.querySelectorAll('.mdel').forEach(b => (b.onclick = () => b.closest('.mealrow').remove()));
      wireDel();
      $('#addmeal').onclick = () => {
        $('#meals').insertAdjacentHTML('beforeend', mealRow());
        wireDel();
        $('#meals').lastElementChild.querySelector('input').focus();
      };
      $('#addloc').onclick = () =>
        $('#locs').insertAdjacentHTML(
          'beforeend',
          `<div class="row locrow"><div><input name="lname" placeholder="e.g. Boys mess" required></div><div style="flex:0 0 auto;align-self:center"><label style="margin:0;font-weight:400"><input type="checkbox" name="lact" checked> Shown</label></div></div>`,
        );
      $('#fset').onsubmit = async e => {
        e.preventDefault();
        const f = e.target;
        try {
          await api('/food/settings', {
            method: 'PUT',
            body: {
              locations: [...f.querySelectorAll('.locrow')].map(r => ({
                id: r.dataset.id || undefined,
                name: r.querySelector('[name=lname]').value,
                active: r.querySelector('[name=lact]').checked,
              })),
              meals: [...f.querySelectorAll('.mealrow')].map(r => ({
                key: r.dataset.key || undefined,
                name: r.querySelector('[name=mname]').value,
                start: r.querySelector('[name=mstart]').value,
                end: r.querySelector('[name=mend]').value,
                active: r.querySelector('[name=mact]').checked,
              })),
              chips: [...f.querySelectorAll('#tags .tagc')].map(x => x.dataset.tag),
              good_chips: [...f.querySelectorAll('#tags .tagc.good')].map(x => x.dataset.tag),
            },
          });
          toast('Saved');
          draw();
        } catch (er) {
          $('#ferr').textContent = er.message;
        }
      };
    } else if (st.meal) {
      await mealView(
        main,
        tabs,
        st,
        { from, to, location: st.location },
        () => {
          delete st.meal;
          save();
          draw();
        },
        t => {
          st.tab = t;
          delete st.meal;
          save();
          draw();
        },
      );
      return;
    } else {
      // the split: overall feedback, each meal on its own, then complaints (tickets) apart
      const sum = a => a.reduce((x, y) => x + y, 0),
        dist = ML.reduce((acc, m) => acc.map((v, i) => v + (pr.rating_counts[m.key]?.[i] || 0)), [0, 0, 0, 0, 0]);
      const happy = pr.rated ? Math.round((100 * (dist[3] + dist[4])) / pr.rated) : null,
        pct = (n, t) => (t ? Math.round((100 * n) / t) : 0);
      const distBars = d => {
        const t = sum(d);
        return `<div class="sdist">${[4, 3, 2, 1, 0].map(i => `<div><span>${i + 1}★</span><i><b style="width:${pct(d[i], t)}%;background:${['#D92D20', '#F79009', '#FDB022', '#66C61C', '#17B26A'][i]}"></b></i><em>${d[i]}</em></div>`).join('')}</div>`;
      };
      // Needs attention: every meal whose average (not the rounded one) is under 3.5, worst first. With enough ratings in
      // the period a meal needs at least 5 to be named, so one unhappy rating does not put a meal on the list.
      const few = pr.rated < 20 ? 1 : 5,
        low = ML.filter(m => pr.per_meal[m.key].count >= few && (pr.per_meal[m.key].mean ?? pr.per_meal[m.key].avg) < 3.5).sort(
          (x, y) => (pr.per_meal[x.key].mean ?? pr.per_meal[x.key].avg) - (pr.per_meal[y.key].mean ?? pr.per_meal[y.key].avg),
        );
      const tip = low.length
        ? `<div class="ftip">${I('alert', 16)}<span><b>Needs attention:</b> ${low
            .map(m => {
              const x = pr.per_meal[m.key],
                issue = x.chips.find(c => !good.has(c.chip));
              return `<b>${esc(m.name)}</b> ${x.avg.toFixed(1)} ★ from ${x.count} rating${x.count === 1 ? '' : 's'}${issue ? `, mostly “${esc(issue.chip)}”` : ''}`;
            })
            .join(' · ')}</span></div>`
        : '';
      // each meal's share of the ratings; the shares add up to 100 (the largest remainders get the spare points) and a small one reads "<1%"
      const share = (() => {
        const raw = ML.map(m => (pr.rated ? (100 * pr.per_meal[m.key].count) / pr.rated : 0)),
          fl = raw.map(Math.floor);
        let spare = pr.rated ? 100 - sum(fl) : 0;
        raw
          .map((v, i) => [v - fl[i], i])
          .sort((a, b) => b[0] - a[0])
          .forEach(([, i]) => {
            if (spare-- > 0) fl[i]++;
          });
        return Object.fromEntries(ML.map((m, i) => [m.key, pr.per_meal[m.key].count && !fl[i] ? '<1%' : fl[i] + '%']));
      })();
      const mealCard = m => {
        const x = pr.per_meal[m.key],
          d = pr.rating_counts[m.key] || [0, 0, 0, 0, 0],
          n = x.entries ?? x.count;
        return `<div class="card fmeal" style="--mc:${m.color}" data-meal="${esc(m.key)}" role="button" tabindex="0" aria-label="See all ${esc(m.name)} feedback"><div class="fm-h"><span><i class="mdot" style="background:${m.color}"></i>${esc(m.name)}</span><span class="muted small">${x.count} rating${x.count === 1 ? '' : 's'} · ${share[m.key]}</span></div>
          <b class="fm-avg ${x.avg != null && x.avg < 3 ? 'hot' : ''}">${x.avg == null ? '—' : x.avg.toFixed(1) + ' ★'}</b>${distBars(d)}
          <div class="fm-tags">${x.chips.map(c => `<span class="plate">${esc(c.chip)} ${c.count}</span>`).join('') || '<span class="muted small">No tags yet</span>'}</div>
          ${
            x.keywords?.length
              ? `<div class="fm-kw"><span class="muted small">In reviews:</span> ${x.keywords
                  .slice(0, 3)
                  .map(k => `<b>“${esc(k.word)}”</b> ${k.count}`)
                  .join(' · ')}</div>`
              : ''
          }
          <div class="fm-more">See all ${n} ${n === 1 ? 'entry' : 'entries'} ${I('chev', 14)}</div></div>`;
      };
      const cs = d.complaint_split;
      main.innerHTML = `${tabs}
        <div class="filters" style="margin-top:4px"><select id="frange">${[
          ['day', 'Today'],
          ['week', 'Last 7 days'],
          ['month', 'Last 30 days'],
          ['custom', 'Custom dates'],
        ]
          .map(([k, l]) => `<option value="${k}" ${st.range === k ? 'selected' : ''}>${l}</option>`)
          .join('')}</select>
          ${st.range === 'custom' ? `<input type="date" id="ffrom" value="${esc(from)}"><input type="date" id="fto" value="${esc(to)}">` : ''}
          <select id="floc"><option value="">All messes / canteens</option>${d.locations.map(l => `<option value="${l.id}" ${st.location === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>
          <button class="btn" id="fcsv">${I('copy', 16)} Export CSV</button></div>
        <div class="fsec-h"><h2>Feedback</h2><span class="muted small">Ratings and reviews from students · not tickets · ${pr.days[0] === pr.days.at(-1) ? ymdLabel(pr.days[0]) : `${ymdLabel(pr.days[0])} – ${ymdLabel(pr.days.at(-1))}`}</span></div>
        <div class="fsplit"><div class="card fov"><span class="muted small">Overall</span><b class="fm-avg">${pr.avg == null ? '—' : pr.avg.toFixed(1) + ' ★'}</b>
          <div class="fov-n"><span><b>${pr.rated}</b> feedback</span><span><b>${happy == null ? '—' : happy + '%'}</b> happy (4–5 ★)</span></div>${distBars(dist)}</div>
          ${ML.filter(m => m.active !== false || pr.per_meal[m.key].count)
            .map(mealCard)
            .join('')}</div>${tip}
        <div class="card fkw"><div class="chead">${tile('idea')}<span>What students are saying</span><span class="sp"></span><span class="muted small">most used words in ${pr.reviews} written review${pr.reviews === 1 ? '' : 's'}</span></div>
          ${
            pr.keywords.length
              ? `<div class="kwcloud">${pr.keywords.map((k, i) => `<button type="button" class="kw" data-kw="${i}" style="--w:${Math.round(13 + (9 * k.count) / pr.keywords[0].count)}px">${esc(k.word)} <span>${k.count}</span></button>`).join('')}</div>
          <div class="kwex muted small" id="kwex">Tap a word to read what students wrote.</div>`
              : '<p class="muted small" style="margin:6px 0 0">No written reviews in this period.</p>'
          }</div>
        <div class="fsec-h"><h2>Complaints</h2><span class="muted small">Problems reported as tickets · handled one by one in the Complaints tab</span></div>
        <div class="card fcomp"><div class="fc-n"><div><b>${cs.total}</b><span>raised</span></div><div><b class="${cs.open ? 'hot' : ''}">${cs.open}</b><span>still open</span></div><div><b>${cs.closed}</b><span>closed</span></div>${cs.rejected ? `<div><b>${cs.rejected}</b><span>not accepted</span></div>` : ''}
          <button type="button" class="btn soft" data-t="complaints">Open complaints ${I('chev', 16)}</button></div>
          ${
            cs.total
              ? `<div class="two"><div><div class="slabel">By problem</div>${hbars(
                  cs.by_category.map(c => [c.label, c.count]),
                  () => 'var(--danger)',
                )}</div><div><div class="slabel">By meal</div>${hbars(
                  cs.by_meal.map(c => [c.label, c.count]),
                  l => ML.find(m => m.name === l)?.color || 'var(--st-neutral)',
                )}</div></div>`
              : '<p class="muted small" style="margin:8px 0 0">No complaints in this period.</p>'
          }</div>
        <div class="fsec-h"><h2>Trends and comments</h2></div>
        <div class="card"><b>Average score per meal</b> <span class="muted small">${ymdLabel(pr.days[0])} – ${ymdLabel(pr.days.at(-1))} · ${pr.rated} ratings · overall ${pr.avg == null ? '—' : pr.avg.toFixed(1) + ' ★'}</span>${svgLine(pr.days, pr.series, ML)}${legendHtml(ML)}</div>
        <div class="card"><b>By day and meal</b> <span class="muted small">average stars (number of ratings), newest day first</span><div class="scrollx"><table class="rtable dmgrid"><thead><tr><th>Day</th>${ML.map(m => `<th><i class="mdot" style="background:${m.color}"></i>${esc(m.name)}</th>`).join('')}</tr></thead>
          <tbody>${pr.days
            .slice()
            .reverse()
            .slice(0, 31)
            .map(dy => {
              const i = pr.days.indexOf(dy);
              return `<tr><td>${new Date(dy + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</td>${ML.map(
                m => {
                  const v = pr.series[m.key][i],
                    n = pr.counts[m.key][i];
                  return `<td class="${v == null ? 'muted' : v < 3 ? 'hot' : ''}">${v == null ? '—' : `${v.toFixed(1)} ★ <span class="muted small">(${n})</span>`}</td>`;
                },
              ).join('')}</tr>`;
            })
            .join('')}</tbody></table></div></div>
        <div class="two"><div class="card"><b>Ratings per meal</b>${hbars(
          ML.map(m => [m.name, pr.per_meal[m.key].count]),
          l => ML.find(m => m.name === l)?.color,
        )}</div>
          <div class="card"><b>Tags picked</b> <span class="muted small">issues in amber, praise in green</span>${hbars(
            pr.chips.map(c => [c.chip, c.count]),
            l => (good.has(l) ? 'var(--ok)' : 'var(--warn)'),
          )}</div></div>
        <div class="card"><b>Latest comments</b>${pr.comments.map(c => `<div class="brow"><div><div>“${esc(c.comment)}”</div><div class="muted small">${fmt(c.at)} · ${esc(c.meal_name || mName(c.meal))}${c.meal_date ? ' of ' + esc(c.meal_date) : ''}${c.rating ? ' · ' + c.rating + ' ★' : ''}${c.location ? ' · ' + esc(c.location) : ''}${c.name ? ' · ' + esc(c.name) : ''}${c.converted ? ' · <i>sent as feedback instead of a complaint</i>' : ''}</div></div></div>`).join('') || '<p class="muted small">No comments in this period.</p>'}</div>`;
      $('#frange').onchange = e => {
        st.range = e.target.value;
        save();
        draw();
      };
      if ($('#ffrom'))
        $('#ffrom').onchange = $('#fto').onchange = () => {
          let a = $('#ffrom').value || from,
            b2 = $('#fto').value || to;
          if (a > b2) {
            [a, b2] = [b2, a];
            toast('From was after To, so the two dates were swapped');
          }
          if ((new Date(b2) - new Date(a)) / 864e5 > 400) return toast('Pick dates at most 400 days apart');
          st.from = a;
          st.to = b2;
          save();
          draw();
        };
      $('#floc').onchange = e => {
        st.location = e.target.value;
        save();
        draw();
      };
      $('#fcsv').onclick = async () => {
        const r = await api('/food/feedback.csv?' + qs, { raw: true }),
          a = document.createElement('a');
        a.href = URL.createObjectURL(await r.blob());
        a.download = `food-feedback-${from}-to-${to}.csv`;
        a.click();
      };
    }
    main.querySelectorAll('[data-t]').forEach(
      b =>
        (b.onclick = () => {
          st.tab = b.dataset.t;
          save();
          draw();
        }),
    );
    main.querySelectorAll('[data-meal]').forEach(c => {
      c.onclick = () => {
        st.meal = c.dataset.meal;
        save();
        draw();
        window.scrollTo(0, 0);
      };
      c.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          c.click();
        }
      };
    });
    main.querySelectorAll('[data-kw]').forEach(
      b =>
        (b.onclick = () => {
          const k = pr.keywords[b.dataset.kw];
          main.querySelectorAll('[data-kw]').forEach(x => x.classList.toggle('on', x === b));
          $('#kwex').innerHTML =
            `<b>“${esc(k.word)}”</b> in ${k.count} review${k.count === 1 ? '' : 's'}${k.examples.map(e => `<div class="brow"><div>“${esc(e.comment)}”<div class="muted small">${esc(mName(e.meal))}${e.rating ? ' · ' + e.rating + ' ★' : ''}</div></div></div>`).join('')}`;
        }),
    );
  };
  try {
    await draw();
  } catch (e) {
    // a remembered choice that no longer works (old dates, a mess removed): back to the last 7 days, with the reason
    if (st.range !== 'week' || st.location || st.meal || st.tab !== 'scores') {
      Object.keys(st).forEach(k => delete st[k]);
      Object.assign(st, { tab: 'scores', range: 'week' });
      save();
      try {
        await draw();
        toast(e.message);
        return;
      } catch (e2) {
        e = e2;
      }
    }
    main.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}
