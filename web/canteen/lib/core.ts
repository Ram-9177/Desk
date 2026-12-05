// The canteen screens' shared rules: money, waits, hours, deal badges, the remembered choices (per computer).
export const rupees = (p: number) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
// a wait in minutes, as people say it: 12 min, 1 h 5 min, 1 day 18 h
export const minsText = (m: number) =>
  m < 60
    ? `${m} min`
    : m < 1440
      ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
      : `${Math.floor(m / 1440)} day${m >= 2880 ? 's' : ''}${Math.floor((m % 1440) / 60) ? ` ${Math.floor((m % 1440) / 60)} h` : ''}`;
export const ls = {
  get: <T>(k: string, d: T): T => {
    try {
      return JSON.parse(localStorage.getItem(k) as string) ?? d;
    } catch {
      return d;
    }
  },
  set: (k: string, v: unknown) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* private mode */
    }
  },
};
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const t12 = (hm: string | null | undefined) => {
  if (!hm) return '';
  const [h, m] = hm.split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`;
};
const daysText = (d: number[]) =>
  d.length === 7 ? 'every day' : d.join() === '1,2,3,4,5,6' ? 'Mon–Sat' : d.join() === '1,2,3,4,5' ? 'Mon–Fri' : d.map(x => DAYS[x]).join(', ');
export interface Hours {
  open: string;
  close: string;
  days: number[];
  last_order_min?: number;
}
export const hoursText = (h: Hours | null | undefined) =>
  h ? `${t12(h.open)} – ${t12(h.close)}, ${daysText(h.days)}${h.last_order_min ? ` · last orders ${h.last_order_min} min before closing` : ''}` : '';
export const timeIST = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
// a short chime + buzz (a new order, an order ready), if the device allows sound
export const chime = (freq = 880) => {
  try {
    navigator.vibrate?.([200, 100, 200]);
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext,
      a = new AC(),
      o = a.createOscillator(),
      g = a.createGain();
    o.connect(g);
    g.connect(a.destination);
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.2, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.8);
    o.start();
    o.stop(a.currentTime + 0.8);
  } catch {
    /* no sound */
  }
};
const minsLeft = (iso: string | null | undefined) => (iso ? Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 6e4)) : null);
export const left = (iso: string | null | undefined) => {
  const m = minsLeft(iso);
  return m == null ? '' : m >= 60 ? ` · ${Math.floor(m / 60)}h ${m % 60 ? (m % 60) + 'm ' : ''}left` : ` · ${m} min left`;
};
export interface Deal {
  kind: string;
  pct: number;
  until?: string | null;
}
export const dealText = (d: Deal) =>
  d.kind === 'flash'
    ? `⚡ Flash sale −${d.pct}%${left(d.until)}`
    : d.kind === 'eod'
      ? `🌙 End-of-day −${d.pct}%${left(d.until)}`
      : `−${d.pct}% off${left(d.until)}`;
export const pic = (it: { img?: string | null; show_photo?: number } | null | undefined) => !!it?.img && it.show_photo !== 0;
export const na = (it: { available?: number } | null | undefined) => it?.available === 0;
