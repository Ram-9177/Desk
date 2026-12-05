// Meals, places & tags (campus admins): the meals and their serving times, the "What stood out?" tags (order, praise or
// issue), the messes and canteens. Everything is checked by the server and saved together.
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useHost } from '../../shared/host.tsx';
import { ErrorLine, Icon, Loading, cx } from '../../shared/desk.tsx';
import { useSave, useSettings, type Settings as S } from '../api.ts';

export function Settings() {
  const q = useSettings();
  if (q.isLoading) return <Loading />;
  if (!q.data) return <ErrorLine error={q.error} />;
  return <Form s={q.data} key={JSON.stringify(q.data)} />;
}
let seq = 0;
const nextId = () => `n${++seq}`;
function Form({ s }: { s: S }) {
  const { toast } = useHost(),
    save = useSave();
  const [meals, setMeals] = useState(() => s.meals.map(m => ({ ...m, rid: nextId() })));
  const [tags, setTags] = useState(() => s.chips.map(c => ({ tag: c, good: (s.good_chips || []).includes(c) })));
  const [locs, setLocs] = useState(() => s.locations.map(l => ({ ...l, rid: nextId() })));
  const [err, setErr] = useState('');
  const newTag = useRef<HTMLInputElement>(null),
    mealsBox = useRef<HTMLDivElement>(null);
  // the tag list changes at once (the list is read right after a tap)
  const tagsNow = (f: (t: typeof tags) => typeof tags) => flushSync(() => setTags(f));
  const addTag = () => {
    const v = (newTag.current?.value || '').trim().replace(/\s+/g, ' ');
    if (!v) return;
    if (tags.some(x => x.tag.toLowerCase() === v.toLowerCase())) return toast('That tag is already there');
    if (tags.length >= 20) return toast('At most 20 tags');
    tagsNow(t => [...t, { tag: v, good: false }]);
    newTag.current!.value = '';
    newTag.current!.focus();
  };
  const move = (i: number, by: number) =>
    tagsNow(t => {
      const j = i + by;
      if (j < 0 || j >= t.length) return t;
      const c = t.slice();
      [c[i], c[j]] = [c[j], c[i]];
      return c;
    });
  return (
    <form
      id="fset"
      className="card"
      style={{ maxWidth: 720 }}
      onSubmit={async e => {
        e.preventDefault();
        const f = e.currentTarget;
        try {
          await save.mutateAsync({
            locations: [...f.querySelectorAll<HTMLElement>('.locrow')].map(r => ({
              id: r.dataset.id || undefined,
              name: r.querySelector<HTMLInputElement>('[name=lname]')!.value,
              active: r.querySelector<HTMLInputElement>('[name=lact]')!.checked,
            })),
            meals: [...f.querySelectorAll<HTMLElement>('.mealrow')].map(r => ({
              key: r.dataset.key || undefined,
              name: r.querySelector<HTMLInputElement>('[name=mname]')!.value,
              start: r.querySelector<HTMLInputElement>('[name=mstart]')!.value,
              end: r.querySelector<HTMLInputElement>('[name=mend]')!.value,
              active: r.querySelector<HTMLInputElement>('[name=mact]')!.checked,
            })),
            chips: tags.map(x => x.tag),
            good_chips: tags.filter(x => x.good).map(x => x.tag),
          });
          setErr('');
          toast('Saved');
        } catch (er) {
          setErr((er as Error).message);
        }
      }}
    >
      <b>Meals</b>
      <div className="muted small">
        The meals students pick when they share feedback or report a problem, with their serving times (campus time). The form starts on the meal being served,
        or the one just finished. Meals are listed in serving order (by their From time). Untick a meal to hide it; removing one deletes it if it was never
        rated, otherwise it is hidden and its old ratings stay in the reports.
      </div>
      <div className="mealhd muted small">
        <span>Name</span>
        <span>From</span>
        <span>To</span>
        <span />
        <span />
      </div>
      <div id="meals" ref={mealsBox}>
        {meals.map(m => (
          <div className="mealrow" data-key={m.key || ''} key={m.rid}>
            <input name="mname" defaultValue={m.name || ''} placeholder="e.g. Brunch" required maxLength={40} aria-label="Meal name" />
            <input type="time" name="mstart" defaultValue={m.start || '12:00'} required aria-label="From" />
            <input type="time" name="mend" defaultValue={m.end || '13:00'} required aria-label="To" />
            <label className="chk">
              <input type="checkbox" name="mact" defaultChecked={m.active !== false} /> Shown
            </label>
            <button type="button" className="iconbtn mdel" aria-label="Remove meal" onClick={() => setMeals(l => l.filter(x => x.rid !== m.rid))}>
              <Icon name="x" />
            </button>
          </div>
        ))}
      </div>
      <p>
        <button
          type="button"
          className="btn soft"
          id="addmeal"
          onClick={() => {
            flushSync(() => setMeals(l => [...l, { key: '', name: '', color: '', start: '12:00', end: '13:00', active: true, rid: nextId() }]));
            mealsBox.current?.lastElementChild?.querySelector('input')?.focus();
          }}
        >
          <Icon name="plus" /> Add meal
        </button>
      </p>
      <b style={{ display: 'block', marginTop: 18 }}>Feedback tags</b>
      <div className="muted small">
        The “What stood out?” choices students tap on the feedback form. Add your own, remove the ones you don't want, and use ‹ › to set the order. Up to 20.
        Tap <b>issue</b> on a tag that is praise (Tasty, Good food): praise is not counted under “Needs attention” or “Top issues”.
      </div>
      <div className="tagedit" id="tags">
        {tags.map((t, i) => (
          <span className={cx('tagc', t.good && 'good')} data-tag={t.tag} key={t.tag}>
            <button type="button" className="tg-mv" data-l aria-label={`Move ${t.tag} left`} onClick={() => move(i, -1)}>
              ‹
            </button>
            <b>{t.tag}</b>
            <button
              type="button"
              className="tg-gd"
              data-g
              aria-pressed={t.good}
              title="Praise or issue?"
              onClick={() => tagsNow(l => l.map((x, j) => (j === i ? { ...x, good: !x.good } : x)))}
            >
              {t.good ? '👍 praise' : 'issue'}
            </button>
            <button type="button" className="tg-mv" data-r aria-label={`Move ${t.tag} right`} onClick={() => move(i, 1)}>
              ›
            </button>
            <button type="button" className="tg-x" data-x aria-label={`Remove ${t.tag}`} onClick={() => tagsNow(l => l.filter((_, j) => j !== i))}>
              <Icon name="x" size={14} />
            </button>
          </span>
        ))}
      </div>
      <div className="tagadd">
        <input
          id="tagnew"
          ref={newTag}
          maxLength={30}
          placeholder="New tag, e.g. Too spicy"
          aria-label="New tag"
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addTag();
            }
          }}
        />
        <button type="button" className="btn soft" id="tagaddb" disabled={tags.length >= 20} onClick={addTag}>
          <Icon name="plus" /> Add tag
        </button>
      </div>
      <div className="muted small" id="tagn">
        {tags.length} of 20 tags · shown on the form in this order
      </div>
      <b style={{ display: 'block', marginTop: 18 }}>Messes and canteens</b>
      <div className="muted small">Students pick one when they share feedback or report. Untick to hide one without losing its history.</div>
      <div id="locs">
        {locs.map(l => (
          <div className="row locrow" data-id={l.id || undefined} key={l.rid}>
            <div>
              <input name="lname" defaultValue={l.name} placeholder="e.g. Boys mess" required aria-label="Mess or canteen" />
            </div>
            <div style={{ flex: '0 0 auto', alignSelf: 'center' }}>
              <label style={{ margin: 0, fontWeight: 400 }}>
                <input type="checkbox" name="lact" defaultChecked={!!l.active} /> Shown
              </label>
            </div>
          </div>
        ))}
      </div>
      <p>
        <button
          type="button"
          className="btn soft"
          id="addloc"
          onClick={() => setLocs(l => [...l, { id: '', name: '', active: 1, sort_order: l.length, rid: nextId() }])}
        >
          <Icon name="plus" /> Add mess / canteen
        </button>
      </p>
      <div className="err" id="ferr">
        {err}
      </div>
      <p>
        <button className="btn primary" disabled={save.isPending}>
          Save
        </button>
      </p>
    </form>
  );
}
