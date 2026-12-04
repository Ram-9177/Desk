export async function setup(pg) {
  const { I, api, esc, head, main, toast, wire } = pg;
  const s0 = await api('/canteen/setup'),
    arr = v => (Array.isArray(v) ? v : []);
  const s = {
    ...s0,
    managers: arr(s0.managers),
    kitchen: arr(s0.kitchen),
    counter: arr(s0.counter),
    owner: arr(s0.owner),
    inventory: arr(s0.inventory),
    providers: arr(s0.providers),
    custom: arr(s0.custom),
    max: s0.max || 2,
    features: arr(s0.features),
    jobs: s0.jobs || {},
    perms: s0.perms || {},
    also: s0.also || {},
  };
  const JOBN = [
    ['', 'No canteen job'],
    ['manager', 'Manager'],
    ['counter', 'Counter'],
    ['kitchen', 'Kitchen'],
    ['inventory', 'Inventory'],
    ['owner', 'Owner (reports)'],
  ];
  const ROLEN = [
      ['manager', 'Manager'],
      ['counter', 'Counter'],
      ['kitchen', 'Kitchen'],
      ['inventory', 'Inventory'],
      ['owner', 'Owner'],
    ],
    roleName = j => (ROLEN.find(r => r[0] === j) || [j, j])[1];
  // a person's default features: everything their main job and the jobs they also work give
  const combined = jobs => s.features.map(f => f[0]).filter(k => jobs.some(j => (s.jobs[j] || []).includes(k)));
  const jobOf = id =>
    s.managers.includes(id)
      ? 'manager'
      : s.kitchen.includes(id)
        ? 'kitchen'
        : s.counter.includes(id)
          ? 'counter'
          : s.owner.includes(id)
            ? 'owner'
            : s.inventory.includes(id)
              ? 'inventory'
              : '';
  // each person: their job, and (open "Features") the features they get: the job's defaults, or their own set
  const groups = [...new Set(s.features.map(f => f[2] || 'Other'))];
  const person = p => {
    const job = jobOf(p.id),
      also = job ? arr(s.also[p.id]).filter(j => j !== job) : [],
      mine = s.perms[p.id] || combined([job, ...also]),
      cust = s.custom.includes(p.id);
    return `<div class="cn-srow2" data-row="${p.id}" data-q="${esc((p.name + ' ' + p.email).toLowerCase())}"><div class="cn-srow"><span><b>${esc(p.name)}</b><span class="muted small">${esc(p.email)}</span><span class="small cn-rsum" data-rsum></span></span>
      <select name="job" data-u="${p.id}" aria-label="Canteen job for ${esc(p.name)}">${JOBN.map(([v, l]) => `<option value="${v}" ${job === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <fieldset class="cn-also" ${job ? '' : 'hidden'}><legend class="muted small">Also works as</legend>${ROLEN.map(([v, l]) => `<label class="chk" ${v === job ? 'hidden' : ''}><input type="checkbox" data-also="${v}" ${also.includes(v) ? 'checked' : ''} aria-label="${esc(p.name)} also works as ${l}"> ${l}</label>`).join('')}</fieldset>
      <details class="cn-feat" ${job ? '' : 'hidden'}><summary>Features <span class="muted small" data-fsum>${cust ? `custom · ${mine.length} of ${s.features.length}` : "the job's defaults"}</span></summary>
        ${groups
          .map(
            g => `<div class="cn-fgroup" data-grp="${esc(g)}"><div class="cn-fgh"><b>${esc(g)}</b><label class="chk small"><input type="checkbox" data-fall="${esc(g)}"> All</label></div>
          <div class="cn-fgrid">${s.features
            .filter(f => (f[2] || 'Other') === g)
            .map(([k, l]) => `<label class="chk"><input type="checkbox" data-f="${k}" ${mine.includes(k) ? 'checked' : ''}> ${esc(l)}</label>`)
            .join('')}</div></div>`,
          )
          .join('')}
        <button type="button" class="btn" data-reset>Back to the job's defaults</button></details></div>`;
  };
  main.innerHTML = `${head()}<form id="cnset" class="card" style="max-width:760px"><b>Canteen for this campus</b>
    <label>Canteen name</label><input name="name" maxlength="60" value="${esc(s.name)}" placeholder="${esc(s.default_name)}">
    <label class="chk" style="margin:12px 0"><input type="checkbox" name="on" ${s.on ? 'checked' : ''}> Canteen ordering is on</label>
    <b>Canteen staff</b><div class="muted small">Give desk providers a main canteen job each, and tick <b>Also works as</b> for anyone who does more (e.g. Kitchen and Inventory); open <b>Features</b> to change what one person can do.
      <b>Manager</b> (1 or 2): everything. <b>Counter</b>: sell, take payments, orders, stock, open the day. <b>Kitchen</b>: KOT screen and stock. <b>Inventory</b>: stock of ingredients. <b>Owner</b>: every report, nothing to change. Campus admins can do everything.</div>
    <div class="cn-search" style="margin-top:10px">${I('search', 18)}<input id="stq" type="search" placeholder="Search people by name or email" aria-label="Search people" autocomplete="off"></div>
    <div class="cn-stf"><button type="button" class="tab on" data-sf="">Everyone</button><button type="button" class="tab" data-sf="job">With a canteen job</button>${JOBN.slice(
      1,
    )
      .map(([v, l]) => `<button type="button" class="tab" data-sf="${v}">${l}</button>`)
      .join('')}</div>
    <div class="cn-staff">${s.providers.map(person).join('') || '<p class="muted small">No active service providers on this campus yet. Add them under People.</p>'}</div><p class="muted small" id="stnone" hidden>Nobody matches.</p>
    <div class="err" id="cnserr"></div><p><button class="btn primary">Save</button></p>
    ${s.on ? `<p class="muted small">Student link: <code>${esc(location.origin + '/' + s.slug + '/cafeteria')}</code> · the QR code is on the Menu tab.</p>` : ''}</form>`;
  wire();
  const f = document.getElementById('cnset'),
    jobs = [...f.querySelectorAll('[name=job]')],
    pick = j => jobs.filter(x => x.value === j).map(x => x.dataset.u);
  // the main job, then the jobs ticked under "Also works as" (none without a main job)
  const alsoIn = row => {
    const j = row.querySelector('[name=job]').value;
    return j ? [...row.querySelectorAll('[data-also]:checked')].map(c => c.dataset.also).filter(x => x !== j) : [];
  };
  const jobsIn = row => {
    const j = row.querySelector('[name=job]').value;
    return j ? [j, ...alsoIn(row)] : [];
  };
  let sf = '';
  const filt = () => {
    const v = document.getElementById('stq').value.trim().toLowerCase();
    let n = 0;
    f.querySelectorAll('[data-row]').forEach(r => {
      const js2 = jobsIn(r),
        hit = (!v || r.dataset.q.includes(v)) && (!sf || (sf === 'job' ? !!js2.length : js2.includes(sf)));
      r.hidden = !hit;
      n += hit;
    });
    document.getElementById('stnone').hidden = !!n || !s.providers.length;
  };
  document.getElementById('stq').oninput = filt;
  f.querySelectorAll('[data-sf]').forEach(
    b =>
      (b.onclick = () => {
        sf = b.dataset.sf;
        f.querySelectorAll('[data-sf]').forEach(x => x.classList.toggle('on', x === b));
        filt();
      }),
  );
  // each group's "All" tick is on when every box in it is; the short line says whether this is the job's defaults or a custom set
  const sync = row => {
    row.querySelectorAll('[data-grp]').forEach(g => {
      const bx = [...g.querySelectorAll('[data-f]')],
        n = bx.filter(c => c.checked).length,
        all = g.querySelector('[data-fall]');
      all.checked = n === bx.length;
      all.indeterminate = n > 0 && n < bx.length;
    });
    const l = [...row.querySelectorAll('[data-f]:checked')].map(c => c.dataset.f),
      jl = jobsIn(row);
    row.querySelector('[data-fsum]').textContent =
      l.slice().sort().join() === combined(jl).sort().join() ? "the job's defaults" : `custom · ${l.length} of ${s.features.length}`;
    row.querySelector('[data-rsum]').textContent = jl.length > 1 ? jl.map(roleName).join(' + ') : '';
  };
  const touched = new Set(),
    defaults = row => {
      const d = combined(jobsIn(row));
      row.querySelectorAll('[data-f]').forEach(c => {
        c.checked = d.includes(c.dataset.f);
      });
      sync(row);
    };
  jobs.forEach(
    b =>
      (b.onchange = () => {
        if (pick('manager').length > s.max) {
          b.value = '';
          toast(`At most ${s.max} canteen managers`);
        }
        const row = b.closest('[data-row]'),
          d = row.querySelector('.cn-feat'),
          al = row.querySelector('.cn-also');
        d.hidden = al.hidden = !b.value;
        al.querySelectorAll('[data-also]').forEach(c => {
          const me = c.dataset.also === b.value;
          c.closest('label').hidden = me;
          if (me) c.checked = false;
        });
        defaults(row);
        touched.add(b.dataset.u);
      }),
  );
  f.querySelectorAll('[data-row]').forEach(row => {
    const u = row.dataset.row;
    sync(row);
    row.querySelectorAll('[data-f]').forEach(
      c =>
        (c.onchange = () => {
          touched.add(u);
          sync(row);
        }),
    );
    row.querySelectorAll('[data-fall]').forEach(
      a =>
        (a.onchange = () => {
          a.closest('[data-grp]')
            .querySelectorAll('[data-f]')
            .forEach(c => {
              c.checked = a.checked;
            });
          touched.add(u);
          sync(row);
        }),
    );
    row.querySelectorAll('[data-also]').forEach(
      c =>
        (c.onchange = () => {
          defaults(row);
          touched.add(u);
          filt();
        }),
    );
    row.querySelector('[data-reset]').onclick = () => {
      defaults(row);
      touched.add(u);
    };
  });
  f.onsubmit = async e => {
    e.preventDefault();
    const perms = {},
      also = {};
    for (const u of touched) {
      const row = f.querySelector(`[data-row="${u}"]`),
        job = row.querySelector('[name=job]').value;
      if (!job) continue;
      const l = [...row.querySelectorAll('[data-f]:checked')].map(c => c.dataset.f);
      perms[u] = l.slice().sort().join() === combined(jobsIn(row)).sort().join() ? null : l;
      also[u] = alsoIn(row);
    }
    try {
      await api('/canteen/setup', {
        method: 'PUT',
        body: {
          name: f.name.value,
          on: f.on.checked,
          managers: pick('manager'),
          kitchen: pick('kitchen'),
          counter: pick('counter'),
          owner: pick('owner'),
          inventory: pick('inventory'),
          perms,
          also,
        },
      });
      toast('Canteen settings saved');
      location.reload();
    } catch (er) {
      document.getElementById('cnserr').textContent = er.message;
    }
  };
}
