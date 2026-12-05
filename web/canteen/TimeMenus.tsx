// Time menus (Morning, Night …): each runs at its own times and puts only its items on sale; items on no time menu sell
// all day. A saved menu's On / Off / Auto switches at once; the rest waits for Save.
import { useState } from 'react';
import { Icon } from '../shared/desk.tsx';
import { useAct } from './data.ts';

export const SLOTS: [string, string, string][] = [
  ['Morning', '07:00', '11:00'],
  ['Afternoon', '11:00', '16:00'],
  ['Evening', '16:00', '19:00'],
  ['Night', '19:00', '23:00'],
  ['Midnight', '23:00', '03:00'],
];
const MODES = [
  ['auto', 'Auto', 'Runs by its times'],
  ['on', 'On', 'On now, whatever the time'],
  ['off', 'Off', 'Off: its items wait'],
];
export interface TM {
  id?: string;
  name: string;
  from: string;
  to: string;
  mode?: string;
  items: string[];
}
const tmText = (ms: TM[]) => ms.map(x => `${x.name} ${x.from}–${x.to}${x.mode === 'on' ? ' (on by hand)' : x.mode === 'off' ? ' (off)' : ''}`).join(' · ');

export function TimeMenusCard({ menus, now, items }: { menus: TM[]; now: string[]; items: { id: string; name: string; active: boolean | number }[] }) {
  const { api, toast, refresh } = useAct();
  const live = items.filter(i => i.active);
  const [list, setList] = useState<TM[]>(() => menus.map(x => ({ ...x, items: [...x.items] })));
  const [open, setOpen] = useState(() => {
    try {
      return !!sessionStorage.getItem('cntm');
    } catch {
      return false;
    }
  });
  const up = (k: number, x: Partial<TM>) => setList(l => l.map((m, i) => (i === k ? { ...m, ...x } : m)));
  const mode = async (k: number, md: string) => {
    const x = list[k];
    // a saved menu switches at once; a new one keeps the choice until Save
    if (!x.id) return up(k, { mode: md });
    try {
      const r = await api<{ now: { name: string }[] }>(`/canteen/time-menus/${encodeURIComponent(x.id)}`, { method: 'PATCH', body: { mode: md } });
      up(k, { mode: md });
      toast(
        `${x.name}: ${md === 'auto' ? `runs by its times (${x.from}–${x.to})` : md === 'on' ? 'switched on' : 'switched off'}${r.now.length ? ` · on now: ${r.now.map(m => m.name).join(', ')}` : ' · no menu on now'}`,
      );
      void refresh();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <details
      className="card cn-tms"
      id="cntm"
      open={open}
      onToggle={e => {
        const o = (e.target as HTMLDetailsElement).open;
        setOpen(o);
        try {
          if (o) sessionStorage.setItem('cntm', '1');
          else sessionStorage.removeItem('cntm');
        } catch {
          /* private mode */
        }
      }}
    >
      <summary>
        <b>
          <Icon name="clock" size={16} /> Time menus
        </b>{' '}
        <span className="muted small">
          {menus.length ? (
            <>
              {tmText(menus)}
              {now.length ? (
                <>
                  {' · '}
                  <b>on now: {now.join(', ')}</b>
                </>
              ) : (
                ' · none running now'
              )}
            </>
          ) : (
            'none: every item sells whenever the canteen is open'
          )}
        </span>
      </summary>
      <div className="muted small">
        After you open the canteen for the day, each time menu switches on and off by itself at its times. Its items are on sale only while it runs; items on no
        time menu sell all day. A sold-out item stops; it is back in stock when its menu starts again.
      </div>
      <div id="cntml">
        {list.length ? (
          list.map((x, k) => (
            <div className="cn-tmrow" data-k={k} key={k}>
              <div className="cn-hgrid">
                <label>
                  Name
                  <input data-f="name" maxLength={30} value={x.name} placeholder={k ? 'Night' : 'Morning'} onChange={e => up(k, { name: e.target.value })} />
                </label>
                <label>
                  From
                  <input type="time" data-f="from" value={x.from} onChange={e => up(k, { from: e.target.value })} />
                </label>
                <label>
                  To
                  <input type="time" data-f="to" value={x.to} onChange={e => up(k, { to: e.target.value })} />
                </label>
              </div>
              <div className="cn-tmmode" role="radiogroup" aria-label={`${x.name || 'This menu'}: on or off`}>
                {MODES.map(([v, l, t]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={(x.mode || 'auto') === v}
                    className={'tab' + ((x.mode || 'auto') === v ? ' on' : '')}
                    data-mode={v}
                    title={t}
                    onClick={() => void mode(k, v)}
                  >
                    {l}
                  </button>
                ))}
                {now.includes(x.name) && <span className="cn-live small"> ● Running now</span>}
              </div>
              <div className="muted small">
                {x.items.length} item{x.items.length === 1 ? '' : 's'} on it ·{' '}
                <button type="button" className="linkbtn" data-all={k} onClick={() => up(k, { items: live.map(i => i.id) })}>
                  Tick all
                </button>{' '}
                ·{' '}
                <button type="button" className="linkbtn" data-none={k} onClick={() => up(k, { items: [] })}>
                  Clear
                </button>{' '}
                ·{' '}
                <button type="button" className="linkbtn err" data-del={k} onClick={() => setList(l => l.filter((_, i) => i !== k))}>
                  Remove this menu
                </button>
              </div>
              <div className="cn-tmitems">
                {live.length ? (
                  live.map(i => (
                    <label className="chk" key={i.id}>
                      <input
                        type="checkbox"
                        data-it={i.id}
                        checked={x.items.includes(i.id)}
                        onChange={e => up(k, { items: e.target.checked ? [...new Set([...x.items, i.id])] : x.items.filter(v => v !== i.id) })}
                      />{' '}
                      {i.name}
                    </label>
                  ))
                ) : (
                  <span className="muted small">Add items to the menu first.</span>
                )}
              </div>
            </div>
          ))
        ) : (
          <p className="muted small">No time menus yet. Add one, like Morning 07:00–11:00, and tick its items.</p>
        )}
      </div>
      <p className="row cn-tmslots">
        <span className="muted small">Add a slot:</span>
        {SLOTS.map(([n, f, t]) => (
          <button
            key={n}
            type="button"
            className="tab"
            data-slot={n}
            title={`${n} ${f}–${t}`}
            onClick={() => {
              if (list.some(x => x.name.toLowerCase() === n.toLowerCase())) return toast(`There is a ${n} menu already`);
              setList(l => [...l, { name: n, from: f, to: t, items: [] }]);
            }}
          >
            {n}
          </button>
        ))}
      </p>
      <p className="row">
        <button
          type="button"
          className="btn soft"
          id="cntmadd"
          onClick={() =>
            setList(l => [...l, l.length ? { name: '', from: '18:00', to: '22:00', items: [] } : { name: 'Morning', from: '07:00', to: '11:00', items: [] }])
          }
        >
          <Icon name="plus" size={15} /> Add time menu
        </button>
        <button
          type="button"
          className="btn primary"
          id="cntmsave"
          onClick={async () => {
            try {
              const r = await api<{ menus: TM[]; now: { name: string }[] }>('/canteen/time-menus', { method: 'PUT', body: { menus: list } });
              toast(
                r.menus.length
                  ? `Time menus saved${r.now.length ? ` · on now: ${r.now.map(x => x.name).join(', ')}` : ''}`
                  : 'Time menus removed: every item sells all day',
              );
              void refresh();
            } catch (e) {
              toast((e as Error).message);
            }
          }}
        >
          Save time menus
        </button>
      </p>
    </details>
  );
}
