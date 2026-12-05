import { STATUS_INFO, MAX_FILES, otherOf, builtinFields, fieldsOf } from '../shared.js';
import { $, esc, fmt } from './base.js';
import { logout } from '../screens/staff.js';

// ---------- shared components (design system) ----------
// StatusPill: white pill with a 7px dot in the status colour (statuses without their own colour use the neutral grey)
export const ST_VAR = { open: 'open', in_progress: 'progress', hold: 'hold', closed: 'closed', overdue: 'overdue' };
const ST_LABEL = { overdue: 'Overdue', escalated: 'Escalated', queued: 'In queue' };
export const pill = s =>
  `<span class="pill st s-${s}"><i class="sdot" style="background:var(--st-${ST_VAR[s] || 'neutral'})"></i>${STATUS_INFO[s]?.[0] || ST_LABEL[s] || esc(s)}</span>`;
// StatusIcon: a circle icon stroked in the darker status colour
const ST_ICON = { open: 'cdot', in_progress: 'cplay', hold: 'cpause', closed: 'ccheck', overdue: 'calert', rejected: 'cx' };
export const statusIcon = (s, size = 18) =>
  `<span class="sicon" style="color:${ST_VAR[s] ? `var(--st-${ST_VAR[s]}-icon)` : 'var(--st-neutral)'}" aria-hidden="true">${I(ST_ICON[s] || 'cdot', size)}</span>`;
// PriorityTag: flag + label in the priority colour; the pill variant adds the soft background
export const priorityTag = (p, asPill = false) => `<span class="ptag pr-${p} ${asPill ? 'pv' : ''}">${I('flag', 12)}${cap(p)}</span>`;
// Requester-type badge: Student is plain white; faculty, staff, parent and visitor each have their own colour, for a quick visual identity
export const rtBadge = t => (t ? `<span class="rtb rt-${esc(t)}">${esc(cap(t))}</span>` : '');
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
export const tile = (icon, size = 16) => `<span class="tile t-${TONE[icon] || 'slate'}">${I(icon, size)}</span>`;
export const cardHeading = (icon, title) => `<div class="chead">${tile(icon)}<span>${title}</span></div>`;
// Avatar: initials in a circle; sizes 24/28/32/36/40/44; variants neutral, dark, accent
const initialsOf = n =>
  String(n || '?')
    .trim()
    .split(/\s+/)
    .map(w => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
export const avatar = (name, size = 36, variant = 'neutral') =>
  `<span class="av av-${size} ${variant === 'neutral' ? '' : 'av-' + variant}" aria-hidden="true">${esc(initialsOf(name))}</span>`;
// EmptyState: a 600 title and one grey line
export const emptyState = (title, line = '') => `<div class="empty"><span class="et">${title}</span>${line ? `<span>${line}</span>` : ''}</div>`;
export const cap = s => String(s).charAt(0).toUpperCase() + String(s).slice(1);
// a YYYY-MM-DD day as people read it: 26 Nov (with the year when it is not this year)
export const ymdLabel = ymd =>
  /^\d{4}-\d{2}-\d{2}$/.test(ymd || '')
    ? new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
        ...(ymd.slice(0, 4) !== String(new Date().getFullYear()) ? { year: 'numeric' } : {}),
      })
    : ymd || '';
export const I = (n, s = 20) =>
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
export const ICONS = ['wifi', 'bolt', 'bed', 'bus', 'tool', 'drop', 'book', 'cash', 'grid'];
export const BLOCK_FIELDS = ['progress', 'ticket_details', 'timeline', 'guide'];
export const fmtLeft = m => {
  m = Math.abs(Math.round(m));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60 ? (m % 60) + 'm' : ''}`.trim() : `${m}m`;
};
// Fair Score: everyone compared with their own team (pace, on time, done right, load), 0–100
export const FAIR_PARTS = [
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
export const deptBoard = f => {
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
export const wireFairBoard = (box, f) => {
  const draw = team => {
    box.innerHTML = fairBoard(f, team);
    const s = box.querySelector('.fb-team');
    if (s) s.onchange = e => draw(e.target.value);
  };
  draw('');
};
export const svcIcon = s => s.form_schema?.icon || { IT: 'wifi', ELEC: 'bolt', HOSTEL: 'bed', TRANS: 'bus' }[s.code] || 'grid';
export const ring = (pct, size = 96, color = 'var(--brand)', track = '#EEF0F3') => {
  const r = (size - 12) / 2,
    c = 2 * Math.PI * r;
  return `<div class="ring" style="width:${size}px;height:${size}px"><svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="${track}" stroke-width="10" fill="none"/>
  <circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="${color}" stroke-width="10" fill="none" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct / 100)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg><b>${pct}%</b></div>`;
};
export const S = { token: localStorage.getItem('tok'), tenant: localStorage.getItem('tid'), me: null };

export const ROLE_LABEL = { super_admin: 'Super admin', tenant_admin: 'Campus admin', provider: 'Service provider' }; // the words the People page uses

let saving = 0; // saves on their way to the server (quiet: counters nobody waits for)
export async function api(path, { method = 'GET', body, raw, quiet, tenant } = {}) {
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
export const shrinkPhoto = async f => {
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
export const readFiles = async inputs => {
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
export const fileButtons = id => `<div class="files">
  <label class="btn">${I('camera', 22)}Camera<input hidden type="file" accept="image/*" capture="environment" multiple data-source="camera" class="f-${id}"></label>
  <label class="btn">${I('image', 22)}Gallery<input hidden type="file" accept="image/*,application/pdf" multiple data-source="gallery" class="f-${id}"></label></div>
  <div class="muted f-${id}-n" style="font-size:13px"></div>`;
export const wireFiles = id =>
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
export const thumbs = files =>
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
export const formVals = form => Object.fromEntries(new FormData(form));
// Get the app (install.js): Android / Chrome install in one tap, iPhone gets the Add to Home Screen steps
export const installBtn = () => ''; // the sticky Install button (install.js) is on every screen, so no second one in the page
// The requestor's step-by-step guide lives beside the app, at guide/requestor.html. A first visit gets a card offering it;
// Start guide or Not now hides that card for good on this device.
export const guideSeen = k => {
  try {
    return localStorage.getItem(k) === '1';
  } catch {
    return true;
  }
};
export const guideCard = (
  href,
  kicker,
  title,
  sub,
) => `<div class="guidecard"><span class="chip c1">${I('play', 22)}</span><div class="t"><span class="new">${kicker}</span><b>${title}</b><span class="muted small">${sub}</span></div>
  <div class="gact"><a class="btn primary" href="${href}" data-gstart>${I('play', 18)} Start guide</a><button type="button" class="btn" data-gskip>Not now</button></div></div>`;
export const wireGuide = (k, redraw) => {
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
export const markRequired = root =>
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
export const typeFields = svc => {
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
export const customFields = svc => (svc.form_schema?.fields || []).map(f => `<label>${esc(f.label)}</label>${fieldInput(f)}`).join('');
export const collectForm = (form, svc) => {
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
const yearIST = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(d);
export const shortDate = iso => {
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
export function dlg(html, onSubmit, okLabel = 'Save') {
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
// A small bottom sheet of actions (phones): rows of [icon, label, action]
export function actionSheet(title, rows) {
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
// The two date fields are in India time, like every date the app shows, whatever zone the computer's own clock is in
export const toLocalInput = iso => (iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 16).replace(' ', 'T') : '');
