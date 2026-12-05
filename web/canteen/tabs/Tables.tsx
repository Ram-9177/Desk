// Tables: the floor at a glance (free or occupied, each occupied table's bill), Free when the guests leave; managers
// set the tables up.
import { Icon, Loading, cx } from '../../shared/desk.tsx';
import { useCanteen } from '../App.tsx';
import { useAct, useTab } from '../data.ts';
import { rupees } from '../lib/core.ts';
import { TabError, usePoll } from '../ui.tsx';

interface Table {
  id: string;
  name: string;
  seats: number;
  area: string;
  active: boolean | number;
  status: string;
  since: string;
  total_paise: number;
  orders: { token: string; status: string; total_paise: number }[];
}
export function Tables() {
  const { head, can } = useCanteen();
  const { api, act } = useAct();
  const q = useTab<{ tables: Table[] }>('tables', '/canteen/tables');
  // the floor changes as orders come in: refresh every 20 s, but never while someone is editing the set-up
  usePoll(
    () => void q.refetch(),
    20e3,
    () => !!document.querySelector('.cn-tset')?.contains(document.activeElement),
  );
  if (q.isLoading) return <Loading />;
  if (!q.data)
    return (
      <>
        {head}
        <TabError error={q.error} />
      </>
    );
  const list = q.data.tables,
    on = list.filter(t => t.active),
    busy = on.filter(t => t.status === 'occupied'),
    mins = (s: string) => Math.max(0, Math.round((Date.now() - +new Date(s)) / 60e3));
  return (
    <>
      {head}
      <div className="cn-tsum">
        <span>
          <b>{on.length - busy.length}</b> free
        </span>
        <span>
          <b>{busy.length}</b> occupied
        </span>
        <span>
          <b>{on.length}</b> tables
        </span>
      </div>
      {on.length ? (
        <div className="cn-floor">
          {on.map(t => (
            <div key={t.id} className={cx('card cn-table', t.status)}>
              <div className="cn-thead">
                <b>Table {t.name}</b>
                <span className="cn-tst">{t.status === 'occupied' ? `Occupied · ${mins(t.since)} min` : 'Free'}</span>
              </div>
              <div className="muted small">
                {t.seats} seats{t.area ? ' · ' + t.area : ''}
              </div>
              {t.status === 'occupied' && (
                <>
                  <div className="cn-tbill">
                    {t.orders.length ? (
                      t.orders.map((o, n) => (
                        <div key={n}>
                          <span>
                            {o.token} · {o.status}
                          </span>
                          <b>{rupees(o.total_paise)}</b>
                        </div>
                      ))
                    ) : (
                      <span className="muted small">Order being placed…</span>
                    )}
                  </div>
                  <div className="cn-item cn-tot">
                    <b>Bill</b>
                    <b>{rupees(t.total_paise)}</b>
                  </div>
                  <button
                    type="button"
                    className="btn soft"
                    data-free={t.id}
                    data-n={t.name}
                    onClick={() =>
                      confirm(`Free table ${t.name}? Its orders stay as they are.`) &&
                      void act(() => api(`/canteen/tables/${t.id}/free`, { method: 'POST' }), `Table ${t.name} is free`)
                    }
                  >
                    <Icon name="check" size={15} /> Guests left · free table
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="card empty">
          <span className="et">No tables yet</span>
          <span>{can.settings_tables ? 'Add your tables below.' : 'Ask the manager to add the tables.'}</span>
        </div>
      )}
      {can.settings_tables && (
        <details className="card cn-tset" open={!on.length}>
          <summary>
            <b>Set up tables</b>
          </summary>
          <form
            id="tadd"
            className="cn-hgrid2"
            onSubmit={e => {
              e.preventDefault();
              const f = e.currentTarget.elements as unknown as Record<string, HTMLInputElement>;
              void act(
                () => api('/canteen/tables', { method: 'POST', body: { count: f.count.value, seats: f.seats.value, area: f.area.value } }),
                'Tables added',
              );
            }}
          >
            <div>
              <label htmlFor="tcount">Add how many tables?</label>
              <input id="tcount" name="count" type="number" min="1" max="100" defaultValue="10" />
            </div>
            <div>
              <label htmlFor="tseats">Seats each</label>
              <input id="tseats" name="seats" type="number" min="1" max="50" defaultValue="4" />
            </div>
            <div>
              <label htmlFor="tarea">
                Area <span className="muted small">(optional)</span>
              </label>
              <input id="tarea" name="area" maxLength={30} placeholder="e.g. Ground floor" />
            </div>
            <div>
              <label>&nbsp;</label>
              <button className="btn primary">
                <Icon name="plus" size={15} /> Add tables
              </button>
            </div>
          </form>
          <div className="cn-tlist">
            {list.map(t => (
              <form
                key={t.id}
                className="cn-trow"
                data-id={t.id}
                onSubmit={e => {
                  e.preventDefault();
                  const f = e.currentTarget.elements as unknown as Record<string, HTMLInputElement>;
                  void act(
                    () =>
                      api(`/canteen/tables/${t.id}`, {
                        method: 'PATCH',
                        body: { name: f.name.value, seats: f.seats.value, area: f.area.value, active: f.active.checked },
                      }),
                    'Saved',
                  );
                }}
              >
                <input name="name" defaultValue={t.name} maxLength={20} aria-label="Name" />
                <input name="seats" type="number" min="1" max="50" defaultValue={t.seats} aria-label="Seats" />
                <input name="area" defaultValue={t.area} maxLength={30} placeholder="Area" aria-label="Area" />
                <label className="cn-sw">
                  <input type="checkbox" name="active" defaultChecked={!!t.active} /> In use
                </label>
                <button className="btn soft">Save</button>
                <button
                  type="button"
                  className="btn"
                  data-del={t.id}
                  aria-label={`Remove table ${t.name}`}
                  onClick={() => confirm('Remove this table?') && void act(() => api(`/canteen/tables/${t.id}`, { method: 'DELETE' }), 'Removed')}
                >
                  <Icon name="x" size={15} />
                </button>
              </form>
            ))}
          </div>
        </details>
      )}
    </>
  );
}
