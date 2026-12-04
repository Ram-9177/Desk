import { REQUESTOR_TYPES, MEAL_NAMES, FOOD_CATEGORIES, mealAt, WHO_FIELDS, MAX_FILES, isGeneral, isEmail, STATUS_WORDS, ACTIVE } from '../shared.js';
import { $, app, esc, fmt, toast } from '../ui/base.js';
import {
  I,
  api,
  cap,
  collectForm,
  customFields,
  fileButtons,
  formVals,
  markRequired,
  pill,
  readFiles,
  ring,
  svcIcon,
  thumbs,
  tile,
  typeFields,
  wireFiles,
} from '../ui/components.js';
import { ntFiles, seenNotices, whoAmI } from './notices-public.js';
import { route } from '../router.js';

// ================= FOOD: rate a meal (feedback, no ticket) or report a serious problem (a ticket) =================
const foodDevice = () => {
  try {
    let k = localStorage.getItem('food-device');
    if (!k) {
      k = crypto.randomUUID().replace(/-/g, '');
      localStorage.setItem('food-device', k);
    }
    return k;
  } catch {
    return null;
  }
};
const foodCarry = v => {
  try {
    if (v === undefined) {
      const x = JSON.parse(sessionStorage.getItem('food-carry') || 'null');
      sessionStorage.removeItem('food-carry');
      return x || {};
    }
    sessionStorage.setItem('food-carry', JSON.stringify(v));
  } catch {
    return {};
  }
};
const nowHM = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
export async function foodScreens(slug, tenant, svc, flow) {
  const f = await api(`/public/${slug}/food`),
    base = `#/d/${slug}/raise/${encodeURIComponent(svc.code)}`,
    ML = f.meal_list || [],
    mName = k => ML.find(m => m.key === k)?.name || MEAL_NAMES[k] || k;
  const head = (title, back) => `<div class="head"><a class="iconbtn" href="${back}" aria-label="Back">${I('back')}</a><h1>${title}</h1></div>`;
  const where = (
    sel = {},
  ) => `<div class="row">${f.locations.length ? `<div><label>Mess / canteen</label><select name="location_id" required><option value="">Choose…</option>${f.locations.map(l => `<option value="${l.id}" ${l.id === sel.location_id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>` : ''}
    <div><label>Meal</label><select name="meal" required>${ML.map(m => `<option value="${m.key}" ${m.key === (sel.meal || f.meal_now || mealAt(f.windows, nowHM())) ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></div></div>`;
  const locOnly = (sel = {}) =>
    f.locations.length
      ? `<label>Mess / canteen</label><select name="location_id" required><option value="">Choose…</option>${f.locations.map(l => `<option value="${l.id}" ${l.id === sel.location_id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>`
      : '';
  const dayName = ymd => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const dayBack = n => {
    const d = new Date(f.today + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
  };
  document.title = `${svc.name} · ONE Desk`;
  // One screen: two stacked cards (feedback first); the picked one's form opens right below them
  if (flow !== 'report') flow = 'rate';
  const kindCards = cur => `<div class="kindsw foodkind" role="radiogroup" aria-label="What would you like to do?">
      <label><input type="radio" name="fkind" value="rate" ${cur === 'rate' ? 'checked' : ''}><span><i class="ks-ic">${I('star', 18)}</i><b>Share feedback<small>Pick the day and meal, give stars and a short review or idea. Goes to the kitchen team's report; no ticket.</small></b></span></label>
      <label><input type="radio" name="fkind" value="report"><span><i class="ks-ic">${I('alert', 18)}</i><b>Report a problem<small>Raises a ticket, like any other service: you get a ticket number, the team acts on it, and you can track it. Photos are optional.</small></b></span></label></div>`;
  const wireKind = () =>
    document.querySelectorAll('[name=fkind]').forEach(
      r =>
        (r.onchange = () => {
          const fm = $('#f');
          foodCarry({ location_id: fm?.location_id?.value, meal: fm?.meal?.value });
          location.replace(`${base}?flow=${r.value}`);
        }),
    );
  if (flow === 'rate') {
    // ---------- Flow A: Rate your meal ----------
    const c = foodCarry();
    const mnow = c.meal || f.meal_now || mealAt(f.windows, nowHM()),
      dnow = f.day_now || f.today; // before the day's first meal is served the form starts on yesterday's last meal
    app.innerHTML = `<div class="wrap">${head(esc(svc.name), `#/d/${slug}/raise`)}${kindCards('rate')}<form id="f" class="card food-form">
      <input class="hp" name="website" tabindex="-1" autocomplete="off">
      <label>Which day?</label><div class="whochips fpick" role="radiogroup" aria-label="Which day?">
        <label><input type="radio" name="dayk" value="${f.today}" ${dnow === f.today ? 'checked' : ''}><span class="rtb">Today<small>${dayName(f.today)}</small></span></label>
        <label><input type="radio" name="dayk" value="${dayBack(1)}" ${dnow === f.today ? '' : 'checked'}><span class="rtb">Yesterday<small>${dayName(dayBack(1))}</small></span></label>
        <label><input type="radio" name="dayk" value="pick"><span class="rtb">Earlier<small>Pick a date</small></span></label></div>
      <div id="dpick" hidden><label for="pday">Date</label><input type="date" id="pday" name="pday" min="${dayBack(f.back_days ?? 6)}" max="${dayBack(2)}"></div>
      <label for="fmeal">Which meal?</label><select id="fmeal" name="meal" required>${ML.map(m => `<option value="${m.key}" ${m.key === mnow ? 'selected' : ''}>${esc(m.name)} (${m.start}–${m.end})</option>`).join('')}</select>
      ${locOnly(c)}
      <label>How was it?</label><div class="stars" role="radiogroup" aria-label="Rating">${[1, 2, 3, 4, 5].map(n => `<label><input type="radio" name="rating" value="${n}" required><span aria-label="${n} star${n > 1 ? 's' : ''}">★</span></label>`).join('')}</div>
      <label>What stood out? <small>(tap all that apply)</small></label><div class="fchips">${f.chips.map(ch => `<label><input type="checkbox" name="chips" value="${esc(ch)}" ${(c.chips || []).includes(ch) ? 'checked' : ''}><span>${esc(ch)}</span></label>`).join('')}</div>
      <label>Your review</label><textarea name="comment" maxlength="300" placeholder="Anything the kitchen team should know (you can skip this)">${esc(c.comment || '')}</textarea><div class="muted small" id="cc"></div>
      <label>Your name or roll no. <small>(leave empty to stay anonymous)</small></label><input name="name" maxlength="80" autocomplete="name">
      <div class="err" id="err"></div><p><button class="btn primary big">${I('send')} Send feedback</button></p></form></div>`;
    const ta = $('#f').comment,
      cc = () => {
        $('#cc').textContent = `${ta.value.length} / 300`;
      };
    ta.oninput = cc;
    cc();
    wireKind();
    $('#f')
      .querySelectorAll('[name=dayk]')
      .forEach(
        r =>
          (r.onchange = () => {
            const on = $('#f').dayk.value === 'pick';
            $('#dpick').hidden = !on;
            $('#pday').required = on;
            if (on) $('#pday').focus();
          }),
      );
    $('#f').onsubmit = async e => {
      e.preventDefault();
      const fm = e.target,
        btn = fm.querySelector('button.primary');
      btn.disabled = true;
      $('#err').textContent = '';
      const v = {
        location_id: fm.location_id?.value || null,
        meal: fm.meal.value,
        meal_date: fm.dayk.value === 'pick' ? fm.pday.value : fm.dayk.value,
        rating: Number(fm.rating.value),
        chips: [...fm.querySelectorAll('[name=chips]:checked')].map(x => x.value),
        comment: fm.comment.value.trim(),
        name: fm.name.value.trim(),
        website: fm.website.value,
        device_key: foodDevice(),
      };
      try {
        const r = await api(`/public/${slug}/food/feedback`, { method: 'POST', body: v });
        app.innerHTML = `<div class="wrap">${head('Thank you', `#/d/${slug}`)}<div class="stub"><span class="chip c2" style="margin:0 auto 10px;width:56px;height:56px;border-radius:50%">${I('check', 28)}</span>
          <h2 style="margin:6px 0">${esc(r.message)}</h2><p class="muted">${'★'.repeat(v.rating)}${'☆'.repeat(5 - v.rating)} · ${esc(mName(v.meal))} · ${dayName(v.meal_date)}</p>
          <p><a class="btn" href="#/d/${slug}">Done</a></p></div></div>`;
      } catch (er) {
        $('#err').textContent = er.message;
        btn.disabled = false;
      }
    };
    return;
  }
  if (flow === 'report') {
    // ---------- Flow B: Report a serious problem ----------
    const c = foodCarry(),
      idem = crypto.randomUUID();
    app.innerHTML = `<div class="wrap">${head(esc(svc.name), `#/d/${slug}/raise`)}${kindCards('report').replace('value="rate" checked', 'value="rate"').replace('value="report">', 'value="report" checked>')}<form id="f" class="card food-form">
      <input class="hp" name="website" tabindex="-1" autocomplete="off">
      ${where(c)}
      <label>What is the problem?</label><div class="fcats">${FOOD_CATEGORIES.map(([k, l]) => `<label><input type="radio" name="category" value="${k}" required><span>${esc(l)}</span></label>`).join('')}</div>
      <div class="limitbox" id="else" hidden>${I('alert', 22)}<div><b>Taste, quantity or cold food?</b><div>Share feedback instead. It goes to the kitchen team's report.</div>
        <button type="button" class="btn soft" id="toRate" style="margin-top:8px">${I('star', 16)} Switch to feedback</button></div></div>
      <label>Describe what happened</label><textarea name="description" required maxlength="2000" placeholder="What, where and when">${esc(c.description || '')}</textarea>
      <label>Photos <small>(optional, up to 4: camera or gallery)</small></label>${fileButtons('food')}
      <div class="row"><div><label>Your name</label><input name="name" required autocomplete="name"></div></div><label>I'm</label><div class="whochips" role="radiogroup" aria-label="I'm">${REQUESTOR_TYPES.map(t => `<label><input type="radio" name="requestor_type" value="${t}" ${t === 'student' ? 'checked' : ''}><span class="rtb rt-${t}">${cap(t)}</span></label>`).join('')}</div>
      <div class="row"><div><label>Email <small>(we send updates here)</small></label><input name="email" type="email" required autocomplete="email" inputmode="email"></div>
        <div><label>Phone</label><input name="phone" type="tel" required autocomplete="tel" inputmode="tel" pattern="\\+?[0-9 \\-]{7,15}" title="7–15 digits, e.g. 9876543210"></div></div>
      <div class="err" id="err"></div><p><button class="btn primary big">${I('send')} Raise ticket</button></p></form></div>`;
    wireFiles('food');
    wireKind();
    const fm = $('#f'),
      sync = () => {
        $('#else').hidden = fm.category.value !== 'other';
      };
    fm.querySelectorAll('[name=category]').forEach(r => (r.onchange = sync));
    $('#toRate').onclick = () => {
      foodCarry({ location_id: fm.location_id?.value, meal: fm.meal.value, comment: fm.description.value.trim().slice(0, 300) });
      location.hash = `${base}?flow=rate`;
    };
    fm.onsubmit = async e => {
      e.preventDefault();
      const btn = fm.querySelector('button.primary');
      $('#err').textContent = '';
      const v = {
        location_id: fm.location_id?.value || null,
        meal: fm.meal.value,
        category: fm.category.value,
        description: fm.description.value.trim(),
        name: fm.name.value.trim(),
        requestor_type: fm.requestor_type.value,
        email: fm.email.value.trim(),
        phone: fm.phone.value.trim(),
        website: fm.website.value,
        idempotency_key: idem,
        seen_notices: seenNotices(svc.id),
      };
      btn.disabled = true;
      try {
        const body = { ...v, files: await readFiles(document.querySelectorAll('.f-food')) };
        let r;
        try {
          r = await api(`/public/${slug}/food/complaint`, { method: 'POST', body });
        } catch (er) {
          if (er.code !== 'POSSIBLE_DUPLICATE') throw er;
          r = await api(`/public/${slug}/food/complaint`, { method: 'POST', body: { ...body, merge: await sameIssue(er.details) } });
        }
        const link = `${location.origin}${location.pathname}#/d/${slug}/t/${r.ticket_no}?k=${r.tracking_token}`;
        app.innerHTML = `<div class="wrap">${head('Ticket raised', `#/d/${slug}`)}<div class="stub"><span class="chip c2" style="margin:0 auto 10px;width:56px;height:56px;border-radius:50%">${I('check', 28)}</span>
          <div class="muted">Ticket raised! Your number is</div><div class="no">${r.ticket_no}</div>
          ${r.merged ? knownIssue(r.affected_count) : ''}${r.queue ? queueBox(r.queue) : `<p>${esc(svc.name)} · target by <b>${fmt(r.due_at)}</b></p>`}
          <p class="muted small" style="margin:14px 0 30px">We also emailed these details to you.</p>
          <div class="row"><button class="btn primary" id="cp">${I('copy', 18)} Copy link</button><a class="btn" href="${link}">Track status</a></div></div></div>`;
        $('#cp').onclick = () => navigator.clipboard.writeText(link).then(() => toast('Link copied'));
      } catch (er) {
        $('#err').textContent = er.message;
        btn.disabled = false;
      }
    };
    return;
  }
}

export function raiseForm(slug, tenant, svc, related, kind = 'issue') {
  const sugK = kind === 'suggestion',
    back = `#/d/${slug}/raise`;
  const idem = crypto.randomUUID();
  app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="${back}" aria-label="Back">${I('back')}</a>
    <h1>${esc(svc.name)}</h1><span class="chip c0">${I(svcIcon(svc), 22)}</span></div>
  <p class="muted" style="margin-top:-4px">Report a problem: you get a ticket number, and the team acts on it within its target time.</p>
  <div id="pols"></div>
  <form id="f" class="card">
    <input class="hp" name="website" tabindex="-1" autocomplete="off">
    <div class="kindsw" role="radiogroup" aria-label="What would you like to do?" hidden>
      <label><input type="radio" name="kind" value="issue" ${sugK ? '' : 'checked'}><span><i class="ks-ic">${I('alert', 18)}</i><b>Report a problem<small>Something is broken or not working. The team acts on it within its target time.</small></b></span></label>
      <label><input type="radio" name="kind" value="suggestion" ${sugK ? 'checked' : ''}><span><i class="ks-ic">${I('idea', 18)}</i><b>Share a suggestion or feedback<small>An idea or feedback for the team. No deadline; they reply when they can.</small></b></span></label></div>
    <div class="kindhint" id="kindhint" hidden>${I('idea', 16)}<span>A suggestion goes to the ${esc(svc.name)} team as an idea, not a complaint. It has no deadline; they reply when they can.</span></div>
    <label>Your name</label><input name="name" required autocomplete="name">
    <label>I'm</label><div class="whochips" role="radiogroup" aria-label="I'm">${REQUESTOR_TYPES.map(t => `<label><input type="radio" name="requestor_type" value="${t}" ${t === (whoAmI() || 'student') ? 'checked' : ''} required><span class="rtb rt-${t}">${cap(t)}</span></label>`).join('')}</div>
    <div class="row"><div><label>Email <small>(we send updates here)</small></label><input name="email" type="email" required autocomplete="email" inputmode="email"></div>
      <div><label>Phone</label><input name="phone" type="tel" required autocomplete="tel" inputmode="tel" pattern="\\+?[0-9 \\-]{7,15}" title="7–15 digits, e.g. 9876543210"></div></div>
    <div class="row" id="idrow"><div><label><span id="idl"></span></label><input name="identifier" required></div>
      <div><label><span id="dpl"></span></label><input name="department" required></div></div>
    ${typeFields(svc).replace(/<div class="fsec" data-sec="loc"/, '<div class="fsec prob-only" data-sec="loc"')}
    ${isGeneral(svc.form_schema) ? '<div class="prob-only"><label>Location <small>(room, building)</small></label><input name="location" required></div>' : ''}
    <label id="subjL">Subject</label><input name="subject" required maxlength="200">
    <label id="descL">Describe the problem</label><textarea name="description"></textarea>
    <div class="prob-only">${customFields(svc)}</div>
    <label>Photos <small>(up to ${MAX_FILES})</small></label>${fileButtons('raise')}
    <div class="err" id="err"></div>
    <p><button class="btn primary big" id="raiseBtn">${I('send')} <span>Raise ticket</span></button></p>
  </form></div>`;
  wireFiles('raise');
  // the team's policies (rules, fees, procedures), for this group of people: read before raising
  api(`/public/${slug}/policies/for/${svc.id}${whoAmI() ? '?for=' + whoAmI() : ''}`)
    .then(list => {
      const box = $('#pols');
      if (!box || !list.length) return;
      box.innerHTML = `<section class="card nboard polbox" aria-labelledby="polT"><div class="nb-h"><b id="polT">${I('file', 16)} ${esc(svc.name)} policies</b><span class="muted small">${list.length}</span></div>
      ${list.map(n => `<a class="ntrow" href="#/d/${slug}/notices/${n.id}"><div><span class="ntag">${n.service_id ? esc(n.team) : 'Whole campus'}</span><b>${esc(n.title)}</b><div class="muted small">${n.body ? esc(n.body.slice(0, 90)) + (n.body.length > 90 ? '…' : '') : ''}${ntFiles(n).replace(/^ · /, n.body ? ' · ' : '')}</div></div><span class="chev">${I('chev', 18)}</span></a>`).join('')}</section>`;
    })
    .catch(() => {});
  // Suggestion box: the same form; the problem's place and questions step aside, the wording changes
  const kindSync = () => {
    const sug = $('#f').kind.value === 'suggestion';
    $('#f')
      .querySelectorAll('.prob-only')
      .forEach(x => {
        x.hidden = sug;
        x.querySelectorAll('input, select, textarea').forEach(i => {
          if (sug) {
            i.dataset.req ??= i.required ? '1' : '';
            i.required = false;
          } else if (i.dataset.req !== undefined) {
            i.required = i.dataset.req === '1';
          }
        });
      });
    $('#kindhint').hidden = !sug;
    $('#subjL').firstChild.textContent = sug ? 'Your suggestion in a few words' : 'Subject';
    $('#descL').firstChild.textContent = sug ? 'Your suggestion' : 'Describe the problem';
    $('#f').description.required = sug;
    $('#f').description.placeholder = sug ? 'What would make it better, and why?' : '';
    $('#raiseBtn span').textContent = sug ? 'Send suggestion' : 'Raise ticket';
    markRequired($('#f'));
  };
  $('#f')
    .querySelectorAll('[name=kind]')
    .forEach(r => (r.onchange = kindSync));
  // the "about you" questions follow "I'm": student ID for students, faculty ID for faculty, staff ID for staff, the ward's ID for parents…
  // On student services a student fills the student details section instead; everyone else gets the two ID questions.
  const who = $('#f').requestor_type,
    idrow = $('#idrow'),
    stu = $('#f [data-sec="stu"]'),
    syncId = () => {
      // who: the I'm chips (radio group)
      const [[il, ip], [dl, dp]] = WHO_FIELDS[who.value] || WHO_FIELDS.student,
        asStudent = !!stu && who.value === 'student';
      $('#idl').textContent = il;
      $('#dpl').textContent = dl;
      $('#f').identifier.placeholder = ip;
      $('#f').department.placeholder = dp;
      idrow.hidden = asStudent;
      idrow.querySelectorAll('input').forEach(i => (i.required = !asStudent));
      if (stu) {
        stu.hidden = !asStudent;
        stu.querySelectorAll('input, select').forEach(i => (i.required = asStudent));
      }
      markRequired($('#f'));
    }; // fields that just became required get their red *
  $('#f')
    .querySelectorAll('[name=requestor_type]')
    .forEach(r => r.addEventListener('change', syncId));
  syncId();
  kindSync();
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button.primary');
    btn.disabled = true;
    $('#err').textContent = '';
    try {
      const v = formVals(e.target);
      if (!isEmail(String(v.email || '').trim())) throw new Error('Enter one valid email address so we can send you updates');
      const body = {
        ...v,
        service_id: svc.id,
        form_data: collectForm(e.target, svc),
        idempotency_key: idem,
        seen_notices: seenNotices(svc.id),
        related_ticket_no: related,
        files: await readFiles(document.querySelectorAll('.f-raise')),
      };
      let r;
      try {
        r = await api(`/public/${slug}/tickets`, { method: 'POST', body });
      } catch (er) {
        if (er.code !== 'POSSIBLE_DUPLICATE') throw er; // confirm mode: the person says whether it is the same issue
        r = await api(`/public/${slug}/tickets`, { method: 'POST', body: { ...body, merge: await sameIssue(er.details) } });
      }
      const link = `${location.origin}${location.pathname}#/d/${slug}/t/${r.ticket_no}?k=${r.tracking_token}`;
      app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/d/${slug}" aria-label="Back">${I('back')}</a><h1>${r.kind === 'suggestion' ? 'Suggestion sent' : 'Ticket raised'}</h1></div><div class="stub"><span class="chip c2" style="margin:0 auto 10px;width:56px;height:56px;border-radius:50%">${I(r.kind === 'suggestion' ? 'idea' : 'check', 28)}</span>
        <div class="muted">${r.kind === 'suggestion' ? 'Thank you! Your suggestion number is' : 'Ticket raised! Your number is'}</div><div class="no">${r.ticket_no}</div>
        <button type="button" class="btn soft" id="cpn" style="margin:6px auto 4px">${I('copy', 16)} Copy number</button>
        ${r.merged ? knownIssue(r.affected_count) : ''}${queueBox(r.queue)}
        <p>${r.kind === 'suggestion' ? `It went to the ${esc(svc.name)} team. If they reply, we'll email you.` : `${esc(svc.name)} · target by <b>${fmt(r.due_at)}</b>`}</p>
        ${r.providers.map(p => `<span class="plate">${esc(p.name)}${p.phone && v.requestor_type !== 'student' ? ' · ' + esc(p.phone) : ''}</span>`).join('')}
        <p class="muted small" style="margin:14px 0 30px">${v.email ? 'We also emailed these details to you.' : 'Save this link — it is your key to the ticket.'}</p>
        <div class="row"><button class="btn primary" id="cp">${I('copy', 18)} Copy link</button><a class="btn" href="${link}">Open ticket</a></div></div></div>`;
      $('#cp').onclick = () => navigator.clipboard.writeText(link).then(() => toast('Link copied'));
      $('#cpn').onclick = () =>
        navigator.clipboard.writeText(r.ticket_no).then(
          () => toast('Number copied'),
          () => toast(r.ticket_no),
        );
    } catch (er) {
      if (er.code === 'DAILY_LIMIT')
        $('#err').innerHTML =
          `<div class="limitbox">${I('clock', 22)}<div><b>Daily ticket limit reached</b><div>${esc(cap(er.message.replace(/^Daily limit reached: /, '')))}</div></div></div>`;
      else $('#err').textContent = er.message;
      btn.disabled = false;
    }
  };
}

// Track a ticket: its number and the email or phone it was raised with (the number alone opens nothing; the link in the emails opens it directly)
export async function track(slug, q = new URLSearchParams()) {
  document.body.className = '';
  const no0 = (q.get('no') || '').replace(/[^\w-]/g, '').slice(0, 12);
  app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/d/${slug}" aria-label="Back">${I('back')}</a><h1>Track a ticket</h1></div><form id="f" class="card">
    <label>Ticket number</label><input name="no" required placeholder="0001" inputmode="numeric" class="mono" value="${esc(no0)}">
    <label>Email or phone you gave on the ticket</label><input name="c" required autocomplete="email" placeholder="you@example.com or 98765 43210" maxlength="120">
    <div class="muted small">For your privacy, a ticket opens only for the person who raised it. The link in your ticket email opens it without this step.</div>
    <div class="err" id="err"></div><p><button class="btn primary big">${I('search')} Find my ticket</button></p></form></div>`;
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const v = formVals(e.target),
      no = v.no.trim();
    try {
      const t = await api(`/public/${slug}/tickets/${encodeURIComponent(no)}?c=${encodeURIComponent(v.c.trim())}`);
      location.hash = `#/d/${slug}/t/${/^\d+$/.test(no) ? no.padStart(4, '0') : no.toUpperCase()}${t.key ? `?k=${encodeURIComponent(t.key)}` : ''}`;
    } catch (er) {
      $('#err').textContent = er.offline
        ? er.message
        : er.status === 429
          ? er.message
          : 'No ticket with that number and that email or phone. Check both, or open the link in your ticket email.';
    }
  }; // a connection problem is said as one
}

// A team that takes N tickets a day: past that, the ticket waits in the team's queue with a number and the day it reaches them
const queueBox = q =>
  q
    ? `<div class="queuebox">${I('clock', 22)}<div><b>Queue number ${q.queue_no}</b>
  <div>Today's tickets for ${esc(q.service)} are full (the team takes ${q.daily_cap} a day). ${q.ahead ? `${q.ahead} ticket${q.ahead === 1 ? ' is' : 's are'} ahead of you` : 'You are next'}${q.waiting > 1 ? ` · ${q.waiting} waiting in all` : ''}.</div>
  <div>Your ticket reaches the team on <strong>${esc(q.lands_on)}</strong>. We'll email you then; you don't need to raise it again.</div></div></div>`
    : '';
// Many people reporting the same problem the same day share one ticket (see merge.js on the server)
const knownIssue = n =>
  n > 1
    ? `<div class="knownissue">${I('users', 18)}<span><b>Known issue:</b> ${n - 1} other${n === 2 ? '' : 's'} reported this too. The team is fixing it as one job. You will get every update by email, under your own number.</span></div>`
    : '';
const sameIssue = d =>
  new Promise(res => {
    // how many and the problem only: another ticket's number or subject would be another student's (a number alone opens their page)
    const n = Number(d.affected_count) || 1;
    $('#err').innerHTML =
      `<div class="limitbox">${I('alert', 22)}<div><b>This problem was already reported here today (${esc(n)} ${n === 1 ? 'person' : 'people'}).</b><div>${esc([d.service, d.problem].filter(Boolean).join(' · '))}${d.service || d.problem ? '. ' : ''}Same issue?</div>
    <div class="row" style="margin-top:10px"><button type="button" class="btn primary" id="sy">Yes, add me</button><button type="button" class="btn" id="sn">No, raise new</button></div></div></div>`;
    $('#sy').onclick = () => {
      $('#err').textContent = '';
      res('yes');
    };
    $('#sn').onclick = () => {
      $('#err').textContent = '';
      res('no');
    };
  });
export async function ticketPage(slug, no, q) {
  document.body.className = '';
  const key = q.get('k') ? { k: q.get('k') } : {};
  const qs = new URLSearchParams(key).toString();
  let t;
  try {
    t = await api(`/public/${slug}/tickets/${no}?${qs}`);
  } catch (er) {
    // a connection problem is said as one (with Try again); a number that opens nothing leads to Track
    if (er.offline || (er.status && er.status !== 404)) {
      app.innerHTML = `<div class="wrap"><h1>${er.offline ? 'No connection' : 'Please try again'}</h1><p class="muted">${esc(er.message)}</p><p><button type="button" class="btn primary" id="retry">Try again</button></p></div>`;
      $('#retry').onclick = () => route();
      return;
    }
    return track(slug, new URLSearchParams({ no })); // no key, or not the right one: ask who they are
  }
  const label = e =>
    ({
      escalated: `Escalated to ${esc(e.to_value)} for faster help`,
      created: `Received at ${esc(e.to_value)}`,
      transferred: `Moved from ${esc(e.from_value)} to ${esc(e.to_value)}`,
      landed: `Reached the ${esc(e.to_value)} team`,
      status_changed:
        e.to_value === 'in_progress'
          ? e.from_value === 'hold'
            ? 'Work resumed'
            : 'Work started'
          : { hold: 'Put on hold', open: 'Work resumed', closed: 'Closed', rejected: 'Rejected' }[e.to_value],
      note: `Note from ${esc(e.actor_name)}`,
      reopened: e.actor_name ? `Reopened by ${esc(e.actor_name)}` : 'Reopened',
      reopen_requested: 'You asked to reopen',
      separated: 'Handled separately',
      reopen_declined: `Reopen declined by ${esc(e.actor_name)}`,
    })[e.event_type] || e.event_type;
  const next = { open: 'Work starts', in_progress: 'Closed', hold: 'Work resumes' }[t.status];
  const canReopen = t.status === 'closed' && !t.reopen_request && new Date(t.reopen_until) > new Date(),
    sug = t.kind === 'suggestion';
  const step = t.queue ? 10 : { open: 25, in_progress: 50, hold: 50, closed: 100, rejected: 100 }[t.status];
  app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/d/${slug}" aria-label="Back">${I('back')}</a><h1>My Ticket</h1>${pill(t.status)}</div>
    <div class="stub left"><div class="mono muted small">${t.ticket_no}</div><h2 style="margin:4px 0 2px;font-size:20px">${esc(t.subject)}</h2>
    <div class="muted small">${esc(t.service)} · ${esc(t.location || '')}</div>${knownIssue(t.affected_count)}${queueBox(t.queue)}
    <div class="progress card" style="margin-top:14px;box-shadow:none">${ring(step, 80, t.status === 'rejected' ? 'var(--warn)' : t.status === 'closed' ? 'var(--ok)' : 'var(--brand)')}
      <div><b>${sug ? (t.status === 'closed' ? 'Suggestion closed' : 'Suggestion received') : t.queue ? `In the queue · number ${t.queue.queue_no}` : STATUS_WORDS[t.status]}</b><div class="muted small">${sug && t.status !== 'closed' ? `The ${esc(t.service)} team will read it. If they reply, we'll email you.` : ACTIVE.includes(t.status) ? `Target by ${fmt(t.due_at)}` : t.status === 'hold' && t.hold_due_at ? `${esc(t.hold_label || '')} · expected to resume by ${fmt(t.hold_due_at)}` : t.closed_at ? fmt(t.closed_at) : ''}</div></div></div>
    ${t.providers.map(p => `<span class="plate">${esc(p.name)}${p.phone ? ' · ' + esc(p.phone) : ''}</span>`).join('')}</div>
    ${t.mine ? `<div class="card mine"><div class="eyebrow">What you reported</div><p>${esc(t.mine.description || t.mine.subject)}</p>${thumbs(t.mine.files)}</div>` : ''}
    <h2>What happened</h2><div class="card"><ul class="stamps">${t.events
      .map(
        e => `<li><b>${label(e)}</b><div class="when">${fmt(e.created_at)}${e.actor_type === 'user' ? ' · ' + esc(e.actor_name) : ''}</div>
      ${e.body ? `<div class="evtext">${esc(e.body)}</div>` : ''}${(e.shared || []).map(x => `<a class="shrd" href="#/d/${slug}/notices/${x.id}">${I(x.kind === 'policy' ? 'file' : 'notice', 15)}<span><small>${x.kind === 'policy' ? 'Policy' : 'Notice'} · ${esc(x.team)}</small><b>${esc(x.title)}</b></span>${I('chev', 16)}</a>`).join('')}${thumbs(e.files)}</li>`,
      )
      .join('')}${next ? `<li class="faint"><b>${next}</b></li>` : ''}</ul></div>
    ${
      t.status === 'rejected'
        ? `<div class="card">This ticket was rejected. <a href="#/d/${slug}" id="newt">Raise a new ticket</a></div>`
        : `
    <form id="nf" class="card"><b>Add a note</b><textarea name="body" required placeholder="Anything the team should know" style="margin-top:10px"></textarea>${fileButtons('note')}
      <p><button class="btn primary big">${I('send')} Send note</button></p></form>`
    }
    ${t.reopen_request ? `<div class="card reoreq"><div class="reo-h">${tile('history')}<div><b>Reopen requested</b><div class="psub">Waiting for ${esc(t.reopen_request.with || 'the team')} to accept. You'll get an email either way; add a note above if there is more to tell.</div></div></div></div>` : ''}
    ${
      canReopen
        ? `<form id="rf" class="card"><b>${sug ? 'Want to add to it?' : 'Not fixed?'}</b> <span class="muted small">Ask to reopen until ${fmt(t.reopen_until)}. ${sug ? '' : 'The person who closed it will accept or reply.'}</span><textarea name="reason" required placeholder="${sug ? 'What would you like the team to look at again?' : 'What is still wrong?'}" style="margin-top:10px"></textarea>
      <p><button class="btn danger big">Ask to reopen</button></p></form>`
        : ''
    }</div>`;
  if ($('#nf')) {
    wireFiles('note');
    $('#nf').onsubmit = async e => {
      e.preventDefault();
      try {
        await api(`/public/${slug}/tickets/${no}/notes`, {
          method: 'POST',
          body: { ...key, body: e.target.body.value, files: await readFiles(document.querySelectorAll('.f-note')) },
        });
        toast('Note sent');
        ticketPage(slug, no, q);
      } catch (er) {
        toast(er.message);
      }
    };
  }
  if ($('#rf'))
    $('#rf').onsubmit = async e => {
      e.preventDefault();
      try {
        await api(`/public/${slug}/tickets/${no}/reopen`, { method: 'POST', body: { ...key, reason: e.target.reason.value } });
        toast('Request sent. The team will answer soon.');
        ticketPage(slug, no, q);
      } catch (er) {
        toast(er.message);
      }
    };
}
