// A lead in a list: the card on To call (call, WhatsApp, log the call) and the row on All leads.
import { useLeadsUi } from './App.tsx';
import { ago, fmt } from './lib/time.ts';
import type { Lead } from './lib/types.ts';
import { Icon, StatusPill, WaIcon, WhenLine, cx, tel, wa } from './ui.tsx';

export function LeadCard({ l, admin }: { l: Lead; admin: boolean }) {
  const ui = useLeadsUi();
  return (
    <article
      className={cx('card ld-card', l.late && 'late')}
      data-id={l.id}
      onClick={e => {
        if (!(e.target as HTMLElement).closest('a,button')) ui.open(l.id);
      }}
    >
      <div className="ld-top">
        <div className="ld-who">
          <b>{l.name || 'No name yet'}</b> <span className="ld-ref">{l.ref}</span>
          {l.unread && <span className="ld-new">New message</span>}
        </div>
        <StatusPill l={l} />
      </div>
      <div className="ld-sub">
        {l.phone_text}
        {l.course && ` · ${l.course}`}
        {l.city && ` · ${l.city}`} · {l.source_text} {ago(l.created_at)}
        {admin && l.caller && (
          <>
            {' · '}
            <Icon name="user" size={12} /> {l.caller}
          </>
        )}
      </div>
      {l.message && <p className="ld-msg">“{l.message.length > 180 ? l.message.slice(0, 180) + '…' : l.message}”</p>}
      <WhenLine l={l} />
      <div className="ld-act">
        <a className="btn primary" href={tel(l)} data-call={l.id} onClick={() => ui.called(l.id)}>
          <Icon name="phone" /> Call
        </a>
        <a className="btn" href={wa(l)} target="_blank" rel="noopener">
          <WaIcon /> WhatsApp
        </a>
        <button type="button" className="btn" data-log={l.id} onClick={() => ui.open(l.id, true)}>
          <Icon name="pencil" size={15} /> Log call
        </button>
      </div>
    </article>
  );
}
export function LeadRow({ l }: { l: Lead }) {
  const ui = useLeadsUi();
  return (
    <button type="button" className={cx('ld-row', l.late && 'late')} data-open={l.id} onClick={() => ui.open(l.id)}>
      <span className="ld-ref">{l.ref}</span>
      <span className="ld-rn">
        <b>{l.name || 'No name yet'}</b>
        <small>
          {l.phone_text}
          {l.course && ' · ' + l.course}
        </small>
      </span>
      <span className="ld-rc">{l.caller || <i>Nobody yet</i>}</span>
      <span className="ld-rd">{fmt(l.created_at)}</span>
      <StatusPill l={l} />
    </button>
  );
}
