import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { useEffect, useRef } from 'react';

/** ONE Desk's own small components: buttons, fields, cards, a dialog, tabs and the empty, loading and error states. */
export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

type Kind = 'primary' | 'plain' | 'danger' | 'soft';
export function Button({ kind = 'plain', className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: Kind }) {
  return (
    <button
      type="button"
      {...p}
      className={cx(
        'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition disabled:opacity-50',
        kind === 'primary' && 'bg-accent text-white hover:bg-accent-hover',
        kind === 'plain' && 'border border-input bg-surface text-text hover:bg-hover',
        kind === 'danger' && 'border border-danger bg-surface text-danger hover:bg-danger-soft',
        kind === 'soft' && 'bg-accent-soft text-accent hover:bg-hover',
        className,
      )}
    />
  );
}
export const input = 'min-h-10 w-full rounded-lg border border-input bg-surface px-3 text-sm text-text placeholder:text-meta';
export function Field({ label, hint, children, wide }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={cx('flex min-w-0 flex-col gap-1 text-sm font-medium', wide && 'sm:col-span-2')}>
      {label}
      {children}
      {hint && <span className="text-xs font-normal text-meta">{hint}</span>}
    </label>
  );
}
export function Card({ title, actions, children, className }: { title?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('rounded-xl border border-border bg-surface p-4 shadow-[0_1px_2px_rgba(16,24,40,.04)]', className)} aria-label={title}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-base font-semibold">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}
export const Said = ({ error }: { error: unknown }) =>
  error ? (
    <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
      {error instanceof Error ? error.message : 'Something went wrong. Please try again.'}
    </p>
  ) : null;
export const Loading = ({ what }: { what: string }) => <p className="py-8 text-center text-meta">Loading {what}…</p>;
export const Empty = ({ title, hint }: { title: string; hint?: string }) => (
  <div className="rounded-xl border border-dashed border-border bg-surface px-4 py-10 text-center">
    <p className="font-semibold">{title}</p>
    {hint && <p className="mt-1 text-sm text-meta">{hint}</p>}
  </div>
);
export function Tabs<K extends string>({ tabs, on, pick }: { tabs: [K, string][]; on: K; pick: (k: K) => void }) {
  return (
    <div role="tablist" className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
      {tabs.map(([k, l]) => (
        <button
          key={k}
          role="tab"
          aria-selected={on === k}
          onClick={() => pick(k)}
          className={cx('-mb-px min-h-10 shrink-0 border-b-2 px-3 text-sm font-semibold', on === k ? 'border-accent text-accent' : 'border-transparent text-meta hover:text-text')}
        >
          {l}
        </button>
      ))}
    </div>
  );
}
/** A modal dialog (the browser's own <dialog>): Escape and Cancel close it. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal?.();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      open={typeof HTMLDialogElement !== 'undefined' && !('showModal' in HTMLDialogElement.prototype) ? true : undefined}
      className={cx('m-auto w-[min(100%-2rem,36rem)] rounded-xl border border-border bg-surface p-0 text-text backdrop:bg-black/40', wide && 'w-[min(100%-2rem,52rem)]')}
    >
      <div className="max-h-[85dvh] overflow-y-auto p-5">
        <h2 className="mb-4 text-lg font-semibold">{title}</h2>
        {children}
      </div>
    </dialog>
  );
}
export const rupees = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
export const day = (iso: string) => (iso ? new Date(iso + (iso.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
