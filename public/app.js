import {
  CAMPUS_FEATURES,
  campusOff,
  campusOn,
  canUse,
  ADMIN_FEATURES,
  featuresOff,
  allowedTargets,
  STATUS_WORDS,
  PRIORITIES,
  REQUESTOR_TYPES,
  WHO_FIELDS,
  otherOf,
  MAX_FILES,
  FIELD_TYPES,
  FORM_TYPES,
  DEFAULT_LISTS,
  builtinFields,
  fieldsOf,
  hasStudent,
  isGeneral,
  STATUSES,
  STATUS_INFO,
  ACTIVE,
  isFood,
  MEAL_NAMES,
  FOOD_CATEGORIES,
  mealAt,
  isEmail,
  OAMS_URL,
} from './shared.js';
import { initCanteen, canteenCard, studentCanteen, canteenPage } from './canteen.js';
import { initLeads, leadsPage } from './leads.js';
import { iosHintHtml, mountGuide, stickyInstall, canInstall } from './install.js';

const $ = s => document.querySelector(s),
  app = $('#app');
// Mail desk screens: loaded only for people with a mail role, and only when the campus has the Mail desk on (Tenants → Features)
let mailMod = null;
const mailJs = () =>
  (mailMod ||= import('./mail.js')
    .then(m => {
      m.initMail({ api, esc, toast, I, dlg, pill, avatar, emptyState, shortDate, cardHeading, customFields, typeFields, collectForm, isGeneral });
      return m;
    })
    .catch(e => {
      mailMod = null;
      throw e;
    })); // a failed load is tried again next time, never cached
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = iso => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—');
const toast = (m, ms = 3500) => {
  const t = $('#toast');
  t.textContent = m;
  t.style.display = 'block';
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.style.display = 'none'), ms);
};
// ---------- shared components (design system) ----------
// StatusPill: white pill with a 7px dot in the status colour (statuses without their own colour use the neutral grey)
const ST_VAR = { open: 'open', in_progress: 'progress', hold: 'hold', closed: 'closed', overdue: 'overdue' };
const ST_LABEL = { overdue: 'Overdue', escalated: 'Escalated', queued: 'In queue' };
const pill = s =>
  `<span class="pill st s-${s}"><i class="sdot" style="background:var(--st-${ST_VAR[s] || 'neutral'})"></i>${STATUS_INFO[s]?.[0] || ST_LABEL[s] || esc(s)}</span>`;
// StatusIcon: a circle icon stroked in the darker status colour
const ST_ICON = { open: 'cdot', in_progress: 'cplay', hold: 'cpause', closed: 'ccheck', overdue: 'calert', rejected: 'cx' };
const statusIcon = (s, size = 18) =>
  `<span class="sicon" style="color:${ST_VAR[s] ? `var(--st-${ST_VAR[s]}-icon)` : 'var(--st-neutral)'}" aria-hidden="true">${I(ST_ICON[s] || 'cdot', size)}</span>`;
// PriorityTag: flag + label in the priority colour; the pill variant adds the soft background
const priorityTag = (p, asPill = false) => `<span class="ptag pr-${p} ${asPill ? 'pv' : ''}">${I('flag', 12)}${cap(p)}</span>`;
// Requester-type badge: Student is plain white; faculty, staff, parent and visitor each have their own colour, for a quick visual identity
const rtBadge = t => (t ? `<span class="rtb rt-${esc(t)}">${esc(cap(t))}</span>` : '');
// CardHeading: 28px icon tile + title
const TONE = {
  notice: 'amber',
  clock: 'amber',
  bell: 'amber',
  alarm: 'amber',
  cpause: 'amber',
  star: 'amber',
  utensils: 'amber',
  user: 'blue',
  history: 'blue',
  file: 'blue',
  mail: 'blue',
  calendar: 'blue',
  home: 'blue',
  chart: 'blue',
  ticket: 'blue',
  users: 'violet',
  grid: 'violet',
  building: 'violet',
  settings: 'slate',
  download: 'green',
  pencil: 'green',
  ccheck: 'green',
  shield: 'green',
  check: 'green',
  flag: 'rose',
  calert: 'rose',
  alert: 'rose',
  swap: 'teal',
  eye: 'teal',
  copy: 'slate',
  plus: 'blue',
};
const tile = (icon, size = 16) => `<span class="tile t-${TONE[icon] || 'slate'}">${I(icon, size)}</span>`;
const cardHeading = (icon, title) => `<div class="chead">${tile(icon)}<span>${title}</span></div>`;
// Avatar: initials in a circle; sizes 24/28/32/36/40/44; variants neutral, dark, accent
const initialsOf = n =>
  String(n || '?')
    .trim()
    .split(/\s+/)
    .map(w => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
const avatar = (name, size = 36, variant = 'neutral') =>
  `<span class="av av-${size} ${variant === 'neutral' ? '' : 'av-' + variant}" aria-hidden="true">${esc(initialsOf(name))}</span>`;
// EmptyState: a 600 title and one grey line
const emptyState = (title, line = '') => `<div class="empty"><span class="et">${title}</span>${line ? `<span>${line}</span>` : ''}</div>`;
const cap = s => String(s).charAt(0).toUpperCase() + String(s).slice(1);
// a YYYY-MM-DD day as people read it: 26 Nov (with the year when it is not this year)
const ymdLabel = ymd =>
  /^\d{4}-\d{2}-\d{2}$/.test(ymd || '')
    ? new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
        ...(ymd.slice(0, 4) !== String(new Date().getFullYear()) ? { year: 'numeric' } : {}),
      })
    : ymd || '';
const I = (n, s = 20) =>
  `<svg aria-hidden="true" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${
    {
      home: '<path d="M3 11l9-8 9 8v9a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2z"/>',
      calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/>',
      external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
      tasks: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 12l3 3 5-6"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      chart: '<path d="M4 20V10M10 20V4M16 20v-6M22 20H2"/>',
      grid: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
      users: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M17 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-5-6.7"/>',
      user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
      bell: '<path d="M6 8a6 6 0 0 1 12 0v5l2 3H4l2-3zM10 20a2 2 0 0 0 4 0"/>',
      alarm: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M5 3 2 6M22 6l-3-3"/>',
      list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
      building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 6h2M13 6h2M9 10h2M13 10h2M9 14h2M13 14h2M10 22v-4h4v4"/>',
      chev: '<path d="M9 6l6 6-6 6"/>',
      back: '<path d="M15 6l-6 6 6 6"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
      camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3"/>',
      image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-8 8"/>',
      check: '<path d="M5 12l5 5L20 7"/>',
      play: '<path d="M7 4.5v15l12-7.5z"/>',
      xmark: '<path d="M6 6l12 12M18 6L6 18"/>',
      clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
      alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>',
      pause: '<path d="M8 5v14M16 5v14"/>',
      wifi: '<path d="M2 9a15 15 0 0 1 20 0M6 13a9 9 0 0 1 12 0M10 17a3 3 0 0 1 4 0M12 20h.01"/>',
      bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
      bed: '<path d="M3 18V8M3 12h18v6M7 12V9h5v3M21 18v-2"/>',
      bus: '<rect x="4" y="3" width="16" height="15" rx="3"/><path d="M4 10h16M8 18v2M16 18v2M8 14h.01M16 14h.01"/>',
      logout: '<path d="M10 17l-5-5 5-5M5 12h11M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/>',
      settings:
        '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.5-2.3 1a7 7 0 0 0-1.7-1L14.5 3h-5l-.4 2.5a7 7 0 0 0-1.7 1l-2.3-1-2 3.5 2 1.5a7 7 0 0 0 0 2l-2 1.5 2 3.5 2.3-1a7 7 0 0 0 1.7 1l.4 2.5h5l.4-2.5a7 7 0 0 0 1.7-1l2.3 1 2-3.5-2-1.5c.1-.3.1-.7.1-1z"/>',
      tool: '<path d="M14.7 6.3a4 4 0 0 0 5 5L21 13l-8 8-3-3 8-8zM3 21l6-6"/><path d="M7 3l4 4-2 2-4-4z"/>',
      drop: '<path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/>',
      book: '<path d="M4 4h6a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4zM20 4h-5a2 2 0 0 0-2 2"/><path d="M20 4v14h-7"/>',
      cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 10v4M18 10v4"/>',
      eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
      eyeoff:
        '<path d="M9.9 4.2A10 10 0 0 1 12 4c6.500 0 10 8 10 8a13 13 0 0 1-1.700 2.700M6.600 6.600A13 13 0 0 0 2 12s3.500 8 10 8a10 10 0 0 0 5.400-1.600M2 2l20 20M9.900 9.900a3 3 0 1 0 4.200 4.200"/>',
      swap: '<path d="M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4"/>',
      file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v5h6M16 13H8M16 17H8M10 9H8"/>',
      history: '<path d="M3 12a9 9 0 1 0 9-9 9.700 9.700 0 0 0-6.700 2.700L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
      pencil: '<path d="M17 3a2.800 2.800 0 1 1 4 4L7.500 20.500 2 22l1.500-5.500Z"/><path d="m15 5 4 4"/>',
      notice: '<path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zM15 8.5a4.5 4.5 0 0 1 0 7M18 5.5a8.5 8.5 0 0 1 0 13"/>',
      pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
      phone:
        '<path d="M22 16.900v3a2 2 0 0 1-2.200 2 19.800 19.800 0 0 1-8.600-3.100 19.500 19.500 0 0 1-6-6A19.800 19.800 0 0 1 2.100 4.200 2 2 0 0 1 4.100 2h3a2 2 0 0 1 2 1.700c.1 1 .4 1.900.7 2.800a2 2 0 0 1-.500 2.100L8.100 9.900a16 16 0 0 0 6 6l1.300-1.300a2 2 0 0 1 2.100-.400c.9.300 1.800.6 2.800.7a2 2 0 0 1 1.700 2Z"/>',
      idea: '<path d="M9 18h6M10 22h4M15.1 14c.2-1 .7-1.700 1.400-2.500A6 6 0 1 0 7.500 11.500c.7.700 1.200 1.500 1.400 2.500"/>',
      star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.2L5.8 21 7 14.2 2 9.3l6.9-1z"/>',
      filter: '<path d="M22 3H2l8 9.5V19l4 2v-8.500z"/>',
      ticket:
        '<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2M13 17v2M13 11v2"/>',
      flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7"/>',
      cdot: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>',
      cplay: '<circle cx="12" cy="12" r="10"/><path d="m10 8 6 4-6 4z"/>',
      cpause: '<circle cx="12" cy="12" r="10"/><path d="M10 15V9M14 15V9"/>',
      ccheck: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
      calert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>',
      cx: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
      more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
      x: '<path d="M18 6 6 18M6 6l12 12"/>',
      download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
      utensils: '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2M7 2v20M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>',
      mail: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 8l9 6 9-6"/>',
      shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
      copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
      send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>',
      chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M8 11h.01M12 11h.01M16 11h.01"/>',
      printer: '<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
    }[n]
  }</svg>`;
const ICONS = ['wifi', 'bolt', 'bed', 'bus', 'tool', 'drop', 'book', 'cash', 'grid'];
const BLOCK_FIELDS = ['progress', 'ticket_details', 'timeline', 'guide'];
const fmtLeft = m => {
  m = Math.abs(Math.round(m));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60 ? (m % 60) + 'm' : ''}`.trim() : `${m}m`;
};
// Fair Score: everyone compared with their own team (pace, on time, done right, load), 0–100
const FAIR_PARTS = [
  ['pace', 'Pace'],
  ['on_time', 'On time'],
  ['done_right', 'Done right'],
  ['load', 'Load'],
];
const fairChips = x => FAIR_PARTS.map(([k, l]) => `<span class="fchip2" title="${l}">${l} <b>${x.parts[k]}</b></span>`).join('');
const fairBoard = (f, team = '') => {
  const all_ = f.rows.filter(x => !team || x.team_id === team),
    ranked = all_.filter(x => x.eligible),
    low = all_.filter(x => !x.eligible),
    teams = [...new Map(f.rows.filter(x => x.team_id).map(x => [x.team_id, x.team])).entries()];
  return `<div class="fb-h"><div><b>Fair Score ranking</b><div class="muted small">Last ${f.cfg.window_days} days · each person compared with their own team · ranked from ${f.cfg.min_tickets} closed tickets</div></div>
    ${teams.length > 1 ? `<select class="fb-team" aria-label="Team"><option value="">Whole campus</option>${teams.map(([id, n]) => `<option value="${esc(id)}" ${id === team ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>` : ''}</div>
    ${
      ranked
        .map(
          x => `<div class="brow fbrow"><span class="rank r${x.rank}">${['🥇', '🥈', '🥉'][x.rank - 1] || x.rank}</span><div class="fb-n"><b>${esc(x.name)}</b><div class="muted small">${esc(x.team)} · ${x.tickets} closed · ${x.hours} work-h</div><div class="fb-c">${fairChips(x)}</div></div>
      <b class="fb-s">${x.score.toFixed(1)}</b></div>`,
        )
        .join('') || '<p class="muted small" style="margin:10px 0 0">Nobody has enough closed tickets yet in this period.</p>'
    }
    ${low.length ? `<div class="fb-low muted small">Not enough tickets yet: ${low.map(x => `${esc(x.name)} (${x.tickets} of ${f.cfg.min_tickets})`).join(' · ')}</div>` : ''}`;
};
// Departments ranked against each other: the same four parts and weights as people (pace against the team's own SLA target).
// Everyone sees it; admins also get who is in each team and who was active (closed a ticket) in the period.
const ago = iso => {
  if (!iso) return 'never signed in';
  const d = Math.floor((Date.now() - Date.parse(iso)) / 864e5);
  return d <= 0 ? 'signed in today' : d === 1 ? 'signed in yesterday' : `signed in ${d} days ago`;
};
const deptMembers = x => {
  if (!x.members) return '';
  const r = x.members.filter(m => m.rank),
    u = x.members.filter(m => !m.rank);
  return `<details class="dmem"><summary>${I('users', 14)} Team ranking · ${x.size} ${x.size === 1 ? 'person' : 'people'}</summary>
  ${r.map(m => `<div class="dm"><span class="dmr r${m.rank}">${m.rank}</span><div class="dmn"><b>${esc(m.name)}</b><span class="muted small">${m.closed} closed here · ${ago(m.last_login_at)}</span>${m.parts ? `<div class="fb-c">${fairChips(m)}</div>` : ''}</div><b class="dms">${m.score.toFixed(1)}</b></div>`).join('')}
  ${u.length ? `<div class="dmu muted small">Not ranked yet (fewer than the minimum closed tickets): ${u.map(m => `${esc(m.name)} (${m.tickets} closed${m.last_login_at ? '' : ', never signed in'})`).join(' · ')}</div>` : ''}
  ${x.members.length ? '' : '<div class="muted small">Nobody is mapped to this team. Add providers under Services.</div>'}</details>`;
};
const deptBoard = f => {
  const d = f.departments || [],
    ranked = d.filter(x => x.eligible),
    low = d.filter(x => !x.eligible),
    admin = d.some(x => x.members);
  return `<div class="fb-h"><div><b>Department ranking</b><div class="muted small">Last ${f.cfg.window_days} days · same Fair Score math as people, each team measured against its own SLA · ranked from ${f.cfg.min_tickets} closed tickets${admin ? ' · team members are shown to admins only' : ''}</div></div></div>
    ${
      ranked
        .map(
          x => `<div class="brow fbrow"><span class="rank r${x.rank}">${['🥇', '🥈', '🥉'][x.rank - 1] || x.rank}</span><div class="fb-n"><b>${esc(x.name)}</b><div class="muted small">${x.tickets} closed · ${x.open} open now · ${x.on_time_pct}% on time · ${x.hours} work-h · <span class="gold">${I('star', 12)}</span> ${x.points > 0 ? '+' : ''}${x.points} points</div>
      <div class="fb-c">${fairChips(x)}</div>${deptMembers(x)}</div><b class="fb-s">${x.score.toFixed(1)}</b></div>`,
        )
        .join('') || '<p class="muted small" style="margin:10px 0 0">No department has enough closed tickets yet in this period.</p>'
    }
    ${low.length ? `<div class="fb-low muted small">Not enough tickets yet: ${low.map(x => `${esc(x.name)} (${x.tickets} of ${f.cfg.min_tickets})`).join(' · ')}</div>${admin ? low.map(x => `<div class="fb-lowm"><b class="small">${esc(x.name)}</b>${deptMembers(x)}</div>`).join('') : ''}` : ''}`;
};
const wireFairBoard = (box, f) => {
  const draw = team => {
    box.innerHTML = fairBoard(f, team);
    const s = box.querySelector('.fb-team');
    if (s) s.onchange = e => draw(e.target.value);
  };
  draw('');
};
const svcIcon = s => s.form_schema?.icon || { IT: 'wifi', ELEC: 'bolt', HOSTEL: 'bed', TRANS: 'bus' }[s.code] || 'grid';
const ring = (pct, size = 96, color = 'var(--brand)', track = '#EEF0F3') => {
  const r = (size - 12) / 2,
    c = 2 * Math.PI * r;
  return `<div class="ring" style="width:${size}px;height:${size}px"><svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="${track}" stroke-width="10" fill="none"/>
  <circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="${color}" stroke-width="10" fill="none" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct / 100)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg><b>${pct}%</b></div>`;
};
const S = { token: localStorage.getItem('tok'), tenant: localStorage.getItem('tid'), me: null };

const ROLE_LABEL = { super_admin: 'Super admin', tenant_admin: 'Campus admin', provider: 'Service provider' }; // the words the People page uses

let saving = 0; // saves on their way to the server (quiet: counters nobody waits for)
async function api(path, { method = 'GET', body, raw, quiet, tenant } = {}) {
  // tenant: this one call is for another campus
  const h = { 'content-type': 'application/json' },
    save = method !== 'GET' && !quiet;
  if (S.token) h.authorization = 'Bearer ' + S.token;
  if (S.tenant && S.me && (S.me.user.role === 'super_admin' || S.tenant !== S.me.user.tenant_id)) h['x-tenant-id'] = S.tenant; // a provider working on another campus of the tenant
  if (tenant) h['x-tenant-id'] = tenant;
  if (save) saving++;
  try {
    let r;
    // no answer at all is a connection problem, and is said so (not "Not found", not "No ticket with that number")
    // …and a request that hangs is given up after a while (longer when photos travel with it), so nothing waits for ever
    const payload = body ? JSON.stringify(body) : undefined,
      stop = new AbortController(),
      timer = setTimeout(() => stop.abort(), payload && payload.length > 200000 ? 180000 : 45000);
    try {
      r = await fetch('/api' + path, { method, headers: h, body: payload, signal: stop.signal });
    } catch {
      const e = new Error(
        navigator.onLine === false
          ? 'You are offline. Check your connection and try again.'
          : stop.signal.aborted
            ? 'This is taking too long. Check your connection and try again.'
            : 'Could not reach ONE Desk. Check your connection and try again.',
      );
      e.offline = true;
      throw e;
    } finally {
      clearTimeout(timer);
    }
    if (raw) return r;
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && S.token && !path.startsWith('/auth')) {
      logout(true);
      throw new Error('Session expired');
    }
    if (!r.ok) {
      const e = new Error(j.error?.message || (r.status === 413 ? 'That is too large to send. Use smaller or fewer photos.' : 'Error'));
      e.details = j.error?.details;
      e.status = r.status;
      e.code = j.error?.code;
      throw e;
    }
    return j.data;
  } finally {
    if (save) saving--;
  }
}
// A form is sent once. While its save is on its way, another tap on its button is ignored: it used to save twice (two
// tickets, two notes, two emails). The form frees itself when the saves have answered.
// (preparing = photos being shrunk and read before the save starts: that can take seconds on a phone, and counts too.)
let preparing = 0;
document.addEventListener(
  'submit',
  e => {
    const f = e.target;
    if (!(f instanceof HTMLFormElement) || f.dataset.fast !== undefined) return;
    if (f.dataset.sending) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    f.dataset.sending = '1';
    const t0 = Date.now();
    const free = () => {
      if (!document.contains(f) || (saving === 0 && preparing === 0) || Date.now() - t0 > 200000) delete f.dataset.sending;
      else setTimeout(free, 100);
    };
    setTimeout(free, 100);
  },
  true,
);
// Photos go up as JPEG, at most 1920 px on the long side: a phone's 5–12 MB picture becomes a few hundred KB, and every
// browser and email app can show it. What this browser can't open (HEIC in Chrome, say) goes up as it is; the server turns it into JPEG.
const shrinkPhoto = async f => {
  if (/^image\/(jpeg|png|gif)$/.test(f.type) && f.size <= 1.5e6) return f; // small and already in a format everyone shows
  const url = URL.createObjectURL(f),
    img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    return f;
  }
  const k = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight)),
    c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  return blob ? new File([blob], f.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }) : f;
};
const readFiles = async inputs => {
  const out = [];
  let total = 0;
  preparing++;
  try {
    for (const inp of inputs)
      for (const f0 of inp.files) {
        const pic = /^image\//.test(f0.type) || /\.(heic|heif|avif|webp|bmp|tiff?)$/i.test(f0.name),
          f = pic ? await shrinkPhoto(f0) : f0;
        const heic = f === f0 && (/\.(heic|heif)$/i.test(f0.name) || /^image\/hei[cf]/.test(f0.type)),
          max = heic ? 12 : 5; // the server shrinks HEIC
        if (f.size > max * 1024 * 1024) throw new Error(`${f0.name} is too large (over ${max} MB)`);
        if ((total += f.size) > 28 * 1024 * 1024) throw new Error('These photos are too large together. Please attach fewer.');
        out.push({
          name: f.name,
          type: f.type || 'application/octet-stream',
          source: inp.dataset.source,
          data: await new Promise(r => {
            const fr = new FileReader();
            fr.onload = () => r(fr.result);
            fr.readAsDataURL(f);
          }),
        });
      }
    if (out.length > MAX_FILES) throw new Error(`You can attach at most ${MAX_FILES} photos. Please remove ${out.length - MAX_FILES}.`);
    return out;
  } finally {
    preparing--;
  }
};
const fileButtons = id => `<div class="files">
  <label class="btn">${I('camera', 22)}Camera<input hidden type="file" accept="image/*" capture="environment" multiple data-source="camera" class="f-${id}"></label>
  <label class="btn">${I('image', 22)}Gallery<input hidden type="file" accept="image/*,application/pdf" multiple data-source="gallery" class="f-${id}"></label></div>
  <div class="muted f-${id}-n" style="font-size:13px"></div>`;
const wireFiles = id =>
  document.querySelectorAll('.f-' + id).forEach(
    i =>
      (i.onchange = () => {
        const n = [...document.querySelectorAll('.f-' + id)].reduce((a, x) => a + x.files.length, 0),
          el = $(`.f-${id}-n`);
        el.textContent = !n
          ? ''
          : n > MAX_FILES
            ? `${n} photos chosen, only ${MAX_FILES} allowed. Please choose again.`
            : `${n} of ${MAX_FILES} photos attached`;
        el.classList.toggle('err', n > MAX_FILES);
      }),
  );
// Photos show as pictures. Other files (PDF, or a picture type browsers can't show) are a named link; so is a picture
// that fails to load, never a broken image.
const thumbs = files =>
  files?.length
    ? `<div class="thumbs">${files
        .map(f =>
          /^image\/(jpeg|png|gif|webp)$/.test(f.mime_type || '')
            ? `<a href="/api/files/${f.storage_key}" target="_blank"><img src="/api/files/${f.storage_key}" alt="${esc(f.file_name)}" loading="lazy"></a>${f.stamped_at ? `<div class="tstamp">${I('camera', 12)}${fmt(f.stamped_at)}</div>` : ''}`
            : `<a class="fchip" href="/api/files/${f.storage_key}" target="_blank">${I('file', 14)} ${esc(f.file_name)}</a>`,
        )
        .join('')}</div>`
    : '';
document.addEventListener(
  'error',
  e => {
    const img = e.target;
    if (img.tagName !== 'IMG' || !img.closest?.('.thumbs')) return;
    const a = img.closest('a');
    a.className = 'fchip';
    a.textContent = img.alt;
  },
  true,
);
const formVals = form => Object.fromEntries(new FormData(form));
// Get the app (install.js): Android / Chrome install in one tap, iPhone gets the Add to Home Screen steps
const installBtn = () => ''; // the sticky Install button (install.js) is on every screen, so no second one in the page
// The requestor's step-by-step guide lives beside the app, at guide/requestor.html. A first visit gets a card offering it;
// Start guide or Not now hides that card for good on this device.
const guideSeen = k => {
  try {
    return localStorage.getItem(k) === '1';
  } catch {
    return true;
  }
};
const guideCard = (
  href,
  kicker,
  title,
  sub,
) => `<div class="guidecard"><span class="chip c1">${I('play', 22)}</span><div class="t"><span class="new">${kicker}</span><b>${title}</b><span class="muted small">${sub}</span></div>
  <div class="gact"><a class="btn primary" href="${href}" data-gstart>${I('play', 18)} Start guide</a><button type="button" class="btn" data-gskip>Not now</button></div></div>`;
const wireGuide = (k, redraw) => {
  const seen = () => {
    try {
      localStorage.setItem(k, '1');
    } catch {
      /* storage off */
    }
  };
  document.querySelectorAll('[data-gstart]').forEach(a => a.addEventListener('click', seen));
  document.querySelectorAll('[data-gskip]').forEach(b => {
    b.onclick = () => {
      seen();
      redraw();
    };
  });
};
// Picking "Other" in a dropdown shows a box to type the answer (required when the question is).
document.addEventListener('change', e => {
  const sel = e.target.closest?.('select[data-other]');
  if (!sel) return;
  const box = sel.nextElementSibling,
    on = sel.value === sel.dataset.other;
  if (!box?.classList.contains('other-input')) return;
  box.hidden = !on;
  box.required = on && sel.required;
  if (on) box.focus();
  else box.value = '';
});
// A red * after the label of every required field, on every form the app draws (pages and dialogs).
const markRequired = root =>
  root.querySelectorAll('input[required],select[required],textarea[required]').forEach(el => {
    const l = el.previousElementSibling;
    if (l?.tagName !== 'LABEL' || l.querySelector('.req')) return;
    const s = document.createElement('span'),
      small = l.querySelector('small');
    s.className = 'req';
    s.setAttribute('aria-hidden', 'true');
    s.textContent = small ? '* ' : ' *';
    small ? l.insertBefore(s, small) : l.append(s);
  });
const tabsA11y = root =>
  root.querySelectorAll?.('.tabs').forEach(t => {
    t.setAttribute('role', 'tablist');
    t.querySelectorAll('.tab').forEach(b => {
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', b.classList.contains('on') ? 'true' : 'false');
    });
  });
new MutationObserver(ms =>
  ms.forEach(m =>
    m.addedNodes.forEach(n => {
      if (n.nodeType !== 1) return;
      markRequired(n.parentNode || n);
      tabsA11y(n.parentNode || n);
    }),
  ),
).observe(document.body, { childList: true, subtree: true });

