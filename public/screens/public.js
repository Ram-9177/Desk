import { isFood } from '../shared.js';
import { iosHintHtml } from '../install.js';
import { $, app, esc } from '../ui/base.js';
import { I, api, guideCard, guideSeen, installBtn, svcIcon, wireGuide } from '../ui/components.js';
import { noticeBoard, noticeGate, whoStep } from './notices-public.js';
import { foodScreens, raiseForm } from './food.js';
import { route } from '../router.js';

// A card on the campus home when the canteen is on
async function canteenCard(slug, el) {
  try {
    const c = await api(`/public/${slug}/canteen`);
    if (!c.on || !el) return;
    el.innerHTML = `<a class="svc" href="#/d/${slug}/canteen"><span class="chip c3">${I('utensils', 22)}</span><span class="t"><b>Order from ${esc(c.name)}</b><span class="muted small">${c.open ? 'Open now · order ahead, collect with your token' : 'Closed right now · see the menu'}</span></span><span class="chev">${I('chev')}</span></a>`;
  } catch {
    /* no canteen */
  }
}

// ================= PUBLIC =================
export async function portal(slug, q, view, code) {
  document.body.className = '';
  const here = location.hash,
    { tenant, services } = await api(`/public/${slug}`);
  if (location.hash !== here) return; // the person moved on while this page was loading: the newer page draws itself
  document.title = `${tenant.name} · ONE Desk`;
  const want = (code || q.get('service') || '').toUpperCase(),
    pick = want && services.find(s => s.code === want);
  // a team with sub-teams (Maintenance → Electrical, Plumbing …): pick the sub-team first
  const subs = pick ? services.filter(x => x.parent_id === pick.id) : [],
    food = pick && isFood(pick.form_schema);
  if (pick && subs.length && !food) {
    // a Food team's sub-teams never hide its two cards
    app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/d/${slug}/raise" aria-label="Back">${I('back')}</a><h1>${esc(pick.name)}</h1></div>
      <p class="muted">Which team can help? Pick the closest one.</p>
      ${[...subs, { ...pick, name: `Other ${pick.name} problem`, description: 'Not in the list above', other: true }]
        .map(
          (
            s,
            i,
          ) => `<a class="svc" href="#/d/${slug}/raise/${encodeURIComponent(s.code)}${s.other ? '?direct=1' : ''}"><span class="chip c${i % 5}">${I(svcIcon(s), 22)}</span>
        <span class="t"><b>${esc(s.name)}</b><span class="muted small">${esc(s.description || '')}</span></span><span class="chev">${I('chev')}</span></a>`,
        )
        .join('')}</div>`;
    if (!q.get('direct')) return;
  }
  const who = pick && !food ? await whoStep(slug, pick) : '';
  // the team's notices first; "This answers my question" ends here. Food: only before a complaint (rating a meal is not a ticket)
  if (
    pick &&
    (!food || q.get('flow') === 'report') &&
    !(await noticeGate(slug, pick, who, food ? `#/d/${slug}/raise/${encodeURIComponent(pick.code)}` : undefined))
  )
    return;
  if (food) return foodScreens(slug, tenant, pick, q.get('flow'));
  if (pick) return raiseForm(slug, tenant, pick, null, 'issue'); // other teams: straight to the problem form (feedback and suggestions are a Food thing)
  if (view !== 'raise') {
    const opt = (href, ic, cls, title, sub) =>
      `<a class="svc" href="${href}"><span class="chip ${cls}">${I(ic, 22)}</span><span class="t"><b>${title}</b><span class="muted small">${sub}</span></span><span class="chev">${I('chev')}</span></a>`;
    const seen = guideSeen('guide-seen');
    app.innerHTML = `<div class="wrap hero"><img class="logo" src="logo.png" alt="St. Mary's Rehabilitation University">
      <h1>Need help?<br><span>We're</span> on it.</h1><p class="muted">${esc(tenant.name)} service desk. No login needed to raise or track a ticket.</p>
      ${seen ? '' : guideCard('guide/requestor.html', 'New here?', 'Watch the full guide', '2 minutes, step by step, with voice in English or తెలుగు.')}
      ${opt(`#/d/${slug}/raise`, 'plus', 'c0', 'Raise a ticket', 'Report a problem and get a ticket number instantly')}
      ${opt(`#/d/${slug}/track`, 'search', 'c2', 'Track ticket', 'With your ticket number and your email or phone')}
      <div id="nboard"></div>
      <div id="cboard"></div>
      ${seen ? `<a class="guidelink" href="guide/requestor.html">${I('book', 16)}<span>Full guide: how to raise and track a ticket, with voice</span>${I('chev', 14)}</a>` : ''}${iosHintHtml()}</div>${installBtn()}`;
    wireGuide('guide-seen', route);
    noticeBoard(slug, $('#nboard'));
    canteenCard(slug, $('#cboard'));
    return;
  }
  app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/d/${slug}" aria-label="Back">${I('back')}</a><h1>Raise a ticket</h1></div>
    <p class="muted">${services.length ? 'Pick the service you need.' : 'No services are open on this campus yet. Please check back soon.'}</p>
    ${services
      .filter(s => !s.parent_id || !services.some(x => x.id === s.parent_id))
      .map(
        (s, i) => `<a class="svc" href="#/d/${slug}/raise/${encodeURIComponent(s.code)}"><span class="chip c${i % 5}">${I(svcIcon(s), 22)}</span>
      <span class="t"><b>${esc(s.name)}</b><span class="muted small">${isFood(s.form_schema) ? 'Rate meals or report a problem' : esc(s.description || '')}</span>
      ${(n => (n ? `<br><span class="plate">${n} team${n === 1 ? '' : 's'} inside</span>` : ''))(services.filter(x => x.parent_id === s.id).length)}</span><span class="chev">${I('chev')}</span></a>`,
      )
      .join('')}
</div>`;
}
