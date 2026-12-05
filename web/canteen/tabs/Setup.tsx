// Set up (campus admins): the canteen's name, on or off, and the canteen staff: a main job each, the jobs they also
// work, and (open "Features") what one person can do. The boxes are plain form controls read when saving, so a
// script or an assistive tool that ticks a box directly is seen like a tap.
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Icon, Loading } from '../../shared/desk.tsx';
import { useCanteen } from '../App.tsx';
import { useAct, useTab } from '../data.ts';
import { TabError } from '../ui.tsx';

interface SetupData {
  name: string;
  default_name: string;
  on: boolean;
  slug: string;
  max?: number;
  managers?: string[];
  kitchen?: string[];
  counter?: string[];
  owner?: string[];
  inventory?: string[];
  providers?: { id: string; name: string; email: string }[];
  custom?: string[];
  features?: [string, string, string?][];
  jobs?: Record<string, string[]>;
  perms?: Record<string, string[]>;
  also?: Record<string, string[]>;
}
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
];
const roleName = (j: string) => (ROLEN.find(r => r[0] === j) || [j, j])[1];
const arr = <T,>(v: T[] | undefined | null): T[] => (Array.isArray(v) ? v : []);
const same = (a: string[], b: string[]) => a.slice().sort().join() === b.slice().sort().join();
const boxes = (el: ParentNode, sel: string) => [...el.querySelectorAll<HTMLInputElement>(sel)];