function fieldInput(f, v = '') {
  const req = f.required ? 'required' : '',
    name = `fd_${f.key}`;
  if (f.type === 'long_text') return `<textarea name="${name}" ${req} placeholder="${esc(f.placeholder)}">${esc(v)}</textarea>`;
  if (f.type === 'select') {
    const oth = otherOf(f.options); // "Other" opens a box to type the answer
    return (
      `<select name="${name}" ${req} ${oth ? `data-other="${esc(oth)}"` : ''}><option value="">Choose…</option>${f.options.map(o => `<option>${esc(o)}</option>`).join('')}</select>` +
      (oth ? `<input type="text" name="${name}__other" class="other-input" maxlength="200" placeholder="Please type it here" hidden>` : '')
    );
  }
  if (f.type === 'multi_select') return `<select name="${name}" multiple ${req}>${f.options.map(o => `<option>${esc(o)}</option>`).join('')}</select>`;
  if (f.type === 'yes_no') return `<select name="${name}" ${req}><option value="">Choose…</option><option>Yes</option><option>No</option></select>`;
  const t = { number: 'number', date: 'date', phone: 'tel', email: 'email' }[f.type] || 'text';
  return `<input type="${t}" name="${name}" ${req} placeholder="${esc(f.placeholder)}">`;
}
// The form type's built-in questions (student details and/or location), in titled sections.
const typeFields = svc => {
  const b = builtinFields(svc.form_schema || {});
  const sec = (title, pre) => {
    const f = b.filter(x => x.key.startsWith(pre));
    return f.length
      ? `<div class="fsec" data-sec="${pre.slice(0, -1)}"><b>${title}</b>${f.map(x => `<label>${esc(x.label)}</label>${fieldInput(x)}`).join('')}</div>`
      : '';
  };
  return sec('Your student details', 'stu_') + sec('Where is the problem?', 'loc_');
};
// the service's own questions; each one is required only if its Required box is ticked
const customFields = svc => (svc.form_schema?.fields || []).map(f => `<label>${esc(f.label)}</label>${fieldInput(f)}`).join('');
const collectForm = (form, svc) => {
  const fd = {};
  for (const f of fieldsOf(svc.form_schema || {})) {
    const el = form.elements[`fd_${f.key}`];
    if (!el) continue;
    fd[f.key] = f.type === 'multi_select' ? [...el.selectedOptions].map(o => o.value) : el.value;
    const typed = form.elements[`fd_${f.key}__other`]?.value.trim();
    if (typed && el.dataset.other && el.value === el.dataset.other) fd[f.key] = `${el.value}: ${typed}`;
  }
  return fd;
};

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
const seenNotices = sid => {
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
const whoAmI = v => {
  try {
    if (v !== undefined) sessionStorage.setItem('who', v);
    return sessionStorage.getItem('who') || '';
  } catch {
    return v || '';
  }
};
function whoStep(slug, svc) {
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
const ntFiles = n => (n.files.length ? ` · 📎 ${n.files.length === 1 ? esc(n.files[0].name) : `${n.files.length} files`}` : '');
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
async function noticeBoard(slug, box, focus) {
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
async function noticesPage(slug, id, focus) {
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
async function noticeGate(slug, svc, who = '', back = `#/d/${slug}/raise`) {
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

// ================= PUBLIC =================
async function portal(slug, q, view, code) {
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
async function foodScreens(slug, tenant, svc, flow) {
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

function raiseForm(slug, tenant, svc, related, kind = 'issue') {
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
async function track(slug, q = new URLSearchParams()) {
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
async function ticketPage(slug, no, q) {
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

// ================= STAFF =================
// After signing in again, staff return to the screen they were opening (a ticket from an email button), not always Home.
function logout(expired) {
  if (expired && location.hash.startsWith('#/c')) sessionStorage.setItem('after-login', location.hash);
  // nothing of this person stays for the next one on the same device: no filters, no search text, no menu they may not see
  const keep = expired ? sessionStorage.getItem('after-login') : null;
  try {
    sessionStorage.clear();
    if (keep) sessionStorage.setItem('after-login', keep);
  } catch {
    /* storage off */
  }
  localStorage.removeItem('tok');
  localStorage.removeItem('tid');
  S.token = S.me = null;
  S.tenant = null;
  S.foodFor = S.foodOk = S.bell = undefined;
  location.hash = '#/login';
} // the next person sees only what they may
function login() {
  if (S.token && location.hash.startsWith('#/login')) return location.replace('#/c'); // already signed in (e.g. the Sign in button in an email)
  document.body.className = 'console';
  app.innerHTML = `<div class="wrap hero" style="max-width:440px"><a class="iconbtn" href="#/" id="bk" style="margin-bottom:20px">${I('back')}</a><img class="logo" src="logo.png" alt="St. Mary's Rehabilitation University">
    <h1>Your Desk,<br><span>Organized</span> in One Place</h1><p class="muted">Sign in to see your service queue, act on tickets and track your progress.</p>
    <form id="f" class="card"><label style="margin-top:0">Email</label><input name="email" type="email" required autofocus><label>Password</label><input name="password" type="password" required>
    <div class="err" id="err"></div><p style="margin-bottom:0"><button class="btn dark big">Get started ${I('chev', 18)}</button></p>
    <p style="text-align:center;margin:14px 0 0"><button type="button" class="linkbtn" id="forgot">Forgot password?</button></p></form>${installBtn()}</div>`;
  $('#forgot').onclick = () => {
    const em = $('#f').email.value.trim();
    const d = dlg(
      `<h2>Forgot password?</h2><p class="muted">Enter your email. We'll send you a temporary password that works for 1 hour; sign in with it and choose a new one. Your current password keeps working until then.</p>
      <label for="fgem">Email</label><input id="fgem" name="email" type="email" required autocomplete="email" value="${esc(em)}">`,
      async f => {
        const r = await api('/auth/forgot', { method: 'POST', body: { email: f.email.value.trim() } });
        toast(r.message, 6000);
      },
    );
    d.querySelector('button[value=ok]').textContent = 'Email me a temporary password';
    d.querySelector('#fgem').focus();
  };
  $('#bk').onclick = e => {
    if (history.length > 1) {
      e.preventDefault();
      history.back();
    }
  };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await api('/auth/login', { method: 'POST', body: formVals(e.target) });
      S.token = r.token;
      localStorage.setItem('tok', r.token);
      const want = location.hash.startsWith('#/c') ? location.hash : sessionStorage.getItem('after-login') || '#/c';
      sessionStorage.removeItem('after-login');
      if (location.hash === want) route();
      else location.hash = want;
    } catch (er) {
      $('#err').textContent = er.message;
    }
  };
}
async function shell(active, render, title) {
  document.body.className = 'console';
  if (!S.token) return login();
  if (!S.me) S.me = await api('/me');
  if (S.me.user.must_change_pw) return setOwnPassword();
  const u = S.me.user,
    sa = u.role === 'super_admin',
    admin = u.role !== 'provider';
  // a provider on teams in several campuses of the tenant picks the campus (or "All my campuses" on Home); everyone else stays on their campus
  S.work = sa ? [] : (S.me.work || [u.tenant_id]).filter(id => S.me.tenants.some(t => t.id === id));
  S.multi = u.role === 'provider' && S.work.length > 1;
  if (!sa) {
    if (!S.multi || !S.me.tenants.some(t => t.id === S.tenant)) S.tenant = u.tenant_id;
    S.campusAll = S.multi && localStorage.getItem('tall') !== '0'; // the dashboard opens on all their campuses until they pick one
    // on "All my campuses" a ticket opens on its own campus; every other screen stays on the campus last picked (else the home campus)
    if (S.campusAll && !['Ticket', 'Mail'].includes(title)) {
      const k = localStorage.getItem('tid');
      S.tenant = S.work.includes(k) ? k : u.tenant_id;
    }
  } else if (!S.tenant || !S.me.tenants.find(t => t.id === S.tenant)) S.tenant = S.me.tenants[0]?.id;
  if (S.tenant && !(S.campusAll && ['Ticket', 'Mail'].includes(title))) localStorage.setItem('tid', S.tenant);
  if (S.foodFor !== S.tenant) {
    S.foodFor = S.tenant;
    S.foodOk = S.tenant ? (await api('/food/access').catch(() => ({ ok: false }))).ok : false;
  } // food team or admin, and a food service here
  if (S.canteenFor !== S.tenant) {
    S.canteenFor = S.tenant;
    const c = S.tenant ? await api('/canteen/access').catch(() => ({})) : {};
    S.canteenOk = !!(
      c.manage ||
      c.setup ||
      c.kitchen ||
      c.counter ||
      c.owner ||
      c.inventory ||
      c.reports ||
      c.rename ||
      Object.values(c.can || {}).some(Boolean)
    );
    S.canteenOnly = S.canteenOk && c.desk === false;
  } // canteen managers, admins of a campus with the canteen on, super admins
  if (S.mailFor !== S.tenant) {
    S.mailFor = S.tenant;
    const m = S.tenant ? await api('/maildesk/me').catch(() => ({})) : {};
    S.mailOk = !!m?.role || !!(m?.off && m?.can_turn_on);
    S.mailOffHere = !!m?.off;
    S.mailOpen = m?.open || 0;
  } // mail desk: nodal officers, mail managers, admins (only when it is on)
  if (S.leadsFor !== S.tenant) {
    S.leadsFor = S.tenant;
    const c = S.tenant ? await api('/leads/access').catch(() => ({})) : {};
    S.leadsOk = !!(c.use || c.admin);
    S.leadsOn = !!c.on;
    S.leadsOnly = !!(c.use && c.caller && c.desk === false);
  } // tele-callers; admins (to set it up)
  // every screen a person may open; the header shows `nav`, the phone's More sheet the ones not on the tab bar
  // a campus admin sees only the features the super admin left on for them (People → Edit → Features); providers keep their screens
  const f = k => admin && canUse(u, k),
    mine = k => !admin || canUse(u, k);
  const all = [
    ['c', 'Home', 'home'],
    ['c/new', 'New ticket', 'plus'],
    S.foodOk && ['c/food', 'Food scores', 'star'],
    S.canteenOk && campusOn(tenantObj(), 'canteen') && ['c/canteen', 'Canteen', 'utensils'],
    S.mailOk && ['c/mail', 'AI Mail', 'mail'],
    // the Executive appointments app (OAMS): admins only, when the campus has it on and the super admin left it on for them
    campusOn(tenantObj(), 'appointments') && f('appointments') && ['c/appointments', 'Appointments', 'calendar'],
    S.leadsOk && ['c/leads', 'Leads', 'phone'],
    f('attention') && ['c/attention', 'Attention', 'bell'],
    mine('reports') && ['c/reports', 'Reports', 'chart'],
    mine('notices') &&
      (campusOn(tenantObj(), 'notices') || campusOn(tenantObj(), 'policies')) && [
        'c/notices',
        campusOn(tenantObj(), 'notices') ? 'Notices' : 'Policies',
        'notice',
      ],
    f('services') && ['c/services', 'Services', 'grid'],
    f('sla') && ['c/sla', 'SLA & points', 'clock'],
    f('email') && ['c/email', 'Desk emails', 'mail'],
    f('people') && ['c/users', 'People', 'users'],
    f('audit') && ['c/audit', 'Audit', 'shield'],
    sa && ['c/tenants', 'Tenants & campuses', 'building'],
  ].filter(Boolean);
  if (S.canteenOnly || S.leadsOnly) {
    const only = [S.canteenOnly && ['c/canteen', 'Canteen', 'utensils'], S.leadsOk && S.leadsOnly && ['c/leads', 'Leads', 'phone']].filter(Boolean);
    all.splice(0, all.length, ...only);
    if (![...only.map(n => n[0]), 'c/me'].includes(active) || title === 'Ticket') return location.replace('#/' + only[0][0]);
  } // canteen staff and tele-callers with no ticket team: that is their desk
  // a screen typed into the address bar that this role does not have (Tenants for a campus admin, People for a provider) goes Home instead of showing a half-page
  if (!all.some(n => n[0] === active) && !['c/me', 'c/food', 'c/canteen', 'c/leads'].includes(active) && title !== 'Ticket') return location.replace('#/c');
  const nav = all.filter(n => n[0] !== 'c/new'); // New ticket is the Home header's primary button and the phone's centre tab
  // desktop header: the everyday screens; set-up screens (SLA, Email, People, Audit, Tenants) sit under More so the header never overflows
  const MAIN = ['c', 'c/canteen', 'c/mail', 'c/appointments', ...(S.leadsOn ? ['c/leads'] : []), 'c/food', 'c/attention', 'c/reports', 'c/services'],
    navMain = nav.filter(n => MAIN.includes(n[0])),
    navMore = nav.filter(n => !MAIN.includes(n[0]));
  const cur = h => (active === h ? 'class="on" aria-current="page"' : '');
  // the bell: admins open Attention; providers their overdue tickets (they have no Attention page)
  const bellHref = f('attention') ? '#/c/attention' : '#/c',
    bellAttr = f('attention') ? '' : 'data-overdue';
  const bn = (h, l, ic, extra = '') => `<a href="#/${h}" ${cur(h)} ${extra}>${I(ic, 22)}<span>${l}</span></a>`;
  const [rail, subnav] = sideNav(all, active, title);
  app.innerHTML = `${rail}<header class="top"><div class="top-in">${subnav}
    <a class="brandlink" href="#/c" aria-label="ONE Desk home"><span class="logo-tile">${I('ticket', 18)}</span>ONE Desk</a>
    <nav aria-label="Main">${navMain.map(([h, l, ic]) => `<a href="#/${h}" ${cur(h)}>${I(ic, 17)}${l}</a>`).join('')}</nav>
    ${
      navMore.length
        ? `<div class="navmore"><button type="button" id="navmb" class="${navMore.some(n => n[0] === active) ? 'on' : ''}" aria-haspopup="menu" aria-expanded="false">${I('more', 17)}More</button>
      <div class="navmenu" id="navmm" role="menu" hidden>${navMore.map(([h, l, ic]) => `<a href="#/${h}" role="menuitem" ${cur(h)}>${tile(ic, 16)}${l}</a>`).join('')}</div></div>`
        : ''
    }
    <div class="top-r">${
      sa
        ? `<select id="tsw" aria-label="Campus">${campusOptions()}</select>`
        : S.multi
          ? `<select id="tsw" aria-label="Campus"><option value="all" ${S.campusAll ? 'selected' : ''}>All my campuses</option>${S.work
              .map(id => S.me.tenants.find(t => t.id === id))
              .map(t => `<option value="${t.id}" ${!S.campusAll && t.id === S.tenant ? 'selected' : ''}>${esc(t.code)}</option>`)
              .join('')}</select>`
          : ''
    }
      <a class="ibtn bell" href="${bellHref}" ${bellAttr} aria-label="Notifications">${I('bell', 20)}<i class="ndot" hidden></i></a>
      <a class="ibtn gear" href="#/settings" aria-label="Settings">${I('settings', 20)}</a><span class="vdiv"></span>
      <a class="melink" href="#/c/me" aria-label="Profile: ${esc(u.name)}">${avatar(u.name, 36, 'dark')}<span class="who"><b>${esc(u.name)}</b><span>${esc(ROLE_LABEL[u.role] || cap(u.role.replace('_', ' ')))}</span></span></a></div></div></header>
    <div class="cwrap">${active !== 'c' || title ? `<div class="head"><a class="iconbtn" href="#/c" id="bk" aria-label="Back">${I('back')}</a><h1>${esc(title || (all.find(n => n[0] === active) || [])[1] || '')}</h1></div>` : ''}<div id="main">Loading…</div></div>
    <nav class="bnav" aria-label="Primary" ${S.canteenOnly || S.leadsOnly ? 'hidden' : ''}>${bn('c', 'Home', 'home')}
      <a href="${bellHref}" ${bellAttr} ${active === 'c/attention' ? 'class="on" aria-current="page"' : ''}>${I('bell', 22)}<span>Attention</span><i class="ndot" hidden></i></a>
      <a href="#/c/new" class="newt" aria-label="New ticket">${I('plus', 24)}</a>
      ${mine('reports') ? bn('c/reports', 'Reports', 'chart') : bn('c/me', 'Profile', 'user')}<button type="button" id="moreb" aria-haspopup="dialog" ${['c/services', 'c/sla', 'c/email', 'c/users', 'c/audit', 'c/tenants', 'c/food', 'c/canteen', 'c/mail', 'c/appointments', 'c/leads', 'c/notices'].includes(active) ? 'class="on"' : ''}>${I('more', 22)}<span>More</span></button></nav>`;
  app.querySelectorAll('[data-overdue]').forEach(
    a =>
      (a.onclick = () => {
        if (S.bell?.overdue === 0) sessionStorage.removeItem('qf');
        else sessionStorage.setItem('qf', JSON.stringify({ status: 'overdue' }));
        if (location.hash === '#/c') route();
      }),
  );
  if ($('#navmb')) {
    const mb = $('#navmb'),
      mm = $('#navmm'),
      shut = () => {
        mm.hidden = true;
        mb.setAttribute('aria-expanded', 'false');
      };
    mb.onclick = e => {
      e.stopPropagation();
      mm.hidden = !mm.hidden;
      mb.setAttribute('aria-expanded', String(!mm.hidden));
      if (!mm.hidden) mm.querySelector('a')?.focus();
    };
    mm.onkeydown = e => {
      if (e.key === 'Escape') {
        shut();
        mb.focus();
      }
    };
    mm.querySelectorAll('a').forEach(x => (x.onclick = shut));
    if (!S.navDoc) {
      S.navDoc = true;
      document.addEventListener('click', e => {
        const m = document.getElementById('navmm');
        if (m && !e.target.closest('.navmore')) {
          m.hidden = true;
          document.getElementById('navmb')?.setAttribute('aria-expanded', 'false');
        }
      });
    }
  }
  $('#moreb').onclick = () => moreSheet(all.filter(n => !['c', 'c/new', 'c/attention', 'c/reports'].includes(n[0])));
  bellDot(f('attention'));
  if ($('#tsw'))
    $('#tsw').onchange = e => {
      S.campusAll = e.target.value === 'all';
      S.depts = null;
      localStorage.setItem('tall', S.campusAll ? '1' : '0');
      if (S.campusAll) {
        S.bell = null;
        if (location.hash !== '#/c') location.hash = '#/c';
        else route();
        return;
      } // every campus: the Home list; other screens stay on one campus
      S.tenant = e.target.value;
      localStorage.setItem('tid', S.tenant);
      for (const k of ['qf', 'uf', 'ml', 'nf']) sessionStorage.removeItem(k); // a filter chosen on one campus (a team, a person) means nothing on another
      S.bell = null;
      route();
    };
  const main = $('#main');
  S.nav = all;
  if ($('#bk') && title === 'Ticket')
    $('#bk').onclick = e => {
      e.preventDefault();
      history.length > 1 ? history.back() : (location.hash = '#/c');
    };
  if (!S.tenant && !['c/tenants', 'c/me'].includes(active)) {
    main.innerHTML = '<p>No campus yet. <a href="#/c/tenants">Create a tenant and its first campus</a>.</p>';
    return;
  }
  document.body.classList.add('sn');
  watchSubnav(main);
  try {
    await render(main, { sa, admin, u });
  } catch (e) {
    main.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
  syncSubnav();
}
// ---------- Desktop navigation: an icon rail (sections) and, inside the top bar, a horizontal tab strip (the section's pages) ----------
// Phones keep the top bar and the bottom tab bar. The rail lists the same screens as the header (`all`); set-up screens
// sit under Settings. The sub sidebar shows Home's and Settings' pages, or a section's own page buttons ([data-subnav] in the
// page, e.g. the Canteen's Orders · Kitchen · Menu · Inventory): the same buttons, pressed for you, so every page works as before.
const SETTINGS_PAGES = ['c/services', 'c/sla', 'c/email', 'c/users', 'c/audit', 'c/tenants'];
const HOME_PAGES = [
  ['c', 'My tickets', 'ticket'],
  ['c/new', 'New ticket', 'plus'],
  ['c/me', 'Profile', 'user'],
];
const RAIL_LABEL = { 'c/food': 'Food', 'c/sla': 'SLA', 'c/services': 'Services' };
const SUB_ICONS = [
  [/order/i, 'list'],
  [/kitchen|kot/i, 'utensils'],
  [/counter|pos/i, 'cash'],
  [/inventor|stock/i, 'grid'],
  [/menu/i, 'book'],
  [/report|score|insight/i, 'chart'],
  [/set ?up|setting|meals/i, 'settings'],
  [/confirm/i, 'check'],
  [/hr|candidate|people|caller/i, 'users'],
  [/complain|attention/i, 'alert'],
  [/mail|deliver|email/i, 'mail'],
  [/template/i, 'file'],
  [/call|lead/i, 'phone'],
  [/brand|connection/i, 'settings'],
  [/all/i, 'list'],
  [/history|log/i, 'history'],
];
const subIcon = l => (SUB_ICONS.find(([r]) => r.test(l)) || [0, 'cdot'])[1];
function sideNav(all, active, title) {
  const home = ['c', 'c/new', 'c/me'].includes(active) || title === 'Ticket',
    inSettings = SETTINGS_PAGES.includes(active);
  const items = all.filter(n => !['c/new', ...SETTINGS_PAGES].includes(n[0])),
    settings = all.filter(n => SETTINGS_PAGES.includes(n[0]));
  const on = h => ((h === 'c' ? home : h === '#settings' ? inSettings : active === h) ? 'class="on" aria-current="page"' : '');
  const rail = `<nav class="snrail" aria-label="Sections"><a class="snrail-logo" href="#/c" aria-label="ONE Desk home"><span class="logo-tile">${I('ticket', 18)}</span></a>
    ${items.map(([h, l, ic], i) => `${i === 1 ? '<span class="snrail-div"></span>' : ''}<a href="#/${h}" ${on(h)}>${I(ic, 20)}<span>${esc(RAIL_LABEL[h] || l)}</span></a>`).join('')}
    ${settings.length ? `<a href="#/${settings[0][0]}" ${on('#settings')}>${I('settings', 20)}<span>Settings</span></a>` : ''}</nav>`;
  const tn = tenantObj(),
    sect = home
      ? ['Home', 'home', HOME_PAGES.filter(p => p[0] !== 'c/new' || all.some(n => n[0] === 'c/new'))]
      : inSettings
        ? ['Settings', 'settings', settings]
        : (n => (n ? [n[1], n[2], null] : ['', 'cdot', null]))(all.find(n => n[0] === active));
  const links = sect[2]
    ? sect[2]
        .map(
          ([h, l, ic]) =>
            `<a href="#/${h}" class="sn-i ${(h === 'c' ? active === 'c' && title !== 'Ticket' : active === h) ? 'on' : ''}">${I(ic, 18)}<span>${esc(l)}</span></a>`,
        )
        .join('')
    : '';
  return [
    rail,
    `<aside class="subnav" id="subnav" aria-label="${esc(sect[0])} pages" ${sect[2] ? '' : 'data-mirror'}><div class="sn-h">${tile(sect[1], 18)}<div><b>${esc(sect[0])}</b><small>${esc(tn?.name || '')}</small></div></div><div class="sn-list">${links}</div></aside>`,
  ];
}
// a section's own page buttons, shown in the sub sidebar (kept in step as the page redraws)
let snObs = null,
  snRaf = 0;
function watchSubnav(main) {
  snObs?.disconnect();
  snObs = new MutationObserver(() => {
    cancelAnimationFrame(snRaf);
    snRaf = requestAnimationFrame(syncSubnav);
  });
  snObs.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
}
function syncSubnav() {
  const sub = document.getElementById('subnav');
  if (!sub) return;
  if (!sub.hasAttribute('data-mirror')) {
    document.body.classList.remove('nosub');
    return;
  }
  const row = document.querySelector('#main [data-subnav]'),
    btns = row ? [...row.querySelectorAll(':scope > button, :scope > a')] : [];
  const sig = btns.map(b => `${b.textContent}|${b.classList.contains('on')}`).join('|');
  if (sub.dataset.sig === sig) return;
  sub.dataset.sig = sig;
  document.body.classList.toggle('nosub', !btns.length);
  sub.querySelector('.sn-list').innerHTML = btns
    .map((b, i) => {
      const cnt = b.querySelector('.cnt')?.textContent || '',
        label = b.textContent.replace(cnt, '').trim();
      return `<button type="button" class="sn-i ${b.classList.contains('on') ? 'on' : ''}" data-sub="${i}">${I(subIcon(label), 18)}<span>${esc(label)}</span>${cnt ? `<i class="sn-b">${esc(cnt)}</i>` : ''}</button>`;
    })
    .join('');
  sub.querySelectorAll('[data-sub]').forEach(
    x =>
      (x.onclick = () => {
        const r = document.querySelectorAll('#main [data-subnav] > button, #main [data-subnav] > a')[+x.dataset.sub];
        r?.click();
      }),
  );
}
// The red dot on the bell: something needs attention (admins: the Attention lists; providers: overdue tickets). Checked at most once a minute.
const NEED_FEATURE = {
  'c/attention': 'attention',
  'c/reports': 'reports',
  'c/services': 'services',
  'c/sla': 'sla',
  'c/notices': 'notices',
  'c/users': 'people',
  'c/email': 'email',
  'c/food': 'food',
  'c/audit': 'audit',
  'c/appointments': 'appointments',
};
const noAccess = k => main => {
  main.innerHTML = `<div class="card empty" style="text-align:center;padding:36px 20px"><div style="display:flex;justify-content:center">${tile('shield', 22)}</div><h2 style="margin:12px 0 6px">${esc(ADMIN_FEATURES.find(x => x[0] === k)[1])} is turned off for you</h2>
  <p class="muted">The super admin decides which features each campus admin can use. Ask them if you need this one.</p><a class="btn" href="#/c">Back to Home</a></div>`;
};
// Appointments: the Executive appointments app (OAMS) is a separate app with its own sign-in; this page opens it.
// Who sees the item is decided here (campus feature + the admin's feature), what they can do there by OAMS itself.
function appointmentsPage(main) {
  const app = `${OAMS_URL}/login`,
    request = `${OAMS_URL}/request`;
  main.innerHTML = `<div class="card" style="max-width:720px">${cardHeading('calendar', 'Appointments (OAMS)')}
    <p>Requests to meet an Executive, the shared queue, the calendar and to-dos of each Executive's desk live in the <b>Appointments</b> app.</p>
    <p class="muted small">It opens in a new tab. Sign in there with your appointments account; what you can do is set on each Executive's desk (Access page).</p>
    <p style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px"><a class="btn primary" href="${esc(app)}" target="_blank" rel="noopener">${I('external', 16)} Open Appointments</a>
    <button type="button" class="btn" id="oamsCopy">${I('copy', 16)} Copy the request link</button></p>
    <p class="muted small">The request link (<a href="${esc(request)}" target="_blank" rel="noopener">${esc(request)}</a>) is the public page where anyone asks for a meeting.</p></div>`;
  $('#oamsCopy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(request);
      $('#oamsCopy').innerHTML = `${I('check', 16)} Copied`;
    } catch {
      prompt('Copy the request link', request);
    }
  };
}
async function bellDot(admin) {
  const show = () => document.querySelectorAll('.ndot').forEach(d => (d.hidden = !S.bell?.on));
  show();
  if (!S.tenant || (S.bell && S.bell.for === S.tenant && Date.now() - S.bell.at < 60e3)) return;
  try {
    const rem = (await api('/reminders').catch(() => ({ due: [] }))).due.length > 0;
    const cc = admin ? null : (await api('/reports?days=7&for=home')).counts || {};
    const on = rem || (admin ? Object.values(await api('/attention')).some(l => l.length) : (cc.overdue || 0) + (cc.reopen_requests || 0) > 0);
    S.bell = { on, overdue: cc ? cc.overdue || 0 : null, at: Date.now(), for: S.tenant };
    show();
  } catch {
    /* the dot is a hint only */
  }
}
// Phone: the More sheet (the screens that are not on the tab bar, Settings, and Install app when it can be installed)
function moreSheet(items) {
  document.querySelector('.msheet-back')?.remove();
  document.querySelector('.msheet')?.remove();
  const row = (tag, attrs, ic, label) =>
    `<${tag} class="mrow ${attrs.cls || ''}" ${attrs.a}>${tile(ic, 18)}<span class="l">${label}</span><span class="chv">${I('chev', 18)}</span></${tag}>`;
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="msheet-back"></div><div class="msheet" role="dialog" aria-modal="true" aria-labelledby="mshT"><div class="grab"></div>
    <div class="msheet-h"><h2 id="mshT">More</h2><button type="button" class="msheet-x" aria-label="Close">${I('x', 20)}</button></div>
    ${items.map(([h, l, ic]) => row('a', { a: `href="#/${h}"` }, ic, l)).join('')}${row('a', { a: 'href="#/settings"' }, 'settings', 'Settings')}
    ${$('#botbtn') ? row('button', { a: 'type="button"', cls: 'bot' }, 'chat', 'Help chat') : ''}
    ${canInstall() ? row('button', { a: 'type="button"', cls: 'install' }, 'download', 'Install app') : ''}</div>`,
  );
  const sheet = document.querySelector('.msheet'),
    close = () => {
      document.querySelector('.msheet-back')?.remove();
      sheet.remove();
      document.removeEventListener('keydown', esc_);
      $('#moreb')?.focus();
    };
  const esc_ = e => {
    if (e.key === 'Escape') close();
  };
  document.querySelector('.msheet-back').onclick = close;
  sheet.querySelector('.msheet-x').onclick = close;
  document.addEventListener('keydown', esc_);
  sheet.querySelectorAll('.mrow').forEach(r => r.addEventListener('click', () => setTimeout(close, 0)));
  // phone: the help chat lives here, not as a floating button over the page
  const bot = sheet.querySelector('.mrow.bot');
  if (bot) bot.onclick = () => setTimeout(() => $('#botbtn')?.click(), 0);
  sheet.querySelector('.msheet-x').focus();
}
const tenantObj = () => S.me.tenants.find(t => t.id === S.tenant);
// a provider on several campuses viewing "All my campuses" (known before the first screen has worked it out): a link that opens another
// campus's ticket or mail does not change the campus their other screens open on
const allView = () => S.campusAll || (S.me?.user.role === 'provider' && (S.me.work || []).length > 1 && localStorage.getItem('tall') !== '0');
// the super admin's campus picker: campuses grouped by tenant (one tenant: a plain list)
const campusOptions = () => {
  const opt = t => `<option value="${t.id}" ${t.id === S.tenant ? 'selected' : ''}>${esc(t.code)}</option>`,
    orgs = [...new Set(S.me.tenants.map(t => t.org_name || ''))];
  return orgs.length < 2
    ? S.me.tenants.map(opt).join('')
    : orgs
        .map(
          o =>
            `<optgroup label="${esc(o || 'No tenant')}">${S.me.tenants
              .filter(t => (t.org_name || '') === o)
              .map(opt)
              .join('')}</optgroup>`,
        )
        .join('');
};

// One ticket as a card: state strip, number + labels, subject, service, requestor, location, due / resume time.
// ---------- tickets as a table (desktop) and as cards (phones) ----------
const yearIST = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(d);
const shortDate = iso => {
  if (!iso) return '—';
  const d = new Date(iso); // the year shows when it is not this year
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    ...(yearIST(d) === yearIST(new Date()) ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
};
// what the last column / card foot says: [label, date, icon, isClosedLike]
function ticketWhen(r) {
  const now = new Date().toISOString(),
    holdOver = r.status === 'hold' && r.hold_due_at && r.hold_due_at < now;
  if (r.kind === 'suggestion' && [...ACTIVE, 'hold'].includes(r.status)) return ['Suggested', r.created_at, 'idea', false];
  if (r.reopen_requested_at && r.status === 'closed') return ['Reopen asked', r.reopen_requested_at, 'history', false];
  return r.queued
    ? ['Reaches the team', r.lands_at, 'clock', false]
    : ACTIVE.includes(r.status)
      ? [isOverdue(r) ? 'Overdue since' : 'Due', r.due_at, 'clock', false]
      : r.status === 'hold'
        ? [holdOver ? 'Hold overdue since' : 'Resume by', r.hold_due_at, 'pause', false]
        : [r.status === 'closed' ? 'Closed' : 'Rejected', r.closed_at, r.status === 'closed' ? 'check' : 'xmark', true];
}
const isOverdue = r => (r.kind === 'suggestion' ? false : (r.overdue ?? (ACTIVE.includes(r.status) && !!r.due_at && r.due_at < new Date().toISOString()))); // lists that come without the flag
const ticketStatus = r => (isOverdue(r) ? 'overdue' : r.status); // an open ticket past its due time shows as Overdue
const ticketFlags = r =>
  `${r.kind === 'suggestion' ? `<span class="pill sugg">${I('idea', 12)}Suggestion</span>` : ''}${r.reopen_requested_at && r.status === 'closed' ? '<span class="pill reoq">Reopen requested</span>' : ''}${r.escalated_at && [...ACTIVE, 'hold'].includes(r.status) ? `<span class="pill" title="Escalated to ${esc(r.escalated_name || '')}">Escalated</span>` : ''}${r.queued ? '<span class="pill">In queue</span>' : ''}${r.is_internal ? '<span class="pill">Internal</span>' : ''}`;
const ticketPeople = r =>
  `${esc(r.requestor)}${r.affected_count > 1 ? ` + ${r.affected_count - 1} more` : ''}${r.requestor_type && r.requestor_type !== 'student' ? ' ' + rtBadge(r.requestor_type) : ''}`;
// One ticket as a card: one link to the ticket (phones, and the short lists on other screens)
// on "All my campuses" a ticket shows its campus, and opening it switches to that campus (?c=)
const tLink = r => `#/c/t/${r.id}${S.multi && r.tenant_id && r.tenant_id !== S.tenant ? `?c=${r.tenant_id}` : ''}`;
const campBadge = r => (S.multi && r.campus_code ? `<span class="campb">${esc(r.campus_code)}</span>` : ''); // anyone working on several campuses always sees whose ticket it is
function ticketCard(r) {
  const w = ticketWhen(r);
  return `<a class="tcard ${r.status === 'rejected' ? 'dim' : ''}" href="${tLink(r)}" data-id="${r.id}">
    <span class="tc-r1"><span class="mono tc-no">#${r.ticket_no}</span>${campBadge(r)}${priorityTag(r.priority)}<span class="sp"></span>${ticketFlags(r)}${pill(ticketStatus(r))}</span>
    <span class="tc-r2"><b class="tc-title">${esc(r.subject)}</b><span class="tc-loc">${esc([r.service, r.location, r.problem_label].filter(Boolean).join(' · '))}</span></span>
    <span class="tc-r3">${avatar(r.requestor, 24)}<span class="tc-who">${ticketPeople(r)}</span><span class="tc-when ${w[3] ? 'done' : ''}">${I(w[2] === 'xmark' ? 'x' : w[2], 14)}${w[0]} ${shortDate(w[1])}</span></span></a>`;
}
function ticketTable(rows, extra = '') {
  // extra: rows of another kind in the same table (mail threads on the Home)
  return `<div class="tblbox"><table class="ttable"><thead><tr><th>Ticket</th><th>Requester</th><th>Location</th><th>Priority</th><th>Status</th><th>Due / closed</th></tr></thead><tbody>
    ${rows
      .map(r => {
        const w = ticketWhen(r);
        return `<tr data-id="${r.id}" class="${r.status === 'rejected' ? 'dim' : ''}">
      <td><a href="${tLink(r)}" class="tt-main"><span class="mono tt-no">#${r.ticket_no}</span>${campBadge(r)}<b>${esc(r.subject)}</b><span class="tt-svc">${esc(r.service)}</span></a></td>
      <td><span class="tt-req">${avatar(r.requestor, 28)}<span>${ticketPeople(r)}</span></span></td>
      <td class="tt-loc">${esc([r.location, r.problem_label].filter(Boolean).join(' · ')) || '—'}</td>
      <td>${priorityTag(r.priority)}</td><td><span class="tt-st">${pill(ticketStatus(r))}${ticketFlags(r)}</span></td>
      <td><span class="tt-when ${w[3] ? 'done' : ''}"><small>${w[0]}</small>${shortDate(w[1])}</span></td></tr>`;
      })
      .join('')}${extra}</tbody></table></div>`;
}
// progress ring: starts at 12 o'clock, round caps
const ringSvg = (pct, size, stroke) => {
  const r = (size - stroke) / 2,
    c = 2 * Math.PI * r;
  return `<span class="pring" style="width:${size}px;height:${size}px" role="img" aria-label="${pct}% of this week's tickets closed"><svg width="${size}" height="${size}" aria-hidden="true"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="#EEF0F3" stroke-width="${stroke}" fill="none"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="var(--accent)" stroke-width="${stroke}" fill="none" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct / 100)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg><b>${pct}%</b></span>`;
};

let pollT;
async function queue(main) {
  const services = await api('/services');
  const st = JSON.parse(sessionStorage.getItem('qf') || '{"status":"open"}');
  const draw = async () => {
    const keep = document.activeElement?.id === 'fq' ? [$('#fq').selectionStart, true] : null,
      more = $('.mt-more')?.classList.contains('open');
    const qs = new URLSearchParams(Object.entries(st).filter(([k, v]) => v && k !== 'campus' && k !== 'dept')).toString();
    // "All my campuses": the tickets of every campus the provider works on, the counts added up (a campus chip narrows the list)
    const every = S.campusAll && S.multi,
      scope = (every ? '&campus=all' : '') + (every && st.dept ? `&dept=${encodeURIComponent(st.dept)}` : '');
    if (every && !S.depts) S.depts = await api('/depts?campus=all').catch(() => []);
    const [rows0, rep, fair, rem, mw] = await Promise.all([
        api('/tickets?' + qs + scope),
        api('/reports?days=7&for=home' + scope),
        api('/fair').catch(() => ({ me: null })),
        api('/reminders').catch(() => ({ due: [], upcoming: [] })),
        every || (S.mailOk && !S.mailOffHere) ? Promise.all([mailJs(), api('/maildesk/my-work' + (every ? '?campus=all' : ''))]).catch(() => null) : null,
      ]),
      fm = fair.me;
    // a nodal officer's mail threads sit in the same table and counts as the tickets (marked Mail); off, the Home is as before
    const rows = every && st.campus ? rows0.filter(r => r.tenant_id === st.campus) : rows0;
    const M = mw?.[0],
      mailAll = mw?.[1] || [],
      mailIn =
        M && !(every && st.dept)
          ? M.mailFilter(mailAll, st).filter(w => !(every && st.campus) || w.campus_id === st.campus)
          : [] /* mail has no department; on All, a campus chip narrows it too */,
      mc = M ? M.mailCounts(mailAll) : {};
    const c = { ...(rep.counts || {}) };
    for (const k of ['open', 'in_progress', 'hold', 'overdue']) if (mc[k]) c[k] = (c[k] || 0) + mc[k];
    const done = c.closed_period || 0,
      total = done + (c.open || 0) + (c.in_progress || 0) + (c.hold || 0),
      pct = total ? Math.round((100 * done) / total) : 0;
    const now = new Date(),
      h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(now)),
      greet = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    const day = o => now.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', ...o }),
      tn = tenantObj();
    const cell = (
      k,
      label,
      n,
      cap_,
    ) => `<button type="button" class="stcell ${st.status === k ? 'on' : ''}" data-s="${k}" aria-pressed="${st.status === k}"><span class="stl">${statusIcon(k)}${label}</span>
      <b class="${k === 'overdue' && n > 0 ? 'hot' : ''}">${n || 0}</b><span class="stc">${cap_}</span></button>`;
    const counts = {
      open: c.open,
      in_progress: c.in_progress,
      hold: c.hold,
      overdue: c.overdue,
      queued: c.queued,
      reopen: c.reopen_requests,
      suggestions: c.suggestions,
    };
    const tabs = [
      ['all', 'All'],
      ['open', 'Open'],
      ['in_progress', 'In progress'],
      ['hold', 'On hold'],
      ['overdue', 'Overdue'],
      ['reopen', 'Reopen requests'],
      ['escalated', 'Escalated'],
      ['suggestions', 'Suggestions'],
      ['closed', 'Closed'],
      ['rejected', 'Rejected'],
      ['queued', 'In queue'],
    ].filter(([k]) => !['reopen'].includes(k) || counts[k] || st.status === k);
    main.innerHTML = `<div class="home">
      <div class="greet"><div><div class="eyebrow"><span class="d-only">${day({ weekday: 'long', day: 'numeric', month: 'long' })} · ${every ? 'All my campuses' : esc(tn?.name || '')}</span><span class="m-only">${day({ weekday: 'short', day: 'numeric', month: 'short' })} · ${every ? 'All' : esc(tn?.code || '')}</span></div>
        <h1>${greet}, ${esc(S.me.user.name.split(' ')[0])}</h1></div>
        <div class="greet-r">${fm ? `<a href="#/c/me" class="ptschip" aria-label="Fair Score ${fm.eligible ? fm.score : 'not ranked yet'}. Open my score">${I('star', 16)}<span>${fm.eligible ? `${fm.score.toFixed(0)} · #${fm.rank}` : `${fm.tickets}/${fair.cfg.min_tickets} tickets`}</span></a>` : ''}
          <a href="#/c/new" class="btn primary d-only">${I('plus', 16)}New ticket</a></div></div>
      <div class="ovr"><div class="card wk"><span class="d-only">${ringSvg(pct, 88, 8)}</span><span class="m-only">${ringSvg(pct, 64, 7)}</span><div><div class="eyebrow up">This week</div><div class="wk-l">${done} of ${total} tickets closed</div><div class="wk-s d-only">${total - done} still open this week</div></div></div>
        <div class="card stcard">${cell('open', 'Open', c.open, 'Awaiting action')}${cell('in_progress', 'In progress', c.in_progress, 'Being worked on')}${cell('hold', 'On hold', c.hold, 'Paused, clock stopped')}${cell('closed', 'Closed', c.closed_period, 'Last 7 days')}${cell('overdue', 'Overdue', c.overdue, 'Past SLA due time')}
          <a class="stcell viewrep m-only" href="#/c/reports">View reports ${I('chev', 16)}</a></div></div>
      ${
        rem.due.length
          ? `<section class="card rembox" aria-labelledby="remT"><div class="chead" id="remT">${tile('alarm')}<span>Reminders due</span><span class="cnt">${rem.due.length}</span><span class="sp"></span>${rem.upcoming.length ? `<span class="muted small">${rem.upcoming.length} later</span>` : ''}</div>
        ${rem.due
          .map(
            m => `<div class="remrow due"><a href="#/c/t/${m.ticket_id}"><span class="mono">#${m.ticket_no}</span> <b>${esc(m.note)}</b><span class="psub">${esc(m.subject)} · ${shortDate(m.remind_at)}</span></a>
          <button type="button" class="btn" data-remdone="${m.id}">${I('check', 16)}Done</button></div>`,
          )
          .join('')}</section>`
          : ''
      }
      ${c.reopen_requests ? `<button type="button" class="queuebar reobar" data-s="reopen">${I('history', 20)}<span><b>${c.reopen_requests} reopen request${c.reopen_requests === 1 ? '' : 's'} waiting for you</b><span class="small">A requester says it is not fixed. Open the ticket to accept or decline; you can reply with a note first.</span></span>${I('chev', 18)}</button>` : ''}
      ${c.queued ? `<button type="button" class="queuebar" data-s="queued">${I('clock', 20)}<span><b>${c.queued} ticket${c.queued === 1 ? '' : 's'} waiting in the queue</b><span class="small">Your team's tickets for today are full. These reach you on the next working days, a day's worth at a time.</span></span>${I('chev', 18)}</button>` : ''}
      <div class="card mt"><div class="mt-h"><div class="mt-t"><h2>My tickets</h2><span class="mt-n">${rows.length} ticket${rows.length === 1 ? '' : 's'}${mailIn.length ? ` · ${mailIn.length} mail${mailIn.length === 1 ? '' : 's'}` : ''}</span>
          <button type="button" class="iconbtn m-only" id="fsvb" aria-label="Filter by service" aria-expanded="${!!more}">${I('filter', 20)}</button></div>
        <div class="mt-tools"><label class="search">${I('search', 18)}<input id="fq" type="search" aria-label="Search tickets" placeholder="Search by ID, subject or person" value="${esc(st.q || '')}"></label>
          ${every ? `<select id="fdp" aria-label="Department"><option value="">All my departments</option>${(S.depts || []).map(d => `<option value="${esc(d.key)}" ${st.dept === d.key ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>` : ''}
          <div class="mt-more ${more ? 'open' : ''}" ${every ? 'hidden' : ''}><select id="fsv" aria-label="Service"><option value="">All my services</option>${services.map(s => `<option value="${s.id}" ${st.service === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
          <a href="/api/tickets.csv?${qs}" id="csv" class="btn">${I('download', 16)}Export CSV</a></div></div></div>
        <div class="tabs mt-tabs">${tabs.map(([k, l]) => `<button class="tab ${st.status === k ? 'on' : ''}" data-s="${k}"><span>${l}</span>${counts[k] ? `<span class="cnt">${counts[k]}</span>` : ''}</button>`).join('')}</div>
        ${every ? `<div class="mt-camps" role="group" aria-label="Campus">${[['', 'All campuses', rows0.length], ...S.work.map(id => [id, S.me.tenants.find(t => t.id === id)?.code || '', rows0.filter(r => r.tenant_id === id).length])].map(([id, l, n]) => `<button type="button" class="tab ${(st.campus || '') === id ? 'on' : ''}" data-camp="${id}">${esc(l)} <span class="cnt">${n}</span></button>`).join('')}</div>` : ''}
        ${rows.length || mailIn.length ? `${ticketTable(rows, M ? M.mailRows(mailIn) : '')}<div class="tcards">${rows.map(ticketCard).join('')}${M ? M.mailCards(mailIn) : ''}</div>` : `<div class="mt-empty">${emptyState('No tickets here', 'Nothing matches this filter. Try another status or clear the search.')}</div>`}</div></div>`;
    main.querySelectorAll('.ttable tbody tr').forEach(tr => {
      tr.onclick = e => {
        if (!e.target.closest('a')) location.hash = tr.dataset.href || '#/c/t/' + tr.dataset.id;
      };
    });
    const set = (k, v) => {
      st[k] = v;
      sessionStorage.setItem('qf', JSON.stringify(st));
      draw();
    };
    main.querySelectorAll('[data-s]').forEach(b => (b.onclick = () => set('status', b.dataset.s)));
    main.querySelectorAll('[data-camp]').forEach(b => (b.onclick = () => set('campus', b.dataset.camp)));
    if ($('#fdp')) $('#fdp').onchange = e => set('dept', e.target.value);
    $('#fsv').onchange = e => set('service', e.target.value);
    main.querySelectorAll('[data-remdone]').forEach(
      b =>
        (b.onclick = async () => {
          try {
            await api(`/reminders/${b.dataset.remdone}/done`, { method: 'POST' });
            S.bell = null;
            toast('Reminder done');
            draw();
            bellDot(S.me.user.role !== 'provider');
          } catch (er) {
            toast(er.message);
          }
        }),
    );
    $('#fq').onchange = e => set('q', e.target.value);
    $('#fsvb').onclick = () => {
      const on = $('.mt-more').classList.toggle('open');
      $('#fsvb').setAttribute('aria-expanded', on);
      if (on) $('#fsv').focus();
    };
    // Export CSV: exactly the tickets of the tab, service and search in view (a search still being typed counts too), all details
    $('#csv').onpointerdown = e => e.preventDefault(); // keep focus in the search box, so the click is not lost to a redraw
    $('#csv').onclick = async e => {
      e.preventDefault();
      const f = { ...st, q: $('#fq').value.trim() };
      const r = await api('/tickets.csv?' + new URLSearchParams(Object.entries(f).filter(([, v]) => v)), { raw: true });
      if (!r.ok) return toast('Could not export. Please try again.');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await r.blob());
      a.download = /filename="?([^";]+)"?/.exec(r.headers.get('content-disposition') || '')?.[1] || 'tickets.csv';
      a.click();
      toast('CSV downloaded: the tickets in this view, with all their details');
      if (f.q !== (st.q || '')) set('q', f.q);
    };
    if (keep) {
      $('#fq').focus();
      $('#fq').setSelectionRange(keep[0], keep[0]);
    }
  };
  await draw();
  clearInterval(pollT);
  pollT = setInterval(
    () =>
      location.hash === '#/c' && !document.hidden && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && !$('dialog[open]') && draw(),
    30000,
  ); // never while someone is typing or choosing
}

// Remind me: when (a day, a week, a month, or a date) and what about. Only the ticket's reminder is saved; its status stays.
const REMIND_OPTS = [
  ['day', 'Tomorrow'],
  ['3days', 'In 3 days'],
  ['week', 'In a week'],
  ['month', 'In a month'],
  ['at', 'Pick a date'],
];
function remindDlg(id, done) {
  const d = dlg(
    `<h2>Remind me later</h2><p class="muted small">The ticket stays as it is. At that time you get an email and it shows on your Home.</p>
    <label>When</label><div class="whochips remwhen" role="radiogroup" aria-label="When">${REMIND_OPTS.map(([k, l], i) => `<label><input type="radio" name="in" value="${k}" ${i === 2 ? 'checked' : ''}><span class="rtb">${l}</span></label>`).join('')}</div>
    <div id="remat" hidden><label for="remdt">Date and time <small>(campus time)</small></label><input type="datetime-local" id="remdt" name="at"></div>
    <label for="remnote">What should we remind you about?</label><textarea id="remnote" name="note" required maxlength="500" rows="3" placeholder="e.g. Check the new bulb is still working"></textarea>`,
    async f => {
      const k = f.querySelector('[name=in]:checked')?.value;
      if (k === 'at' && !f.at.value) throw new Error('Pick the date and time');
      const r = await api(`/tickets/${id}/reminders`, {
        method: 'POST',
        body: { in: k === 'at' ? null : k, at: k === 'at' ? f.at.value : null, note: f.note.value },
      }); // as typed: the server reads it as campus time
      toast('Reminder set for ' + shortDate(r.remind_at));
      done();
    },
  );
  const dt = d.querySelector('#remdt');
  dt.min = toLocalInput(new Date(Date.now() + 5 * 60e3).toISOString());
  // a date typed and then hidden again is emptied: a hidden box must never stop the form from saving
  d.querySelectorAll('[name=in]').forEach(
    r =>
      (r.onchange = () => {
        const on = r.value === 'at' && r.checked;
        if (r.checked) {
          d.querySelector('#remat').hidden = !on;
          dt.required = on;
          if (!on) dt.value = '';
        }
      }),
  );
  d.querySelector('button[value=ok]').textContent = 'Set reminder';
}
// "Check before sending": the note corrected on the server, the changes, and the exact email the requester will get.
// Resolves with the text to send (corrected, original or edited), or null if the provider goes back.
function replyPreview(id, req, t, { photos = 0 } = {}) {
  return new Promise(async resolve => {
    let r;
    try {
      r = await api(`/tickets/${id}/preview`, { method: 'POST', body: req });
    } catch (er) {
      toast(er.message);
      return resolve(null);
    }
    const d = document.createElement('dialog');
    d.className = 'sheet prev';
    const many = (r.recipients || []).length > 1; // several people reported the same problem: each of them gets this note
    const fixes = r.changes.filter(c => !['spacing', 'sentences', 'CAPITALS'].includes(c.from));
    const extra = r.changes
      .filter(c => ['spacing', 'sentences', 'CAPITALS'].includes(c.from))
      .map(c => (c.from === 'CAPITALS' ? 'capitals made normal' : c.from === 'spacing' ? 'spacing tidied' : 'capitals and full stops'));
    const ea = r.earlier,
      en = ea?.tickets.length || 0; // "Also close earlier open tickets": the people on those tickets get this note too
    d.innerHTML = `<div class="pv-h"><div><h2>Check before sending</h2><div class="muted small">This is exactly what ${many ? `the ${r.recipients.length} people who reported this ticket` : esc(t.requestor?.name || 'the requester')} will ${r.sends ? 'get by email and see on their ticket page' : 'see on their ticket page'}.</div></div><button type="button" class="msheet-x" data-x aria-label="Close">${I('x', 20)}</button></div>
      ${
        r.as_typed
          ? `<div class="pv-fix ok">${I('check', 15)} This note is too long to tidy, so it goes exactly as you typed it.</div>`
          : r.changes.length
            ? `<div class="pv-tabs" role="tablist"><button type="button" class="on" data-v="fixed">Corrected</button><button type="button" data-v="orig">My original</button></div>
        <div class="pv-fix">${I('check', 15)} <b>${fixes.length + extra.length} fix${fixes.length + extra.length === 1 ? '' : 'es'}</b>, meaning unchanged${fixes.length ? ': ' + fixes.map(c => `<del>${esc(c.from)}</del> <ins>${esc(c.to)}</ins>`).join(' · ') : ''}${extra.length ? `${fixes.length ? ' · ' : ': '}${extra.join(' · ')}` : ''}</div>`
            : `<div class="pv-fix ok">${I('check', 15)} Looks good. No corrections needed.</div>`
      }
      <label for="pvt">Your note <small>(you can still change it)</small></label><textarea id="pvt" rows="3" maxlength="5000">${esc(r.text)}</textarea>
      <div class="err" id="pverr" role="alert"></div>
      ${en ? `<div class="ntoff" id="pvalso">${I('calert', 15)} <span>This also closes ${en === 1 ? 'the earlier ticket' : `${en} earlier tickets`} <b>${esc(ea.tickets.slice(0, 6).join(', '))}${en > 6 ? ` and ${en - 6} more` : ''}</b>. ${ea.people ? `The <b>${ea.people} ${ea.people === 1 ? 'person' : 'people'}</b> who reported ${en === 1 ? 'it' : 'them'} get this same note by email` : `The people who reported ${en === 1 ? 'it' : 'them'} see this same note on their ticket page`}, so write it for everyone: no name, amount or number meant for one person.</span></div>` : ''}
      ${photos ? `<div class="muted small" id="pvph" style="margin-top:8px">📎 Your ${photos === 1 ? 'photo is' : `${photos} photos are`} added under this update, in the email and on the ticket page.</div>` : ''}
      <div class="pv-mail"><div class="pv-sub">${
        r.sends
          ? `To ${
              many
                ? `<b>${r.recipients.length} people</b> (${esc(
                    r.recipients
                      .slice(0, 3)
                      .map(x => x.name)
                      .join(', '),
                  )}${r.recipients.length > 3 ? ` and ${r.recipients.length - 3} more` : ''}), each greeted by name · `
                : `${esc(r.to)} · `
            }`
          : ''
      }<b>${esc(r.subject)}</b></div><iframe title="Email preview" sandbox=""></iframe></div>
      <div class="pv-acts"><button type="button" class="btn" data-x>Back</button><button type="button" class="btn primary" data-go>${I('send', 16)} Send update</button></div>`;
    document.body.append(d);
    d.showModal();
    let fr = d.querySelector('iframe');
    const ta = d.querySelector('#pvt'),
      show = html => {
        const nf = fr.cloneNode(false);
        nf.srcdoc = html;
        fr.replaceWith(nf);
        fr = nf;
      }; // a fresh frame each time: no step in the browser's history
    show(r.html);
    // the email is drawn again after each change; only the answer for the newest text is shown (an older one may arrive late)
    let tm,
      turn = 0;
    const refresh = () => {
      clearTimeout(tm);
      const mine = ++turn;
      tm = setTimeout(async () => {
        try {
          const x = await api(`/tickets/${id}/preview`, { method: 'POST', body: { ...req, note: ta.value || ' ', text_as_is: true } });
          if (mine === turn) show(x.html);
        } catch {
          /* keep the last one */
        }
      }, 400);
    };
    ta.oninput = () => {
      d.querySelector('#pverr').textContent = '';
      refresh();
    };
    d.querySelectorAll('[data-v]').forEach(
      b =>
        (b.onclick = () => {
          d.querySelectorAll('[data-v]').forEach(x => x.classList.toggle('on', x === b));
          ta.value = b.dataset.v === 'orig' ? r.original : r.text;
          refresh();
        }),
    );
    const done = v => {
      turn++;
      clearTimeout(tm);
      d.close();
      d.remove();
      resolve(v);
    };
    d.querySelectorAll('[data-x]').forEach(b => (b.onclick = () => done(null)));
    d.oncancel = e => {
      e.preventDefault();
      done(null);
    };
    d.querySelector('[data-go]').onclick = () => {
      const v = ta.value.trim();
      if (!v) {
        const er = d.querySelector('#pverr');
        er.textContent = 'Write a note first: the box above is empty.';
        er.scrollIntoView({ block: 'nearest' });
        ta.focus();
        return;
      }
      done(v);
    };
  });
}
// A note that goes to the requester from a small dialog (transfer, the answer to a reopen request): the same check as
// every reply. Returns what to send, or stops the dialog's save (it stays open with the text) when the provider goes back.
async function checkedNote(id, t, to, note, more = {}) {
  const typed = String(note || '').trim();
  if (!typed) throw new Error('Write a note first');
  const p = await replyPreview(id, { to, note: typed, ...more }, t);
  if (p == null) throw new Error(''); // Back: nothing was sent
  return { note: p, approved: true, typed };
}
// Admin: the ready-made reply sentences, for the whole campus or one team (one sentence per line).
// A team uses its own list for a step; without one, its main team's; then the whole campus's; then the standard text.
async function phraseEditor(scope = '*') {
  const [svcs, pr] = await Promise.all([api('/services'), api('/reply-phrases')]),
    saved = pr.saved || {},
    base = saved['*'] || {},
    parent = svcs.find(s => s.id === scope)?.parent_id;
  const own = k => saved[scope]?.[k],
    listFor = k => own(k) || (parent && saved[parent]?.[k]) || (scope !== '*' && base[k]) || pr.defaults[k];
  const from = k =>
    own(k)
      ? scope === '*'
        ? ''
        : 'this team’s own'
      : parent && saved[parent]?.[k]
        ? 'from its main team'
        : scope !== '*' && base[k]
          ? 'from the whole campus'
          : 'standard text';
  const first = Object.fromEntries(Object.keys(pr.steps).map(k => [k, listFor(k).join('\n')]));
  const d = dlg(
    `<h2>Ready-made reply sentences</h2><div class="muted small">One sentence per line, up to 12 per step. Spelling is tidied when you save, and you see the result. A step you leave as it is keeps following ${scope === '*' ? 'the standard text' : 'its main team or the whole campus'}; an emptied step goes back to that too.</div>
    <label>For</label><select name="scope" id="phsc"><option value="*">Whole campus</option>${svcs
      .filter(s => s.is_active)
      .map(
        s => `<option value="${s.id}" ${s.id === scope ? 'selected' : ''}>${s.parent_id ? '— ' : ''}${esc(s.name)}${saved[s.id] ? ' (own list)' : ''}</option>`,
      )
      .join('')}</select>
    ${Object.entries(pr.steps)
      .map(
        ([k, l]) =>
          `<label>${esc(l)}${from(k) ? ` <small>(${from(k)})</small>` : ''}</label><textarea name="ph_${k}" rows="4" maxlength="2600">${esc(first[k])}</textarea>`,
      )
      .join('')}
    ${scope !== '*' && saved[scope] ? '<label class="chk" style="margin-top:12px"><input type="checkbox" name="reset"> Drop this team’s own lists (it follows its main team or the whole campus again)</label>' : ''}`,
    async f => {
      // only the steps that were changed are saved: the others keep following the main team or the campus
      const changed = Object.keys(pr.steps).filter(k => f['ph_' + k].value.trim() !== first[k].trim());
      if (!changed.length && !f.reset?.checked) {
        toast('Nothing was changed');
        return;
      }
      await api('/reply-phrases', {
        method: 'PUT',
        body: { scope, reset: !!f.reset?.checked, phrases: Object.fromEntries(changed.map(k => [k, f['ph_' + k].value.split('\n')])) },
      });
      toast('Sentences saved');
      setTimeout(() => phraseEditor(scope), 0);
    },
  ); // open again: this is how they were saved
  d.style.maxWidth = '640px';
  const sel = d.querySelector('#phsc'),
    dirty = () => Object.keys(pr.steps).some(k => d.querySelector(`[name=ph_${k}]`).value.trim() !== first[k].trim());
  sel.value = scope;
  sel.onchange = e => {
    if (dirty() && !confirm('You changed sentences here and have not saved them. Leave without saving?')) {
      sel.value = scope;
      return;
    }
    d.close();
    phraseEditor(e.target.value);
  };
}
function dlg(html, onSubmit, okLabel = 'Save') {
  // okLabel: the button says what it does ("Deactivate", "Reset password"), not always "Save"
  const d = document.createElement('dialog');
  d.innerHTML = `<form method="dialog" id="df">${html}<div class="err" id="derr" role="alert"></div>
    <p class="row"><button type="button" class="btn" value="cancel">Cancel</button><button class="btn primary" value="ok">${esc(okLabel)}</button></p></form>`;
  document.body.append(d);
  d.showModal();
  d.onclose = () => d.remove();
  d.querySelector('button[value=cancel]').onclick = () => d.close(); // not a submit button: Enter in a text box must reach Save, never Cancel
  d.querySelector('form').onsubmit = async e => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault();
    const sb = e.submitter;
    if (sb.disabled) return;
    sb.disabled = true; // no double Save
    try {
      await onSubmit(e.target);
      d.close();
    } catch (er) {
      d.querySelector('#derr').textContent = er.message;
    } finally {
      sb.disabled = false;
    }
  };
  return d;
}

async function workspace(main, id, { admin }) {
  const [t, services] = await Promise.all([api('/tickets/' + id), api('/services')]),
    phr = await api('/reply-phrases?service=' + t.service.id).catch(() => ({ phrases: {} }));
  document.body.classList.add('on-ticket'); // phones: this page has its own app bar and bottom action bar
  const meta = e => {
    try {
      return JSON.parse(e.meta || '{}');
    } catch {
      return {};
    }
  };
  const stName = v => (STATUS_INFO[v] || [v])[0];
  const evLabel = e =>
    ({
      notice_seen: 'Read a team notice before raising',
      escalated: `Escalated to ${esc(e.to_value)}`,
      created: `Created in ${esc(e.to_value)}${meta(e).split_from ? ` · split out of #${esc(meta(e).split_from)}` : ''}`,
      transferred: `Transferred ${esc(e.from_value)} → ${esc(e.to_value)}`,
      status_changed: (m =>
        `${stName(e.from_value)} → ${stName(e.to_value)}${m.hold_reason ? ' · ' + esc(m.hold_reason) : ''}${m.points != null ? ` · ${m.points > 0 ? '+' : ''}${m.points} pts` : ''}`)(
        meta(e),
      ),
      note: 'Note',
      reopened: 'Reopened',
      reopen_requested: 'Reopen requested',
      reopen_declined: 'Reopen declined',
      landed: 'Reached the team from the daily queue',
      due_extended: `Due extended to ${fmt(e.to_value)}`,
      merged: 'Also reported (same problem, same day)',
      joined: 'Joined another ticket into this one',
      joined_into: `Joined into #${esc(e.to_value)}`,
      split_out: 'Split a student out as their own ticket',
      split_back: 'Split a student back to their own ticket',
      separated: 'Split back out of a shared ticket',
      priority_changed: `Priority ${esc(cap(e.from_value))} → ${esc(cap(e.to_value))}${meta(e).reason ? ' · ' + esc(meta(e).reason) : ''}`,
    })[e.event_type] || esc(e.event_type);
  // timeline dot: a status change takes the new status's colour; reopened = Open; priority = red; created = accent; the rest grey
  const evDot = e =>
    e.event_type === 'status_changed'
      ? `var(--st-${ST_VAR[e.to_value] || 'neutral'})`
      : e.event_type === 'reopened'
        ? 'var(--st-open)'
        : e.event_type === 'priority_changed'
          ? 'var(--st-overdue)'
          : e.event_type === 'created'
            ? 'var(--accent)'
            : e.event_type === 'reopen_requested'
              ? 'var(--st-hold)'
              : 'var(--st-neutral)';
  const targets = allowedTargets(t.status);
  const HINT = {
    same: 'Keeps the status and adds a note.',
    open: 'Reopens the ticket with a fresh target; the service providers are emailed.',
    in_progress: t.status === 'hold' ? 'Resumes work. The target moves forward by the time spent on hold.' : 'Tells the requester that work has started.',
    hold: 'Pauses the target clock. Pick a reason below; each has its own time limit, and going past it costs points.',
    closed: `The requester can reopen within ${tenantObj()?.reopen_window_days ?? 7} days. Add a proof photo if you can.`,
    rejected: 'Write the reason. The requester is told and can raise a new ticket.',
  };
  const schema = t.service.form_schema ? fieldsOf(JSON.parse(t.service.form_schema)) : [];
  const fdRaw = t.form_data || {};
  const fd = Object.entries(fdRaw)
    .filter(([k, v]) => v !== '' && v != null && !/_label$/.test(k) && k !== 'food_location')
    .map(([k, v]) => [
      schema.find(f => f.key === k)?.label || cap(k.replace(/^(loc|stu|food)_/, '').replace(/_/g, ' ')),
      k === 'food_category' ? fdRaw.food_category_label || v : k === 'meal' ? fdRaw.meal_label || MEAL_NAMES[v] || v : Array.isArray(v) ? v.join(', ') : v,
    ]);
  const live = [...ACTIVE, 'hold'].includes(t.status),
    r = t.requestor,
    shown = ticketStatus(t);
  const work = live && !t.joined_into_no; // a joined ticket is worked on the one it went into: its banner stays, the form, Join and Transfer go
  const dl = rows => rows.map(([k, v]) => `<div class="dli"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
  // SLA: the tag, the big value, and how much of the window is used (by the clock, from when the ticket reached the team)
  const start = new Date(t.lands_at || t.created_at).getTime(),
    due = new Date(t.due_at).getTime(),
    used = Math.max(0, Math.min(100, Math.round((100 * (Date.now() - start)) / Math.max(1, due - start))));
  const dayOf = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d),
    dd = Math.round((new Date(dayOf(new Date(due))) - new Date(dayOf(new Date()))) / 864e5);
  const slaTag = !ACTIVE.includes(t.status)
    ? ''
    : t.sla_left_min < 0
      ? '<span class="tag danger">Overdue</span>'
      : t.sla_left_min <= 24 * 60
        ? `<span class="tag warn">${dd <= 0 ? 'Due today' : dd === 1 ? 'Due tomorrow' : 'Due soon'}</span>`
        : '';
  const sug = t.kind === 'suggestion';
  const slaBig = sug
    ? 'Suggestion'
    : t.queue
      ? `Queue no. ${t.queue.queue_no}`
      : ACTIVE.includes(t.status)
        ? fmtLeft(t.sla_left_min) + (t.sla_left_min < 0 ? ' late' : '')
        : t.status === 'hold'
          ? 'On hold'
          : stName(t.status);
  const slaSub = sug
    ? 'An idea from the requester: no target time, never overdue.'
    : t.queue
      ? `of ${t.queue.waiting} waiting · reaches the team on ${esc(t.queue.lands_on)}`
      : ACTIVE.includes(t.status)
        ? `${t.sla_left_min < 0 ? 'Past the SLA' : 'Working time left'} · due ${shortDate(t.due_at)}`
        : t.status === 'hold'
          ? `${esc(t.hold_label || '')} · ${t.hold_over ? 'hold limit passed' : 'resume by'} ${shortDate(t.hold_due_at)} · SLA clock paused`
          : t.closed_at
            ? shortDate(t.closed_at)
            : '';
  const slaCard = `<div class="card side sla">${`<div class="chead">${tile('clock')}<span>SLA</span><span class="sp"></span>${slaTag}</div>`}
    <div class="sla-row"><span class="sla-tile m-only">${I('clock', 20)}</span><div><div class="sla-big">${slaBig}</div><div class="sla-sub">${slaSub}</div></div></div>
    ${ACTIVE.includes(t.status) && !sug ? `<div class="pbar" role="progressbar" aria-label="Share of the SLA window used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${used}"><i style="width:${used}%;${t.sla_left_min < 0 ? 'background:var(--danger)' : ''}"></i></div>` : ''}
    ${t.escalated_name && live ? `<div class="sla-note danger">${I('calert', 15)}<span>Escalated to ${esc(t.escalated_name)} · ${shortDate(t.escalated_at)}</span></div>` : ''}
    ${sug ? '' : `<div class="sla-foot"><span>Time on hold: ${t.held_minutes ? fmtLeft(t.held_minutes) : '0m'}</span>${admin && live ? '<button type="button" class="linkbtn" id="ext">Extend due time</button>' : ''}</div>`}</div>`;
  // my reminders on this ticket: only I see them; the ticket's status does not change
  const rems = t.reminders || [];
  const remCard = `<div class="card side rem">${cardHeading('alarm', 'My reminders')}
    ${
      rems
        .map(
          m => `<div class="remrow ${m.fired_at ? 'due' : ''}"><div><b>${esc(m.note)}</b><div class="psub">${m.fired_at ? 'Due since' : 'On'} ${shortDate(m.remind_at)}</div></div>
      <button type="button" class="linkbtn" data-remdone="${m.id}">${m.fired_at ? 'Done' : 'Remove'}</button></div>`,
        )
        .join('') || '<div class="psub">Need to check on this later? Set a reminder. The ticket stays as it is.</div>'
    }
    <button type="button" class="btn remadd" data-remadd>${I('alarm', 16)}Remind me</button></div>`;
  const prev = t.requestor_history || [];
  const people = `<div class="card side">${cardHeading('user', 'Requester')}
      <div class="person">${avatar(r.name, 40, 'accent')}<div><b>${esc(r.name)}</b> ${rtBadge(r.requestor_type || 'student')}<div class="psub">${esc([r.department, r.identifier].filter(Boolean).join(' · '))}</div></div></div>
      ${r.email ? `<a class="crow" href="mailto:${esc(r.email)}">${I('mail', 15)}<span>${esc(r.email)}</span></a>` : ''}${r.phone ? `<a class="crow" href="tel:${esc(r.phone)}">${I('phone', 15)}<span>${esc(r.phone)}</span></a>` : ''}
      ${prev.length ? `<div class="sdiv"></div><div class="slabel">Previous tickets</div>${prev.map(h => `<a class="prow" href="#/c/t/${h.id}"><span class="mono">#${h.ticket_no}</span>${pill(h.status)}</a>`).join('')}` : ''}</div>
    ${
      t.requestors?.length
        ? `<div class="card side">${cardHeading('users', `Requesters (${t.requestors.filter(q => !q.detached_at).length})`)}${t.requestors
            .map(q => {
              const no = q.ticket_no || (q.is_first ? t.ticket_no : ''),
                said = q.description || (q.is_first ? t.description : '');
              return `<div class="rqrow">${no ? `<span class="mono">#${esc(no)}</span> ` : ''}<b>${esc(q.name)}</b>${q.is_first ? ' <span class="tag">First</span>' : ''}${[
                q.department,
                q.identifier,
              ]
                .filter(Boolean)
                .map(v => ' · ' + esc(v))
                .join('')}
      <div class="psub">${esc(q.contact)} · ${shortDate(q.raised_at)}</div>${said ? `<div class="rqsaid">${esc(said)}</div>` : ''}${thumbs(t.attachments.filter(a => a.event_id === (q.is_first ? t.events.find(e => e.event_type === 'created')?.id : q.event_id)))}
      ${q.detached_at ? (q.detached_to ? `<a class="small" href="#/c/t/${esc(q.detached_to)}">Split out → #${esc(no)}</a>` : '') : !q.is_first && live ? `<button type="button" class="btn sm" data-split="${esc(q.id)}">Split out</button>` : ''}</div>`;
            })
            .join('')}</div>`
        : ''
    }
    <div class="card side">${cardHeading('users', 'Assigned to')}${t.providers.map(p => `<div class="person">${avatar(p.name, 40, 'dark')}<div><b>${esc(p.name)}</b><div class="psub">Provider${p.phone ? ' · ' + esc(p.phone) : ''}</div></div></div>`).join('') || '<div class="psub">No provider is mapped to this service.</div>'}</div>
    ${
      live
        ? `<div class="card side">${cardHeading('flag', 'Priority')}<select id="pri" aria-label="Priority">${PRIORITIES.map(p => `<option value="${p}" ${p === t.priority ? 'selected' : ''}>${cap(p)}</option>`).join('')}</select>
      <div class="helper">${I('eyeoff', 14)}<span>Set by your team. The requester never sees it.</span></div></div>`
        : ''
    }`;
  const evs = t.events,
    last = evs.length - 1;
  const timeline = `<ol class="tl">${evs
    .map(
      (e, i) => `<li class="${i === last ? 'latest' : ''}"><span class="rail"><i style="background:${evDot(e)}"></i></span>
    <div class="tlc"><div class="tlt"><b>${evLabel(e)}</b>${e.is_internal ? '<span class="tag">Internal</span>' : ''}</div><div class="tlm">${shortDate(e.created_at)} · ${esc(e.actor_name || e.actor_type || '')}</div>
      ${e.body ? `<div class="bubble evtext">${esc(e.body)}</div>` : ''}${(meta(e).shared || []).map(x => `<div class="shrd">${I(x.kind === 'policy' ? 'file' : 'notice', 15)}<span><small>Shared ${x.kind === 'policy' ? 'policy' : 'notice'} · ${esc(x.team)}</small><b>${esc(x.title)}</b></span></div>`).join('')}${meta(e).original ? `<div class="typed muted small" title="Only staff see this">Typed as: “${esc(meta(e).original)}” · tidied for the requester</div>` : ''}${thumbs(t.attachments.filter(a => a.event_id === e.id))}</div></li>`,
    )
    .join('')}</ol>`;
  const details = `<div class="issue"><div class="eyebrow up ic">${tile('file', 14)}Issue</div><p>${esc(t.description || t.subject)}</p></div>
    ${t.location ? `<div class="locrow m-only">${I('pin', 16)}<div><dt>Location</dt><dd>${esc(t.location)}</dd></div></div>` : ''}
    <dl class="dlist">${t.location ? `<div class="dli dli-loc"><dt>Location</dt><dd>${esc(t.location)}</dd></div>` : ''}${dl([...fd, ['Created', fmt(t.created_at)], ['Channel', cap(String(t.channel).replace('_', ' '))], ...(t.is_internal ? [['Kind', 'Internal request']] : [])])}</dl>`;
  const updateForm = `<form id="act" class="upd" aria-labelledby="updT"${t.joined_into_no ? ' hidden' : ''}>
      <div class="upd-h"><div class="chead" id="updT">${tile('pencil')}<span>Update this ticket</span></div><button type="button" class="msheet-x m-only" id="updX" aria-label="Close">${I('x', 20)}</button></div>
      <label for="to">Status<span class="m-only"> · now ${stName(t.status)}</span></label><select name="to" id="to">${STATUSES.map(s2 => `<option value="${s2}" ${s2 === t.status ? 'selected' : ''} ${s2 !== t.status && !targets.includes(s2) ? 'disabled' : ''}>${STATUS_INFO[s2][0]}${s2 === t.status ? ' (current)' : ''}</option>`).join('')}</select>
      <div class="helper" id="tohint"></div>
      <div id="holdrow" hidden><label>Why is it on hold?</label><select name="hold_reason">${t.hold_reasons.map(x => `<option value="${x.key}">${esc(x.label)} — ${x.hours}h limit</option>`).join('')}</select></div>
      <label for="unote">Note</label><div class="phr" id="phr" aria-label="Ready-made sentences"></div><textarea name="note" id="unote" required rows="4" placeholder="What did you do, or why this change? Tap a sentence above, or type your own."></textarea>
      <div id="shrow" ${campusOn(tenantObj(), 'notices') || campusOn(tenantObj(), 'policies') ? '' : 'data-off'}><div id="shsel"></div><button type="button" class="btn soft" id="shadd">${I('file', 16)} Add ${[campusOn(tenantObj(), 'notices') && 'notice', campusOn(tenantObj(), 'policies') && 'policy'].filter(Boolean).join(' / ')}</button></div>
      ${t.location_key && t.problem_key ? `<label id="earlyrow" class="chk" hidden><input type="checkbox" name="close_earlier"> Also close earlier open tickets for the same problem and location</label>` : ''}
      <div class="upd-row"><label class="iconbtn" aria-label="Attach a photo from camera">${I('camera', 18)}<input hidden type="file" accept="image/*" capture="environment" multiple data-source="camera" class="f-act"></label>
        <label class="iconbtn" aria-label="Attach from gallery">${I('image', 18)}<input hidden type="file" accept="image/*,application/pdf" multiple data-source="gallery" class="f-act"></label>
        <label class="chk"><input type="checkbox" name="is_internal"> Internal — hide from requester</label><span class="sp"></span>
        <button class="btn primary" id="go">${I('check', 16)}<span class="d-only">Update ticket</span><span class="m-only">Save update</span></button></div>
      <div class="muted f-act-n" style="font-size:12px"></div><div class="helper" id="mailhint"></div></form>`;
  const flags = `${sug ? `<span class="pill sugg">${I('idea', 12)}Suggestion</span>` : ''}${t.is_internal ? '<span class="pill">Internal</span>' : ''}${t.escalated_name && live ? '<span class="pill">Escalated</span>' : ''}${t.queue ? '<span class="pill">In queue</span>' : ''}`;
  const seg = sessionStorage.getItem('tkseg') || 'activity';
  main.innerHTML = `<div class="tkp" data-seg="${seg}">
    <div class="tk-appbar m-only"><button type="button" class="ibtn" data-back aria-label="Back to my tickets">${I('back', 22)}</button><div class="tk-abt"><b>Ticket</b><span class="mono">#${t.ticket_no}</span></div>
      <a class="ibtn" href="${esc(t.tracking_url)}" target="_blank" rel="noopener" aria-label="Requester's view">${I('eye', 20)}</a><button type="button" class="ibtn" id="tkmore" aria-label="More actions" aria-haspopup="dialog">${I('more', 20)}</button></div>
    <a href="#/c" class="backlink d-only" data-back>${I('back', 16)}Back to my tickets</a>
    <div class="tk-title"><div><div class="tk-ids"><span class="mono d-only">#${t.ticket_no}</span>${pill(shown)}${priorityTag(t.priority, true)}${flags}</div>
        <h1>${esc(t.subject)}</h1><div class="tk-sub"><span>${esc(t.service.name)}</span><span class="d-only"> · Raised via ${esc(String(t.channel).replace('_', ' '))} by</span><span class="m-only"> ·</span> <span>${esc(r.name)}</span></div></div>
      <div class="tk-acts d-only"><a class="btn" href="${esc(t.tracking_url)}" target="_blank" rel="noopener">${I('eye', 16)}Requester's view</a>${work ? `<button type="button" class="btn" id="joinbtn">${I('users', 16)}Join ticket…</button><button type="button" class="btn" id="tr">${I('swap', 16)}Transfer</button>` : ''}</div></div>
    ${t.joined_into_no ? `<div class="helper joinedto">${I('users', 14)}<span>Joined into <a href="#/c/t/${esc(t.joined_into)}">#${esc(t.joined_into_no)}</a>. Its students and updates are there now.</span></div>` : ''}
    <div class="tk-cols">
      <div class="segs m-only" role="tablist" aria-label="Ticket sections">${[
        ['activity', `Activity <span class="cnt">${evs.length}</span>`],
        ['details', 'Details'],
        ['people', 'People'],
      ]
        .map(([k, l]) => `<button type="button" role="tab" aria-selected="${seg === k}" data-seg="${k}">${l}</button>`)
        .join('')}</div>
      ${
        t.reopen_request
          ? `<section class="card reoreq"><div class="reo-h">${tile('history')}<div><b>Reopen requested</b><div class="psub">${esc(t.reopen_request.by || r.name)} · ${shortDate(t.reopen_request.at)}</div></div></div>
        ${t.reopen_request.note ? `<div class="bubble">${esc(t.reopen_request.note)}</div>` : ''}
        ${
          t.reopen_request.can_decide
            ? `<div class="psub">Reply with a note below if you need more detail first. Accepting reopens the ticket with a fresh target; the requester is emailed either way.</div>
          <div class="reo-acts"><button type="button" class="btn primary" data-reo="accept">${I('history', 16)}Accept and reopen</button><button type="button" class="btn" data-reo="decline">Decline</button></div>`
            : `<div class="psub">Waiting for ${esc(t.reopen_request.deciders.join(' or ') || 'the provider who closed it')} to accept or decline.</div>`
        }</section>`
          : ''
      }
      <div class="tk-main"><section class="card sec-details">${details}</section>
        <section class="card sec-activity"><div class="act-h">${cardHeading('history', 'Activity')}<span class="act-n">${evs.length} event${evs.length === 1 ? '' : 's'}<span class="m-only"> · Newest first</span></span></div>${timeline}${updateForm}</section></div>
      <aside class="tk-side">${slaCard}${remCard}<div class="sec-people">${people}</div></aside></div>
    <div class="tk-bar m-only">${work ? `<button type="button" class="btn" id="joinbtnm">${I('users', 16)}Join</button><button type="button" class="btn" id="trm">${I('swap', 16)}Transfer</button>` : ''}<button type="button" class="btn primary" id="updOpen"${t.joined_into_no ? ' hidden' : ''}>${I('pencil', 16)}Update ticket</button></div>
    <div class="msheet-back upd-back" hidden></div></div>`;
  wireFiles('act');
  const reload = () => workspace(main, id, { admin });
  const back = e => {
    e.preventDefault();
    history.length > 1 ? history.back() : (location.hash = '#/c');
  };
  main.querySelectorAll('[data-back]').forEach(b => (b.onclick = back));
  // phones: the three sections, and the update form as a bottom sheet
  const tkp = main.querySelector('.tkp');
  main.querySelectorAll('.segs [data-seg]').forEach(
    b =>
      (b.onclick = () => {
        tkp.dataset.seg = b.dataset.seg;
        sessionStorage.setItem('tkseg', b.dataset.seg);
        main.querySelectorAll('.segs [data-seg]').forEach(x => x.setAttribute('aria-selected', x === b));
      }),
  );
  const sheet = on => {
    $('#act').classList.toggle('open', on);
    main.querySelector('.upd-back').hidden = !on;
    if (on) $('#to').focus();
    else $('#updOpen')?.focus();
  };
  $('#updOpen').onclick = () => {
    tkp.dataset.seg = 'activity';
    sessionStorage.setItem('tkseg', 'activity');
    sheet(true);
  };
  $('#updX').onclick = () => sheet(false);
  main.querySelector('.upd-back').onclick = () => sheet(false);
  const sel = $('#to'),
    sync = () => {
      const to = sel.value,
        same = to === t.status;
      $('#holdrow').hidden = to !== 'hold';
      $('#tohint').textContent = HINT[same ? 'same' : to];
      if ($('#earlyrow')) $('#earlyrow').hidden = to !== 'closed';
      $('#shrow').hidden = $('#act').is_internal.checked || $('#shrow').hasAttribute('data-off');
      $('#mailhint').textContent = $('#act').is_internal.checked
        ? 'Saved as an internal note. The requester will not be emailed.'
        : "Before it goes out you'll see it corrected, inside the email the requester gets.";
      // ready-made sentences for this step (tap to add)
      const step = same ? 'note' : to === 'in_progress' && t.status === 'hold' ? 'open' : to,
        list = (phr.phrases || {})[step] || [];
      $('#phr').innerHTML = list.map((x, i) => `<button type="button" class="phc" data-ph="${i}">${esc(x)}</button>`).join('');
      $('#phr')
        .querySelectorAll('[data-ph]')
        .forEach(
          b =>
            (b.onclick = () => {
              const ta = $('#unote'),
                v = ta.value.trim();
              ta.value = (v ? v + (/[.!?]$/.test(v) ? ' ' : '. ') : '') + list[b.dataset.ph];
              ta.focus();
            }),
        );
    };
  sel.onchange = sync;
  $('#act').is_internal.onchange = sync;
  sync();
  // share the team's live notices / policies with the reply: picked here, listed in the email as "Please see: …" with a link
  const shared = [],
    drawShared = () => {
      $('#shsel').innerHTML = shared
        .map(
          (x, i) =>
            `<div class="shrd">${I(x.kind === 'policy' ? 'file' : 'notice', 15)}<span><small>${x.kind === 'policy' ? 'Policy' : 'Notice'} · ${esc(x.team)}</small><b>${esc(x.title)}</b></span><button type="button" class="msheet-x" data-shx="${i}" aria-label="Remove ${esc(x.title)}">${I('x', 16)}</button></div>`,
        )
        .join('');
      $('#shsel')
        .querySelectorAll('[data-shx]')
        .forEach(
          b =>
            (b.onclick = () => {
              shared.splice(+b.dataset.shx, 1);
              drawShared();
            }),
        );
    };
  $('#shadd').onclick = async () => {
    let list;
    try {
      list = await api(`/tickets/${id}/shareable`);
    } catch (er) {
      return toast(er.message);
    }
    const d = document.createElement('dialog');
    d.className = 'sheet shpick';
    d.innerHTML = `<div class="pv-h"><b>Share a notice or policy</b><button type="button" class="msheet-x" data-c aria-label="Close">${I('x', 20)}</button></div>
      <p class="muted small" style="margin:0 0 10px">It goes with your reply: the requester gets a link to it in the email and on their ticket page.</p>
      ${
        list.length
          ? list
              .map(
                x =>
                  `<button type="button" class="shopt" data-sh="${x.id}" ${shared.some(y => y.id === x.id) ? 'disabled' : ''}>${I(x.kind === 'policy' ? 'file' : 'notice', 18)}<span><small>${x.kind === 'policy' ? 'Policy' : 'Notice'} · ${esc(x.team)}${x.files ? ` · 📎 ${x.files}` : ''}</small><b>${esc(x.title)}</b></span>${shared.some(y => y.id === x.id) ? '<i class="muted small">Added</i>' : I('plus', 18)}</button>`,
              )
              .join('')
          : `<p class="muted">No live notices or policies for this team yet. Post one under More → Notices.</p>`
      }`;
    document.body.append(d);
    d.showModal();
    const close = () => {
      d.close();
      d.remove();
    };
    d.querySelector('[data-c]').onclick = close;
    d.oncancel = e2 => {
      e2.preventDefault();
      close();
    };
    d.querySelectorAll('[data-sh]').forEach(
      b =>
        (b.onclick = () => {
          if (shared.length >= 5) return toast('At most 5 in one reply');
          shared.push(list.find(x => x.id === b.dataset.sh));
          drawShared();
          close();
        }),
    );
  };
  $('#act').onsubmit = async e => {
    e.preventDefault();
    const f = e.target,
      to = f.to.value,
      note = f.note.value.trim();
    if (!note) return toast('Write a note first');
    if (to === 'hold' && !f.hold_reason.value) return toast('Pick a hold reason');
    try {
      let final = note,
        approved = false;
      const shareIds = f.is_internal.checked ? [] : shared.map(x => x.id);
      if (!f.is_internal.checked) {
        const p = await replyPreview(
          id,
          { to, note, hold_reason: f.hold_reason.value, shared: shareIds, close_earlier: to === 'closed' && !!f.close_earlier?.checked },
          t,
          { photos: [...document.querySelectorAll('.f-act')].reduce((n, i) => n + (i.files?.length || 0), 0) },
        );
        if (p == null) return;
        final = p;
        approved = true;
      }
      const body = {
        note: final,
        body: final,
        approved,
        typed: note,
        is_internal: f.is_internal.checked,
        shared: shareIds,
        files: await readFiles(document.querySelectorAll('.f-act')),
      };
      if (to === t.status) {
        await api(`/tickets/${id}/notes`, { method: 'POST', body });
        toast('Note added');
      } else {
        const res = await api(`/tickets/${id}/status`, {
          method: 'POST',
          body: { ...body, to, hold_reason: f.hold_reason.value, close_earlier: !!f.close_earlier?.checked },
        });
        toast(
          (res.points != null ? `Closed · ${res.points > 0 ? '+' : ''}${res.points} points` : `Status: ${STATUS_INFO[to][0]}`) +
            (res.closed_earlier ? ` · ${res.closed_earlier} earlier closed too` : ''),
        );
      }
      sessionStorage.setItem('tkseg', 'activity');
      reload();
    } catch (er) {
      toast(er.message);
      if (er.status === 409) reload();
    }
  };
  main.querySelectorAll('#pri').forEach(
    p =>
      (p.onchange = async e => {
        try {
          await api(`/tickets/${id}/priority`, { method: 'POST', body: { priority: e.target.value } });
          reload();
        } catch (er) {
          toast(er.message);
        }
      }),
  );
  const transfer = () =>
    dlg(
      `<h2>Transfer ticket</h2><label>To service</label><select name="service_id">${services
        .filter(s2 => s2.id !== t.service_id && s2.is_active)
        .map(s2 => `<option value="${s2.id}">${esc(s2.name)}</option>`)
        .join('')}</select>
    <label>Note</label><textarea name="note" required maxlength="5000"></textarea><div class="muted small">The requester is emailed this note too, so write it for them as well as for the new team. You see it corrected, inside their email, before it goes.</div>`,
      async f => {
        const sid = f.elements.service_id.value;
        await api(`/tickets/${id}/transfer`, {
          method: 'POST',
          body: { service_id: sid, ...(await checkedNote(id, t, 'transfer', f.elements.note.value, { service_id: sid })) },
        });
        toast('Transferred');
        location.hash = '#/c';
      },
      'Check and transfer',
    );
  const extend = () =>
    dlg(
      `<h2>Extend due time</h2><label>Hours</label><input name="hours" type="number" min="1" required><label>Reason</label><textarea name="reason" required></textarea>`,
      async f => {
        await api(`/tickets/${id}/extend`, { method: 'POST', body: formVals(f) });
        reload();
      },
    );
  main.querySelectorAll('#tr, #trm').forEach(b => (b.onclick = transfer));
  // another ticket for the same problem and room: its students move here with their own numbers; the server says why it cannot
  const join = () => {
    const d = dlg(
      `<h2>Join another ticket into this one</h2><p class="muted">Same service and room only. Its students move here and keep their own numbers; that ticket closes and points here. Each moved student is emailed.</p>
    <label>Ticket number to join</label><input name="ticket_no" required inputmode="numeric" autocomplete="off" placeholder="e.g. 0012">`,
      async f => {
        const res = await api(`/tickets/${id}/join`, { method: 'POST', body: { ticket_no: f.elements.ticket_no.value } });
        toast(`Joined #${f.elements.ticket_no.value.trim().replace(/^#/, '')}: ${res.moved} student${res.moved === 1 ? '' : 's'} moved`);
        reload();
      },
    );
    d.querySelector('[value=ok]').textContent = 'Join';
  };
  main.querySelectorAll('#joinbtn, #joinbtnm').forEach(b => (b.onclick = join));
  // not the same problem after all: the student gets a ticket of their own, keeping their number; this one counts one fewer
  main.querySelectorAll('[data-split]').forEach(
    b =>
      (b.onclick = () => {
        const q = t.requestors.find(x => x.id === b.dataset.split);
        if (!q) return;
        const d = dlg(
          `<h2>Split ${esc(q.name)} out of #${esc(t.ticket_no)}?</h2><p class="muted">Their report becomes a ticket of its own under their number #${esc(q.ticket_no || '')}, with a fresh target from now. Their photos go with it and they are emailed.</p>
      <label>Note to the student (optional)</label><textarea name="note" placeholder="Why it is a different problem"></textarea>`,
          async f => {
            const res = await api(`/tickets/${id}/requestors/${encodeURIComponent(q.id)}/split`, { method: 'POST', body: { note: f.elements.note.value } });
            toast(`Split out as #${res.ticket_no}`);
            reload();
          },
        );
        d.querySelector('[value=ok]').textContent = 'Split out';
      }),
  );
  const remind = () => remindDlg(id, reload);
  main.querySelectorAll('[data-remadd]').forEach(b => (b.onclick = remind));
  main.querySelectorAll('[data-remdone]').forEach(
    b =>
      (b.onclick = async () => {
        try {
          await api(`/reminders/${b.dataset.remdone}/done`, { method: 'POST' });
          S.bell = null;
          toast(b.textContent === 'Done' ? 'Reminder done' : 'Reminder removed');
          reload();
          bellDot(S.me.user.role !== 'provider');
        } catch (er) {
          toast(er.message);
        }
      }),
  );
  main.querySelectorAll('[data-reo]').forEach(
    b =>
      (b.onclick = () => {
        const acc = b.dataset.reo === 'accept';
        dlg(
          `<h2>${acc ? 'Accept and reopen' : 'Decline the reopen request'}</h2><p class="muted">${acc ? 'The ticket opens again with a fresh target. The requester is emailed.' : 'The ticket stays closed. The requester is emailed your note.'}</p>
      <label>Note to the requester</label><textarea name="note" required maxlength="5000" placeholder="${acc ? 'What happens next' : 'Why it stays closed'}"></textarea><div class="muted small">You see it corrected, inside their email, before it goes.</div>`,
          async f => {
            await api(`/tickets/${id}/reopen-request`, {
              method: 'POST',
              body: { decision: b.dataset.reo, ...(await checkedNote(id, t, acc ? 'reopen_accept' : 'reopen_decline', f.elements.note.value)) },
            });
            toast(acc ? 'Reopened' : 'Kept closed');
            reload();
          },
          acc ? 'Accept and reopen' : 'Decline',
        );
      }),
  );
  main.querySelectorAll('#ext').forEach(b => (b.onclick = extend));
  // phones: the three-dots menu holds the secondary actions
  $('#tkmore').onclick = () =>
    actionSheet(
      'More actions',
      [
        ['alarm', 'Remind me later', remind],
        live && ['swap', 'Transfer to another service', transfer],
        live && ['users', 'Join another ticket into this one', join],
        admin && live && ['clock', 'Extend due time', extend],
        ['eye', "Open the requester's view", () => window.open(t.tracking_url, '_blank', 'noopener')],
        ['copy', 'Copy the ticket number', () => navigator.clipboard?.writeText(t.ticket_no).then(() => toast('Number copied'))],
      ].filter(Boolean),
    );
  document.onkeydown = e => {
    if (e.ctrlKey || e.metaKey || e.altKey || !location.hash.startsWith('#/c/t/') || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || $('dialog')) return;
    const m = { h: 'hold', c: 'closed', r: 'rejected' }[e.key];
    if (m && targets.includes(m)) {
      sel.value = m;
      sync();
      $('#act').note.focus();
    }
    if (e.key === 't' && live) transfer();
  };
}
// A small bottom sheet of actions (phones): rows of [icon, label, action]
function actionSheet(title, rows) {
  document.querySelector('.asheet-back')?.remove();
  document.querySelector('.asheet')?.remove();
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="msheet-back asheet-back"></div><div class="msheet asheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grab"></div>
    <div class="msheet-h"><h2>${esc(title)}</h2><button type="button" class="msheet-x" aria-label="Close">${I('x', 20)}</button></div>
    ${rows.map(([ic, l], i) => `<button type="button" class="mrow" data-i="${i}">${tile(ic, 18)}<span class="l">${esc(l)}</span><span class="chv">${I('chev', 18)}</span></button>`).join('')}</div>`,
  );
  const sh = document.querySelector('.asheet'),
    close = () => {
      document.querySelector('.asheet-back')?.remove();
      sh.remove();
    };
  document.querySelector('.asheet-back').onclick = close;
  sh.querySelector('.msheet-x').onclick = close;
  sh.querySelectorAll('.mrow').forEach(
    b =>
      (b.onclick = () => {
        close();
        rows[b.dataset.i][2]();
      }),
  );
  sh.querySelector('.msheet-x').focus();
}

async function newTicket(main) {
  // teams that take tickets: active, and (a sub-team) under an active main team
  const every = await api('/services'),
    services = every.filter(s => s.is_active && (!s.parent_id || every.find(p => p.id === s.parent_id)?.is_active));
  const idem = crypto.randomUUID?.() || String(Date.now()) + Math.random(); // the same form sent twice (a slow line, a second tap) makes one ticket
  if (!services.length) {
    main.innerHTML = `<div class="empty card">${I('grid', 40)}<p><b>No services on this campus yet.</b></p>
    <p class="muted">A ticket always belongs to a service. ${S.me.user.role === 'provider' ? 'Ask your admin to add one.' : '<a href="#/c/services">Add a service</a> first, then come back here.'}</p></div>`;
    return;
  }
  main.innerHTML = `<form id="f" class="card" style="max-width:720px">
    <label style="margin-top:0">Kind</label><select name="channel"><option value="walk_in">Walk-in (on behalf of a requestor)</option><option value="phone">Phone call</option><option value="internal">Internal request (from me to another service)</option></select>
    <label>Service</label><select name="service_id" id="svc">${services.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>
    <div id="who"><div class="row"><div><label>Requestor name</label><input name="name"></div><div><label>Type</label><select name="requestor_type">${REQUESTOR_TYPES.map(t => `<option value="${t}">${cap(t)}</option>`).join('')}</select></div></div>
    <div class="row"><div><label>Email <small>(updates go here)</small></label><input name="email" type="email" required></div><div><label>Phone</label><input name="phone"></div></div>
    <div class="row" id="idrow"><div><label>Roll / emp ID</label><input name="identifier"></div><div><label>Department</label><input name="department"></div></div></div><div id="tfs"></div>
    <label>Priority</label><select name="priority">${PRIORITIES.map(p => `<option value="${p}" ${p === 'medium' ? 'selected' : ''}>${cap(p)}</option>`).join('')}</select>
    <div id="locrow"><label>Location</label><input name="location" required></div><label>Subject</label><input name="subject" required><label>Description</label><textarea name="description"></textarea>
    <div id="cf"></div><label>Photos <small>(up to ${MAX_FILES})</small></label>${fileButtons('nt')}<p><button class="btn primary big">${I('send')} Create ticket</button></p></form>`;
  wireFiles('nt');
  const svcOf = () => services.find(s => s.id === $('#svc').value);
  const drawCf = () => {
    const s = svcOf(),
      sch = s.form_schema || {};
    $('#cf').innerHTML = customFields(s);
    $('#tfs').innerHTML = typeFields(s);
    $('#locrow').style.display = isGeneral(sch) ? '' : 'none';
    $('#f').location.required = isGeneral(sch);
    $('#idrow').style.display = hasStudent(sch) ? 'none' : '';
  };
  drawCf();
  $('#svc').onchange = drawCf;
  $('#f').channel.onchange = e => {
    const internal = e.target.value === 'internal';
    $('#who').style.display = internal ? 'none' : '';
    $('#f').email.required = !internal;
  };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    try {
      const t = await api('/tickets', {
        method: 'POST',
        body: {
          ...formVals(e.target),
          form_data: collectForm(e.target, svcOf()),
          idempotency_key: idem,
          files: await readFiles(document.querySelectorAll('.f-nt')),
        },
      });
      toast('Created ' + t.ticket_no);
      location.hash = '#/c/t/' + t.id;
    } catch (er) {
      toast(er.message);
    }
  };
}

async function attention(main) {
  const [a, rem] = await Promise.all([api('/attention'), api('/reminders').catch(() => ({ due: [] }))]);
  const sec = (icon, title, n, body, hint) =>
    `<section class="card att"><div class="att-h">${cardHeading(icon, title)}<span class="tab-cnt ${n ? 'hot' : ''}">${n}</span></div>${n ? body : emptyState('All clear', hint)}</section>`;
  const tix = rows => `${ticketTable(rows)}<div class="tcards">${rows.map(ticketCard).join('')}</div>`;
  main.innerHTML = `<div class="attp">
    ${rem.due.length ? sec('alarm', 'My reminders due', rem.due.length, `<div class="att-list">${rem.due.map(m => `<a class="att-row" href="#/c/t/${m.ticket_id}"><span><b>${esc(m.note)}</b><span class="psub">#${esc(m.ticket_no)} · ${esc(m.subject)} · ${shortDate(m.remind_at)}</span></span><span class="linkbtn">Open the ticket</span></a>`).join('')}</div>`, '') : ''}
    ${a.reopen_requests?.length ? sec('history', 'Reopen requests', a.reopen_requests.length, tix(a.reopen_requests), '') : ''}
    ${sec('calert', 'Overdue', a.overdue.length, tix(a.overdue), 'No ticket is past its due time.')}
    ${sec('bell', 'Escalated', a.escalated.length, tix(a.escalated), 'No open ticket is escalated.')}
    ${sec('cpause', 'On hold past the hold limit', a.stuck_hold.length, tix(a.stuck_hold), 'No hold has run past its limit.')}
    ${sec('users', 'Services with no provider', a.no_provider.length, `<div class="att-list">${a.no_provider.map(s => `<a class="att-row" href="#/c/services"><span><b>${esc(s.name)}</b><span class="psub">${s.open_count} active ticket${s.open_count === 1 ? '' : 's'}</span></span><span class="linkbtn">Map a provider</span></a>`).join('')}</div>`, 'Every service has a provider.')}
    ${sec('mail', 'Emails that failed to send', a.failed_mail.length, `<div class="att-list">${a.failed_mail.map(n => `<div class="att-row"><span><b>${esc(n.subject)}</b><span class="psub">${esc(n.recipient)} · ${esc(n.last_error || '')}</span></span><button class="btn" data-n="${n.id}">Resend</button></div>`).join('')}</div>`, 'No email failed.')}</div>`;
  main.querySelectorAll('.ttable tbody tr').forEach(tr => {
    tr.onclick = e => {
      if (!e.target.closest('a')) location.hash = '#/c/t/' + tr.dataset.id;
    };
  });
  main.querySelectorAll('[data-n]').forEach(
    b =>
      (b.onclick = async () => {
        await api(`/notifications/${b.dataset.n}/resend`, { method: 'POST' });
        toast('Queued');
        attention(main);
      }),
  );
}

async function services(main) {
  const [svcs, users, slaCfg] = await Promise.all([api('/services'), api('/users'), api('/sla')]);
  const campusSla = slaCfg.targets || {};
  // SLA for this team (department): its own target hours per priority; empty = the main team's, else the campus default
  const slaBox = (s = {}) => {
    const par = s.parent_id ? svcs.find(x => x.id === s.parent_id) : null;
    return `<b style="display:block;margin-top:20px">SLA for this team</b><div class="muted small">Working hours to close, by priority. Leave a box empty to use ${par ? `${esc(par.name)}'s (then the campus default)` : 'the campus default'}. Set on <a href="#/c/sla">SLA &amp; points</a>.</div>
      <div class="row slarow">${PRIORITIES.slice()
        .reverse()
        .map(
          p =>
            `<div><label style="text-transform:capitalize">${p}</label><input type="number" min="1" step="1" inputmode="numeric" name="sla_${p}" value="${s.sla?.[p] || ''}" placeholder="${par?.sla?.[p] || campusSla[p] || ''} h"></div>`,
        )
        .join('')}</div>`;
  };
  const eligible = users.filter(u => u.is_active);
  const iconPick = cur =>
    `<div class="iconpick">${ICONS.map((ic, i) => `<label><input type="radio" name="icon" value="${ic}" ${ic === cur ? 'checked' : ''}><span class="chip c${i % 5}">${I(ic, 20)}</span></label>`).join('')}</div>`;
  const fields = (s = {}) => `<label>Service name</label><input name="name" required value="${esc(s.name || '')}" placeholder="e.g. Plumbing">
    ${s.id ? '' : '<label>Code <small>(2–12 letters or digits, no spaces; used in QR links)</small></label><input name="code" required maxlength="12" pattern="[A-Za-z0-9\\-]{2,12}" title="2–12 letters or digits, no spaces" placeholder="e.g. ADM" style="text-transform:uppercase">'}
    <label>Description</label><input name="description" value="${esc(s.description || '')}" placeholder="What this service covers">
    <label>Icon</label>${iconPick(s.id ? svcIcon(s) : 'grid')}
    ${typePick(s.form_schema || { form_type: 'general' })}
    <label>Part of <small>(make this a sub-team, e.g. Electrical under Maintenance)</small></label><select name="parent_id"><option value="">— Main team (not a sub-team) —</option>${svcs
      .filter(x => !x.parent_id && x.id !== s.id)
      .map(x => `<option value="${x.id}" ${x.id === s.parent_id ? 'selected' : ''}>${esc(x.name)}</option>`)
      .join('')}</select>
    <label>Service providers / nodal officers <small>(any number; they get this team's tickets${s.id && svcs.some(x => x.parent_id === s.id) ? ' and see its sub-teams' : ''})</small></label>${pickMany(
      'prov',
      (s.members || []).map(m => m.id),
    )}
    <label>Escalation officers <small>(any number; only they get the ticket when it misses its target; none = the main team's, else the admin)</small></label>${pickMany(
      'escs',
      (s.escalation_users || []).map(m => m.id),
    )}
    <label>Escalate after <small>(working hours past the target; 0 = the moment it is missed; empty = the campus setting${s.parent_id ? ' or the main team’s' : ''})</small></label><input name="escalate_after_hours" type="number" min="0" step="0.5" inputmode="decimal" placeholder="Campus setting" value="${s.escalate_after_hours ?? ''}">
    <label>Tickets a day <small>(how many new tickets the team takes each day; empty = no limit)</small></label><input name="daily_cap" type="number" min="0" step="1" inputmode="numeric" placeholder="No limit" value="${s.daily_cap || ''}">
    <div class="muted small">Example: 100. If 500 students raise a ticket today, the first 100 reach the team today. The others get a queue number, are told how many are ahead of them, and reach the team 100 a day on the next working days.</div>`;
  const pickMany = (name, sel) =>
    `<div class="svcpick">${eligible.map(u => `<label><input type="checkbox" name="${name}" value="${u.id}" ${sel.includes(u.id) ? 'checked' : ''}> ${esc(u.name)}${u.role === 'tenant_admin' ? ' <small>(admin)</small>' : ''}</label>`).join('') || '<span class="muted small">Add people first.</span>'}</div>`;
  const checked = (f, n) => [...f.querySelectorAll(`[name=${n}]:checked`)].map(x => x.value);
  const members = f => checked(f, 'prov');
  main.innerHTML = `<div class="sechead" style="margin-top:0"><span class="muted small">What requestors see on the portal. Each team needs at least one provider; a team can have sub-teams with their own providers, limit and queue.</span>
      ${S.me.user.role === 'super_admin' && S.me.tenants.filter(t => t.org_id === tenantObj()?.org_id).length > 1 ? `<button class="btn soft" id="reuse">${I('copy', 18)} Reuse departments</button>` : ''}<button class="btn primary" id="add">${I('plus', 18)} New service</button></div>
    ${svcs
      .filter(s => !s.parent_id)
      .flatMap(s => [s, ...svcs.filter(x => x.parent_id === s.id)])
      .concat(svcs.filter(s => s.parent_id && !svcs.some(x => x.id === s.parent_id)))
      .map(
        (
          s,
          i,
        ) => `<div class="svc ${s.is_active ? '' : 'dim'}" style="cursor:default${s.parent_id ? ';margin-left:28px;width:calc(100% - 28px);box-sizing:border-box;border-left:3px solid var(--amber)' : ''}"><span class="chip c${i % 5}">${I(svcIcon(s), 22)}</span>
      <span class="t"><b>${esc(s.name)} <span class="muted small mono">${esc(s.code)}</span> <span class="pill c4">${FORM_TYPES[s.form_schema.form_type] || 'General'}</span>${s.is_active ? '' : ' <span class="pill s-closed">inactive</span>'}</b><span class="muted small">${esc(s.description || '')}</span><br>
      ${s.members.map(m => `<span class="plate">${esc(m.name)}</span>`).join('') || '<span class="pill s-rejected" style="margin-top:6px">No provider assigned</span>'}
      <span class="muted small" style="display:block;margin-top:6px">${I('alert', 13)} Escalates to ${esc((s.escalation_users || []).map(x => x.name).join(', ') || (s.parent_id ? 'the main team’s officers' : 'admin'))}${s.escalate_after_hours != null ? ` · ${s.escalate_after_hours ? `${s.escalate_after_hours} working h after the target` : 'as soon as the target is missed'}` : ''}</span>
      ${
        Object.keys(s.sla || {}).length
          ? `<span class="muted small" style="display:block;margin-top:4px">${I('clock', 13)} Own SLA: ${PRIORITIES.slice()
              .reverse()
              .filter(p => s.sla[p])
              .map(p => `${cap(p)} ${s.sla[p]}h`)
              .join(' · ')}</span>`
          : ''
      }
      ${s.parent_id ? `<span class="muted small" style="display:block;margin-top:4px">${I('grid', 13)} Sub-team of ${esc(svcs.find(x => x.id === s.parent_id)?.name || '')}</span>` : ''}
      ${s.daily_cap ? `<span class="muted small" style="display:block;margin-top:4px">${I('clock', 13)} Takes ${s.daily_cap} tickets a day${s.queue?.waiting ? ` · <strong>${s.queue.waiting} waiting in the queue</strong>` : ''}</span>` : ''}</span>
      <div class="svcacts"><button class="btn soft" data-e="${s.id}">Edit</button><button class="btn" data-act="${s.id}">${s.is_active ? 'Deactivate' : 'Activate'}</button><button class="btn danger" data-del="${s.id}">Delete</button></div></div>`,
      )
      .join('')}
    <p class="muted small">Working hours, default targets and hold reasons are under <a href="#/c/sla">SLA &amp; points</a>.</p>
    <p class="muted small">QR link for one service: ${location.origin}${location.pathname}#/d/${tenantObj().slug}?service=CODE</p>`;
  const qHead = `<b style="display:block;margin-top:20px">Questions on the form</b><div class="muted small">Extra questions for this service. Requestors always give their own details, the location and a subject first. Tick Required for questions people must answer. A dropdown option called Other lets people type their own answer.</div><div id="fb"></div>`;
  // reuse departments made on another campus of this tenant: copies of their forms, SLA and sub-teams; this campus picks its own people
  if ($('#reuse'))
    $('#reuse').onclick = () => {
      const others = S.me.tenants.filter(t => t.org_id === tenantObj()?.org_id && t.id !== S.tenant);
      const d = dlg(
        `<h2>Reuse departments</h2><p class="muted small" style="margin-top:0">Copy departments from another campus of ${esc(tenantObj()?.org_name || 'this tenant')} to ${esc(tenantObj()?.name || 'this campus')}.</p>
      <label>From</label><select name="from"><option value="">Pick a campus</option>${others.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select><div id="dpk"></div>`,
        async f => {
          const ids = [...f.querySelectorAll('[name=dsv]:checked')].map(x => x.value);
          if (!ids.length) throw new Error('Pick at least one department');
          const made = await api('/services/copy', { method: 'POST', body: { from_tenant: f.from.value, service_ids: ids } });
          toast(`${made.length} added: now pick their people`);
          services(main);
        },
        'Reuse',
      );
      d.querySelector('[name=from]').onchange = e =>
        deptPicker(
          d.querySelector('#dpk'),
          e.target.value,
          svcs.map(x => x.code),
        );
    };
  $('#add').onclick = () => {
    let fb;
    const d = dlg(`<h2>New service</h2>${fields()}${slaBox()}${qHead}`, async f => {
      const s = await api('/services', {
        method: 'POST',
        body: {
          sla: Object.fromEntries(PRIORITIES.map(p => [p, f.elements['sla_' + p].value])),
          code: f.elements.code.value,
          name: f.elements.name.value,
          description: f.elements.description.value,
          escalation_user_ids: checked(f, 'escs'),
          parent_id: f.elements.parent_id.value || null,
          daily_cap: f.elements.daily_cap.value,
          escalate_after_hours: f.elements.escalate_after_hours.value,
          form_schema: { fields: fb.get(), icon: f.elements.icon.value, ...typeOf(f) },
        },
      });
      if (members(f).length) await api(`/services/${s.id}/members`, { method: 'PUT', body: { user_ids: members(f) } });
      toast('Service created');
      services(main);
    });
    d.style.maxWidth = '680px';
    wireType(d);
    fb = formBuilder(d.querySelector('#fb'), []);
    // suggest a short code from the name (initials of the main words) until the admin types their own
    const nm = d.querySelector('[name=name]'),
      cd = d.querySelector('[name=code]');
    let typed = false;
    cd.oninput = () => {
      typed = true;
      cd.value = cd.value.replace(/[^A-Za-z0-9-]/g, '').toUpperCase();
    };
    nm.addEventListener('input', () => {
      if (typed) return;
      const w = nm.value.split(/[^A-Za-z0-9]+/).filter(x => x && !/^(and|of|the|for|other)$/i.test(x));
      cd.value = (w.length > 1 ? w.map(x => x[0]).join('') : (w[0] || '').slice(0, 6)).toUpperCase().slice(0, 12);
    });
  };
  main.querySelectorAll('[data-act]').forEach(
    b =>
      (b.onclick = () => {
        const s = svcs.find(x => x.id === b.dataset.act),
          off = !!s.is_active,
          subs = svcs.filter(x => x.parent_id === s.id && x.is_active).length;
        dlg(
          `<h2>${off ? 'Deactivate' : 'Activate'} ${esc(s.name)}?</h2><p class="muted">${off ? `It leaves the portal, so no new tickets can be raised for it${subs ? ` or for its ${subs} sub-team${subs === 1 ? '' : 's'}` : ''}. Its open tickets stay with the team, and you can activate it again any time.` : `It shows on the portal again and takes new tickets${subs ? `, and so ${subs === 1 ? 'does its sub-team' : `do its ${subs} sub-teams`}` : ''}.`}</p>`,
          async () => {
            await api('/services/' + s.id, { method: 'PATCH', body: { is_active: off ? 0 : 1 } });
            toast(off ? 'Service deactivated' : 'Service activated');
            services(main);
          },
        ).querySelector('button[value=ok]').textContent = off ? 'Deactivate' : 'Activate';
      }),
  );
  main.querySelectorAll('[data-del]').forEach(
    b =>
      (b.onclick = () => {
        const s = svcs.find(x => x.id === b.dataset.del);
        const d = dlg(
          `<h2>Delete ${esc(s.name)}?</h2><p class="muted">This removes the service, its providers list, escalation officers, SLA and notices for good. Only a service that never had a ticket can be deleted; otherwise deactivate it.</p>`,
          async () => {
            await api('/services/' + s.id, { method: 'DELETE' });
            toast('Service deleted');
            services(main);
          },
        );
        const ok = d.querySelector('button[value=ok]');
        ok.textContent = 'Delete';
        ok.classList.add('danger-solid');
      }),
  );
  main.querySelectorAll('[data-e]').forEach(
    b =>
      (b.onclick = () => {
        const s = svcs.find(x => x.id === b.dataset.e),
          { icon, ...schema } = s.form_schema;
        let fb;
        const d = dlg(
          `<h2>Edit ${esc(s.name)}</h2>${fields(s)}${qHead}
      ${slaBox(s)}
      <label style="font-weight:400"><input type="checkbox" name="is_active" ${s.is_active ? 'checked' : ''}> Active (shown on the portal)</label>
      ${s.linked && S.me.user.role === 'super_admin' ? `<label style="font-weight:400"><input type="checkbox" name="sync_linked"> Also give the same name, description and form to this department on ${esc(s.linked)} <small>(their people, SLA and hours stay their own)</small></label>` : ''}`,
          async f => {
            await api(`/services/${s.id}`, {
              method: 'PATCH',
              body: {
                sync_linked: !!f.elements.sync_linked?.checked,
                name: f.elements.name.value,
                description: f.elements.description.value,
                escalation_user_ids: checked(f, 'escs'),
                parent_id: f.elements.parent_id.value || null,
                daily_cap: f.elements.daily_cap.value,
                escalate_after_hours: f.elements.escalate_after_hours.value,
                form_schema: { fields: fb.get(), icon: f.elements.icon.value, ...typeOf(f) },
                is_active: f.elements.is_active.checked ? 1 : 0,
                sla: Object.fromEntries(PRIORITIES.map(p => [p, f.elements['sla_' + p].value])),
              },
            });
            await api(`/services/${s.id}/members`, { method: 'PUT', body: { user_ids: members(f) } });
            toast('Saved');
            services(main);
          },
        );
        d.style.maxWidth = '680px';
        wireType(d);
        fb = formBuilder(d.querySelector('#fb'), schema.fields);
      }),
  );
}

// Form type for a service: which built-in question sets the raise form asks.
const FT_HINT = {
  general: 'Just a location box',
  location: 'Block · Floor · Location / room',
  student: 'Branch · Student ID · Department',
  both: 'Student details + Block · Floor · Room',
  food: 'Rate a meal (no ticket) or report a serious problem (ticket)',
};
function typePick(sch) {
  const ft = FORM_TYPES[sch.form_type] ? sch.form_type : 'general',
    l = { ...DEFAULT_LISTS, ...(sch.lists || {}) };
  const ta = (n, label, hint, v) =>
    `<div class="tl" data-l="${n}"><label>${label} <small>${hint}</small></label><textarea name="l_${n}" rows="4" placeholder="One per line">${esc(v.join('\n'))}</textarea></div>`;
  return `<label>Form type <small>(the questions requestors answer for this service)</small></label>
    <div class="ftypes">${Object.entries(FORM_TYPES)
      .map(
        ([k, lab]) =>
          `<label class="ftype"><input type="radio" name="form_type" value="${k}" ${k === ft ? 'checked' : ''}><span><b>${lab}</b><small>${FT_HINT[k]}</small></span></label>`,
      )
      .join('')}</div>
    <div class="row tls">${ta('block', 'Blocks', '(empty = people type it)', l.block)}${ta('floor', 'Floors', '', l.floor)}</div>`;
}
function wireType(d) {
  const f = d.querySelector('form'),
    sync = () => {
      const t = f.elements.form_type.value;
      d.querySelectorAll('.tl').forEach(x => {
        x.style.display = ['location', 'both'].includes(t) ? '' : 'none';
      });
      d.querySelectorAll('.ftype').forEach(x => x.classList.toggle('on', x.querySelector('input').checked));
    };
  f.querySelectorAll('[name=form_type]').forEach(r => (r.onchange = sync));
  sync();
}
const typeOf = f => {
  const lines = n =>
    f.elements['l_' + n].value
      .split('\n')
      .map(x => x.trim())
      .filter(Boolean);
  return { form_type: f.elements.form_type.value, lists: { block: lines('block'), floor: lines('floor') } };
};

// Visual builder for a service's extra questions, with a live preview of the requestor's form.
const TYPE_NAMES = {
  short_text: 'Short answer',
  long_text: 'Paragraph',
  number: 'Number',
  date: 'Date',
  select: 'Dropdown (pick one)',
  multi_select: 'Multiple choice (pick many)',
  phone: 'Phone number',
  email: 'Email address',
  yes_no: 'Yes / No',
};
function formBuilder(box, initial = []) {
  const fields = initial.map(f => ({ ...f, options: f.options || [] })),
    hasOpts = t => t === 'select' || t === 'multi_select';
  const slug = s =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
  const get = () => {
    const used = new Set(fields.filter(f => f.key).map(f => f.key));
    return fields
      .filter(f => String(f.label || '').trim())
      .map(f => {
        let key = f.key;
        if (!key) {
          const base = slug(f.label) || 'question';
          key = base;
          for (let n = 2; used.has(key); n++) key = `${base}_${n}`;
          used.add(key);
        }
        const o = { key, label: f.label.trim(), type: f.type, required: !!f.required };
        if (hasOpts(f.type)) o.options = f.options.map(x => x.trim()).filter(Boolean);
        else if (f.placeholder) o.placeholder = f.placeholder;
        return o;
      });
  };
  const preview = () => {
    const q = get();
    box.querySelector('.preview').innerHTML = `<div class="muted small" style="margin-bottom:-6px">${I('search', 14)} Preview of the extra questions</div>${
      q.length
        ? customFields({ form_schema: { fields: q.map(f => (hasOpts(f.type) && f.options.length < 1 ? { ...f, options: ['…'] } : f)) } })
        : '<p class="muted small">No extra questions yet.</p>'
    }`;
    box.querySelectorAll('.preview input,.preview select,.preview textarea').forEach(el => {
      el.disabled = true;
      el.removeAttribute('name');
    });
  };
  const draw = () => {
    box.innerHTML = `<div class="flist">${fields
      .map(
        (f, i) => `<div class="fld" data-i="${i}">
      <div class="fhead"><span class="fnum">${i + 1}</span><input data-k="label" value="${esc(f.label || '')}" placeholder="Question, e.g. Asset tag">
        <select data-k="type">${FIELD_TYPES.map(t => `<option value="${t}" ${t === f.type ? 'selected' : ''}>${TYPE_NAMES[t]}</option>`).join('')}</select></div>
      ${
        hasOpts(f.type)
          ? `<textarea data-k="options" placeholder="One choice per line, e.g.&#10;Wi-Fi&#10;Laptop&#10;Printer">${esc(f.options.join('\n'))}</textarea>`
          : ['yes_no', 'date'].includes(f.type)
            ? ''
            : `<input data-k="placeholder" value="${esc(f.placeholder || '')}" placeholder="Hint inside the box, e.g. LAP-0231">`
      }
      <div class="fact"><label class="switch"><input type="checkbox" data-k="required" ${f.required ? 'checked' : ''}> Required</label><span class="sp"></span>
        <button type="button" class="btn" data-m="-1" ${i ? '' : 'disabled'} title="Move up">↑</button>
        <button type="button" class="btn" data-m="1" ${i < fields.length - 1 ? '' : 'disabled'} title="Move down">↓</button>
        <button type="button" class="btn danger" data-x title="Remove question">✕</button></div></div>`,
      )
      .join('')}</div>
      <button type="button" class="btn soft" data-add style="width:100%">${I('plus', 16)} Add a question</button><div class="preview"></div>`;
    preview();
  };
  box.addEventListener('input', e => {
    const el = e.target.closest('[data-k]');
    if (!el) return;
    const f = fields[+el.closest('.fld').dataset.i],
      k = el.dataset.k;
    if (k === 'required') f.required = el.checked;
    else if (k === 'options') f.options = el.value.split('\n');
    else f[k] = el.value;
    k === 'type' ? draw() : preview();
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const i = +b.closest('.fld')?.dataset.i;
    if (b.dataset.add !== undefined) {
      fields.push({ label: '', type: 'short_text', required: false, options: [] });
      draw();
      box.querySelector('.fld:last-child [data-k=label]').focus();
    } else if (b.dataset.m) {
      const j = i + +b.dataset.m;
      [fields[i], fields[j]] = [fields[j], fields[i]];
      draw();
    } else if (b.dataset.x !== undefined) {
      fields.splice(i, 1);
      draw();
    }
  });
  draw();
  return {
    get: () => {
      const bad = fields.find(f => f.label?.trim() && hasOpts(f.type) && f.options.filter(x => x.trim()).length < 2);
      if (bad) throw new Error(`"${bad.label}" needs at least two choices`);
      return get();
    },
  };
}

// one-off pop-up showing a temporary password with a copy button
function showTemp(title, u, pw) {
  const d = document.createElement('dialog');
  d.innerHTML = `<form method="dialog"><h2>${title}</h2><p class="muted small">Share these with ${esc(u.name)}. They were also emailed to ${esc(u.email)}. At first sign-in they must set their own password.</p>
    <div class="card" style="box-shadow:none"><div class="muted small">Email</div><b>${esc(u.email)}</b><div class="muted small" style="margin-top:8px">Temporary password</div><b class="mono" style="font-size:20px">${esc(pw)}</b></div>
    <p class="row"><button class="btn" type="button" id="cpw">${I('copy', 18)} Copy</button><button class="btn primary" value="ok">Done</button></p></form>`;
  document.body.append(d);
  d.showModal();
  d.onclose = () => d.remove();
  d.querySelector('#cpw').onclick = () =>
    navigator.clipboard
      .writeText(`ONE Desk sign-in\nEmail: ${u.email}\nTemporary password: ${pw}\n${location.origin}${location.pathname}#/login`)
      .then(() => toast('Copied'));
}

// Features of a campus admin (super admin only): ticked = they can use it; all ticked = a full admin
const featPick = (
  off = [],
) => `<div class="featwrap"><label>Features <small>(what this campus admin can see and use)</small></label><div class="featbox"><div class="feat-h"><label class="chk" style="margin:0"><input type="checkbox" id="featAll" ${off.length ? '' : 'checked'}> <b>All features</b></label>
  <span class="muted small" id="featN"></span></div><div class="muted small" style="margin:2px 0 8px">Untick what this admin should not see. Tickets, Home and their own profile always stay.</div>
  ${ADMIN_FEATURES.map(([k, l, d]) => `<label class="featrow"><input type="checkbox" name="feat" value="${k}" ${off.includes(k) ? '' : 'checked'}><span><b>${esc(l)}</b><small>${esc(d)}</small></span></label>`).join('')}</div></div>`;
const wireFeat = (root, roleSel) => {
  const box = root.querySelector('.featwrap'),
    boxes = [...root.querySelectorAll('[name=feat]')],
    all_ = root.querySelector('#featAll');
  const sync = () => {
    const on = boxes.filter(b => b.checked).length;
    all_.checked = on === boxes.length;
    all_.indeterminate = on > 0 && on < boxes.length;
    root.querySelector('#featN').textContent = on === boxes.length ? 'Full admin' : `Limited admin · ${on} of ${boxes.length}`;
  };
  all_.onchange = () => {
    boxes.forEach(b => {
      b.checked = all_.checked;
    });
    sync();
  };
  boxes.forEach(b => (b.onchange = sync));
  sync();
  const show = () => {
    box.hidden = roleSel && roleSel.value !== 'tenant_admin';
  };
  if (roleSel) roleSel.addEventListener('change', show);
  show();
};
const featOffOf = root => [...root.querySelectorAll('[name=feat]')].filter(b => !b.checked).map(b => b.value);
async function users(main, { sa }) {
  const rows = await api('/users'),
    me = S.me.user;
  const st = JSON.parse(sessionStorage.getItem('uf') || '{"tab":"all","q":""}');
  const canManage = u => sa || u.role === 'provider' || u.id === me.id;
  const roleName = r => ({ tenant_admin: 'Admin', provider: 'Provider' })[r] || r;
  const draw = () => {
    const q = st.q.toLowerCase(),
      list = rows.filter(
        u =>
          (st.tab === 'all' ? u.is_active : st.tab === 'inactive' ? !u.is_active : u.is_active && u.role === st.tab) &&
          (!q || `${u.name} ${u.email} ${u.phone || ''}`.toLowerCase().includes(q)),
      );
    const n = k => rows.filter(u => (k === 'all' ? u.is_active : k === 'inactive' ? !u.is_active : u.is_active && u.role === k)).length;
    main.innerHTML = `<div class="filters"><label class="search" style="margin:0">${I('search', 18)}<input id="uq" placeholder="Search name, email, phone…" value="${esc(st.q)}"></label>
      <button class="btn primary" id="add">${I('plus', 18)} Add person</button></div>
      <div class="tabs">${[
        ['all', 'All active'],
        ['tenant_admin', 'Admins'],
        ['provider', 'Providers'],
        ['inactive', 'Inactive'],
      ]
        .map(([k, l]) => `<button class="tab ${st.tab === k ? 'on' : ''}" data-t="${k}">${l} · ${n(k)}</button>`)
        .join('')}</div>
      <div class="tlist">${
        list
          .map(
            u => `<div class="trow ${u.is_active ? '' : 'dim'}" style="cursor:default;align-items:flex-start">
        <span class="avatar">${esc(
          u.name
            .split(' ')
            .map(w => w[0])
            .slice(0, 2)
            .join('')
            .toUpperCase(),
        )}</span>
        <div class="tm"><b>${esc(u.name)}${u.id === me.id ? ' <span class="muted small">(you)</span>' : ''}</b>
          <div class="sub"><span>${esc(u.email)}</span>${u.phone ? `·<span>${esc(u.phone)}</span>` : ''}</div>
          <div class="sub" style="margin-top:4px"><span class="pill ${u.role === 'tenant_admin' ? 'p-int' : 'c4'}">${roleName(u.role)}</span>
            ${
              u.role === 'tenant_admin'
                ? (off =>
                    off.length
                      ? `<span class="pill p-medium" title="Turned off: ${esc(
                          ADMIN_FEATURES.filter(x => off.includes(x[0]))
                            .map(x => x[1])
                            .join(', '),
                        )}">Limited · ${ADMIN_FEATURES.length - off.length} of ${ADMIN_FEATURES.length} features</span>`
                      : '<span class="pill p-low">All features</span>')(featuresOff(u))
                : ''
            }
            ${u.must_change_pw ? '<span class="pill p-medium">Must set password</span>' : ''}${!u.is_active ? '<span class="pill s-closed">Inactive</span>' : ''}
            ${u.campuses?.length > 1 ? `<span class="pill p-low" title="Works on these campuses of the tenant">${I('building', 12)} ${esc(u.campuses.join(' · '))}</span>` : u.home_code && u.home_code !== tenantObj()?.code ? `<span class="pill p-low" title="Home campus">${I('building', 12)} ${esc(u.home_code)}</span>` : ''}
            <span>${u.services ? I('grid', 13) + ' ' + esc(u.services) : u.is_active ? `<span style="color:var(--hold)">No services${u.campuses?.length > 1 ? ' here' : ''}</span>` : ''}</span>
            <span>· last sign-in ${u.last_login_at ? fmt(u.last_login_at) : 'never'}</span></div></div>
        ${
          canManage(u)
            ? `<div class="uact"><button class="btn soft" data-e="${u.id}">Edit</button>
          ${u.id !== me.id && u.is_active && (sa || !u.shared) ? `<button class="btn" data-r="${u.id}">Reset password</button>` : ''}
          ${u.id !== me.id && (sa || !u.shared) ? `<button class="btn ${u.is_active ? 'danger' : ''}" data-a="${u.id}">${u.is_active ? 'Deactivate' : 'Activate'}</button>` : ''}
          ${!sa && u.shared ? '<span class="muted small" style="max-width:180px">Also works on other campuses: the super admin switches them off or resets the password.</span>' : ''}</div>`
            : ''
        }
      </div>`,
          )
          .join('') || `<div class="empty card">${I('users', 40)}<p>No one here.</p></div>`
      }</div>`;
    main.querySelectorAll('[data-t]').forEach(
      b =>
        (b.onclick = () => {
          st.tab = b.dataset.t;
          save();
          draw();
        }),
    );
    $('#uq').oninput = e => {
      st.q = e.target.value;
      save();
      const pos = e.target.selectionStart;
      draw();
      $('#uq').focus();
      $('#uq').setSelectionRange(pos, pos);
    };
    $('#add').onclick = async () => {
      const sv = (await api('/services')).filter(s => s.is_active);
      dlg(
        `<h2>Add person</h2><label>Full name</label><input name="name" required><label>Email</label><input name="email" type="email" required>
      <label>Phone</label><input name="phone" type="tel"><label>Role</label><select name="role"><option value="provider">Service provider</option>${sa ? '<option value="tenant_admin">Campus admin</option>' : ''}</select>
      <label>Services <small>(the tickets they handle)</small></label>
      <div class="svcpick">${sv.map(s => `<label><input type="checkbox" name="svc" value="${s.id}"> ${esc(s.name)}</label>`).join('') || '<span class="muted small">No services yet. Add them under Services.</span>'}</div>
      ${sa ? featPick() : ''}
      <p class="muted small">They are emailed a welcome with their role, services, sign-in link and a temporary password.</p>`,
        async f => {
          const r = await api('/users', {
            method: 'POST',
            body: {
              ...formVals(f),
              svc: undefined,
              feat: undefined,
              service_ids: [...f.querySelectorAll('[name=svc]:checked')].map(x => x.value),
              ...(sa && f.role.value === 'tenant_admin' ? { features_off: featOffOf(f) } : {}),
            },
          });
          showTemp('Account created', formVals(f), r.temp_password);
          reload();
        },
      );
      if (sa) {
        const d = document.querySelector('dialog[open]');
        wireFeat(d, d.querySelector('[name=role]'));
      }
    };
    main.querySelectorAll('[data-e]').forEach(
      b =>
        (b.onclick = () => {
          const u = rows.find(x => x.id === b.dataset.e);
          dlg(
            `<h2>Edit ${esc(u.name)}</h2><label>Full name</label><input name="name" required value="${esc(u.name)}"><label>Email <small>(used to sign in)</small></label><input name="email" type="email" required value="${esc(u.email)}" ${!sa && u.shared ? 'readonly title="Works on other campuses too: the super admin changes the email"' : ''}>
        <label>Phone</label><input name="phone" type="tel" value="${esc(u.phone || '')}">
        ${u.id === me.id ? '<label>Current password <small>(only to change your email)</small></label><input name="current_password" type="password" autocomplete="current-password">' : ''}
        ${sa && u.id !== me.id ? `<label>Role</label><select name="role"><option value="provider" ${u.role === 'provider' ? 'selected' : ''}>Service provider</option><option value="tenant_admin" ${u.role === 'tenant_admin' ? 'selected' : ''}>Campus admin</option></select>${featPick(featuresOff(u))}` : ''}`,
            async f => {
              const body = { ...formVals(f), feat: undefined };
              if (sa && u.id !== me.id && f.role.value === 'tenant_admin') body.features_off = featOffOf(f);
              await api('/users/' + u.id, { method: 'PATCH', body });
              toast('Saved');
              reload();
            },
          );
          if (sa && u.id !== me.id) {
            const d = document.querySelector('dialog[open]');
            wireFeat(d, d.querySelector('[name=role]'));
          }
        }),
    );
    main.querySelectorAll('[data-r]').forEach(
      b =>
        (b.onclick = () => {
          const u = rows.find(x => x.id === b.dataset.r);
          dlg(
            `<h2>Reset password?</h2><p>${esc(u.name)} gets a new temporary password by email (it works for 14 days) and must set their own at next sign-in. Their old password stops working and they are signed out everywhere.</p>`,
            async () => {
              const r = await api(`/users/${u.id}/reset-password`, { method: 'POST' });
              showTemp('Password reset', u, r.temp_password);
              reload();
            },
            'Reset password',
          );
        }),
    );
    main.querySelectorAll('[data-a]').forEach(
      b =>
        (b.onclick = () => {
          const u = rows.find(x => x.id === b.dataset.a),
            on = !u.is_active;
          dlg(
            `<h2>${on ? 'Activate' : 'Deactivate'} ${esc(u.name)}?</h2><p class="muted">${on ? 'They can sign in again. Add them back to services under Services.' : 'They can no longer sign in and are removed from their services. Their ticket history stays.'}</p>`,
            async () => {
              await api('/users/' + u.id, { method: 'PATCH', body: { is_active: on ? 1 : 0 } });
              toast(on ? 'Activated' : 'Deactivated');
              reload();
            },
            on ? 'Activate' : 'Deactivate',
          );
        }),
    );
  };
  const save = () => sessionStorage.setItem('uf', JSON.stringify(st)),
    reload = () => users(main, { sa });
  draw();
}

function setOwnPassword() {
  document.body.className = 'console';
  botFor(null); // until the password is chosen nothing else of the desk is open, the help chat included
  app.innerHTML = `<div class="wrap hero" style="max-width:440px;padding-top:48px"><img class="logo" src="logo.png" alt="St. Mary's Rehabilitation University">
    <h1>Set your <span>new password</span></h1><p class="muted">Hi ${esc(S.me.user.name.split(' ')[0])}, you signed in with a temporary password. Choose your own to continue.</p>
    <form id="f" class="card"><label style="margin-top:0">Temporary password <small>(from the email we sent you)</small></label><input name="current" type="password" required autofocus autocomplete="current-password">
    <label>New password <small>(8+ characters, letters and numbers)</small></label><input name="password" type="password" required autocomplete="new-password">
    <label>Confirm new password</label><input name="confirm" type="password" required autocomplete="new-password">
    <div class="err" id="err"></div><p style="margin-bottom:0"><button class="btn dark big">Save and continue ${I('chev', 18)}</button></p></form>
    <p style="text-align:center"><a href="#" id="lo">Sign out</a></p></div>`;
  $('#lo').onclick = e => {
    e.preventDefault();
    logout();
  };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const v = formVals(e.target);
    try {
      if (v.password !== v.confirm) throw new Error('The two new passwords do not match');
      const r = await api('/me/password', { method: 'POST', body: { current: v.current, password: v.password } });
      if (r.token) {
        S.token = r.token;
        localStorage.setItem('tok', r.token);
      }
      S.me = null;
      toast('Password set. Your sign-in details were emailed to you.');
      route();
    } catch (er) {
      $('#err').textContent = er.message;
    }
  };
}

async function reports(main, { sa }) {
  const rd = sessionStorage.getItem('rd') || '30',
    custom = rd === 'custom',
    today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const rf = sessionStorage.getItem('rfrom') || today,
    rt = sessionStorage.getItem('rto') || today;
  // the super admin also sees the tenant of the campus in view: every campus, and each department added up across them
  const org = sa ? tenantObj()?.org_id : null;
  // filters: a provider on several campuses picks all of them or one; anyone picks one department (a reused one counts on every campus)
  const rc = S.multi ? sessionStorage.getItem('rcamp') || 'all' : '',
    rdp = sessionStorage.getItem('rdept') || '',
    one_ = rc && rc !== 'all' ? { tenant: rc } : {};
  const scope = (rc === 'all' ? '&campus=all' : '') + (rdp ? `&dept=${encodeURIComponent(rdp)}` : '');
  const depts = await api('/depts' + (rc === 'all' ? '?campus=all' : ''), one_).catch(() => []);
  // the tables below the cards use the cards' period and department, so they add up to the same numbers
  const gq = (custom ? `from=${rf}&to=${rt}` : 'days=' + rd) + (rdp ? `&dept=${encodeURIComponent(rdp)}` : '');
  const [r, g, gd] = await Promise.all([
    api('/reports?' + (custom ? `from=${rf}&to=${rt}` : 'days=' + rd) + scope, one_),
    sa ? api('/group/report?' + gq + (org ? `&org=${org}` : '')) : null,
    sa && org ? api(`/group/report/departments?org=${org}&` + gq) : null,
  ]);
  const c = r.counts || {},
    x = r.extra || {},
    dlabel = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
    // with the year when the range is not all in this year (Last 365 days: 1 Dec 2025 to 1 Dec 2026, not "1 Dec to 1 Dec")
    dlabelY = d =>
      new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
        ...(r.days.from.slice(0, 4) !== r.days.to.slice(0, 4) || r.days.to.slice(0, 4) !== String(new Date().getFullYear()) ? { year: 'numeric' } : {}),
      });
  // every day in the range (weeks when the range is long), with tickets raised and closed
  const days = [];
  for (let d = new Date(r.days.from + 'T00:00:00Z'), e = new Date(r.days.to + 'T00:00:00Z'); d <= e && days.length < 400; d.setUTCDate(d.getUTCDate() + 1))
    days.push(d.toISOString().slice(0, 10));
  const rm = Object.fromEntries(r.daily.map(v => [v.d, v.c])),
    cm = Object.fromEntries((r.daily_closed || []).map(v => [v.d, v.c])),
    step = days.length > 45 ? 7 : 1;
  const pts = [];
  for (let i = 0; i < days.length; i += step) {
    const sl = days.slice(i, i + step);
    pts.push({ label: dlabel(sl[0]), raised: sl.reduce((a, d) => a + (rm[d] || 0), 0), closed: sl.reduce((a, d) => a + (cm[d] || 0), 0) });
  }
  const chart = () => {
    const W = 720,
      H = 220,
      pl = 30,
      pb = 26,
      pt = 10,
      max = Math.max(1, ...pts.flatMap(p => [p.raised, p.closed])),
      gw = (W - pl - 8) / Math.max(1, pts.length),
      bw = Math.max(2, Math.min(18, gw * 0.36)),
      Y = v => pt + (H - pt - pb) * (1 - v / max);
    const every = Math.ceil(pts.length / 10),
      ticks = [...new Set([0, Math.ceil(max / 2), max])];
    return `<svg viewBox="0 0 ${W} ${H}" class="rchart" role="img" aria-label="Tickets raised and closed per ${step === 7 ? 'week' : 'day'}">${ticks.map(v => `<line x1="${pl}" x2="${W - 8}" y1="${Y(v)}" y2="${Y(v)}" class="g"/><text x="${pl - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`).join('')}
      ${pts
        .map((p, i) => {
          const cx = pl + gw * i + gw / 2;
          return `${p.raised ? `<rect x="${cx - bw - 1}" y="${Y(p.raised)}" width="${bw}" height="${H - pb - Y(p.raised)}" rx="2" fill="var(--accent)"><title>${p.label}: ${p.raised} raised</title></rect>` : ''}${p.closed ? `<rect x="${cx + 1}" y="${Y(p.closed)}" width="${bw}" height="${H - pb - Y(p.closed)}" rx="2" fill="var(--st-closed)"><title>${p.label}: ${p.closed} closed</title></rect>` : ''}${i % every === 0 ? `<text x="${cx}" y="${H - 8}" text-anchor="middle">${p.label}</text>` : ''}`;
        })
        .join('')}</svg>
      <div class="flegend"><span><i style="background:var(--accent)"></i>Raised</span><span><i style="background:var(--st-closed)"></i>Closed</span>${step === 7 ? '<span class="muted">per week</span>' : ''}</div>`;
  };
  const hb = (rows, color) => {
    const max = Math.max(1, ...rows.map(v => v[1]));
    return rows.some(v => v[1])
      ? rows
          .map(
            ([l, v, col]) =>
              `<div class="hbar"><span>${l}</span><div><i style="width:${(100 * v) / max}%;background:${col || color}"></i></div><b>${v}</b></div>`,
          )
          .join('')
      : '<p class="muted small">No tickets in this period.</p>';
  };
  const pr = Object.fromEntries(r.by_priority.map(v => [v.k, v.c])),
    ag = Object.fromEntries(r.aging.map(v => [v.k, v.c]));
  const kpi = (label, val, sub = '', hot = false, ic = 'ticket') =>
    `<div class="kpi2"><span class="kl">${tile(ic, 14)}${label}</span><b class="${hot ? 'hot' : ''}">${val}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const pct = v => (v == null ? '—' : v + '%');
  // the campus and department tables: the same counts, period and department as the cards (a campus's row = its cards)
  const GK = ['raised', 'closed', 'open', 'in_progress', 'hold', 'queued', 'overdue'],
    gsum = rows => Object.fromEntries(GK.map(k => [k, rows.reduce((a, v) => a + (v[k] || 0), 0)])),
    ghead = first =>
      `<tr><th>${first}</th><th>Raised</th><th>Closed</th><th>Open</th><th>In progress</th><th>On hold</th><th>In queue</th><th>Overdue</th></tr>`,
    grow = (label, v, attrs = '', tdAttrs = '') =>
      `<tr ${attrs}><td ${tdAttrs}>${label}</td>${GK.map(k => `<td class="${k === 'overdue' && v[k] > 0 ? 'hot' : ''}">${v[k] || 0}</td>`).join('')}</tr>`,
    gnote = `Raised and Closed: ${dlabelY(r.days.from)} to ${dlabelY(r.days.to)}${rdp ? ', the department picked' : ''}. Open, in progress, on hold, in queue and overdue: as of now`;
  main.innerHTML = `<div class="repp">
    <div class="rep-h"><div class="filters rfil" style="margin:0"><select id="rd" aria-label="Period">${[7, 30, 90, 365].map(d => `<option value="${d}" ${String(d) === rd ? 'selected' : ''}>Last ${d} days</option>`).join('')}<option value="custom" ${custom ? 'selected' : ''}>Custom dates…</option></select>
      ${
        S.multi
          ? `<select id="rcamp" aria-label="Campus"><option value="all">All my campuses</option>${S.work
              .map(id => S.me.tenants.find(t => t.id === id))
              .filter(Boolean)
              .map(t => `<option value="${t.id}" ${rc === t.id ? 'selected' : ''}>${esc(t.code)}</option>`)
              .join('')}</select>`
          : ''
      }
      ${depts.length > 1 || rdp ? `<select id="rdept" aria-label="Department"><option value="">All ${sa || S.me.user.role === 'tenant_admin' ? '' : 'my '}departments</option>${depts.map(d => `<option value="${esc(d.key)}" ${rdp === d.key ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>` : ''}
      ${custom ? `<label class="dfield">From<input type="date" id="rfrom" value="${rf}" max="${today}"></label><label class="dfield">To<input type="date" id="rto" value="${rt}" max="${today}"></label><button class="btn primary" id="rgo">Show</button>` : ''}</div>
      <button class="btn" id="rcsv">${I('download', 16)}Export CSV</button></div>
    <div class="muted small">Tickets raised from <b>${dlabelY(r.days.from)}</b> to <b>${dlabelY(r.days.to)}</b>. Open, on hold and overdue are as of now.</div>
    ${(() => {
      // where every ticket raised in the period is now: these add up to Raised, so none looks missing between Raised and Closed
      const rn = r.raised_now || {},
        parts = [
          ['closed', 'closed'],
          ['rejected', 'rejected'],
          ['open', 'open'],
          ['in_progress', 'in progress'],
          ['hold', 'on hold'],
          ['queued', 'in queue'],
        ].filter(([k]) => rn[k]);
      const total = parts.reduce((a, [k]) => a + rn[k], 0);
      return total
        ? `<div class="rep-now small"><b>Where the ${total} raised ticket${total === 1 ? ' is' : 's are'} now:</b> ${parts.map(([k, l]) => `<span class="rn-${k}">${rn[k]} ${l}</span>`).join(' · ')}${rn.joined ? `<span class="muted"> · plus ${rn.joined} same-day duplicate report${rn.joined === 1 ? '' : 's'} joined into another ticket (counted there, not again)</span>` : ''}. <span class="muted">Closed above counts tickets closed in the period, including ones raised before it.</span></div>`
        : '';
    })()}
    <div class="card kpis2">${kpi('Raised', c.created_period || 0, `${r.affected ?? 0} people affected`, false, 'ticket')}${kpi('Closed', c.closed_period || 0, c.created_period ? `${Math.round((100 * (c.closed_period || 0)) / c.created_period)}% of raised` : '', false, 'ccheck')}
      ${kpi('Closed on time', pct(c.closed_period ? c.on_time_pct : null), 'before the due time', false, 'shield')}${kpi('Avg time to close', c.avg_hours == null ? '—' : c.avg_hours + ' h', 'hold time not counted', false, 'clock')}
      ${kpi('Overdue now', c.overdue || 0, 'past the SLA due time', c.overdue > 0, 'calert')}${kpi('Reopened', x.reopened || 0, 'by the requester or staff', false, 'history')}${kpi('Escalated', x.escalated || 0, 'missed their target', false, 'bell')}${kpi('In queue', c.queued || 0, 'waiting for their day', false, 'users')}</div>
    <div class="card"><b>Raised and closed</b>${pts.some(p => p.raised || p.closed) ? chart() : '<p class="muted small">No tickets in this period.</p>'}</div>
    <div class="two"><div class="card"><b>By priority</b>${hb(['critical', 'high', 'medium', 'low'].map(k => [cap(k), pr[k] || 0, `var(--pr-${k})`]))}</div>
      <div class="card"><b>Age of open tickets</b><div class="muted small">Open, in progress and on hold, by how long ago they were raised</div>${hb(
        [
          ['Under 1 day', ag['<1d'] || 0],
          ['1 to 3 days', ag['1-3d'] || 0],
          ['3 to 7 days', ag['3-7d'] || 0, 'var(--st-hold)'],
          ['Over 7 days', ag['7d+'] || 0, 'var(--st-overdue)'],
        ],
        'var(--accent)',
      )}</div></div>
    <div class="card"><b>By service</b><div class="muted small">Tickets raised in this period, and where they stand now</div><div class="tblbox"><table class="rtable"><thead><tr><th>Service</th><th>Raised</th><th>Open</th><th>In progress</th><th>On hold</th><th>Closed</th><th>Rejected</th><th>Overdue</th><th>On time</th><th>Avg hours</th></tr></thead><tbody>
      ${r.by_service.map(s2 => `<tr><td><b>${esc(s2.name)}</b></td><td>${s2.raised ?? ''}</td><td>${s2.open}</td><td>${s2.in_progress || 0}</td><td>${s2.hold}</td><td>${s2.closed}</td><td>${s2.rejected}</td><td class="${s2.overdue > 0 ? 'hot' : ''}">${s2.overdue}</td><td>${pct(s2.on_time_pct)}</td><td>${s2.avg_hours ?? '—'}</td></tr>`).join('') || '<tr><td colspan="10" class="muted">No tickets in this period.</td></tr>'}</tbody></table></div></div>
    <div class="card" id="dlb"></div><div class="card" id="lb"></div>
    ${
      r.by_location?.length
        ? `<div class="card"><b>People affected by place</b><div class="muted small">Everyone who reported a ticket raised in this period, per service and location</div><div class="tblbox"><table class="rtable"><thead><tr><th>Service</th><th>Location</th><th>Tickets</th><th>People affected</th></tr></thead><tbody>
      ${r.by_location.map(v => `<tr><td>${esc(v.service)}</td><td>${esc(v.location)}</td><td>${v.tickets}</td><td><b>${v.affected}</b></td></tr>`).join('')}</tbody></table></div></div>`
        : ''
    }
    ${g ? `<div class="card"><b>All campuses${org ? ` · ${esc(tenantObj()?.org_name || '')}` : ''}</b><div class="muted small">${gnote}. The row for ${esc(tenantObj()?.code || 'this campus')} is the cards above.</div><div class="tblbox"><table class="rtable"><thead>${ghead('Campus')}</thead><tbody>${g.map(t => grow(`<b>${esc(t.name)}</b>`, t, t.id === S.tenant ? 'class="rep-me"' : '')).join('')}</tbody><tfoot>${grow('<b>Total</b>', gsum(g), 'class="rep-tot"')}</tfoot></table></div></div>` : ''}
    ${
      gd?.length
        ? `<div class="card"><b>By department · all campuses</b><div class="muted small">${gnote}. A department reused on several campuses adds up; tap one for each campus. The total equals the All campuses total.</div><div class="tblbox"><table class="rtable"><thead>${ghead('Department')}</thead><tbody>
      ${gd
        .map(
          (d, i) =>
            grow(
              `<b>${esc(d.name)}</b> <span class="muted small">${d.campuses.length} campus${d.campuses.length === 1 ? '' : 'es'}</span>`,
              d,
              `class="gd-row" data-gd="${i}" style="cursor:pointer"`,
            ) + d.campuses.map(c => grow(esc(c.campus), c, `class="gd-sub" data-gds="${i}" hidden`, 'style="padding-left:24px"')).join(''),
        )
        .join('')}</tbody><tfoot>${grow('<b>Total</b>', gsum(gd), 'class="rep-tot"')}</tfoot></table></div></div>`
        : ''
    }</div>`;
  main.querySelectorAll('[data-gd]').forEach(
    tr =>
      (tr.onclick = () =>
        main.querySelectorAll(`[data-gds="${tr.dataset.gd}"]`).forEach(x => {
          x.hidden = !x.hidden;
        })),
  );
  api('/fair').then(f => {
    if ($('#dlb')) $('#dlb').innerHTML = deptBoard(f);
    if ($('#lb')) wireFairBoard($('#lb'), f);
  });
  $('#rd').onchange = e => {
    sessionStorage.setItem('rd', e.target.value);
    reports(main, { sa });
  };
  if ($('#rcamp'))
    $('#rcamp').onchange = e => {
      sessionStorage.setItem('rcamp', e.target.value);
      reports(main, { sa });
    };
  if ($('#rdept'))
    $('#rdept').onchange = e => {
      sessionStorage.setItem('rdept', e.target.value);
      reports(main, { sa });
    };
  $('#rcsv').onclick = () => {
    const cell = v => {
        const x = String(v ?? '');
        return `"${(/^[=+\-@\t\r]/.test(x) ? "'" + x : x).replace(/"/g, '""')}"`;
      },
      cols = ['name', 'raised', 'open', 'in_progress', 'hold', 'closed', 'rejected', 'overdue', 'on_time_pct', 'avg_hours'];
    const csv = [
      `"Report","${r.days.from} to ${r.days.to}"`,
      '',
      ['Service', 'Raised', 'Open', 'In progress', 'On hold', 'Closed', 'Rejected', 'Overdue', 'On time %', 'Avg hours to close'].map(cell).join(','),
      ...r.by_service.map(s2 => cols.map(k => cell(s2[k])).join(',')),
      '',
      ['Day', 'Raised', 'Closed'].map(cell).join(','),
      ...days.map(d => [d, rm[d] || 0, cm[d] || 0].map(cell).join(',')),
    ].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `report-${r.days.from}-to-${r.days.to}.csv`;
    a.click();
  };
  if (custom)
    $('#rgo').onclick = () => {
      const f = $('#rfrom').value,
        t = $('#rto').value;
      if (!f || !t) return toast('Pick both dates');
      if (f > t) return toast('From must be on or before To');
      sessionStorage.setItem('rfrom', f);
      sessionStorage.setItem('rto', t);
      reports(main, { sa });
    };
}

// Audit: who did what and when, in words (names, not ids), newest first, with a search
const AUDIT_WORDS = {
  create: 'created',
  update: 'changed',
  delete: 'deleted',
  members: 'team members changed',
  reset_password: 'password reset',
  password_changed: 'changed their password',
  file_add: 'file added',
  file_remove: 'file removed',
  reuse: 'reused from another campus',
  split: 'split',
  join: 'joined into another',
  service: 'department settings changed',
};
const AUDIT_THINGS = { service: 'Department', user: 'Person', ticket: 'Ticket', notice: 'Notice', sla: 'SLA', food: 'Food', fair: 'Fair score' };
const AUDIT_ONE = { provision: 'Set up from the setup file', setting_change: 'Setting changed', backup_now: 'Backup taken', key_replace: 'Key replaced' };
const AUDIT_KEYS = { user_ids: 'People', user_id: 'Person', codes: 'Departments', from: 'From', to: 'To', added: 'Added', removed: 'Removed' };
const auditTitle = a => {
  if (AUDIT_ONE[a.action]) return AUDIT_ONE[a.action];
  const [thing, verb] = String(a.action || '').split('.');
  if (!verb) return cap(String(a.action || '').replace(/_/g, ' '));
  return `${AUDIT_THINGS[thing] || cap(thing.replace(/_/g, ' '))} ${AUDIT_WORDS[verb] || verb.replace(/_/g, ' ')}`;
};
const auditDetails = a => {
  let m;
  try {
    m = JSON.parse(a.meta || 'null');
  } catch {
    return a.meta ? [esc(String(a.meta).slice(0, 200))] : [];
  }
  if (!m || typeof m !== 'object') return m == null ? [] : [esc(String(m))];
  const nm = v => (typeof v === 'string' && a.names?.[v] ? a.names[v] : v),
    val = v =>
      Array.isArray(v)
        ? v.length
          ? v
              .map(x => esc(String(nm(x)).slice(0, 60)))
              .slice(0, 8)
              .join(', ') + (v.length > 8 ? ` +${v.length - 8} more` : '')
          : 'none'
        : v && typeof v === 'object'
          ? esc(JSON.stringify(v).slice(0, 120))
          : esc(String(nm(v)).slice(0, 120));
  return Object.entries(m).map(([k, v]) => `<span class="au-k">${esc(AUDIT_KEYS[k] || cap(k.replace(/_ids?$/, '').replace(/_/g, ' ')))}</span> ${val(v)}`);
};
async function auditPage(main) {
  const rows = await api('/audit');
  const draw = q => {
    const qq = q.trim().toLowerCase(),
      list = qq ? rows.filter(a => [a.actor, auditTitle(a), a.meta, ...Object.values(a.names || {})].join(' ').toLowerCase().includes(qq)) : rows;
    $('#aulist').innerHTML =
      list
        .map(a => {
          const subj = a.entity_id && a.names?.[a.entity_id];
          return `<li class="au-row"><div class="au-h"><b>${esc(auditTitle(a))}</b>${subj ? `<span class="au-s">${esc(subj)}</span>` : ''}</div>
        <div class="au-m muted small">${esc(a.actor || 'System')} · ${fmt(a.created_at)}</div>${(() => {
          const d = auditDetails(a);
          return d.length ? `<div class="au-d small">${d.map(x => `<span>${x}</span>`).join('')}</div>` : '';
        })()}</li>`;
        })
        .join('') || '<li class="muted au-none">Nothing matches.</li>';
  };
  main.innerHTML = `<p class="muted small" style="margin-top:0">The last 200 changes on this campus: who made them and when.</p>
    <div class="search au-q">${I('search', 18)}<input id="auq" placeholder="Search by person, change or name" aria-label="Search the audit log"></div>
    <ul class="au-list card" id="aulist"></ul>`;
  draw('');
  $('#auq').oninput = e => draw(e.target.value);
}

async function tenants(main) {
  // Tenants (organisations) and their campuses. People of a tenant can be put on teams in any of its campuses.
  const [orgs, me] = await Promise.all([api('/orgs'), api('/me')]);
  S.me.tenants = me.tenants;
  const list = me.tenants;
  const featCell = t => {
    const off = campusOff(t);
    return off.length
      ? `<span class="pill p-medium" title="Switched off: ${esc(
          CAMPUS_FEATURES.filter(f => off.includes(f[0]))
            .map(f => f[1])
            .join(', '),
        )}">${CAMPUS_FEATURES.length - off.length} of ${CAMPUS_FEATURES.length} on</span>`
      : '<span class="pill p-low">All on</span>';
  };
  const campusRows = cs =>
    cs
      .map(
        t => `<tr class="${t.is_active ? '' : 'dim'}"><td class="mono">${esc(t.code)}</td><td>${esc(t.name)}</td><td><a href="#/d/${t.slug}" target="_blank">/d/${esc(t.slug)}</a></td><td>${t.reopen_window_days}</td>
    <td>${featCell(t)}</td><td style="white-space:nowrap"><button class="btn soft" data-feat="${t.id}">${I('settings', 15)} Features</button> ${orgs.length > 1 ? `<button class="btn" data-move="${t.id}">Move</button> ` : ''}<button class="btn" data-t="${t.id}" data-a="${t.is_active ? 0 : 1}">${t.is_active ? 'Deactivate' : 'Activate'}</button></td></tr>`,
      )
      .join('');
  main.innerHTML = `<p class="muted" style="margin-top:0">A <b>tenant</b> is an organisation; its <b>campuses</b> each have their own portal, departments, campus admins and reports. The people of a tenant can be put on teams in any of its campuses.</p>
    <p><button class="btn primary" id="addorg">${I('plus', 16)} New tenant</button></p>
    ${orgs
      .map(
        o => `<div class="card tn-org"><div class="tn-orgh"><div><b>${esc(o.name)}</b> <span class="mono muted small">${esc(o.code)}</span><div class="muted small">${o.campuses.length} campus${o.campuses.length === 1 ? '' : 'es'}</div></div>
      <span class="sp"></span><button class="btn soft" data-ren="${o.id}">Rename</button><button class="btn primary" data-addc="${o.id}">${I('plus', 16)} New campus</button></div>
      ${o.campuses.length ? `<div class="tblbox keep tn-tbl"><table><tr><th>Code</th><th>Name</th><th>Portal</th><th>Reopen days</th><th>Features</th><th></th></tr>${campusRows(o.campuses)}</table></div>` : '<p class="muted small">No campuses yet.</p>'}</div>`,
      )
      .join('')}
    <p class="muted">To add a campus admin, switch to the campus (top right), then People → Add person → Campus admin. To reuse a campus's departments on another, use New campus, or Services → Reuse departments.</p>
    <div class="card"><b>Same-day duplicate reports</b><div class="muted small">When people report the same problem at the same place on the same day, later reports join the first ticket.</div>
      <label>When a report matches today's ticket</label><select id="mm"><option value="silent">Add it to that ticket automatically</option><option value="confirm">Ask the person "Same issue?" first</option></select></div>`;
  api('/merge-mode').then(m => {
    $('#mm').value = m.mode;
  });
  $('#mm').onchange = async e => {
    try {
      await api('/merge-mode', { method: 'PUT', body: { mode: e.target.value } });
      toast('Saved');
    } catch (er) {
      toast(er.message);
    }
  };
  $('#addorg').onclick = () =>
    dlg(
      `<h2>New tenant</h2><p class="muted small" style="margin-top:0">An organisation, e.g. a university. Add its campuses next.</p><label>Code</label><input name="code" required placeholder="SMRU" maxlength="10"><label>Name</label><input name="name" required placeholder="St. Mary's Rehabilitation University">`,
      async f => {
        await api('/orgs', { method: 'POST', body: formVals(f) });
        toast('Tenant added');
        tenants(main);
      },
    );
  main.querySelectorAll('[data-ren]').forEach(
    b =>
      (b.onclick = () => {
        const o = orgs.find(x => x.id === b.dataset.ren);
        dlg(`<h2>Rename tenant</h2><label>Name</label><input name="name" required value="${esc(o.name)}">`, async f => {
          await api('/orgs/' + o.id, { method: 'PATCH', body: formVals(f) });
          toast('Saved');
          tenants(main);
        });
      }),
  );
  // a new campus in a tenant, optionally starting with departments reused from one of its campuses (their people are picked per campus)
  main.querySelectorAll('[data-addc]').forEach(
    b =>
      (b.onclick = () => {
        const o = orgs.find(x => x.id === b.dataset.addc);
        const d = dlg(
          `<h2>New campus · ${esc(o.name)}</h2><label>Code</label><input name="code" required placeholder="HYD" maxlength="10"><label>Name</label><input name="name" required placeholder="${esc(o.name)} - Hyderabad">
      <label>Slug (URL)</label><input name="slug" required placeholder="hyd"><label>Reopen window days</label><input name="reopen_window_days" type="number" value="7">
      ${o.campuses.length ? `<label>Departments</label><select name="copy_from"><option value="">Start empty</option>${o.campuses.map(c => `<option value="${c.id}">Reuse from ${esc(c.name)}</option>`).join('')}</select><div id="dpk"></div>` : ''}`,
          async f => {
            const ids = [...f.querySelectorAll('[name=dsv]:checked')].map(x => x.value),
              v = formVals(f);
            const t = await api('/tenants', {
              method: 'POST',
              body: {
                code: v.code,
                name: v.name,
                slug: v.slug,
                reopen_window_days: v.reopen_window_days,
                org_id: o.id,
                ...(v.copy_from && ids.length ? { copy_from: v.copy_from, service_ids: ids } : {}),
              },
            });
            toast(ids.length ? `Campus added with ${ids.length} department${ids.length === 1 ? '' : 's'}: pick their people under Services` : 'Campus added');
            S.tenant = t.id;
            S.me = null;
            route();
          },
          'Add campus',
        );
        const cf = d.querySelector('[name=copy_from]');
        if (cf) cf.onchange = () => deptPicker(d.querySelector('#dpk'), cf.value);
      }),
  );
  main.querySelectorAll('[data-move]').forEach(
    b =>
      (b.onclick = () => {
        const t = list.find(x => x.id === b.dataset.move);
        dlg(
          `<h2>Move ${esc(t.name)}</h2><p class="muted small" style="margin-top:0">The campus and the people whose home campus it is move to the other tenant.</p><label>Tenant</label><select name="org_id">${orgs.map(o => `<option value="${o.id}" ${o.id === t.org_id ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>`,
          async f => {
            await api('/tenants/' + t.id, { method: 'PATCH', body: { org_id: f.org_id.value } });
            toast('Moved');
            S.me = null;
            tenants(main);
          },
          'Move',
        );
      }),
  );
  main.querySelectorAll('[data-t]').forEach(
    b =>
      (b.onclick = () => {
        const off = b.dataset.a === '0',
          nm = list.find(x => x.id === b.dataset.t)?.name || 'this campus';
        dlg(
          `<h2>${off ? 'Deactivate' : 'Activate'} ${esc(nm)}?</h2><p class="muted">${off ? 'Its portal closes: nobody can raise or track a ticket there, and its staff cannot work tickets, until you activate it again. Nothing is deleted.' : 'Its portal opens again and its staff can work tickets.'}</p>`,
          async () => {
            await api('/tenants/' + b.dataset.t, { method: 'PATCH', body: { is_active: Number(b.dataset.a) } });
            toast(off ? 'Campus deactivated' : 'Campus activated');
            tenants(main);
          },
          off ? 'Deactivate' : 'Activate',
        );
      }),
  );
  // switch whole parts of the app on or off for one campus (Canteen, Notice board, Policies, Mail desk: off until turned on)
  main.querySelectorAll('[data-feat]').forEach(
    b =>
      (b.onclick = () => {
        const t = list.find(x => x.id === b.dataset.feat),
          off = campusOff(t);
        dlg(
          `<h2>Features · ${esc(t.name)}</h2><p class="muted small" style="margin-top:0">Switch on what this campus uses and off what it doesn't. Switched off, it disappears for requesters, staff and admins of this campus; nothing is deleted, and switching it back on brings everything back.</p>
      ${CAMPUS_FEATURES.map(([k, l, d]) => `<label class="cfrow"><span><b>${esc(l)}</b><small>${esc(d)}</small></span><input type="checkbox" class="tgl" name="cf" value="${k}" ${off.includes(k) ? '' : 'checked'} role="switch"></label>`).join('')}`,
          async f => {
            const cf = [...f.querySelectorAll('[name=cf]')];
            await api('/tenants/' + t.id, {
              method: 'PATCH',
              body: { features_off: cf.filter(x => !x.checked).map(x => x.value), features_on: cf.filter(x => x.checked).map(x => x.value) },
            });
            toast('Saved for ' + t.name);
            S.me = null;
            S.foodFor = S.canteenFor = S.mailFor = null;
            await route();
          },
        );
      }),
  ); // the Mail tab and the others are asked for again
}
// the main departments of a campus as checkboxes (to reuse them on another campus); their sub-teams come with them
async function deptPicker(box, fromId, taken = []) {
  if (!fromId) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = '<p class="muted small">Loading…</p>';
  const svcs = (await api('/services', { tenant: fromId })).filter(x => !x.parent_id);
  box.innerHTML = svcs.length
    ? `<div class="svcpick">${svcs.map(x => `<label><input type="checkbox" name="dsv" value="${x.id}" ${taken.includes(x.code) ? 'disabled' : 'checked'}> ${esc(x.name)} <span class="mono muted small">${esc(x.code)}</span>${taken.includes(x.code) ? ' <span class="muted small">(already here)</span>' : ''}</label>`).join('')}</div>
    <p class="muted small">Copied: form, SLA targets, hours and sub-teams. Not copied: the people and escalation person (pick this campus's own under Services).</p>`
    : '<p class="muted small">That campus has no departments yet.</p>';
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
async function slaPage(main) {
  const dept = sessionStorage.getItem('slaDept') || '';
  const [c, fair, svcs] = await Promise.all([api('/sla'), api('/fair'), api('/services')]);
  const dc = dept && svcs.some(x => x.id === dept) ? await api('/sla/service/' + dept) : null;
  const rRow = (
    r = { label: '', hours: 8 },
  ) => `<div class="row hr" style="margin-top:8px;align-items:center"><input type="hidden" name="hk" value="${esc(r.key || '')}"><input name="hl" value="${esc(r.label)}" placeholder="e.g. Waiting for parts" style="flex:3">
    <input name="hh" type="number" min="1" value="${r.hours}" style="flex:1;min-width:80px" title="Hold limit in working hours"><button type="button" class="btn danger" data-rm style="flex:0 0 auto;min-width:0">✕</button></div>`;
  const badge = (n, cls) => `<span class="pill ${cls}" style="flex:0 0 52px;text-align:center">${n > 0 ? '+' : ''}${n}</span>`;
  const picker = `<div class="card" style="margin:0 0 14px"><label style="margin-top:0">Settings for</label><select id="dpick"><option value="">Whole campus (default for every department)</option>
    ${svcs
      .filter(x => x.is_active)
      .map(x => `<option value="${esc(x.id)}" ${dc?.id === x.id ? 'selected' : ''}>${x.parent_id ? '— ' : ''}${esc(x.name)}</option>`)
      .join('')}</select>
    <div class="muted small" style="margin-top:6px">${dc ? `Only <b>${esc(dc.name)}</b>. Anything left empty or set to “same as campus” follows the campus settings${dc.parent ? ` (or ${esc(dc.parent)}'s)` : ''}.` : 'Each department can have its own working hours, time to close and escalation. Pick one to change it.'}</div></div>`;
  const deptForm =
    dc &&
    `<form id="df" class="card" style="margin:0" novalidate>
    <b>Working hours · ${esc(dc.name)}</b><div class="muted small">The SLA clock for this department only runs inside its own window.</div>
    <label class="switch" style="margin-top:10px"><input type="checkbox" name="own" ${dc.own_hours ? '' : 'checked'}> Same as ${dc.inherited_from ? esc(dc.inherited_from) : 'campus'}</label>
    <fieldset id="dh" style="border:0;padding:0;margin:0" ${dc.own_hours ? '' : 'disabled'}>
    <div class="row"><div><label>Starts</label><input type="time" name="work_start" value="${dc.work_start}"></div><div><label>Ends</label><input type="time" name="work_end" value="${dc.work_end}"></div></div>
    <label>Working days</label><div class="daypick">${DAYS.map((d, i) => `<label class="daychip ${dc.work_days.includes(i) ? 'on' : ''}" style="margin:0"><input type="checkbox" name="wd" value="${i}" ${dc.work_days.includes(i) ? 'checked' : ''} hidden>${d}</label>`).join('')}</div></fieldset>
    <b style="display:block;margin-top:18px">Time to close, by priority</b><div class="muted small">Working hours. Empty = the campus target (shown faintly).</div>
    <div class="prow">${['critical', 'high', 'medium', 'low'].map(p => `<div><label style="text-transform:capitalize">${p}</label><input type="number" min="1" name="t_${p}" value="${dc.targets[p] || ''}" placeholder="${dc.base_targets[p] || ''}"><div class="muted small" data-d="${p}"></div></div>`).join('')}</div>
    <b style="display:block;margin-top:18px">Escalation</b><div class="muted small">Working hours past the target before the ticket goes to this department's escalation officers. Empty = ${dc.base_escalate_after_hours != null ? `${dc.base_escalate_after_hours} h (${esc(dc.parent)})` : `the campus's ${dc.campus_escalate_after_days} working day${dc.campus_escalate_after_days == 1 ? '' : 's'}`}.</div>
    <div class="row"><div><label>Escalate after <small>(working hours; 0 = as soon as it's missed)</small></label><input type="number" name="esc_h" min="0" max="2000" step="0.5" value="${dc.escalate_after_hours ?? ''}" placeholder="${dc.base_escalate_after_hours ?? ''}"></div>
      <div><label>Escalate holds past their limit</label><select name="esc_holds"><option value="">Same as campus (${dc.base_escalate_holds ? 'yes' : 'no'})</option><option value="1" ${dc.escalate_holds === 1 ? 'selected' : ''}>Yes</option><option value="0" ${dc.escalate_holds === 0 ? 'selected' : ''}>No</option></select></div></div>
    <div class="muted small" style="margin-top:14px">Daily ticket limits and hold reasons are the same for the whole campus. New targets apply to new tickets.</div>
    <div class="err" id="err"></div><p style="margin-bottom:0"><button class="btn primary big">Save ${esc(dc.name)} settings</button></p></form>`;
  main.innerHTML = `<div class="two"><div>${picker}${
    deptForm ||
    `<form id="sf" class="card" style="margin:0" novalidate>
    <b>Working hours</b><div class="muted small">The SLA clock only runs inside this window. Evenings, nights and days off don't count.</div>
    <div class="row"><div><label>Starts</label><input type="time" name="work_start" value="${c.work_start}"></div><div><label>Ends</label><input type="time" name="work_end" value="${c.work_end}"></div></div>
    <label>Working days</label><div class="daypick">${DAYS.map((d, i) => `<label class="daychip ${c.work_days.includes(i) ? 'on' : ''}" style="margin:0"><input type="checkbox" name="wd" value="${i}" ${c.work_days.includes(i) ? 'checked' : ''} hidden>${d}</label>`).join('')}</div>
    <b style="display:block;margin-top:18px">Time to close, by priority</b><div class="muted small">In working hours. Requestor tickets start as Medium; providers can change the priority.</div>
    <div class="prow">${['critical', 'high', 'medium', 'low'].map(p => `<div><label style="text-transform:capitalize">${p}</label><input type="number" min="1" name="t_${p}" value="${c.targets[p] || ''}"><div class="muted small" data-d="${p}"></div></div>`).join('')}</div>
    <b style="display:block;margin-top:18px">Escalation</b><div class="muted small">A ticket goes to the service's providers first. If it misses its target by this many working days, it moves to the service's escalation person and the requestor is told.</div>
    <div class="row" style="align-items:end"><div><label>Escalate after <small>(working days past the target; 0 = as soon as it's missed)</small></label><input type="number" name="esc_days" min="0" max="60" step="0.5" value="${c.escalate_after_days}"></div></div>
    <label class="switch" style="margin-top:10px"><input type="checkbox" name="esc_holds" ${c.escalate_holds ? 'checked' : ''}> Also escalate holds that run past their limit</label>
    <b style="display:block;margin-top:18px">Daily ticket limit, per email</b><div class="muted small">How many tickets one email address can raise in a day on the public form. Past it, the requestor is told when they can raise the next one. Tickets entered by staff don't count.</div>
    <div class="prow">${Object.entries(c.daily_limits)
      .map(([k, v]) => `<div><label style="text-transform:capitalize">${k}</label><input type="number" min="1" max="100" name="dl_${k}" value="${v}"></div>`)
      .join('')}</div>
    <b style="display:block;margin-top:18px">Hold reasons — each with its own hold SLA</b><div class="muted small">On hold, the provider picks a reason. The main clock pauses and the hold must end within that many working hours.</div>
    <div class="row muted small hrhead" style="margin-top:8px"><span style="flex:3">Reason</span><span style="flex:1;min-width:80px">Hold limit (h)</span><span style="flex:0 0 44px"></span></div>
    <div id="hrs">${c.hold_reasons.map(rRow).join('')}</div><button type="button" class="btn soft" id="addr" style="margin-top:10px">${I('plus', 16)} Add reason</button>
    <div class="err" id="err"></div><p style="margin-bottom:0"><button class="btn primary big">Save SLA settings</button></p></form>`
  }</div>
    <div><form class="card" id="ff" style="margin-top:0"><b>Fair Score: how providers are ranked</b>
      <div class="muted small">Everyone is compared with <b>their own team</b>, so a busy team with long jobs (like Maintenance) and a quiet, quick one compete on equal terms.</div>
      <ol class="fmath">
        <li><b>Pace</b>: each ticket's work time (working hours to close, minus hold) ÷ the team's usual time for that priority (median, last ${fair.cfg.baseline_days} days). 1.0 = the team's normal. Score = (1.5 − average) × 100, kept to 0–100.</li>
        <li><b>On time</b>: share closed within the team's own SLA.</li>
        <li><b>Done right</b>: 100 minus the share of tickets with an accepted reopen or a hold past its limit.</li>
        <li><b>Load</b>: work hours handled ÷ the team's average, up to 1.5× (= 100).</li>
      </ol>
      <div class="muted small">Each person is counted as if they also had 5 tickets at their team's level, so one or two lucky tickets can't top the board.</div>
      <div class="prow" style="margin-top:12px">${FAIR_PARTS.map(([k, l]) => `<div><label>${l} weight</label><input type="number" min="0" max="100" name="w_${k}" value="${fair.cfg.weights[k]}"></div>`).join('')}</div>
      <div class="prow">${[
        ['min_tickets', 'Min. tickets to rank', 1, 100],
        ['window_days', 'Ranking window (days)', 7, 365],
        ['baseline_days', 'Team usual time from (days)', 14, 730],
      ]
        .map(([k, l, lo, hi]) => `<div><label>${l}</label><input type="number" min="${lo}" max="${hi}" name="${k}" value="${fair.cfg[k]}"></div>`)
        .join('')}</div>
      <div class="muted small" id="fsum"></div><div class="err" id="ferr2"></div><p style="margin-bottom:0"><button class="btn primary">Save Fair Score settings</button></p></form>
    <div class="card" id="db2"></div><div class="card" id="lb2"></div>
    <div class="card"><b>Lifetime points (history and badges, not the ranking)</b><div class="muted small">Still given to whoever closes the ticket, by how much of the SLA window they used.</div>
      ${c.point_rules.map(r => `<div class="brow">${badge(r.points, r.points > 0 ? 'p-low' : 'p-high')}<div>${esc(r.reason)}</div></div>`).join('')}
      <div class="brow">${badge(c.points.reopened, 'p-high')}<div>Requestor reopens a ticket you closed</div></div>
      <div class="brow">${badge(c.points.holdBreach, 'p-high')}<div>A hold you started runs past its hold SLA</div></div></div></div></div>`;
  wireFairBoard($('#lb2'), fair);
  $('#db2').innerHTML = deptBoard(fair);
  $('#dpick').onchange = e => {
    sessionStorage.setItem('slaDept', e.target.value);
    slaPage(main);
  };
  const ff = $('#ff'),
    fsum = () => {
      const w = FAIR_PARTS.map(([k]) => +ff['w_' + k].value || 0),
        t = w.reduce((x, y) => x + y, 0);
      $('#fsum').textContent = `Fair Score = (${FAIR_PARTS.map(([, l], i) => `${w[i]} × ${l}`).join(' + ')}) ÷ ${t || 1}`;
    };
  ff.querySelectorAll('input').forEach(x => (x.oninput = fsum));
  fsum();
  ff.onsubmit = async e => {
    e.preventDefault();
    $('#ferr2').textContent = '';
    try {
      await api('/fair', {
        method: 'PUT',
        body: {
          weights: Object.fromEntries(FAIR_PARTS.map(([k]) => [k, ff['w_' + k].value])),
          min_tickets: ff.min_tickets.value,
          window_days: ff.window_days.value,
          baseline_days: ff.baseline_days.value,
        },
      });
      toast('Fair Score settings saved');
      const f2 = await api('/fair');
      wireFairBoard($('#lb2'), f2);
      $('#db2').innerHTML = deptBoard(f2);
    } catch (er) {
      $('#ferr2').textContent = er.message;
    }
  };
  if (dc) {
    const g = $('#df'),
      glen = () => {
        const [a, b] = [g.work_start.value, g.work_end.value].map(v => +v.slice(0, 2) * 60 + +v.slice(3));
        return Math.max(1, (b - a) / 60);
      };
    const gh = () =>
      ['critical', 'high', 'medium', 'low'].forEach(p => {
        const h = +(g['t_' + p].value || g['t_' + p].placeholder),
          d = h / glen();
        main.querySelector(`[data-d=${p}]`).textContent = h ? (d >= 1 ? `≈ ${+d.toFixed(1)} working day${d === 1 ? '' : 's'}` : `${h}h`) : '';
      });
    gh();
    g.oninput = gh;
    g.own.onchange = () => {
      $('#dh').disabled = g.own.checked;
    };
    g.querySelectorAll('[name=wd]').forEach(i => (i.onchange = () => i.parentElement.classList.toggle('on', i.checked)));
    g.onsubmit = async e => {
      e.preventDefault();
      $('#err').textContent = '';
      try {
        await api('/sla/service/' + dc.id, {
          method: 'PUT',
          body: {
            own_hours: !g.own.checked,
            work_start: g.work_start.value,
            work_end: g.work_end.value,
            work_days: [...g.querySelectorAll('[name=wd]:checked')].map(i => +i.value),
            targets: Object.fromEntries(['critical', 'high', 'medium', 'low'].map(p => [p, g['t_' + p].value])),
            escalate_after_hours: g.esc_h.value,
            escalate_holds: g.esc_holds.value === '' ? null : g.esc_holds.value === '1',
          },
        });
        toast(`${dc.name} settings saved`);
        slaPage(main);
      } catch (er) {
        $('#err').textContent = er.message;
      }
    };
    return;
  }
  const f = $('#sf'),
    len = () => {
      const [a, b] = [f.work_start.value, f.work_end.value].map(v => +v.slice(0, 2) * 60 + +v.slice(3));
      return Math.max(1, (b - a) / 60);
    };
  const hints = () =>
    ['critical', 'high', 'medium', 'low'].forEach(p => {
      const h = +f['t_' + p].value,
        d = h / len();
      main.querySelector(`[data-d=${p}]`).textContent = h ? (d >= 1 ? `≈ ${+d.toFixed(1)} working day${d === 1 ? '' : 's'}` : `${h}h`) : '';
    });
  hints();
  f.oninput = hints;
  f.querySelectorAll('[name=wd]').forEach(i => (i.onchange = () => i.parentElement.classList.toggle('on', i.checked)));
  $('#addr').onclick = () => $('#hrs').insertAdjacentHTML('beforeend', rRow());
  $('#hrs').onclick = e => {
    if (e.target.closest('[data-rm]')) e.target.closest('.hr').remove();
  };
  f.onsubmit = async e => {
    e.preventDefault();
    $('#err').textContent = '';
    try {
      await api('/sla', {
        method: 'PUT',
        body: {
          work_start: f.work_start.value,
          work_end: f.work_end.value,
          work_days: [...f.querySelectorAll('[name=wd]:checked')].map(i => +i.value),
          targets: Object.fromEntries(['critical', 'high', 'medium', 'low'].map(p => [p, f['t_' + p].value])),
          escalate_after_days: f.esc_days.value,
          escalate_holds: f.esc_holds.checked,
          daily_limits: Object.fromEntries(Object.keys(c.daily_limits).map(k => [k, f['dl_' + k].value])),
          hold_reasons: [...f.querySelectorAll('.hr')].map(r => ({
            key: r.querySelector('[name=hk]').value || undefined,
            label: r.querySelector('[name=hl]').value,
            hours: r.querySelector('[name=hh]').value,
          })),
        },
      });
      toast('SLA settings saved');
      slaPage(main);
    } catch (er) {
      $('#err').textContent = er.message;
    }
  };
}

// ================= EMAIL (Power Automate) =================
const MAIL_STATUS = { sent: 's-open', failed: 's-rejected', queued: 's-hold', skipped: 's-closed', logged: 's-closed' };
const copyBox = (text, label = 'Copy') =>
  `<div class="codebox"><pre>${esc(text)}</pre><button type="button" class="btn soft" data-copy="${esc(text)}">${I('copy', 15)} ${label}</button></div>`;
const wireCopy = root =>
  root.querySelectorAll('[data-copy]').forEach(b => (b.onclick = () => navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Copied'))));

// Every email button opens the public address. Warn when that can't work from people's inboxes, with a one-click fix.
const baseWarn = base => {
  const local = u => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(u || ''),
    here = location.origin + location.pathname.replace(/\/(index\.html)?$/, '');
  let origin = '';
  try {
    origin = new URL(base).origin;
  } catch {
    /* not a full address */
  }
  const msg = local(base)
    ? `"View your ticket", "Open the ticket" and "Sign in" buttons open ${esc(base)}, which only works on this computer. Set the public address to your live site, e.g. https://stmarys-desk.supercxo.ai.`
    : !local(here) && origin !== location.origin
      ? `Email buttons open ${esc(base || '(not set)')}, but ONE Desk is open here at ${esc(here)}. If this is the live site, use this address so the buttons work from Gmail and Outlook.`
      : '';
  return msg
    ? `<div class="limitbox">${I('alert', 22)}<div><b>${local(base) ? 'Email buttons point to this computer' : 'Email buttons may open the wrong address'}</b><div>${msg}</div>` +
        `${local(here) ? '' : `<button type="button" class="btn soft" id="usehere" data-here="${esc(here)}" style="margin-top:8px">Use ${esc(here)}</button>`}</div></div>`
    : '';
};
async function emailPage(main, { sa }) {
  const tabs = sa
    ? [
        ['connect', 'Connection'],
        ['events', 'Emails sent'],
        ['log', 'Delivery log'],
        ['guide', 'Setup guide'],
      ]
    : [['log', 'Delivery log'], ...(canUse(S.me.user, 'services') ? [['phr', 'Reply sentences']] : [])];
  let tab = sessionStorage.getItem('et');
  if (!tabs.some(t => t[0] === tab)) tab = tabs[0][0];
  main.innerHTML = `<div class="tabs" data-subnav>${tabs.map(([k, l]) => `<button class="tab ${k === tab ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</div><div id="etab">Loading…</div>`;
  main.querySelectorAll('[data-tab]').forEach(
    b =>
      (b.onclick = () => {
        sessionStorage.setItem('et', b.dataset.tab);
        emailPage(main, { sa });
      }),
  );
  const box = $('#etab');
  const mailPhrases = async b => {
    b.innerHTML = `<div class="card brief-now"><div><b>Ready-made reply sentences</b><div class="muted small">Sentences your providers tap to answer in good English, for each step (work started, on hold, closed…). Set them for the whole campus, or differently for one team.</div></div>
    <button type="button" class="btn" id="phrEdit">${I('pencil', 16)} Edit sentences</button></div>`;
    $('#phrEdit').onclick = () => phraseEditor();
  };
  try {
    await { connect: mailConnect, events: mailEvents, log: mailLog, guide: mailGuide, phr: mailPhrases }[tab](box, () => emailPage(main, { sa }), sa);
  } catch (e) {
    box.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}

async function mailConnect(box, reload) {
  const c = await api('/mail/config'),
    st = c.stats || {};
  const [label, cls, sub] = !c.url
    ? ['Not connected', 's-closed', 'Emails are only printed in the server log until a flow is connected.']
    : !c.sending
      ? ['Paused', 's-hold', 'Connected, but sending is paused: emails are logged, not sent.']
      : ['Connected', 's-open', c.last_ok_at ? `Last email delivered ${fmt(c.last_ok_at)}` : 'No email delivered yet. Send a test below.'];
  box.innerHTML = `<div class="card progress" style="justify-content:space-between;flex-wrap:wrap"><div style="display:flex;gap:14px;align-items:center"><span class="chip c0">${I('mail', 22)}</span>
      <div><b>Power Automate</b> <span class="pill ${cls}">${label}</span><div class="muted small">${sub}</div></div></div>
      <div class="row" style="flex:0 1 auto;gap:18px">${['sent', 'failed', 'queued', 'skipped'].map(k => `<div style="min-width:0"><b style="font-size:20px">${st[k] || 0}</b><div class="muted small" style="text-transform:capitalize">${k} (7d)</div></div>`).join('')}</div></div>
    <div class="two"><form id="cf" class="card" style="margin:0">
      <b>Connection</b><div class="muted small">Paste the values from your flow. See the Setup guide tab for building it.</div>
      <label>Flow URL <small>(the trigger's HTTP URL)</small></label><textarea name="url" rows="3" class="mono" style="font-size:12px;min-height:76px" placeholder="https://…">${esc(c.url)}</textarea>
      <label>Secret key <small>(must match the flow's Condition step)</small></label>
      <div class="row" style="gap:8px"><input name="key" class="mono" style="flex:3" autocomplete="off" placeholder="${c.has_key ? `Saved (${esc(c.key_masked)}). Leave empty to keep it` : 'Generate or paste a key'}">
        <button type="button" class="btn soft" id="gen" style="flex:0 0 auto">Generate</button>${c.has_key ? '<button type="button" class="btn soft" id="cpk" style="flex:0 0 auto">' + I('copy', 15) + ' Copy saved key</button>' : ''}</div>
      <div id="keynote" class="muted small"></div>
      ${baseWarn(c.base)}
      <label>Public address of ONE Desk <small>(links inside emails)</small></label><input name="base" value="${esc(c.base)}" placeholder="https://stmarys-desk.supercxo.ai">
      <label class="switch" style="margin-top:14px"><input type="checkbox" name="sending" ${c.sending ? 'checked' : ''}> Send emails <span class="muted small">(untick to pause; emails are then only logged)</span></label>
      <div class="err" id="cerr"></div><p style="margin-bottom:0"><button class="btn primary big">Save connection</button></p></form>
    <div class="card" style="margin:0"><b>Send a test email</b><div class="muted small">Uses the values in the form, even before you save. Try a Gmail, a Yahoo and an Outlook address, and tap both buttons in it: each should open ONE Desk.</div>
      <label>Send to</label><div class="row" style="gap:8px"><input id="tto" type="email" placeholder="yourname@gmail.com" value="${esc(S.me.user.email)}" style="flex:3">
      <button type="button" class="btn primary" id="tsend" style="flex:0 0 auto">${I('send', 16)} Send test</button></div><div id="tres"></div>
      <div class="muted small" style="margin-top:16px">Sender: whichever mailbox the flow's "Send an email from a shared mailbox" step uses (Digital Services).</div></div></div>`;
  const f = $('#cf');
  if ($('#usehere'))
    $('#usehere').onclick = e => {
      f.base.value = e.currentTarget.dataset.here;
      toast('Address filled in. Save the connection to keep it.');
    };
  $('#gen').onclick = () => {
    const k = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
    f.key.value = k;
    $('#keynote').innerHTML = `New key. Copy it into the flow's Condition step, then save here.${copyBox(k)}`;
    wireCopy($('#keynote'));
  };
  if ($('#cpk'))
    $('#cpk').onclick = async () => {
      const { key } = await api('/mail/key');
      await navigator.clipboard.writeText(key);
      toast("Saved key copied. Paste it in the flow's Condition");
    };
  f.onsubmit = async e => {
    e.preventDefault();
    $('#cerr').textContent = '';
    try {
      await api('/mail/config', { method: 'PUT', body: { url: f.url.value, key: f.key.value || undefined, base: f.base.value, sending: f.sending.checked } });
      toast('Connection saved');
      reload();
    } catch (er) {
      $('#cerr').textContent = er.message;
    }
  };
  $('#tsend').onclick = async () => {
    const b = $('#tsend');
    b.disabled = true;
    $('#tres').innerHTML = '<p class="muted small">Sending…</p>';
    try {
      const r = await api('/mail/test', { method: 'POST', body: { to: $('#tto').value, url: f.url.value, key: f.key.value } });
      $('#tres').innerHTML =
        `<div class="slabox ${r.ok ? '' : 'late'}" style="${r.ok ? 'background:var(--ok-2);color:var(--ok)' : ''}">${I(r.ok ? 'check' : 'alert', 20)}
        <div><b>${r.ok ? 'Sent to Power Automate' : 'Not sent'}${r.status ? ` · HTTP ${r.status}` : ''}${r.ms ? ` · ${r.ms} ms` : ''}</b><div class="small">${esc(r.hint)}${r.ok ? ' Check the inbox, and the spam folder.' : ''}</div></div></div>`;
    } catch (er) {
      $('#tres').innerHTML = `<p class="err">${esc(er.message)}</p>`;
    }
    b.disabled = false;
  };
}

// The morning brief card (super admins: Emails sent tab · campus admins: above their delivery log) and its "send now" button.
const briefCard =
  () => `<div class="card brief-now"><div><b>Morning brief</b><div class="muted small">Every working day at 08:30 campus time: campus admins get the whole campus (counts and every open ticket, by team); each service provider gets only their own team's open tickets.</div></div>
  <button type="button" class="btn" id="briefNow">${I('send', 16)} Send this campus's brief now</button></div>`;
const wireBrief = () => {
  const b = $('#briefNow');
  if (!b) return;
  b.onclick = async () => {
    b.disabled = true;
    try {
      const r = await api('/digest/send', { method: 'POST' }),
        n = x => `${x} email${x === 1 ? '' : 's'}`;
      toast(
        !r.written
          ? 'Nothing to send: this campus has no campus admin or team member to send the brief to.'
          : !r.sent
            ? `${n(r.written)} written to the delivery log, none sent: the morning brief emails are switched off (Email page → Emails sent).`
            : !r.live
              ? `${n(r.sent)} written to the delivery log, not sent yet: no email flow is connected, or sending is paused.`
              : `Morning brief on its way: ${n(r.sent)}. See the delivery log.`,
        6000,
      );
    } catch (er) {
      toast(er.message);
    }
    b.disabled = false;
  };
};
async function mailEvents(box) {
  const c = await api('/mail/config');
  box.innerHTML = `<p class="muted small">Every step that sends an email. Each one has its own template: click <b>Edit template</b> to change the subject and message.
    Switch one off and it is recorded as "skipped" in the delivery log instead of being sent.</p>
    ${briefCard()}
    <form class="card brandf" id="brandF"><b>Brand lines in every email</b><div class="muted small">The header line goes in every email. The ONE strip and the welcome message go in emails to requesters (students, staff, parents…). Leave a box empty to hide that line.</div>
      <label for="b_strap">Header line</label><input id="b_strap" name="brand_strap" maxlength="400" value="${esc(c.brand?.brand_strap ?? '')}">
      <label for="b_one">ONE strip <small>(under the header)</small></label><textarea id="b_one" name="brand_one" rows="2" maxlength="400">${esc(c.brand?.brand_one ?? '')}</textarea>
      <label for="b_wel">Welcome message <small>(at the bottom)</small></label><textarea id="b_wel" name="brand_welcome" rows="3" maxlength="400">${esc(c.brand?.brand_welcome ?? '')}</textarea>
      <div class="row" style="gap:8px;margin-top:10px"><button class="btn primary" style="flex:0 0 auto">Save brand lines</button><button type="button" class="btn" id="brandDef" style="flex:0 0 auto">Use the standard text</button></div></form>
    <div class="card brief-now"><div><b>Ready-made reply sentences</b><div class="muted small">Sentences providers tap to answer in good English, for each step (work started, on hold, closed…). Set them for the whole campus, or differently for one team.</div></div>
      <button type="button" class="btn" id="phrEdit">${I('pencil', 16)} Edit sentences</button></div>
    <div class="tlist">${c.events
      .map(
        e => `<div class="trow" style="cursor:default"><label class="switch" title="Send this email"><input type="checkbox" data-ev="${e.key}" ${e.on ? 'checked' : ''}></label>
      <div class="tm"><b>${esc(e.label)} ${e.custom ? '<span class="pill p-int">Customised</span>' : ''}</b>
        <div class="sub"><span class="pill c4">${esc(e.who)}</span><span>${esc(e.when)}</span></div><div class="sub mono" style="margin-top:2px">${esc(e.subject)}</div></div>
      <div class="uact"><button class="btn soft" data-ed="${e.key}">Edit template</button><button class="btn" data-pv="${e.key}">Preview</button></div></div>`,
      )
      .join('')}</div>`;
  box.querySelectorAll('[data-ev]').forEach(
    i =>
      (i.onchange = async () => {
        try {
          await api('/mail/config', { method: 'PUT', body: { events: { [i.dataset.ev]: i.checked } } });
          toast(i.checked ? 'Email switched on' : 'Email switched off');
        } catch (er) {
          i.checked = !i.checked;
          toast(er.message);
        }
      }),
  );
  box.querySelectorAll('[data-pv]').forEach(
    b =>
      (b.onclick = async () => {
        const r = await api('/mail/preview', { method: 'POST', body: { key: b.dataset.pv } });
        const d = document.createElement('dialog');
        d.style.maxWidth = '640px';
        d.innerHTML = `<form method="dialog"><h2>${esc(c.events.find(e => e.key === b.dataset.pv).label)}</h2><div class="muted small">Subject</div><b>${esc(r.subject)}</b>
      <iframe style="width:100%;height:440px;border:1px solid var(--line);border-radius:12px;margin-top:10px"></iframe><p class="row"><button class="btn primary" value="ok">Close</button></p></form>`;
        document.body.append(d);
        d.querySelector('iframe').srcdoc = r.html;
        d.showModal();
        d.onclose = () => d.remove();
      }),
  );
  if ($('#phrEdit')) $('#phrEdit').onclick = () => phraseEditor();
  if ($('#brandF')) {
    const bf = $('#brandF');
    bf.onsubmit = async e => {
      e.preventDefault();
      try {
        await api('/mail/config', {
          method: 'PUT',
          body: { brand: { brand_strap: bf.brand_strap.value, brand_one: bf.brand_one.value, brand_welcome: bf.brand_welcome.value } },
        });
        toast('Brand lines saved. Every new email uses them.');
      } catch (er) {
        toast(er.message);
      }
    };
    $('#brandDef').onclick = () => {
      const d = c.brand_defaults || {};
      bf.brand_strap.value = d.brand_strap || '';
      bf.brand_one.value = d.brand_one || '';
      bf.brand_welcome.value = d.brand_welcome || '';
      toast('Standard text filled in. Save to use it.');
    };
  }
  wireBrief();
  box.querySelectorAll('[data-ed]').forEach(
    b =>
      (b.onclick = () =>
        templateEditor(
          c,
          c.events.find(e => e.key === b.dataset.ed),
          () => mailEvents(box),
        )),
  );
}

// Edit one step's email: fields to insert, live preview with sample values, reset to default.
function templateEditor(c, e, done) {
  const links = e.vars.filter(v => v.endsWith('_link'));
  const d = document.createElement('dialog');
  d.style.maxWidth = '1080px';
  d.innerHTML = `<form method="dialog" id="tf"><h2>${esc(e.label)} <span class="muted small" style="font-weight:400">→ ${esc(e.who)}</span></h2>
    <div class="two" style="align-items:start"><div>
      <label style="margin-top:0">Subject</label><input name="subject" value="${esc(e.subject)}" class="mono" style="font-size:13.5px">
      <label>Message</label><textarea name="body" class="mono" style="min-height:260px;font-size:13px;line-height:1.6">${esc(e.body)}</textarea>
      <div class="muted small" style="margin:10px 0 6px">Click to insert at the cursor:</div>
      <div class="chips">${e.vars
        .filter(v => !BLOCK_FIELDS.includes(v))
        .map(v => `<button type="button" class="chip-btn" data-ins="{{${v}}}" title="${esc(c.vars[v] || '')}">${v}</button>`)
        .join('')}</div>
      ${
        e.vars.some(v => BLOCK_FIELDS.includes(v))
          ? `<div class="muted small" style="margin:10px 0 6px">Designed sections (put each on its own line):</div><div class="chips">${BLOCK_FIELDS.filter(v =>
              e.vars.includes(v),
            )
              .map(
                v =>
                  `<button type="button" class="chip-btn blk" data-ins="\n{{${v}}}\n" title="${esc(c.vars[v] || '')}">▦ ${{ progress: 'Progress tracker', ticket_details: 'Ticket details', timeline: 'Latest updates', guide: 'Guide link' }[v]}</button>`,
              )
              .join('')}</div>`
          : ''
      }
      <div class="chips" style="margin-top:8px">${links.length ? `<button type="button" class="chip-btn alt" data-ins="[[Button text|{{${links[0]}}}]]">+ Button</button>` : ''}<button type="button" class="chip-btn alt" data-ins="**bold text**">+ Bold</button></div>
      <div class="muted small" style="margin-top:10px;line-height:1.6"><b>Tips:</b> <code>{{field}}</code> is replaced with the real value · a line whose fields are all empty is left out ·
        <code>[[Text|{{${links[0] || 'login_link'}}}]]</code> on its own line becomes a button · <code>**text**</code> is bold · start the subject with <code>[{{ticket_no}}]</code> so replies thread by ticket.</div>
      <div class="err" id="terr"></div></div>
    <div><div class="muted small">Preview with sample values</div><div id="tsub" style="font-weight:600;margin:4px 0 8px"></div>
      <iframe id="tpv" style="width:100%;height:470px;border:1px solid var(--line);border-radius:12px;background:#f3f4fb"></iframe></div></div>
    <p class="row" style="justify-content:space-between"><span>${e.custom ? '<button type="button" class="btn danger" id="trs">Reset to default</button>' : ''}</span>
      <span class="row" style="flex:0 0 auto"><button type="button" class="btn" id="tcx">Cancel</button><button type="button" class="btn primary" id="tsv">Save template</button></span></p></form>`;
  document.body.append(d);
  d.showModal();
  d.onclose = () => d.remove();
  const f = d.querySelector('#tf');
  let last = f.body,
    timer;
  f.onsubmit = ev => ev.preventDefault();
  d.querySelector('#tcx').onclick = () => d.close(); // Enter in the subject box must not close the editor and lose the text
  const preview = async () => {
    try {
      const r = await api('/mail/preview', { method: 'POST', body: { key: e.key, subject: f.subject.value, body: f.body.value } });
      d.querySelector('#tsub').textContent = r.subject;
      d.querySelector('#tpv').srcdoc = r.html;
      d.querySelector('#terr').textContent = r.unknown.length ? `Not available in this email: ${r.unknown.map(n => `{{${n}}}`).join(', ')}` : '';
    } catch (er) {
      d.querySelector('#terr').textContent = er.message;
    }
  };
  [f.subject, f.body].forEach(el => {
    el.onfocus = () => (last = el);
    el.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(preview, 300);
    };
  });
  d.querySelectorAll('[data-ins]').forEach(
    b =>
      (b.onclick = () => {
        const el = last,
          t = b.dataset.ins,
          a = el.selectionStart ?? el.value.length,
          z = el.selectionEnd ?? a;
        el.value = el.value.slice(0, a) + t + el.value.slice(z);
        el.focus();
        el.setSelectionRange(a + t.length, a + t.length);
        preview();
      }),
  );
  const save = async (subject, body, msg) => {
    try {
      await api(`/mail/template/${e.key}`, { method: 'PUT', body: { subject, body } });
      toast(msg);
      d.close();
      done();
    } catch (er) {
      d.querySelector('#terr').textContent = er.message;
    }
  };
  d.querySelector('#tsv').onclick = () => save(f.subject.value, f.body.value, 'Template saved');
  if (d.querySelector('#trs'))
    d.querySelector('#trs').onclick = () => {
      if (confirm('Go back to the default wording for this email?')) save('', '', 'Back to the default template');
    };
  preview();
}

async function mailLog(box, reload, sa) {
  const st = JSON.parse(sessionStorage.getItem('ml') || '{"status":"all","q":""}');
  const rows = await api(`/mail/log?status=${st.status}&q=${encodeURIComponent(st.q)}`);
  const failed = rows.filter(r => r.status === 'failed' || (r.status === 'logged' && r.template_key !== 'test')).map(r => r.id);
  box.innerHTML = `${sa ? '' : briefCard()}<div class="filters"><label class="search" style="margin:0">${I('search', 18)}<input id="mq" placeholder="Search email address or subject…" value="${esc(st.q)}"></label>
      ${failed.length ? `<button class="btn primary" id="rall">Send ${failed.length} held or failed</button>` : ''}</div>
    <div class="tabs">${['all', 'sent', 'failed', 'queued', 'skipped', 'logged'].map(k => `<button class="tab ${st.status === k ? 'on' : ''}" data-s="${k}" style="text-transform:capitalize">${k}</button>`).join('')}</div>
    <div class="tblwrap"><table><tr><th>When</th><th>To</th><th>Subject</th>${sa ? '<th>Campus</th>' : ''}<th>Status</th><th></th></tr>
    ${
      rows
        .map(
          r => `<tr><td class="small">${fmt(r.created_at)}</td><td>${esc(r.recipient)}</td><td>${esc(r.subject)}${r.last_error ? `<div class="small" style="color:var(--warn)">${esc(r.last_error)}</div>` : ''}</td>
      ${sa ? `<td>${esc(r.campus || '—')}</td>` : ''}<td><span class="pill ${MAIL_STATUS[r.status] || ''}">${r.status}</span>${r.attempts > 1 ? `<div class="muted small">${r.attempts} tries</div>` : ''}</td>
      <td>${['failed', 'logged', 'skipped'].includes(r.status) && r.template_key !== 'test' ? `<button class="btn soft" data-rs="${r.id}" style="min-height:34px">Resend</button>` : ''}</td></tr>`,
        )
        .join('') || `<tr><td colspan="6" class="muted">No emails here.</td></tr>`
    }</table></div>
    <p class="muted small">Sent = handed to Power Automate. Logged = no flow connected or sending paused. Skipped = that email is switched off. Failed = gave up after 4 tries.</p>`;
  const save = () => sessionStorage.setItem('ml', JSON.stringify(st));
  box.querySelectorAll('[data-s]').forEach(
    b =>
      (b.onclick = () => {
        st.status = b.dataset.s;
        save();
        mailLog(box, reload, sa);
      }),
  );
  $('#mq').onchange = e => {
    st.q = e.target.value;
    save();
    mailLog(box, reload, sa);
  };
  const resend = async ids => {
    const r = await api('/mail/resend', { method: 'POST', body: { ids } });
    toast(`${r.queued} email(s) queued`);
    setTimeout(() => mailLog(box, reload, sa), 1500);
  };
  box.querySelectorAll('[data-rs]').forEach(b => (b.onclick = () => resend([b.dataset.rs])));
  if ($('#rall')) $('#rall').onclick = () => resend(failed);
  wireBrief();
}

function mailGuide(box) {
  const schema = JSON.stringify(
    {
      type: 'object',
      properties: { to: { type: 'string' }, subject: { type: 'string' }, html: { type: 'string' }, text: { type: 'string' } },
      required: ['to', 'subject', 'html'],
    },
    null,
    2,
  );
  const step = (n, title, html) =>
    `<div class="card"><div style="display:flex;gap:12px"><span class="fnum" style="width:30px;height:30px;flex-basis:30px">${n}</span><div style="flex:1;min-width:0"><b>${title}</b>${html}</div></div></div>`;
  box.innerHTML = `<p class="muted small">Build this once in Power Automate, signed in as an account with "Send As" rights on the Digital Services mailbox. The HTTP trigger is a Premium connector.</p>
    ${step(1, 'Create the flow', `<p>Go to <a href="https://make.powerautomate.com" target="_blank">make.powerautomate.com</a> → <b>+ Create</b> → <b>Instant cloud flow</b> → <b>Skip</b>. Name it <b>ONE Desk – Send Email</b>.</p>`)}
    ${step(2, 'Add the trigger "When a HTTP request is received"', `<p>Set <b>Who can trigger the flow?</b> to <b>Anyone</b>. Paste this into <b>Request Body JSON Schema</b>:</p>${copyBox(schema)}`)}
    ${step(3, 'Check the secret key', `<p>Add <b>Condition</b>. Left box → <b>fx</b> → paste:</p>${copyBox("triggerOutputs()?['headers']?['x-desk-key']")}<p>Middle: <b>is equal to</b>. Right box: the secret key from the <b>Connection</b> tab (use <b>Generate</b> there to make one).</p>`)}
    ${step(
      4,
      'If yes: send the email',
      `<p>Inside <b>True</b> add <b>Send an email from a shared mailbox (V2)</b>:</p>
      <div class="tblwrap"><table><tr><td>Original Mailbox Address</td><td>${copyBox('digitalservices@stmarysgroup.com')}</td></tr><tr><td>To</td><td>Dynamic content → <b>to</b></td></tr>
      <tr><td>Subject</td><td>Dynamic content → <b>subject</b></td></tr><tr><td>Body</td><td>Dynamic content → <b>html</b></td></tr></table></div>
      <p>Then, still inside <b>True</b>, add <b>Response</b> with Status Code <b>200</b> and Body:</p>${copyBox('{ "ok": true }')}`,
    )}
    ${step(5, 'If no: reject the call', `<p>Inside <b>False</b> add <b>Response</b> with Status Code <b>401</b> and Body:</p>${copyBox('{ "error": "bad key" }')}`)}
    ${step(6, 'Save, copy the URL, connect', `<p>Click <b>Save</b>, open the trigger again and copy its <b>HTTP URL</b>. Paste it on the <b>Connection</b> tab with the same secret key, set the public address (e.g. <code>https://stmarys-desk.supercxo.ai</code>), <b>Save</b>, then <b>Send test</b>.</p>`)}
    ${step(
      7,
      'Reach Gmail, Yahoo and every inbox (not spam)',
      `<p>Your domain admin adds these once for <b>stmarysgroup.com</b>:</p>
      <p><b>SPF</b>: if a <code>v=spf1</code> TXT record exists, add <code>include:spf.protection.outlook.com</code> to it (never create a second one). Otherwise add TXT:</p>${copyBox('v=spf1 include:spf.protection.outlook.com -all')}
      <p><b>DKIM</b>: security.microsoft.com → Email &amp; collaboration → Policies &amp; rules → Threat policies → Email authentication settings → DKIM → stmarysgroup.com. Add the two CNAME records it shows, then <b>Enable</b>.</p>
      <p><b>DMARC</b>: add a TXT record named <code>_dmarc</code>:</p>${copyBox('v=DMARC1; p=none; rua=mailto:digitalservices@stmarysgroup.com')}
      <p>Check: open a test email in Gmail → <b>⋮</b> → <b>Show original</b>. SPF, DKIM and DMARC should all say <b>PASS</b>.</p>`,
    )}`;
  wireCopy(box);
}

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
async function foodPage(main, { admin }) {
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

// ================= NOTICES (staff): create, edit, publish, end, delete =================
const NT_STATES = [
  ['live', 'Live'],
  ['scheduled', 'Scheduled'],
  ['draft', 'Drafts'],
  ['ended', 'Ended'],
];
// The two date fields are in India time, like every date the app shows, whatever zone the computer's own clock is in
const toLocalInput = iso => (iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 16).replace(' ', 'T') : '');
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
async function noticesAdmin(main) {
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

async function profile(main) {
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
    <div class="menu">${S.nav
      .filter(([h]) => h !== 'c')
      .map(([h, l, ic]) => `<a href="#/${h}">${tile(ic, 18)}${l}<span class="chev">${I('chev', 18)}</span></a>`)
      .join('')}
      <a href="#" id="pw">${tile('shield', 18)}Change password<span class="chev">${I('chev', 18)}</span></a>
      <a href="#/settings">${tile('settings', 18)}Settings<span class="chev">${I('chev', 18)}</span></a>
      ${canInstall() ? `<a href="#" class="install">${tile('download', 18)}Install app<span class="chev">${I('chev', 18)}</span></a>` : ''}</div>
    <button class="btn big" id="lo" style="color:var(--warn)">${I('logout')} Log out</button></div>`;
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

// ================= ONE DESK BOT =================
// A chat window answered by the server from the app's own data (no AI): requestors on the campus pages ask about their
// ticket and how things work; staff inside the desk ask about their queue (admins about the whole campus).
const BOT_ICON =
  '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01"/></svg>';
let botUrl = null;
function botFor(url) {
  // url: '/public/<slug>/bot', '/bot', or null to hide the bot
  if (url !== botUrl) {
    botUrl = url;
    const log = $('#botlog');
    if (log) log.innerHTML = '';
  }
  let b = $('#botbtn');
  if (!b && url) {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<button type="button" id="botbtn" class="botbtn" aria-label="Open help chat">${BOT_ICON}</button>
      <section id="botp" class="botp" hidden role="dialog" aria-label="ONE Desk Bot"><header><span class="botava">${BOT_ICON}</span><div><b>ONE Desk Bot</b><small>Answers from ONE Desk itself</small></div>
      <button type="button" class="iconbtn" id="botx" aria-label="Close">${I('xmark')}</button></header><div id="botlog" class="botlog" aria-live="polite"></div>
      <form id="botf" class="botf"><input name="q" autocomplete="off" maxlength="300" placeholder="Ask, or type a ticket number"><button class="btn primary" aria-label="Send">${I('send', 18)}</button></form></section>`,
    );
    b = $('#botbtn');
    b.onclick = () => {
      const p = $('#botp');
      p.hidden = !p.hidden;
      if (!p.hidden) {
        if (!$('#botlog').children.length) botAsk('help', true);
        $('#botf').q.focus();
      }
    };
    $('#botx').onclick = () => {
      $('#botp').hidden = true;
    };
    $('#botf').dataset.fast = '';
    $('#botf').onsubmit = e => {
      e.preventDefault();
      const q = e.target.q.value.trim();
      if (q) {
        e.target.q.value = '';
        botAsk(q);
      }
    };
  }
  if (b) {
    b.hidden = !url;
    if (!url) $('#botp').hidden = true;
  }
}
async function botAsk(q, quiet) {
  const log = $('#botlog'),
    add = html => {
      log.insertAdjacentHTML('beforeend', html);
      log.scrollTop = log.scrollHeight;
    };
  if (!quiet) add(`<div class="bmsg me">${esc(q)}</div>`);
  add('<div class="bmsg bot typing">…</div>');
  let r;
  try {
    r = await api(botUrl, { method: 'POST', body: { q } });
  } catch (er) {
    r = { text: er.message };
  }
  log.querySelector('.typing')?.remove();
  add(
    `<div class="bmsg bot">${esc(r.text).replace(/\n/g, '<br>')}${r.items?.length ? `<div class="bitems">${r.items.map(x => `<a href="${esc(x.href)}" class="bitem"><b>${esc(x.title)}</b>${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</a>`).join('')}</div>` : ''}</div>` +
      (r.chips?.length
        ? `<div class="bchips">${r.chips.map(c => `<button type="button" class="chip-btn" data-q="${esc(c)}">${esc(c)}</button>`).join('')}</div>`
        : ''),
  );
  log.querySelectorAll('.bchips:last-child [data-q]').forEach(c => {
    c.onclick = () => botAsk(c.dataset.q);
  });
  log.querySelectorAll('.bitem').forEach(a => {
    a.onclick = () => {
      if (matchMedia('(max-width:700px)').matches) $('#botp').hidden = true;
    };
  });
}

// ================= ROUTER =================
// Whatever was open on top of the last page (a pop-up, a sheet, a menu) goes when the page changes: it must not sit on, or act on, another page
const closeOverlays = () => {
  document.querySelectorAll('dialog[open]').forEach(d => {
    try {
      d.close();
    } catch {
      /* already closing */
    }
    d.remove();
  });
  document.querySelectorAll('.msheet, .msheet-back, .asheet, .asheet-back').forEach(x => x.remove());
};
// a Back link that goes back to where the person came from (else to its own address)
document.addEventListener('click', e => {
  const a = e.target.closest?.('a[data-hback]');
  if (a && history.length > 1) {
    e.preventDefault();
    history.back();
  }
});
async function route() {
  route.prev = route.cur;
  route.cur = location.hash; // the page before this one (used where Back must not pile up the same page twice)
  closeOverlays();
  document.onkeydown = null;
  clearInterval(pollT);
  stickyInstall();
  cornerMenu(location.hash); // Install button and the Sign in corner on every screen
  const [p, qs] = location.hash.slice(1).split('?'),
    q = new URLSearchParams(qs),
    seg = p.split('/').filter(Boolean);
  botFor(seg[0] === 'd' && seg[1] ? `/public/${seg[1]}/bot` : seg[0] === 'c' && S.token ? '/bot' : null); // the bot, for who is looking
  try {
    if (seg[0] === 'd' && seg[2] === 't') return await ticketPage(seg[1], seg[3], q);
    if (seg[0] === 'd' && seg[2] === 'track') return await track(seg[1], q);
    if (seg[0] === 'd' && seg[2] === 'canteen') return await studentCanteen(seg[1], seg[3], seg[4], q);
    if (seg[0] === 'd' && seg[2] === 'notices') return await noticesPage(seg[1], seg[3]);
    if (seg[0] === 'd') return await portal(seg[1], q, seg[2], seg[3] && decodeURIComponent(seg[3]));
    if (seg[0] === 'login') return login();
    if (seg[0] === 'install' || seg[0] === 'settings') return installPage();
    if (seg[0] === 'c') {
      const page = seg.slice(0, 2).join('/');
      const map = {
        'c/notices': noticesAdmin,
        c: queue,
        'c/new': newTicket,
        'c/attention': attention,
        'c/services': services,
        'c/users': users,
        'c/reports': reports,
        'c/sla': slaPage,
        'c/email': emailPage,
        'c/audit': auditPage,
        'c/tenants': tenants,
        'c/me': profile,
        'c/food': foodPage,
        'c/canteen': canteenPage,
        'c/leads': leadsPage,
        'c/appointments': appointmentsPage,
      };
      if (page === 'c/inventory') {
        sessionStorage.setItem('canteen-go', 'inventory');
        return location.replace('#/c/canteen');
      } // the canteen's Inventory tab
      if (seg[1] === 't') {
        // a link from an email carries the ticket's campus (?c=): a super admin is switched to it, so the ticket opens
        if (q.get('c') && q.get('c') !== S.tenant) {
          if (!S.me) S.me = await api('/me').catch(() => null);
          S.tenant = q.get('c');
          if (!allView()) localStorage.setItem('tid', S.tenant);
        } // (on "All my campuses" this is not a campus picked)
        return await shell('c', (m, ctx) => workspace(m, seg[2], ctx), 'Ticket');
      }
      const need = NEED_FEATURE[page]; // a campus admin opening a screen that is turned off for them (an old link or bookmark)
      if (need && S.me?.user.role === 'tenant_admin' && !canUse(S.me.user, need))
        return await shell(page, noAccess(need), ADMIN_FEATURES.find(x => x[0] === need)[1]);
      if (seg[1] === 'mail' && seg[2] === 't') {
        // a mail opens on its mailbox's campus: ?c= (Home), else the campus code in its number (CHE-0001, alert emails)
        if (!S.me) S.me = await api('/me').catch(() => null);
        const want =
          q.get('c') ||
          S.me?.tenants.find(
            t =>
              t.code ===
              String(seg[3] || '')
                .split('-')[0]
                .toUpperCase(),
          )?.id;
        if (want && want !== S.tenant && S.me?.tenants.some(t => t.id === want)) {
          S.tenant = want;
          if (!allView()) localStorage.setItem('tid', want);
        }
      }
      if (seg[1] === 'mail') return await shell('c/mail', async m => (await mailJs()).mailPage(m, seg.slice(2), q), seg[2] === 't' ? 'Mail' : undefined);
      return await shell(page, map[page] || queue, page === 'c/me' ? 'Profile' : undefined);
    }
    document.body.className = '';
    const camps = await api('/public');
    if (camps.length === 1) return location.replace(`#/d/${camps[0].slug}`);
    if (!camps.length) {
      app.innerHTML = `<div class="wrap hero"><img class="logo" src="logo.png" alt="St. Mary's Rehabilitation University"><h1>ONE <span>Desk</span></h1>
      <p class="muted">The service desk is being set up. Please check back soon.</p></div>`;
      return;
    }
    app.innerHTML = `<div class="wrap hero"><img class="logo" src="logo.png" alt="St. Mary's Rehabilitation University"><h1>ONE <span>Desk</span></h1><p class="muted">St. Mary's Group service desk. Choose your campus.</p>
      ${camps.map((c, i) => `<a class="svc" href="#/d/${c.slug}"><span class="chip c${i % 5}">${I('building', 22)}</span><span class="t"><b>${esc(c.name)}</b><span class="muted small">${esc(c.code)}</span></span><span class="chev">${I('chev')}</span></a>`).join('')}
      ${installBtn()}</div>`;
  } catch (e) {
    // no connection is not "Not found": say what happened and offer to try again
    app.innerHTML = e.offline
      ? `<div class="wrap"><h1>No connection</h1><p class="muted">${esc(e.message)}</p><p><button type="button" class="btn primary" id="retry">Try again</button></p></div>`
      : `<div class="wrap"><h1>Not found</h1><p class="muted">${esc(e.message)}</p><a href="#/">Home</a></div>`;
    if ($('#retry')) $('#retry').onclick = () => route();
  }
}
// Escape closes a sheet or menu that is open (native pop-ups already do)
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const x = document.querySelector('.asheet .msheet-x');
  if (x) {
    x.click();
    return;
  } // (the More sheet closes itself)
  const open = document.querySelector('.navmore [aria-expanded="true"], .corner [aria-expanded="true"]');
  if (open && !document.querySelector('dialog[open]')) open.click();
});
// Every visible label is tied to its field (a tap on the label lands in the field, and screen readers say its name), and
// icon-only links get a name. Done once here for every screen, whenever the page changes.
const nameFields = root => {
  root.querySelectorAll('label:not([for])').forEach(l => {
    if (l.querySelector('input, select, textarea')) return;
    let n = l.nextElementSibling;
    while (n && n.matches('small, .muted, .hint')) n = n.nextElementSibling;
    // the field right after the label, or the only field inside the box right after it. A caption above a group of choices
    // (radios, tick boxes, several fields) is not tied to any one of them: tapping it must not pick the first choice.
    const inBox = n && !n.matches('input, select, textarea') ? n.querySelectorAll('input:not([type=hidden]), select, textarea') : [];
    const f = n && (n.matches('input, select, textarea') ? n : inBox.length === 1 ? inBox[0] : null);
    if (!f || /^(radio|checkbox)$/.test(f.type || '') || f.getAttribute('aria-label') || f.labels?.length) return;
    if (!f.id) f.id = 'fld' + (nameFields.n = (nameFields.n || 0) + 1);
    l.htmlFor = f.id;
  });
  root.querySelectorAll('a.iconbtn:not([aria-label])').forEach(a => a.setAttribute('aria-label', 'Back'));
  root.querySelectorAll('dialog:not([aria-label]):not([aria-labelledby])').forEach(d => {
    const h = d.querySelector('h2, h1');
    if (h) {
      if (!h.id) h.id = 'dlgh' + (nameFields.n = (nameFields.n || 0) + 1);
      d.setAttribute('aria-labelledby', h.id);
    }
  });
};
new MutationObserver(() => {
  clearTimeout(nameFields.t);
  nameFields.t = setTimeout(() => nameFields(document.body), 60);
}).observe(document.body, { childList: true, subtree: true });
// #/install: the full "get the app" page, for a link or a QR code on a notice board
function installPage() {
  document.body.className = '';
  app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/" data-hback aria-label="Back">${I('back')}</a><h1>App &amp; settings</h1></div>
    <div class="card"><div class="idlg-h" style="padding:0 0 10px"><img src="icon-192.png" alt="" width="48" height="48"><div><b>ONE Desk</b><div class="muted small">St. Mary's service desk · free</div></div></div><div id="ig"></div></div></div>`;
  mountGuide($('#ig'), () => toast('ONE Desk installed. Find it on your home screen.'));
}
window.__toast = toast;
// Top-right corner on every public screen (phone and desktop): Sign in, and under it App & settings.
function cornerMenu(hash) {
  let el = document.querySelector('.corner');
  if (/^#\/(c|login)\b/.test(hash)) {
    el?.remove();
    return;
  } // the staff desk and the sign-in page have their own header
  if (!el) {
    el = document.createElement('div');
    el.className = 'corner';
    document.body.append(el);
  }
  const signed = !!S.token;
  el.innerHTML = `<button type="button" class="corner-btn" aria-haspopup="true" aria-label="Sign in and settings">${I('user', 18)}<span>${signed ? 'My desk' : 'Sign in'}</span>${I('chev', 14)}</button>
    <div class="corner-menu" role="menu">
      <a href="${signed ? '#/c' : '#/login'}" role="menuitem">${I('user', 18)}<span><b>${signed ? 'Open my desk' : 'Staff sign in'}</b><small>Service providers and admins</small></span></a>
      <a href="#/settings" role="menuitem">${I('settings', 18)}<span><b>App &amp; settings</b><small>Steps for iPhone, Android, Mac or PC</small></span></a>
      ${canInstall() ? `<a href="#" class="install" role="menuitem">${I('download', 18)}<span><b>Install app</b><small>Add ONE Desk to this device</small></span></a>` : ''}
    </div>`;
}
document.addEventListener('click', e => {
  const c = document.querySelector('.corner');
  if (!c) return;
  if (e.target.closest('.corner-btn')) c.classList.toggle('open');
  else c.classList.remove('open');
});
initCanteen({ api, esc, toast, I, dlg, app });
initLeads({
  api,
  esc,
  toast,
  I,
  dlg,
  app,
  reroute: () => {
    S.leadsFor = null;
    route();
  },
});
addEventListener('hashchange', route);
route();
// Installable app (PWA): the service worker caches the screens for offline opening; install.js handles the Install button and the guide.
if ('serviceWorker' in navigator && isSecureContext) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
addEventListener('appinstalled', () => {
  document.querySelectorAll('.install').forEach(b => b.closest('p')?.remove());
  toast('ONE Desk installed. Find it on your home screen.');
});
// Tab rows that do not fit (a phone): fade the edge that has more tabs past it, and bring the chosen tab into view,
// so a cut-off row reads as "scroll for more" and not as a broken label. One watcher covers every screen's tab row.
const tabEdges = t => {
  const max = t.scrollWidth - t.clientWidth;
  t.classList.toggle('tb-more', max > 2);
  t.classList.toggle('tb-s', t.scrollLeft <= 2);
  t.classList.toggle('tb-e', t.scrollLeft >= max - 2);
};
const fitTabs = () =>
  document.querySelectorAll('.tabs, .sn-list').forEach(t => {
    if (!t.dataset.fit) {
      t.dataset.fit = '1';
      t.addEventListener('scroll', () => tabEdges(t), { passive: true });
      const on = t.querySelector('.on, [aria-selected="true"]');
      if (on && t.scrollWidth > t.clientWidth) {
        const a = t.getBoundingClientRect(),
          b = on.getBoundingClientRect();
        t.scrollLeft += b.left - a.left - (a.width - b.width) / 2;
      }
    }
    tabEdges(t);
  });
let fitT;
new MutationObserver(() => {
  clearTimeout(fitT);
  fitT = setTimeout(fitTabs, 60);
}).observe(document.body, { childList: true, subtree: true });
addEventListener('resize', () => {
  clearTimeout(fitT);
  fitT = setTimeout(fitTabs, 100);
});
