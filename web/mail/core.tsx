// The Mail desk's shared pieces: lanes, reply-target (SLA) chips, status pills, the sub-tabs, and the data hooks.
import { useQuery } from '@tanstack/react-query';
import { useLocation } from 'react-router';
import { useHost } from '../shared/host.tsx';
import { Pill } from '../shared/desk.tsx';

export const LANES: [string, string][] = [
  ['important', 'Important'],
  ['needs_reply', 'Needs reply'],
  ['review', 'Review'],
  ['auto', 'Auto-handled'],
  ['noise', 'Noise'],
];
const LANE = Object.fromEntries(LANES);
const SLA: Record<string, [string, string]> = {
  on_track: ['On track', 'open'],
  warning: ['Reply soon', 'hold'],
  escalated: ['Escalated', 'overdue'],
  escalated_2: ['Escalated ×2', 'overdue'],
  met: ['Replied', 'closed'],
  breached_met: ['Replied late', 'rejected'],
};
export const STATUS: Record<string, string> = {
  open: 'Open',
  in_progress: 'In progress',
  hold: 'On hold',
  closed: 'Closed',
  rejected: 'Rejected',
  forwarded: 'Forwarded',
};
export const ROLE: Record<string, string> = { nodal: 'Nodal officer', escalation: 'Escalation officer' };
export const MODE: Record<string, string> = { off: 'Off', shadow: 'Shadow (read and sort only)', live: 'Live' };
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const left = (iso: string) => {
  const m = Math.round((Date.parse(iso) - Date.now()) / 6e4),
    a = Math.abs(m),
    t = a >= 1440 ? `${Math.round(a / 1440)}d` : a >= 60 ? `${Math.floor(a / 60)}h ${a % 60 ? (a % 60) + 'm' : ''}`.trim() : `${a}m`;
  return m >= 0 ? `${t} left` : `${t} late`;
};
export function SlaChip({ w, due, responded }: { w?: string | null; due?: string | null; responded?: boolean }) {
  if (!w) return null;
  const [l, s] = SLA[w] || [w, 'open'];
  return (
    <span className={`mchip sla-${s}`} title={l}>
      {l}
      {due && !responded && !['met', 'breached_met'].includes(w) ? ` · ${left(due)}` : ''}
    </span>
  );
}
export const StatusPill = ({ s }: { s: string }) =>
  s === 'forwarded' ? (
    <span className="pill st">
      <i className="sdot" style={{ background: 'var(--accent)' }}></i>Forwarded
    </span>
  ) : (
    <Pill s={s} />
  );
export const LaneChip = ({ l }: { l: string }) => <span className={`mchip lane-${l}`}>{LANE[l] || l}</span>;
// a <select> from [value, label] pairs
export function Sel({
  name,
  opts,
  cur,
  ...rest
}: { name: string; opts: [string, string][]; cur?: string | null } & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'name'>) {
  return (
    <select name={name} defaultValue={cur ?? ''} {...rest}>
      {opts.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}
export interface Me {
  off?: boolean;
  can_turn_on?: boolean;
  role?: string | null;
  admin?: boolean;
  setup?: boolean;
  hr?: boolean;
  confirm?: number;
  channels: { id: string; address: string; mode: string }[];
}
export function useMe() {
  const { api, tenant } = useHost();
  return useQuery<Me>({ queryKey: ['mail', tenant(), 'me'], queryFn: () => api<Me>('/maildesk/me') });
}
// the sub-tabs: plain links to the desk's own addresses (#/c/mail/…), so a new tab or a bookmark opens the same page
export function SubNav({ me }: { me: Me }) {
  const p = useLocation().pathname,
    on = p.startsWith('/confirm') ? 'confirm' : p.startsWith('/hr') ? 'hr' : p.startsWith('/settings') ? 'settings' : 'list';
  const tab = (k: string, href: string, l: React.ReactNode) => (
    <a className={'tab' + (on === k ? ' on' : '')} href={href}>
      {l}
    </a>
  );
  return (
    <div className="tabs mt-tabs" data-subnav style={{ marginBottom: 12 }}>
      {tab('list', '#/c/mail', 'Mail')}
      {tab(
        'confirm',
        '#/c/mail/confirm',
        <>
          <span>Confirm auto-replies</span>
          {!!me.confirm && <span className="cnt">{me.confirm}</span>}
        </>,
      )}
      {me.hr && tab('hr', '#/c/mail/hr', 'HR candidates')}
      {me.setup && tab('settings', '#/c/mail/settings', 'Settings')}
    </div>
  );
}
