import { REQUESTOR_TYPES } from '../shared.js';
import { I, api, cap, shortDate, svcIcon, tile } from '../ui/components.js';
import { $, app, esc, toast } from '../ui/base.js';
import { route } from '../router.js';

// ================= NOTICE BOARD (public) =================
const NB_AUD = [
  ['all', 'All'],
  ['student', 'Student'],
  ['faculty', 'Faculty'],
  ['staff', 'Staff'],
  ['parent', 'Parent'],
  ['visitor', 'Visitor'],
];
const nbFor = v => {
  try {
    if (v !== undefined) localStorage.setItem('nb-for', v);
    return localStorage.getItem('nb-for') || 'all';
  } catch {
    return 'all';
  }
};
const NG = {},
  NV = new Set(); // read before raising (per team), and counted as seen (per notice): also kept here, for browsers that refuse storage
export const seenNotices = sid => {
  try {
    return JSON.parse(sessionStorage.getItem('ng:' + sid) || 'null') || NG[sid] || [];
  } catch {
    return NG[sid] || [];
  }
};
// a notice counts as seen once per visit, however often its page or pop-up is drawn
const countSeen = (slug, ids) => {
  let old = [];
  try {
    old = JSON.parse(sessionStorage.getItem('nv') || '[]');
  } catch {
    /* memory only */
  }
  const fresh = ids.filter(id => !NV.has(id) && !old.includes(id));
  if (!fresh.length) return;
  fresh.forEach(id => NV.add(id));
  try {
    sessionStorage.setItem('nv', JSON.stringify([...old, ...fresh].slice(-200)));
  } catch {
    /* memory only */
  }
  api(`/public/${slug}/notices/seen`, { method: 'POST', quiet: true, body: { ids: fresh } }).catch(() => {});
};
// Web and email addresses in a notice can be tapped. The links are found in the text as it was typed and every piece is
// escaped on its own, so a quote, a bracket or a full stop next to an address never ends up inside the link.
const ntLinks = raw => {
  raw = String(raw ?? '');
  let out = '',
    at = 0,
    m;
  const re = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
  while ((m = re.exec(raw))) {
    let u = m[0];
    for (;;) {
      const c = u.slice(-1);
      if (/[.,;:!?}]/.test(c) || (c === ')' && !u.includes('(')) || (c === ']' && !u.includes('['))) u = u.slice(0, -1);
      else break;
    }
    const mail = !/^(https?:|www\.)/i.test(u);
    if (u.length < 5) continue;
    out +=
      esc(raw.slice(at, m.index)) +
      `<a href="${esc(mail ? 'mailto:' + u : /^www\./i.test(u) ? 'https://' + u : u)}"${mail ? '' : ' target="_blank" rel="noopener noreferrer"'}>${esc(u)}</a>`;
    at = m.index + u.length;
    re.lastIndex = at;
  }
  return out + esc(raw.slice(at));
};
// "I'm" (student, faculty …), asked once a team is picked: it decides which notices pop up and is filled in on the form
export const whoAmI = v => {
  try {
    if (v !== undefined) sessionStorage.setItem('who', v);
    return sessionStorage.getItem('who') || '';
  } catch {
    return v || '';
  }
};
export function whoStep(slug, svc) {
  return new Promise(resolve => {
    app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/d/${slug}/raise" aria-label="Back">${I('back')}</a><h1>${esc(svc.name)}</h1><span class="chip c0">${I(svcIcon(svc), 22)}</span></div>
      <form id="wf" class="card"><label style="margin-top:0">I'm</label><div class="whochips" role="radiogroup" aria-label="I'm">${REQUESTOR_TYPES.map(t => `<label><input type="radio" name="requestor_type" value="${t}" ${t === whoAmI() ? 'checked' : ''} required><span class="rtb rt-${t}">${cap(t)}</span></label>`).join('')}</div>
      <p class="muted small" style="margin:10px 0 0">We show the ${esc(svc.name)} team's notices for you first, then the form.</p></form></div>`;
    $('#wf')
      .querySelectorAll('[name=requestor_type]')
      .forEach(
        r =>
          (r.onclick = () => {
            whoAmI(r.value);
            resolve(r.value);
          }),
      );
  });
}
const NT_FOR = { student: 'For students', faculty: 'For faculty', staff: 'For staff', parent: 'For parents', visitor: 'For visitors' };
const ntTags = n =>
  `${n.important ? '<span class="ntag imp">Important</span> ' : ''}<span class="ntag">${esc(n.team)}</span>${NT_FOR[n.audience] ? ` <span class="ntag">${NT_FOR[n.audience]}</span>` : ''}`;
