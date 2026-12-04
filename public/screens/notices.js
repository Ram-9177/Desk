import { themeSwitch, wireTheme } from '../ui/theme.js';
import { canInstall } from '../install.js';
import { $, esc, fmt, toast } from '../ui/base.js';
import { FAIR_PARTS, I, ROLE_LABEL, S, api, dlg, formVals, shortDate, shrinkPhoto, tile, toLocalInput } from '../ui/components.js';
import { logout } from './staff.js';
import { tenantObj } from '../ui/nav.js';

// ================= NOTICES (staff): create, edit, publish, end, delete =================
const NT_STATES = [
  ['live', 'Live'],
  ['scheduled', 'Scheduled'],
  ['draft', 'Drafts'],
  ['ended', 'Ended'],
];
const fromLocalInput = v => (v ? new Date(`${v.slice(0, 16)}:00+05:30`).toISOString() : '');
// A notice's file, opened signed in (the team sees the files of drafts and ended notices too; students only while it is live)
// a picture or a PDF opens in a new tab; a Word or Excel file (which no browser shows) is downloaded under its own name
const openNoticeFile = async (url, name) => {
  const w = /\.(pdf|jpe?g|png|gif|webp)$/i.test(name) ? window.open('', '_blank') : null;
  try {
    const r = await api(url.replace(/^\/api/, ''), { raw: true });
    if (!r.ok) throw new Error('That file could not be opened');
    const u = URL.createObjectURL(await r.blob());
    if (w) w.location = u;
    else {
      const a = document.createElement('a');
      a.href = u;
      a.download = name;
      a.click();
    }
    setTimeout(() => URL.revokeObjectURL(u), 60000);
  } catch (er) {
    if (w) w.close();
    toast(er.message);
  }
};
const fileB64 = f =>
  new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.onerror = no;
    r.readAsDataURL(f);
  });
