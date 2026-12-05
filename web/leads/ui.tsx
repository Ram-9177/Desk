// The small pieces every Leads screen uses, drawn with ONE Desk's own classes (22-leads.css and the shared ones), so
// Leads looks like the rest of ONE Desk in light and dark.
import { useEffect, useRef, type ReactNode } from 'react';
import { useHost } from '../shared/host.tsx';
import type { Lead } from './lib/types.ts';
import { when } from './lib/time.ts';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
// ONE Desk's own icons (its icon set comes in through the host)
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const { icon } = useHost();
  return <span style={{ display: 'contents' }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon(name, size) }} />;
}
export const WaIcon = ({ size = 16 }: { size?: number }) => (
  <svg
    aria-hidden="true"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M3 21l1.7-5A8.5 8.5 0 1 1 8 19.3z" />
    <path d="M9 9.5c0 3 2.5 5.5 5.5 5.5l1.2-1.4-2-1-1 .8a4 4 0 0 1-2.1-2.1l.8-1-1-2z" />
  </svg>
);
export const tel = (l: Pick<Lead, 'phone'>) => `tel:+${l.phone}`;
export const wa = (l: Pick<Lead, 'phone'>) => `https://wa.me/${l.phone}`;
export const StatusPill = ({ l }: { l: Pick<Lead, 'status' | 'status_text'> }) => <span className={`ld-st s-${l.status}`}>{l.status_text}</span>;
// what is next for a lead: its first call, the next call, or how it was closed
export function WhenText({ l }: { l: Lead }) {
  if (l.status === 'new')
    return l.late ? (
      <>
        <b>Late:</b> first call was due {when(l.due_at)}
      </>
    ) : (
      <>First call by {when(l.due_at)}</>
    );
  if (l.open)
    return (
      <>
        {l.late && <b>Late: </b>}
        {l.status === 'interested' ? 'Follow up' : l.status === 'trying' ? 'Try again' : 'Call back'} {when(l.next_call_at)}
        {!!l.attempts && ` · ${l.attempts} call${l.attempts === 1 ? '' : 's'} so far`}
      </>
    );
  return (
    <>
      {l.status_text} {when(l.closed_at)}
      {l.close_reason && ` · ${l.close_reason}`}
    </>
  );
}
export const WhenLine = ({ l }: { l: Lead }) => (
  <div className={cx('ld-when', l.late && 'late')}>
    <Icon name={l.late ? 'alert' : 'clock'} size={14} /> <WhenText l={l} />
  </div>
);
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="card empty">
    <span className="et">{title}</span>
    {children && <span>{children}</span>}
  </div>
);
export const Loading = () => <p className="muted">Loading…</p>;
export const ErrorLine = ({ error }: { error: unknown }) => <p className="err">{(error as Error)?.message || 'Could not load'}</p>;

// A dialog in ONE Desk's own shape (like its dlg()): the form, a line for the error, Close and the main button.
// Closing it (Esc, Close, after Save) calls onClose; the caller takes it off the page.
export function Dialog({
  children,
  onClose,
  onSubmit,
  ok,
  close = 'Cancel',
  error,
  className,
}: {
  children: ReactNode;
  onClose: () => void;
  onSubmit?: (form: HTMLFormElement) => Promise<void>;
  ok?: string;
  close?: string;
  error?: string;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    busy = useRef(false);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal?.();
    return () => d.close?.();
  }, []);
  return (
    <dialog ref={ref} className={className} onClose={onClose}>
      <form
        method="dialog"
        id="df"
        onSubmit={async e => {
          const sb = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
          e.preventDefault();
          if (sb?.value !== 'ok' || !onSubmit || busy.current) return;
          busy.current = true; // no double Save
          sb.disabled = true;
          try {
            await onSubmit(e.currentTarget);
          } finally {
            busy.current = false;
            if (sb.isConnected) sb.disabled = false;
          }
        }}
      >
        {children}
        <div className="err" id="derr" role="alert">
          {error}
        </div>
        <p className="row">
          <button type="button" className="btn" value="cancel" onClick={() => ref.current?.close()}>
            {close}
          </button>
          {ok && (
            <button className="btn primary" value="ok">
              {ok}
            </button>
          )}
        </p>
      </form>
    </dialog>
  );
}
