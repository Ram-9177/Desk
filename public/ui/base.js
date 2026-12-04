import { isGeneral } from '../shared.js';
import { I, api, avatar, cardHeading, collectForm, customFields, dlg, emptyState, pill, shortDate, typeFields } from './components.js';

export const $ = s => document.querySelector(s),
  app = $('#app');
// Mail desk screens: loaded only for people with a mail role, and only when the campus has the Mail desk on (Tenants → Features)
let mailMod = null;
export const mailJs = () =>
  (mailMod ||= import('../mail.js')
    .then(m => {
      m.initMail({ api, esc, toast, I, dlg, pill, avatar, emptyState, shortDate, cardHeading, customFields, typeFields, collectForm, isGeneral });
      return m;
    })
    .catch(e => {
      mailMod = null;
      throw e;
    })); // a failed load is tried again next time, never cached
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const fmt = iso => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const toast = (m, ms = 3500) => {
  const t = $('#toast');
  t.textContent = m;
  t.style.display = 'block';
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.style.display = 'none'), ms);
};