const ntWhen = n => `${shortDate(n.starts_at || n.published_at || n.created_at)}${n.ends_at ? ` · until ${shortDate(n.ends_at)}` : ''}`;
export const ntFiles = n => (n.files.length ? ` · 📎 ${n.files.length === 1 ? esc(n.files[0].name) : `${n.files.length} files`}` : '');
const ntRow = (slug, n) =>
  `<a class="ntrow ${n.important ? 'imp' : ''}" href="#/d/${slug}/notices/${n.id}"><div>${ntTags(n)}<b>${esc(n.title)}</b><div class="muted small">${ntWhen(n)}${ntFiles(n)}</div></div><span class="chev">${I('chev', 18)}</span></a>`;
const ntBody = n => `<div class="ntbody">${ntLinks(n.body).replace(/\n/g, '<br>')}</div>
  ${n.files
    .filter(f => /^image\//.test(f.type))
    .map(f => `<a href="${f.url}" target="_blank" rel="noopener"><img class="ntimg" src="${f.url}" alt="${esc(f.name)}"></a>`)
    .join('')}
  ${n.files
    .filter(f => !/^image\//.test(f.type))
    .map(
      f =>
        `<a class="ntfile" href="${f.url}" target="_blank" rel="noopener"><span class="ft ${/pdf/.test(f.type) ? 'pdf' : /sheet|excel/.test(f.type) ? 'xls' : 'doc'}">${/pdf/.test(f.type) ? 'PDF' : /sheet|excel/.test(f.type) ? 'XLS' : 'DOC'}</span><span>${esc(f.name)}</span><span class="muted small">${Math.max(1, Math.round(f.size / 1024))} KB</span></a>`,
    )
    .join('')}`;
