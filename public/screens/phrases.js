// Admin: the ready-made reply sentences that ticket updates offer (Email settings → Reply sentences). The ticket desk
// itself is React (web/desk/).
import { esc, toast } from '../ui/base.js';
import { api, dlg } from '../ui/components.js';

// Admin: the ready-made reply sentences, for the whole campus or one team (one sentence per line).
// A team uses its own list for a step; without one, its main team's; then the whole campus's; then the standard text.
export async function phraseEditor(scope = '*') {
  const [svcs, pr] = await Promise.all([api('/services'), api('/reply-phrases')]),
    saved = pr.saved || {},
    base = saved['*'] || {},
    parent = svcs.find(s => s.id === scope)?.parent_id;
  const own = k => saved[scope]?.[k],
    listFor = k => own(k) || (parent && saved[parent]?.[k]) || (scope !== '*' && base[k]) || pr.defaults[k];
  const from = k =>
    own(k)
      ? scope === '*'
        ? ''
        : 'this team’s own'
      : parent && saved[parent]?.[k]
        ? 'from its main team'
        : scope !== '*' && base[k]
          ? 'from the whole campus'
          : 'standard text';
  const first = Object.fromEntries(Object.keys(pr.steps).map(k => [k, listFor(k).join('\n')]));
  const d = dlg(
    `<h2>Ready-made reply sentences</h2><div class="muted small">One sentence per line, up to 12 per step. Spelling is tidied when you save, and you see the result. A step you leave as it is keeps following ${scope === '*' ? 'the standard text' : 'its main team or the whole campus'}; an emptied step goes back to that too.</div>
    <label>For</label><select name="scope" id="phsc"><option value="*">Whole campus</option>${svcs
      .filter(s => s.is_active)
      .map(
        s => `<option value="${s.id}" ${s.id === scope ? 'selected' : ''}>${s.parent_id ? '— ' : ''}${esc(s.name)}${saved[s.id] ? ' (own list)' : ''}</option>`,
      )
      .join('')}</select>
    ${Object.entries(pr.steps)
      .map(
        ([k, l]) =>
          `<label>${esc(l)}${from(k) ? ` <small>(${from(k)})</small>` : ''}</label><textarea name="ph_${k}" rows="4" maxlength="2600">${esc(first[k])}</textarea>`,
      )
      .join('')}
    ${scope !== '*' && saved[scope] ? '<label class="chk" style="margin-top:12px"><input type="checkbox" name="reset"> Drop this team’s own lists (it follows its main team or the whole campus again)</label>' : ''}`,
    async f => {
      // only the steps that were changed are saved: the others keep following the main team or the campus
      const changed = Object.keys(pr.steps).filter(k => f['ph_' + k].value.trim() !== first[k].trim());
      if (!changed.length && !f.reset?.checked) {
        toast('Nothing was changed');
        return;
      }
      await api('/reply-phrases', {
        method: 'PUT',
        body: { scope, reset: !!f.reset?.checked, phrases: Object.fromEntries(changed.map(k => [k, f['ph_' + k].value.split('\n')])) },
      });
      toast('Sentences saved');
      setTimeout(() => phraseEditor(scope), 0);
    },
  ); // open again: this is how they were saved
  d.style.maxWidth = '640px';
  const sel = d.querySelector('#phsc'),
    dirty = () => Object.keys(pr.steps).some(k => d.querySelector(`[name=ph_${k}]`).value.trim() !== first[k].trim());
  sel.value = scope;
  sel.onchange = e => {
    if (dirty() && !confirm('You changed sentences here and have not saved them. Leave without saving?')) {
      sel.value = scope;
      return;
    }
    d.close();
    phraseEditor(e.target.value);
  };
}
