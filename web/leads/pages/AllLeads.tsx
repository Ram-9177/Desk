// All leads: search (name, phone, course, lead number) and filters (status, source, tele-caller), 50 at a time.
import { useRef, useState } from 'react';
import { useHost } from '../../shared/host.tsx';
import { useAll, type AllFilters } from '../api.ts';
import { useLeadsUi } from '../App.tsx';
import { LeadRow } from '../cards.tsx';
import type { Access } from '../lib/types.ts';
import { Empty, ErrorLine, Icon } from '../ui.tsx';
import { useCallers } from './ToCall.tsx';

const STATUS = {
  new: 'New',
  trying: 'Not reached yet',
  callback: 'Call back',
  interested: 'Interested',
  won: 'Converted',
  lost: 'Not interested',
  invalid: 'Wrong number',
};
const saved = (KEY: string): AllFilters => {
  try {
    return { q: '', status: 'open', source: '', caller: '', ...JSON.parse(sessionStorage.getItem(KEY) || '{}') };
  } catch {
    return { q: '', status: 'open', source: '', caller: '' };
  }
};

export function AllLeads({ acc }: { acc: Access }) {
  const ui = useLeadsUi(),
    callers = useCallers(acc.admin);
  const KEY = 'leads-filters:' + useHost().tenant(); // kept while the tab is open, per campus
  const [f, setF] = useState<AllFilters>(() => saved(KEY));
  const set = (p: Partial<AllFilters>) =>
    setF(o => {
      const n = { ...o, ...p };
      sessionStorage.setItem(KEY, JSON.stringify(n));
      return n;
    });
  const q = useAll({ ...f, caller: acc.admin ? f.caller : '' });
  const t0 = useRef<ReturnType<typeof setTimeout>>(undefined);
  const rows = q.data?.pages.flatMap(p => p.rows) || [],
    total = q.data?.pages[0]?.total ?? 0;
  return (
    <>
      <div className="ld-filters">
        <label className="search">
          <Icon name="search" />
          {/* not a controlled box: the search waits until the typing stops */}
          <input
            id="ldq"
            placeholder="Name, phone, course or lead number"
            defaultValue={f.q}
            aria-label="Search leads"
            onInput={e => {
              const v = e.currentTarget.value.trim();
              clearTimeout(t0.current);
              t0.current = setTimeout(() => set({ q: v }), 300);
            }}
          />
        </label>
        <select id="ldst" aria-label="Status" value={f.status} onChange={e => set({ status: e.target.value })}>
          <option value="">Every lead</option>
          <option value="open">Open</option>
          <option value="late">Late</option>
          {Object.entries(STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
          <option value="closed">Closed</option>
        </select>
        <select id="ldso" aria-label="Source" value={f.source} onChange={e => set({ source: e.target.value })}>
          <option value="">From anywhere</option>
          <option value="whatsapp">WhatsApp</option>
          <option value="import">Imported</option>
          <option value="manual">Added by hand</option>
        </select>
        {acc.admin && (
          <select id="ldca" aria-label="Tele-caller" value={f.caller} onChange={e => set({ caller: e.target.value })}>
            <option value="">Every tele-caller</option>
            <option value="none">Nobody yet</option>
            {callers.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="btn" id="ldadd" onClick={() => ui.add()}>
          <Icon name="plus" /> Add lead
        </button>
      </div>
      <div className="muted small" id="ldtot">
        {q.data && `${total} lead${total === 1 ? '' : 's'}`}
      </div>
      <div className="ld-rows" id="ldrows">
        {q.isLoading ? (
          'Loading…'
        ) : q.error && !q.data ? (
          <ErrorLine error={q.error} />
        ) : rows.length ? (
          rows.map(l => <LeadRow key={l.id} l={l} />)
        ) : (
          <Empty title="No leads match">Try another word or filter.</Empty>
        )}
      </div>
      <p>
        <button type="button" className="btn" id="ldmore" hidden={!q.hasNextPage} disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          Show more
        </button>
      </p>
    </>
  );
}