export async function noticesAdmin(main) {
  const mem = (k, v) => {
    try {
      if (v !== undefined) sessionStorage.setItem(k, v);
      return sessionStorage.getItem(k);
    } catch {
      return v ?? null;
    }
  };
  const st = { tab: mem('ntab') || 'live', kind: mem('nkind') || 'notice' };
  const draw = async () => {
    const pol = st.kind === 'policy',
      STATES = pol
        ? [
            ['live', 'Published'],
            ['draft', 'Drafts'],
            ['ended', 'Withdrawn'],
          ]
        : NT_STATES;
    if (!STATES.some(([k]) => k === st.tab)) st.tab = 'live';
    const d0 = await api('/notices');
    if (!d0.kinds.includes(st.kind)) st.kind = d0.kinds[0] || 'notice'; // a kind switched off for the campus
    const d = { ...d0, notices: d0.notices.filter(n => (n.kind || 'notice') === st.kind) };
    // important first, then the latest change. One of a deactivated team ("off") is listed with the live ones, marked: it would be live if its team were on the portal
    const stOf = n => (n.state === 'off' ? 'live' : n.state);
    const by = Object.fromEntries(STATES.map(([k]) => [k, d.notices.filter(n => stOf(n) === k).sort((x, y) => y.important - x.important)]));
    const kc = k => d0.notices.filter(n => (n.kind || 'notice') === k && stOf(n) === 'live').length;
    main.innerHTML = `<div class="nkind" role="tablist" aria-label="Notices or policies" ${d0.kinds.length < 2 ? 'hidden' : ''}>${[
      ['notice', 'Notices', 'notice'],
      ['policy', 'Policies', 'file'],
    ]
      .filter(([k]) => d0.kinds.includes(k))
      .map(
        ([k, l, ic]) =>
          `<button type="button" role="tab" aria-selected="${st.kind === k}" class="${st.kind === k ? 'on' : ''}" data-k="${k}">${I(ic, 17)} ${l}${kc(k) ? ` <span class="cnt">${kc(k)}</span>` : ''}</button>`,
      )
      .join('')}</div>
      <div class="sechead" style="margin-top:0"><span class="muted small">${d.can_campus ? `You can post ${pol ? 'policies' : 'notices'} for any team or the whole campus.` : `You can post ${pol ? 'policies' : 'notices'} for: <b>${esc(d.teams.map(t => t.name).join(', ') || 'no team yet')}</b>.`} ${
        pol
          ? "A policy is your team's standing rules: fees, timings, eligibility, procedures. Write it as text and attach photos, PDF, Word or Excel. Requestors see it on your team's form, before they raise a ticket."
          : "Students see them on the campus page, and a team's notice pops up before they raise a ticket for that team."
      }</span>
      ${d.teams.length || d.can_campus ? `<button class="btn primary" id="ntNew">${I('plus', 18)} New ${pol ? 'policy' : 'notice'}</button>` : ''}</div>
      <div class="tabs">${STATES.map(([k, l]) => `<button class="tab ${st.tab === k ? 'on' : ''}" data-t="${k}">${l}${by[k].length ? ` <span class="cnt">${by[k].length}</span>` : ''}</button>`).join('')}</div>
      <div class="ntlist">${
        by[st.tab]
          .map(
            n => `<div class="card ntadm ${n.important ? 'imp' : ''}">${n.important ? '<span class="ntag imp">Important</span> ' : ''}<span class="ntag">${esc(n.team)}</span>
        <h3>${esc(n.title)}</h3>${
          n.state === 'off'
            ? `<div class="ntoff">${I('calert', 15)} ${
                n.main_off
                  ? `${esc(n.team)} belongs to ${esc(n.main_off)}, which is deactivated, so requestors do not see this ${pol ? 'policy' : 'notice'}. Activate ${esc(n.main_off)} on the Services page to show it again.`
                  : `The ${esc(n.team)} team is deactivated, so requestors do not see this ${pol ? 'policy' : 'notice'}. Activate the team on the Services page to show it again.`
              }</div>`
            : ''
        }
        <div class="muted small">${{ all: 'Everyone', student: 'Students', faculty: 'Faculty', staff: 'Staff', parent: 'Parents', visitor: 'Visitors' }[n.audience] || 'Everyone'} · ${pol ? `updated ${shortDate(n.updated_at || n.created_at)}` : `from ${shortDate(n.starts_at || n.published_at || n.created_at)} · ${n.ends_at ? `until ${shortDate(n.ends_at)}` : 'no end date'}`}${n.files ? ` · 📎 ${n.files} file${n.files === 1 ? '' : 's'}` : ''}</div>
        <div class="muted small" style="margin-top:4px">${pol ? `👁 Opened ${n.views} · 💬 shared in ${n.shared || 0} repl${n.shared === 1 ? 'y' : 'ies'}` : `👁 Seen ${n.views} · <b style="color:#067647">${n.answered} found their answer</b> · ${n.raised} raised a ticket anyway · 💬 shared in ${n.shared || 0} repl${n.shared === 1 ? 'y' : 'ies'}`} · last change by ${esc(n.updated_by_name || n.created_by_name || '')}</div>
        <div class="ntacts"><button class="btn" data-ed="${n.id}">${I('pencil', 15)} Edit</button>
          ${
            n.state === 'draft'
              ? `<button class="btn primary" data-pub="${n.id}">Publish</button>`
              : n.state === 'live' || n.state === 'off'
                ? `<button class="btn" data-end="${n.id}">${pol ? 'Withdraw' : 'End now'}</button>`
                : n.state === 'scheduled'
                  ? `<button class="btn" data-undo="${n.id}">Move to drafts</button>`
                  : `<button class="btn" data-again="${n.id}">Show again</button>`
          }
          <button class="btn danger" data-del="${n.id}">Delete</button></div></div>`,
          )
          .join('') ||
        `<div class="empty card"><p class="muted">No ${STATES.find(x => x[0] === st.tab)[1].toLowerCase()} ${pol ? 'policies' : 'notices'}.</p></div>`
      }</div>`;
    main.querySelectorAll('[data-k]').forEach(
      b =>
        (b.onclick = () => {
          st.kind = b.dataset.k;
          mem('nkind', st.kind);
          draw();
        }),
    );
    main.querySelectorAll('[data-t]').forEach(
      b =>
        (b.onclick = () => {
          st.tab = b.dataset.t;
          mem('ntab', st.tab);
          draw();
        }),
    );
    main.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // the editor opens with the team list as it is now (a team made a minute ago is there), once per tap; after saving, the list opens on the tab it landed in
    const openEd = async (btn, id) => {
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        const [fresh, n] = await Promise.all([api('/notices'), id ? api('/notices/' + id) : null]);
        noticeEditor(
          fresh,
          n,
          state => {
            if (state) {
              st.tab = state === 'off' || (pol && state === 'scheduled') ? 'live' : state;
              mem('ntab', st.tab);
            }
            draw();
          },
          st.kind,
        );
      } catch (er) {
        toast(er.status === 404 ? `That ${pol ? 'policy' : 'notice'} is gone: someone deleted it.` : er.message);
        draw();
      } finally {
        btn.disabled = false;
      }
    };
    if ($('#ntNew')) $('#ntNew').onclick = e => openEd(e.currentTarget, null);
    main.querySelectorAll('[data-ed]').forEach(b => (b.onclick = () => openEd(b, b.dataset.ed)));
    // (Publish and Show again say what really happened: a notice set to start later is scheduled, not on show)
    const act = async (id, body, msg, check) => {
      try {
        await api('/notices/' + id, { method: 'PATCH', body });
        const x = check ? await api('/notices/' + id).catch(() => null) : null;
        if (x && x.state !== 'live') {
          toast(ntSaid(x, pol));
          st.tab = x.state === 'off' || (pol && x.state === 'scheduled') ? 'live' : x.state;
          mem('ntab', st.tab);
        } else toast(msg);
        draw();
      } catch (er) {
        toast(er.message);
      }
    };
    main
      .querySelectorAll('[data-pub]')
      .forEach(
        b =>
          (b.onclick = () =>
            act(b.dataset.pub, { status: 'published' }, pol ? 'Published: requestors can see it now' : 'Published: students can see it now', true)),
      );
    main
      .querySelectorAll('[data-end]')
      .forEach(
        b => (b.onclick = () => act(b.dataset.end, { end_now: true }, pol ? 'Withdrawn: requestors no longer see it' : 'Ended: students no longer see it')),
      );
    main.querySelectorAll('[data-undo]').forEach(b => (b.onclick = () => act(b.dataset.undo, { status: 'draft' }, 'Moved to drafts')));
    main
      .querySelectorAll('[data-again]')
      .forEach(b => (b.onclick = () => act(b.dataset.again, { ends_at: '', status: 'published' }, 'Showing again (no end date)', true)));
    main.querySelectorAll('[data-del]').forEach(
      b =>
        (b.onclick = () => {
          const n = d.notices.find(x => x.id === b.dataset.del);
          const dd = dlg(
            `<h2>Delete this ${pol ? 'policy' : 'notice'}?</h2><p class="muted">"${esc(n.title)}" disappears for students right away. This can't be undone.</p>`,
            async () => {
              await api('/notices/' + n.id, { method: 'DELETE' });
              toast(pol ? 'Policy deleted' : 'Notice deleted');
              draw();
            },
          );
          const ok = dd.querySelector('button[value=ok]');
          ok.textContent = 'Delete';
          ok.classList.add('danger-solid');
        }),
    );
  };
  await draw();
}
// what a save led to, in words: a notice set to start later, or whose end has passed, is not on show
const ntSaid = (x, pol) => {
  const who = pol ? 'requestors' : 'students';
  return (
    {
      live: `${pol ? 'Policy' : 'Notice'} published: ${who} can see it now`,
      scheduled: `Scheduled: ${who} see it from ${shortDate(x?.starts_at)}`,
      ended: `Saved, but its “Until” time has passed, so ${who} do not see it`,
      draft: 'Saved as a draft',
      off: `Saved. Its team is deactivated, so ${who} do not see it`,
    }[x?.state] || 'Saved'
  );
};
function noticeEditor(d, n, done, kind = 'notice') {
  const pol = kind === 'policy',
    what = pol ? 'policy' : 'notice',
    maxF = pol ? 5 : 3;
  const aud = [
    ['all', 'Everyone'],
    ['student', 'Students'],
    ['faculty', 'Faculty'],
    ['staff', 'Staff'],
    ['parent', 'Parents'],
    ['visitor', 'Visitors'],
  ];
  const files = n?.files || [],
    st = { id: n?.id || null }; // st.id: once it exists, pressing the button again updates it (never a second copy)
  // main teams first, each followed by its sub-teams; a sub-team whose main team is not in the list stands alone
  const mains = d.teams.filter(t => !t.parent_id || !d.teams.some(x => x.id === t.parent_id));
  const teams = mains.flatMap(t => [t, ...d.teams.filter(x => x.parent_id === t.id).map(x => ({ ...x, sub: true }))]);
  // one whose team was deactivated keeps that team in the list, so saving an edit never moves it somewhere else
  const gone =
    n?.service_id && !teams.some(t => t.id === n.service_id) ? `<option value="${esc(n.service_id)}" selected>${esc(n.team)} (deactivated)</option>` : '';
  const dd = dlg(
    `<h2>${n ? 'Edit' : 'New'} ${what}</h2>
    <label>Team</label><select name="service_id">${d.can_campus ? `<option value="" ${n && !n.service_id ? 'selected' : ''}>Whole campus</option>` : ''}${gone}${teams.map(t => `<option value="${t.id}" ${n?.service_id === t.id ? 'selected' : ''}>${t.sub ? '— ' : ''}${esc(t.name)}</option>`).join('')}</select>
    <div class="muted small">${pol ? "A team's policy shows on that team's form (and its sub-teams'). A campus policy shows on every team's form." : "A team's notice pops up when a student starts a ticket for that team (and its sub-teams)."}</div>
    <label>Title</label><input name="title" required maxlength="${Math.max(120, (n?.title || '').length)}" value="${esc(n?.title || '')}" placeholder="${pol ? 'e.g. Hostel leave and late-entry policy' : 'e.g. Ground is wet: play not allowed today'}">
    <label>${pol ? 'Policy text' : 'Message'}</label><textarea name="body" rows="${pol ? 8 : 4}" maxlength="${Math.max(3000, (n?.body || '').length)}" placeholder="${pol ? 'The rules in plain words: who, what, when, fees, how to apply. Or attach the policy document below.' : 'What students need to know, and what to do instead'}">${esc(n?.body || '')}</textarea>
    <label>Files <small>(photo, PDF, Word, Excel · up to ${maxF}, 10 MB each)</small></label>
    <div id="ntf">${files.map(f => `<div class="ntfrow" data-key="${esc(f.key || f.url.split('/').pop())}"><button type="button" class="linkbtn" data-open="${esc(f.url)}" data-name="${esc(f.name)}">${esc(f.name)}</button><button type="button" class="linkbtn" data-rmf>Remove</button></div>`).join('')}</div>
    <div id="ntnew"></div>
    <input type="file" id="ntin" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,application/pdf" aria-label="Add files">
    <label>For</label><select name="audience">${aud.map(([k, l]) => `<option value="${k}" ${(n?.audience || 'all') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
    ${
      pol
        ? ''
        : `<div class="row"><div><label>Show from <small>(empty = now)</small></label><input type="datetime-local" name="starts_at" value="${toLocalInput(n?.starts_at)}"></div><div><label>Until <small>(empty = no end)</small></label><input type="datetime-local" name="ends_at" value="${toLocalInput(n?.ends_at)}"></div></div>
    <div class="muted small">Both times are India time (IST).</div>
    <label class="chk ntimp"><input type="checkbox" name="important" ${n?.important ? 'checked' : ''}> <span><b>Important</b>: pinned on top and highlighted</span></label>`
    }
    <label class="chk"><input type="checkbox" name="publish" ${!n || n.status === 'published' ? 'checked' : ''}> Publish (untick to keep it as a draft)</label>`,
    async f => {
      const el = f.elements,
        want = el.publish.checked ? 'published' : 'draft';
      // Everything about the files is checked before anything is saved, so a refused file never leaves it half made
      if (dd.querySelectorAll('#ntf .ntfrow').length + picked.length > maxF) throw new Error(`At most ${maxF} files per ${what}. Remove one first.`);
      const ready = [];
      for (const f0 of picked) {
        if (!f0.size) throw new Error(`${f0.name} is empty. Pick it again.`);
        const pic = /^image\//.test(f0.type) || /\.(jpe?g|png|gif|webp|heic|heif|avif|bmp|tiff?)$/i.test(f0.name),
          file = pic ? await shrinkPhoto(f0) : f0; // big photos go up at 1920 px; the server takes the camera's hidden details (place, phone) out of every photo
        if (!pic && !/\.(pdf|docx?|xlsx?)$/i.test(f0.name)) throw new Error(`${f0.name}: only photos, PDF, Word or Excel files`);
        if (file.size > 10 * 1024 * 1024) throw new Error(`${f0.name} is over 10 MB`);
        ready.push(file);
      }
      const body = pol
        ? { kind, service_id: el.service_id.value, title: el.title.value, body: el.body.value, audience: el.audience.value }
        : {
            kind,
            service_id: el.service_id.value,
            title: el.title.value,
            body: el.body.value,
            audience: el.audience.value,
            important: el.important.checked,
            starts_at: fromLocalInput(el.starts_at.value),
            ends_at: fromLocalInput(el.ends_at.value),
          };
      // With files to add, a new one is saved as a draft first and published once its files are in: nobody sees it without them
      const first = { ...body, status: ready.length && !(n && n.status === 'published') ? 'draft' : want };
      const saved = st.id ? await api('/notices/' + st.id, { method: 'PATCH', body: first }) : await api('/notices', { method: 'POST', body: first });
      st.id = st.id || saved.id;
      st.saved = true;
      dd.querySelector('button[value=ok]').textContent = `Save ${what}`;
      // it is saved; if a file step fails now, the message says where things stand
      const stand =
        first.status === 'draft'
          ? `The ${what} is saved as a draft; nobody sees it yet. Fix this and save again.`
          : 'The other changes are saved and already showing. Fix this and save again.';
      try {
        // a file leaves the list only once the server has removed it: a removal that failed is tried again with the next Save
        while (removed.length) {
          await api(`/notices/${st.id}/files/${removed[0]}`, { method: 'DELETE' }).catch(er => {
            if (er.status !== 404) throw er;
          });
          removed.shift();
        }
        for (const file of ready) {
          await api(`/notices/${st.id}/files`, { method: 'POST', body: { name: file.name, data: await fileB64(file) } });
          picked.shift();
          drawPicked(); // sent: a retry after an error must not send it twice
          $('#ntf').insertAdjacentHTML('beforeend', `<div class="ntfrow"><span>${esc(file.name)}</span><span class="muted small">added</span></div>`);
        }
      } catch (er) {
        throw Object.assign(new Error(`${er.message} ${stand}`), { status: er.status });
      }
      if (first.status !== want) await api('/notices/' + st.id, { method: 'PATCH', body: { status: want } });
      const now_ = await api('/notices/' + st.id).catch(() => null),
        state = now_?.state || (want === 'draft' ? 'draft' : 'live');
      toast(ntSaid(now_ || { state }, pol)); // say what really happened
      st.finished = true;
      done(state);
      if (saved.tidied) {
        const typed = { title: el.title.value, body: el.body.value };
        setTimeout(() => noticeTidied(st.id, typed, saved, () => done(state)), 0);
      }
    },
  );
  dd.style.maxWidth = '640px';
  const removed = [],
    picked = [];
  dd.addEventListener('close', () => {
    if (st.saved && !st.finished) done(null);
  }); // closed after a save that did not finish (a refused file): the list shows it as it now is
  const kb = x => (x > 1048576 ? `${(x / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(x / 1024))} KB`);
  const drawPicked = () => {
    $('#ntnew').innerHTML = picked
      .map(
        (f0, i) =>
          `<div class="ntfrow"><span>${esc(f0.name)} <small class="muted">${kb(f0.size)} · to add</small></span><button type="button" class="linkbtn" data-unpick="${i}">Remove</button></div>`,
      )
      .join('');
    $('#ntnew')
      .querySelectorAll('[data-unpick]')
      .forEach(
        b =>
          (b.onclick = () => {
            picked.splice(+b.dataset.unpick, 1);
            drawPicked();
          }),
      );
  };
  $('#ntin').onchange = e => {
    for (const f0 of e.target.files) if (!picked.some(x => x.name === f0.name && x.size === f0.size)) picked.push(f0);
    e.target.value = '';
    drawPicked();
  }; // each pick adds to the list
  dd.querySelectorAll('[data-rmf]').forEach(
    b =>
      (b.onclick = () => {
        const r = b.closest('.ntfrow');
        removed.push(r.dataset.key);
        r.remove();
      }),
  );
  dd.querySelectorAll('[data-open]').forEach(b => (b.onclick = () => openNoticeFile(b.dataset.open, b.dataset.name)));
  dd.querySelector('button[value=ok]').textContent = `${n ? 'Save' : 'Create'} ${what}`;
}
// The text is tidied when it is saved (typing slips, short forms). When that changed what was typed, the poster sees
// the result and can keep it, or have their own words exactly.
function noticeTidied(id, typed, saved, done) {
  const row = (label, a, b) =>
    a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ')
      ? ''
      : `<label>${label}</label><div class="ntsaved">${esc(b).replace(/\n/g, '<br>')}</div><div class="muted small">You typed: ${esc(a)}</div>`;
  const html = row('Title', typed.title, saved.title) + row('Message', typed.body, saved.body);
  if (!html) return;
  const d = dlg(
    `<h2>We tidied the text a little</h2><p class="muted">Typing slips and short forms were corrected. This is what people see:</p>${html}`,
    async () => {},
  );
  d.style.maxWidth = '560px';
  d.querySelector('button[value=ok]').textContent = 'Looks good';
  const mine = d.querySelector('button[value=cancel]');
  mine.textContent = 'Use my text exactly';
  mine.onclick = async () => {
    mine.disabled = true;
    try {
      await api('/notices/' + id, { method: 'PATCH', body: { title: typed.title, body: typed.body, as_typed: true } });
      toast('Saved exactly as you typed it');
      d.close();
      done();
    } catch (er) {
      d.querySelector('#derr').textContent = er.message;
      mine.disabled = false;
    }
  };
}

export async function profile(main) {
  const u = S.me.user,
    [r, svcs, pts, fair] = S.tenant
      ? await Promise.all([api('/reports?days=7&for=home'), api('/services'), api('/points'), api('/fair').catch(() => ({ me: null }))])
      : [{ counts: {} }, [], { me: 0, history: [] }, { me: null }],
    fm = fair.me;
  const mine = u.role === 'provider' ? svcs.filter(s => s.members.some(m => m.id === u.id)) : svcs;
  main.innerHTML = `<div style="max-width:560px;margin:0 auto"><div class="profile"><div class="avatar">${u.name
    .split(' ')
    .map(w => w[0])
    .slice(0, 2)
    .join('')}</div>
    <h2 style="margin:0">${esc(u.name)}</h2><div class="muted">${esc(u.email)}</div><div class="muted small">${esc(ROLE_LABEL[u.role] || u.role)}${tenantObj() ? ' · ' + esc(tenantObj().name) : ''}</div>
    <div class="pstats" style="grid-template-columns:repeat(4,1fr)"><div><b><span class="gold">${I('star', 18)}</span> ${fm?.eligible ? fm.score.toFixed(0) : '—'}</b><span>Fair Score${fm?.eligible ? ` · #${fm.rank}` : ''}</span></div><div><b>${r.counts.open || 0}</b><span>Open</span></div><div><b>${r.counts.closed_period || 0}</b><span>Closed (7d)</span></div><div><b>${mine.length}</b><span>Services</span></div></div></div>
    ${
      fm
        ? `<div class="card fme"><b>My Fair Score${fm.eligible ? `: ${fm.score.toFixed(1)}` : ''}</b><div class="muted small">Last ${fair.cfg.window_days} days, compared with your team (${esc(fm.team)}). ${fm.eligible ? `Rank ${fm.rank} on this campus.` : `Ranked from ${fair.cfg.min_tickets} closed tickets; you have ${fm.tickets}.`}${(() => {
            const dp = (fair.departments || []).find(x => x.id === fm.team_id);
            return dp
              ? ` Your team, ${esc(dp.name)}, is ${dp.eligible ? `#${dp.rank} of ${(fair.departments || []).filter(x => x.eligible).length} departments (score ${dp.score.toFixed(0)})` : `not ranked yet (${dp.tickets} of ${fair.cfg.min_tickets} closed tickets)`}.`
              : '';
          })()}</div>
      ${fm.tickets ? FAIR_PARTS.map(([k, l]) => `<div class="fme-r"><span>${l}</span><i><b style="width:${fm.parts[k]}%"></b></i><em>${fm.parts[k]}</em></div>`).join('') : ''}
      <div class="muted small fme-why">${!fm.tickets ? `You have not closed a ticket in the last ${fair.cfg.window_days} days. Your bars show here once you do.` : [fm.typical_hours != null ? `Your typical ticket: ${fm.typical_hours} h of work; your team's usual: ${fm.team_typical_hours} h.` : '', fm.on_time_of ? `${fm.on_time_count} of ${fm.on_time_of} closed on time.` : '', fm.reopens_holds ? `${fm.reopens_holds} reopen${fm.reopens_holds === 1 ? '' : 's'} or late hold${fm.reopens_holds === 1 ? '' : 's'}.` : 'No reopens or late holds.', `${fm.hours} work hours (team average ${fm.team_avg_hours}).`].filter(Boolean).join(' ')}</div></div>`
        : ''
    }
    ${
      pts.history.length
        ? `<div class="card"><b>Recent points <span class="muted small" style="font-weight:400">(lifetime ${pts.me}, history only)</span></b>${pts.history
            .map(
              h => `<div class="brow"><span class="pill ${h.points > 0 ? 'p-low' : 'p-high'}" style="flex:0 0 48px;text-align:center">${h.points > 0 ? '+' : ''}${h.points}</span>
      <div>${esc(h.reason)}<div class="muted small">${h.ticket_id ? `<a href="#/c/t/${h.ticket_id}" class="mono">#${h.ticket_no}</a> · ` : ''}${fmt(h.created_at)}</div></div></div>`,
            )
            .join('')}</div>`
        : ''
    }
    <div class="card th-row"><span><b>Theme</b><span class="muted small" style="display:block">Auto is light by day and dark at night</span></span>${themeSwitch()}</div>
    <div class="menu">${S.nav
      .filter(([h]) => h !== 'c')
      .map(([h, l, ic]) => `<a href="#/${h}">${tile(ic, 18)}${l}<span class="chev">${I('chev', 18)}</span></a>`)
      .join('')}
      <a href="#" id="pw">${tile('shield', 18)}Change password<span class="chev">${I('chev', 18)}</span></a>
      <a href="#/settings">${tile('settings', 18)}Settings<span class="chev">${I('chev', 18)}</span></a>
      ${canInstall() ? `<a href="#" class="install">${tile('download', 18)}Install app<span class="chev">${I('chev', 18)}</span></a>` : ''}</div>
    <button class="btn big" id="lo" style="color:var(--warn)">${I('logout')} Log out</button></div>`;
  wireTheme(document);
  $('#lo').onclick = () => logout();
  $('#pw').onclick = e => {
    e.preventDefault();
    dlg(
      `<h2>Change password</h2><label>Current password</label><input name="current" type="password" required autocomplete="current-password">
    <label>New password <small>(8+ characters, letters and numbers)</small></label><input name="password" type="password" minlength="8" required autocomplete="new-password">
    <label>Confirm new password</label><input name="confirm" type="password" required autocomplete="new-password">`,
      async f => {
        if (f.elements.password.value !== f.elements.confirm.value) throw new Error('The two new passwords do not match');
        const r = await api('/me/password', { method: 'POST', body: formVals(f) });
        if (r.token) {
          S.token = r.token;
          localStorage.setItem('tok', r.token);
        }
        toast('Password changed. Your sign-in details were emailed to you. Other devices are signed out.');
      },
    );
  };
}
