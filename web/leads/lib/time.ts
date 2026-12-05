// Times as the Leads screens say them, in India time: "today 4:30 pm", "2 h ago", "1 h 30 min", and the quick picks for
// the next call ("Tomorrow 10 am"), worked out in the phone's own time.
const TZ = 'Asia/Kolkata';
export const fmt = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' }) : '—';
export const dayKey = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
const clock = (d: Date) => d.toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
// "today 4:30 pm", "tomorrow 10:00 am", "yesterday 9:15 am", "Mon, 2 Dec, 10:00 am"
export const when = (iso: string | null | undefined, nowMs = Date.now()) => {
  if (!iso) return '';
  const d = new Date(iso),
    k = dayKey(d),
    t = dayKey(new Date(nowMs)),
    tm = dayKey(new Date(nowMs + 864e5)),
    y = dayKey(new Date(nowMs - 864e5));
  return k === t
    ? `today ${clock(d)}`
    : k === tm
      ? `tomorrow ${clock(d)}`
      : k === y
        ? `yesterday ${clock(d)}`
        : d.toLocaleString('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};
export const ago = (iso: string, nowMs = Date.now()) => {
  const m = Math.round((nowMs - Date.parse(iso)) / 6e4);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`;
};
export const mins = (m: number | null | undefined) =>
  m == null ? '—' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60 ? (m % 60) + ' min' : ''}`.trim() : `${Math.round(m / 144) / 10} days`;
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---------- next-call quick picks (the phone's local time) ----------
export const at = (days: number, h: number, m = 0, from = new Date()) => {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  d.setHours(h, m, 0, 0);
  return d;
};
const nextMon = (from = new Date()) => {
  const d = at(1, 10, 0, from);
  while (d.getDay() !== 1) d.setDate(d.getDate() + 1);
  return d;
};
export const QUICK: [string, (from?: Date) => Date][] = [
  ['In 1 hour', (f = new Date()) => new Date(f.getTime() + 36e5)],
  ['In 3 hours', (f = new Date()) => new Date(f.getTime() + 3 * 36e5)],
  ['This evening 5 pm', f => at(0, 17, 0, f)],
  ['Tomorrow 10 am', f => at(1, 10, 0, f)],
  ['Tomorrow 4 pm', f => at(1, 16, 0, f)],
  ['In 2 days', f => at(2, 10, 0, f)],
  ['Next Monday', nextMon],
];
// the value a datetime-local box takes
export const localVal = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
