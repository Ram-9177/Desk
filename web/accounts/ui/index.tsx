// The Accounts component library: small, our own (no Radix or shadcn), drawn with ONE Desk's own classes (buttons,
// cards, tabs, fields) so it follows the Desk theme, light and dark, with Tailwind for the layout.
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type InputHTMLAttributes } from 'react';
import { useHost } from '../host.tsx';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const { icon } = useHost();
  return <span className="inline-flex shrink-0 [&>svg]:block" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon(name, size) }} />;
}
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' | 'soft'; icon?: string };
export function Button({ variant, icon, children, className, type = 'button', ...p }: BtnProps) {
  return (
    <button type={type} className={cx('btn inline-flex items-center gap-1.5', variant, className)} {...p}>
      {icon && <Icon name={icon} size={15} />}
      {children}
    </button>
  );
}
export function IconButton({ icon, label, danger, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: string; label: string; danger?: boolean }) {
  return (
    <button type="button" className={cx('ibtn', danger && 'text-[var(--danger)]')} aria-label={label} title={label} {...p}>
      <Icon name={icon} size={17} />
    </button>
  );
}
export function Card({
  title,
  icon,
  children,
  className,
  action,
}: {
  title?: ReactNode;
  icon?: string;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
}) {
  return (
    <section className={cx('card m-0', className)}>
      {title && (
        <div className="chead flex items-center gap-2">
          {icon && <Icon name={icon} />}
          <span className="flex-1">{title}</span>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
export function Empty({ title, line }: { title: string; line?: string }) {
  return (
    <div className="card empty">
      <span className="et">{title}</span>
      {line && <span>{line}</span>}
    </div>
  );
}
export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx('!m-0 flex flex-col gap-1', className)}>
      <span>{label}</span>
      {children}
      {hint && <small className="muted">{hint}</small>}
    </label>
  );
}
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} />;
export function Select({ options, ...p }: SelectHTMLAttributes<HTMLSelectElement> & { options: [string, string][] }) {
  return (
    <select {...p}>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}
// a money figure at the top of a tab; tone: out (paid), in (received), oa (advances), hot (needs attention)
export function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'out' | 'in' | 'oa' | 'hot' }) {
  return (
    <div className={cx('acx-k', tone)}>
      <span>{label}</span>
      <b>{value}</b>
      {sub && <small>{sub}</small>}
    </div>
  );
}
export const Kpis = ({ children }: { children: ReactNode }) => <div className="acx-kpis">{children}</div>;
export function Badge({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className={cx('acx-badge', `acx-${tone}`)}>{children}</span>;
}
export function Bar({ value, max, tone }: { value: number; max: number; tone?: 'in' | 'out' }) {
  return (
    <span className={cx('acx-bar', tone)}>
      <i style={{ width: `${max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0}%` }} />
    </span>
  );
}
// a pop-up (the browser's own <dialog>: Escape and the backdrop work as everywhere in ONE Desk)
export function Dialog({
  title,
  children,
  onClose,
  onSubmit,
  ok = 'Save',
  wide,
  error,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  onSubmit: (form: HTMLFormElement) => void | Promise<void>;
  ok?: string;
  wide?: boolean;
  error?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal?.();
    return () => d.close?.();
  }, []);
  return (
    <dialog ref={ref} className={cx(wide && 'w-[min(760px,96vw)]')} onClose={onClose}>
      <form
        method="dialog"
        data-fast
        onSubmit={e => {
          e.preventDefault();
          void onSubmit(e.currentTarget);
        }}
      >
        <h2>{title}</h2>
        {children}
        <div className="err" role="alert">
          {error}
        </div>
        <p className="row">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary">{ok}</button>
        </p>
      </form>
    </dialog>
  );
}
export function Loading({ what = '' }: { what?: string }) {
  return <p className="muted">Loading{what ? ' ' + what : ''}…</p>;
}
export function ErrorLine({ error }: { error: unknown }) {
  return <p className="err">{(error as Error)?.message || 'Something went wrong'}</p>;
}
