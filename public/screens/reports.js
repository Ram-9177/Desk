import { $, esc, fmt, toast } from '../ui/base.js';
import { I, S, api, cap, deptBoard, tile, wireFairBoard } from '../ui/components.js';
import { tenantObj } from '../ui/nav.js';

export async function reports(main, { sa }) {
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
export async function auditPage(main) {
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
