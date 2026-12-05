// A dialog in ONE Desk's own shape (like its dlg()): the form, a line for the error, Close and the main button. Closing it
// (Esc, Close, after Save) calls onClose; the caller takes it off the page. The main button is disabled while onSubmit
// runs, so a double tap saves once.
import { useEffect, useRef, type ReactNode } from 'react';

export function Dialog({
  children,
  onClose,
  onSubmit,
  ok,
  close = 'Cancel',
  error,
  className,
  okDisabled,
  okId,
}: {
  children: ReactNode;
  onClose: () => void;
  onSubmit?: (form: HTMLFormElement) => Promise<void>;
  ok?: string;
  close?: string;
  error?: string;
  className?: string;
  okDisabled?: boolean; // the main button waits (nothing chosen yet)
  okId?: string;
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
            if (sb.isConnected) sb.disabled = sb.dataset.off === '1'; // as the latest render left it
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
            <button className="btn primary" value="ok" id={okId} disabled={okDisabled} data-off={okDisabled ? '1' : '0'}>
              {ok}
            </button>
          )}
        </p>
      </form>
    </dialog>
  );
}