// the card on the campus page: important ones, then the latest; 3 rows, the rest under "See all" (Raise a ticket stays in view)
let nbTurn = 0;
export async function noticeBoard(slug, box, focus) {
  if (!box) return;
  const turn = ++nbTurn;
  let list;
  try {
    list = await api(`/public/${slug}/notices?for=${nbFor()}`);
  } catch {
    return;
  }
  const all_ = await api(`/public/${slug}/notices`).catch(() => list);
  if (turn !== nbTurn || !box.isConnected) return; // a newer tap (or another page) came first
  if (!all_.length) {
    box.innerHTML = '';
    return;
  }
  const show = [...list.filter(n => n.important), ...list.filter(n => !n.important)].slice(0, 3);
  box.innerHTML = `<section class="card nboard" aria-labelledby="nbT"><div class="nb-h"><b id="nbT">${tile('notice', 16)} Notice board</b><a href="#/d/${slug}/notices" class="small">See all (${list.length}) ›</a></div>
    <div class="nbchips" role="radiogroup" aria-label="Notices for">${NB_AUD.map(([k, l]) => `<button type="button" role="radio" aria-checked="${nbFor() === k}" class="${nbFor() === k ? 'on' : ''}" data-for="${k}">${l}</button>`).join('')}</div>
    ${show.map(n => ntRow(slug, n)).join('') || '<p class="muted small" style="margin:6px 0 0">No notices for this group right now.</p>'}</section>`;
  box.querySelectorAll('[data-for]').forEach(
    b =>
      (b.onclick = () => {
        nbFor(b.dataset.for);
        noticeBoard(slug, box, true);
      }),
  );
  if (focus) box.querySelector('[data-for].on')?.focus();
}
export async function noticesPage(slug, id, focus) {
  document.body.className = '';
  if (id) {
    let gone = false;
    const here = location.hash;
    ++nbTurn; // a list answer that is still on its way must not be drawn over this notice
    const n = await api(`/public/${slug}/notices/${id}`).catch(er => {
      gone = er.status === 404;
      return null;
    });
    if (location.hash !== here) return;
    app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="${n?.kind === 'policy' ? `#/d/${slug}` : `#/d/${slug}/notices`}" ${n?.kind === 'policy' ? 'data-hback' : ''} aria-label="Back">${I('back')}</a><h1>${n?.kind === 'policy' ? 'Policy' : 'Notice'}</h1></div>
      ${
        n
          ? `<article class="card ntcard ${n.important ? 'imp' : ''}">${ntTags(n)}<h2>${esc(n.title)}</h2><div class="muted small">Posted by ${esc(n.posted_by || n.team)} · ${ntWhen(n)}</div>${ntBody(n)}</article>
        <a class="btn primary" href="#/d/${slug}/raise${n.team_code ? '/' + encodeURIComponent(n.team_code) : ''}" style="width:100%">${I('send', 16)} Still need help? Raise a ticket${n.team_code ? ` for ${esc(n.team)}` : ''}</a>
        <p class="muted small" style="text-align:center">You can always raise a ticket, even after reading this. The team will see that you read it.</p>`
          : `<div class="card"><p>${gone ? 'This notice has ended or was removed.' : 'This notice could not be loaded. Check your connection and try again.'}</p>${gone ? '' : '<p><button class="btn" id="ntRetry">Try again</button></p>'}</div>`
      }</div>`;
    if (n) {
      countSeen(slug, [n.id]);
      if (n.service_id) {
        const l = seenNotices(n.service_id);
        if (!l.includes(n.id)) {
          NG[n.service_id] = [...l, n.id].slice(-10);
          try {
            sessionStorage.setItem('ng:' + n.service_id, JSON.stringify(NG[n.service_id]));
          } catch {
            /* kept in memory */
          }
        }
      }
    } else if ($('#ntRetry')) $('#ntRetry').onclick = () => noticesPage(slug, id);
    return;
  }
  const turn = ++nbTurn,
    here = location.hash,
    list = await api(`/public/${slug}/notices?for=${nbFor()}`);
  if (turn !== nbTurn || location.hash !== here) return;
  app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/d/${slug}" aria-label="Back">${I('back')}</a><h1>Notice board</h1></div>
    <div class="nbchips" role="radiogroup" aria-label="Notices for">${NB_AUD.map(([k, l]) => `<button type="button" role="radio" aria-checked="${nbFor() === k}" class="${nbFor() === k ? 'on' : ''}" data-for="${k}">${l}</button>`).join('')}</div>
    <div class="card nboard">${list.map(n => ntRow(slug, n)).join('') || '<p class="muted">No notices right now.</p>'}</div></div>`;
  app.querySelectorAll('[data-for]').forEach(
    b =>
      (b.onclick = () => {
        nbFor(b.dataset.for);
        noticesPage(slug, undefined, true);
      }),
  );
  if (focus) app.querySelector('[data-for].on')?.focus(); // the chosen chip keeps the focus after the list is drawn again
  // Back from a notice returns to the same place in a long list
  app.querySelectorAll('.ntrow').forEach(a =>
    a.addEventListener('click', () => {
      try {
        sessionStorage.setItem('nb-y', String(scrollY));
      } catch {
        /* starts at the top */
      }
    }),
  );
  if (!focus && route.prev?.startsWith(`#/d/${slug}/notices/`)) {
    let y = 0;
    try {
      y = +sessionStorage.getItem('nb-y') || 0;
    } catch {
      /* top */
    }
    if (y) scrollTo(0, y);
  }
}
// Before raising a ticket for a team: its live notices pop up. "This answers my question" → no ticket (counted);
// "I still need to raise a ticket" → the form, and the ticket records which notices were read.
let ngTurn = 0;
export async function noticeGate(slug, svc, who = '', back = `#/d/${slug}/raise`) {
  document.querySelectorAll('dialog.ngate').forEach(x => {
    x.close();
    x.remove();
  }); // never two at once
  // The pop-up belongs to the page it was asked for. On a slow connection the person may have gone Back (or Back and
  // Forward) before the notices arrive: then nothing is drawn for this page any more, and only the newest request opens one.
  const here = location.hash,
    turn = ++ngTurn;
  let all_ = null;
  try {
    all_ = await api(`/public/${slug}/notices/for/${svc.id}${who ? '?for=' + who : ''}`);
  } catch {
    /* no notices to show: go on to the form */
  }
  if (turn !== ngTurn || location.hash !== here) return false;
  if (!all_) return true;
  const list = all_.slice(0, 10),
    more = all_.length > list.length; // the server sends one more than is shown, so the pop-up can say that there are more
  if (!list.length || list.every(n => seenNotices(svc.id).includes(n.id))) return true;
  app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="${back}" aria-label="Back">${I('back')}</a><h1>${esc(svc.name)}</h1></div></div>`;
  countSeen(
    slug,
    list.map(n => n.id),
  );
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'sheet ngate';
    d.setAttribute('aria-labelledby', 'ngT');
    d.innerHTML = `<div class="pv-h"><div class="muted small" style="font-weight:600">Before you raise a ticket</div><button type="button" class="msheet-x" data-a="back" aria-label="Close">${I('x', 20)}</button></div><h2 id="ngT">The ${esc(svc.name)} team has ${list.length === 1 ? 'a notice' : list.length + ' notices'} for you</h2>
      ${list.map(n => `<article class="ntcard ${n.important ? 'imp' : ''}">${ntTags(n)}<h3>${esc(n.title)}</h3>${ntBody(n)}<div class="muted small" style="margin-top:6px">Posted by ${esc(n.posted_by || n.team)} · ${ntWhen(n)}</div></article>`).join('')}
      ${more ? `<p class="muted small" style="text-align:center;margin:0 0 10px">These are the newest ${list.length}. The team has more on the <a href="#/d/${slug}/notices">notice board</a>.</p>` : ''}
      <button type="button" class="btn ok big" data-a="answered">${I('check', 18)} This answers my question</button>
      <button type="button" class="btn primary big" data-a="raise">I still need to raise a ticket</button>
      <p class="muted small" style="text-align:center;margin:8px 0 0">If you raise one, the team sees that you read ${list.length === 1 ? 'this notice' : 'these notices'}.</p>`;
    document.body.append(d);
    d.showModal();
    const h = d.querySelector('h2');
    h.tabIndex = -1;
    h.focus(); // read out the heading first; no button is pre-selected
    let over = false;
    const shut = () => {
      over = true;
      removeEventListener('hashchange', left);
      if (d.open) d.close();
      d.remove();
    };
    // the pop-up belongs to this page: Back, Forward or any other move away takes it down (and nothing is drawn by it afterwards)
    const left = () => {
      if (!over && location.hash !== here) {
        shut();
        resolve(false);
      }
    };
    addEventListener('hashchange', left);
    const done = a => {
      if (over) return;
      shut();
      // "answered" and the X leave no extra step in the browser's history, so Back does not bring the pop-up up again
      if (a === 'answered') {
        api(`/public/${slug}/notices/seen`, { method: 'POST', quiet: true, body: { ids: list.map(n => n.id), outcome: 'answered' } }).catch(() => {});
        toast('Glad that helped!');
        location.replace(`#/d/${slug}`);
        return resolve(false);
      }
      if (a === 'back') {
        location.replace(back);
        return resolve(false);
      }
      NG[svc.id] = list.map(n => n.id);
      try {
        sessionStorage.setItem('ng:' + svc.id, JSON.stringify(NG[svc.id]));
      } catch {
        /* kept in memory */
      }
      resolve(location.hash === here);
    }; // only if the person is still on the page the pop-up was for
    d.querySelectorAll('[data-a]').forEach(b => (b.onclick = () => done(b.dataset.a)));
    d.oncancel = e => {
      e.preventDefault();
      done('back');
    };
  });
}