export function Setup() {
  const { head } = useCanteen();
  const { api, toast } = useAct();
  const q = useTab<SetupData>('setup', '/canteen/setup');
  if (q.isLoading) return <Loading />;
  if (!q.data)
    return (
      <>
        {head}
        <TabError error={q.error} />
      </>
    );
  return <SetupForm s0={q.data} head={head} api={api} toast={toast} />;
}
function SetupForm({ s0, head, api, toast }: { s0: SetupData; head: React.ReactNode; api: ReturnType<typeof useAct>['api']; toast: (m: string) => void }) {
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
  // a person's default features: everything their main job and the jobs they also work give
  const combined = (jobs: string[]) => s.features.map(f => f[0]).filter(k => jobs.some(j => (s.jobs[j] || []).includes(k)));
  const jobOf = (id: string) =>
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
  const groups = [...new Set(s.features.map(f => f[2] || 'Other'))];
  const fr = useRef<HTMLFormElement>(null),
    touched = useRef(new Set<string>());
  const [find, setFind] = useState(''),
    [sf, setSf] = useState(''),
    [err, setErr] = useState(''),
    [, bump] = useState(0);
  // what each row says (job set, its short lines), read from the row's own boxes
  const jobsIn = (row: HTMLElement) => {
    const j = row.querySelector<HTMLSelectElement>('[name=job]')!.value;
    return j
      ? [
          j,
          ...boxes(row, '[data-also]:checked')
            .map(c => c.dataset.also!)
            .filter(x => x !== j),
        ]
      : [];
  };
  const sync = (row: HTMLElement) => {
    row.querySelectorAll<HTMLElement>('[data-grp]').forEach(g => {
      const bx = boxes(g, '[data-f]'),
        n = bx.filter(c => c.checked).length,
        all = g.querySelector<HTMLInputElement>('[data-fall]')!;
      all.checked = n === bx.length;
      all.indeterminate = n > 0 && n < bx.length;
    });
    const l = boxes(row, '[data-f]:checked').map(c => c.dataset.f!),
      jl = jobsIn(row);
    row.querySelector('[data-fsum]')!.textContent = same(l, combined(jl)) ? "the job's defaults" : `custom · ${l.length} of ${s.features.length}`;
    row.querySelector('[data-rsum]')!.textContent = jl.length > 1 ? jl.map(roleName).join(' + ') : '';
  };
  const defaults = (row: HTMLElement) => {
    const d = combined(jobsIn(row));
    boxes(row, '[data-f]').forEach(c => (c.checked = d.includes(c.dataset.f!)));
    sync(row);
  };
  useEffect(() => {
    const f = fr.current!;
    f.querySelectorAll<HTMLElement>('[data-row]').forEach(sync);
    // every change in the form, caught on its way down (a box ticked by a script sends a change that does not bubble)
    const onChange = (e: Event) => {
      const el = e.target as HTMLInputElement,
        row = el.closest<HTMLElement>('[data-row]');
      if (!row) return;
      const u = row.dataset.row!;
      if (el.name === 'job') {
        const mgrs = boxes(f, '[name=job]').filter(x => x.value === 'manager').length;
        if (mgrs > s.max) {
          el.value = '';
          toast(`At most ${s.max} canteen managers`);
        }
        const fe = row.querySelector<HTMLElement>('.cn-feat')!,
          al = row.querySelector<HTMLElement>('.cn-also')!;
        fe.hidden = al.hidden = !el.value;
        boxes(al, '[data-also]').forEach(c => {
          const me = c.dataset.also === el.value;
          c.closest('label')!.hidden = me;
          if (me) c.checked = false;
        });
        defaults(row);
      } else if (el.dataset.fall !== undefined) {
        boxes(el.closest('[data-grp]')!, '[data-f]').forEach(c => (c.checked = el.checked));
        sync(row);
      } else if (el.dataset.also !== undefined) defaults(row);
      else if (el.dataset.f !== undefined) sync(row);
      else return;
      touched.current.add(u);
      flushSync(() => bump(x => x + 1)); // the filter by job reads the rows again
    };
    const onInput = (e: Event) => {
      if ((e.target as HTMLElement).id === 'stq') flushSync(() => setFind((e.target as HTMLInputElement).value));
    };
    f.addEventListener('change', onChange, true);
    f.addEventListener('input', onInput, true);
    return () => {
      f.removeEventListener('change', onChange, true);
      f.removeEventListener('input', onInput, true);
    };
  }, []);
  // which rows show: the search, and the job filter (read from each row's own boxes)
  const v = find.trim().toLowerCase(),
    rowsNow = fr.current ? [...fr.current.querySelectorAll<HTMLElement>('[data-row]')] : [];
  const shows = (id: string, q: string) => {
    const row = rowsNow.find(r => r.dataset.row === id),
      js = row ? jobsIn(row) : [jobOf(id), ...arr(s.also[id])].filter(Boolean);
    return (!v || q.includes(v)) && (!sf || (sf === 'job' ? !!js.length : js.includes(sf)));
  };
  const hits = s.providers.filter(p => shows(p.id, (p.name + ' ' + p.email).toLowerCase())).length;
  return (
    <>
      {head}
      <form
        id="cnset"
        className="card"
        style={{ maxWidth: 760 }}
        ref={fr}
        onSubmit={async e => {
          e.preventDefault();
          const f = e.currentTarget,
            el = f.elements as unknown as Record<string, HTMLInputElement>,
            perms: Record<string, string[] | null> = {},
            also: Record<string, string[]> = {};
          const pick = (j: string) =>
            boxes(f, '[name=job]')
              .filter(x => x.value === j)
              .map(x => x.dataset.u!);
          for (const u of touched.current) {
            const row = f.querySelector<HTMLElement>(`[data-row="${u}"]`)!,
              jl = jobsIn(row);
            if (!jl.length) continue;
            const l = boxes(row, '[data-f]:checked').map(c => c.dataset.f!);
            perms[u] = same(l, combined(jl)) ? null : l;
            also[u] = jl.slice(1);
          }
          try {
            await api('/canteen/setup', {
              method: 'PUT',
              body: {
                name: el.name.value,
                on: el.on.checked,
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
            setErr((er as Error).message);
          }
        }}
      >
        <b>Canteen for this campus</b>
        <label>Canteen name</label>
        <input name="name" maxLength={60} defaultValue={s.name} placeholder={s.default_name} />
        <label className="chk" style={{ margin: '12px 0' }}>
          <input type="checkbox" name="on" defaultChecked={!!s.on} /> Canteen ordering is on
        </label>
        <b>Canteen staff</b>
        <div className="muted small">
          Give desk providers a main canteen job each, and tick <b>Also works as</b> for anyone who does more (e.g. Kitchen and Inventory); open <b>Features</b>{' '}
          to change what one person can do. <b>Manager</b> (1 or 2): everything. <b>Counter</b>: sell, take payments, orders, stock, open the day.{' '}
          <b>Kitchen</b>: KOT screen and stock. <b>Inventory</b>: stock of ingredients. <b>Owner</b>: every report, nothing to change. Campus admins can do
          everything.
        </div>
        <div className="cn-search" style={{ marginTop: 10 }}>
          <Icon name="search" size={18} />
          <input id="stq" type="search" placeholder="Search people by name or email" aria-label="Search people" autoComplete="off" />
        </div>
        <div className="cn-stf">
          {[['', 'Everyone'], ['job', 'With a canteen job'], ...JOBN.slice(1)].map(([k, l]) => (
            <button key={k} type="button" className={'tab' + (sf === k ? ' on' : '')} data-sf={k} onClick={() => flushSync(() => setSf(k))}>
              {l}
            </button>
          ))}
        </div>
        <div className="cn-staff">
          {s.providers.length ? (
            s.providers.map(p => {
              const job = jobOf(p.id),
                also = job ? arr(s.also[p.id]).filter(j => j !== job) : [],
                mine = s.perms[p.id] || combined([job, ...also]),
                cust = s.custom.includes(p.id),
                q = (p.name + ' ' + p.email).toLowerCase();
              return (
                <div className="cn-srow2" data-row={p.id} data-q={q} key={p.id} hidden={!shows(p.id, q)}>
                  <div className="cn-srow">
                    <span>
                      <b>{p.name}</b>
                      <span className="muted small">{p.email}</span>
                      <span className="small cn-rsum" data-rsum></span>
                    </span>
                    <select name="job" data-u={p.id} aria-label={`Canteen job for ${p.name}`} defaultValue={job}>
                      {JOBN.map(([val, l]) => (
                        <option key={val} value={val}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </div>
                  <fieldset className="cn-also" hidden={!job}>
                    <legend className="muted small">Also works as</legend>
                    {ROLEN.map(([val, l]) => (
                      <label className="chk" key={val} hidden={val === job}>
                        <input type="checkbox" data-also={val} defaultChecked={also.includes(val)} aria-label={`${p.name} also works as ${l}`} /> {l}
                      </label>
                    ))}
                  </fieldset>
                  <details className="cn-feat" hidden={!job}>
                    <summary>
                      Features{' '}
                      <span className="muted small" data-fsum>
                        {cust ? `custom · ${mine.length} of ${s.features.length}` : "the job's defaults"}
                      </span>
                    </summary>
                    {groups.map(g => (
                      <div className="cn-fgroup" data-grp={g} key={g}>
                        <div className="cn-fgh">
                          <b>{g}</b>
                          <label className="chk small">
                            <input type="checkbox" data-fall={g} /> All
                          </label>
                        </div>
                        <div className="cn-fgrid">
                          {s.features
                            .filter(f => (f[2] || 'Other') === g)
                            .map(([k, l]) => (
                              <label className="chk" key={k}>
                                <input type="checkbox" data-f={k} defaultChecked={mine.includes(k)} /> {l}
                              </label>
                            ))}
                        </div>
                      </div>
                    ))}
                    <button
                      type="button"
                      className="btn"
                      data-reset
                      onClick={e => {
                        defaults(e.currentTarget.closest<HTMLElement>('[data-row]')!);
                        touched.current.add(p.id);
                      }}
                    >
                      Back to the job's defaults
                    </button>
                  </details>
                </div>
              );
            })
          ) : (
            <p className="muted small">No active service providers on this campus yet. Add them under People.</p>
          )}
        </div>
        <p className="muted small" id="stnone" hidden={!!hits || !s.providers.length}>
          Nobody matches.
        </p>
        <div className="err" id="cnserr">
          {err}
        </div>
        <p>
          <button className="btn primary">Save</button>
        </p>
        {s.on && (
          <p className="muted small">
            Student link: <code>{location.origin + '/' + s.slug + '/cafeteria'}</code> · the QR code is on the Menu tab.
          </p>
        )}
      </form>
    </>
  );
}
