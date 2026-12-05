// Dates and money as the accounts office writes them: 05/12/2026, ₹1,23,456.50
export const dmy = (iso?: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso || '');
export const inr = (n: number | string | null | undefined) => {
  const v = Number(n || 0);
  return '₹' + v.toLocaleString('en-IN', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
};
export const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const monthStart = () => todayIso().slice(0, 8) + '01';
// the Indian financial year starts in April
export const fyStart = () => {
  const t = todayIso(),
    y = Number(t.slice(0, 4));
  return `${t.slice(5, 7) >= '04' ? y : y - 1}-04-01`;
};
export const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
