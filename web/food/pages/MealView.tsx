// One meal: its numbers for the period and every feedback entry, newest first, filtered by stars or written reviews.
import { useState } from 'react';
import { EmptyState, ErrorLine, Icon, Loading, cx } from '../../shared/desk.tsx';
import { useMeal } from '../api.ts';
import { StarSpread, dayName, stars } from '../charts.tsx';

export function MealView({ meal, from, to, location, back }: { meal: string; from: string; to: string; location?: string; back: () => void }) {
  const [f, setF] = useState({ stars: 0, written: false });
  const q = useMeal({ meal, from, to, location, ...f });
  if (q.isLoading) return <Loading />;
  if (!q.data) return <ErrorLine error={q.error} />;
  const d = q.data.pages[0],
    rows = q.data.pages.flatMap(p => p.rows),
    s = d.summary,
    x = s.per_meal[d.meal.key],
    dist = s.rating_counts[d.meal.key],
    happy = x.count ? Math.round((100 * (dist[3] + dist[4])) / x.count) : null;
  return (
    <>
      <button type="button" className="linkbtn mv-back" id="mvb" onClick={back}>
        <Icon name="back" /> All meals
      </button>
      <div className="mv-h" style={{ ['--mc' as string]: d.meal.color }}>
        <h2>
          <i className="mdot" style={{ background: d.meal.color }} />
          {d.meal.name} · all feedback
        </h2>
        <span className="muted small">{d.from === d.to ? dayName(d.from) : `${dayName(d.from)} → ${dayName(d.to)}`}</span>
      </div>
      <div className="mv-sum">
        <div className="card">
          <span className="muted small">Average</span>
          <b className={cx('fm-avg', x.avg != null && x.avg < 3 && 'hot')}>{stars(x.avg)}</b>
          <div className="fov-n">
            <span>
              <b>{x.count}</b> rating{x.count === 1 ? '' : 's'}
            </span>
            <span>
              <b>{happy == null ? '—' : happy + '%'}</b> happy
            </span>
            <span>
              <b>{s.reviews}</b> written
            </span>
            {s.total > s.rated && (
              <span>
                <b>{s.total - s.rated}</b> from complaints
              </span>
            )}
          </div>
        </div>
        <div className="card">
          <span className="muted small">Stars</span>
          <div style={{ marginTop: 8 }}>
            <StarSpread d={dist} />
          </div>
        </div>
        <div className="card">
          <span className="muted small">Tags picked</span>
          <div className="fm-tags">
            {x.chips.length ? (
              x.chips.map(c => (
                <span className="plate" key={c.chip}>
                  {c.chip} {c.count}
                </span>
              ))
            ) : (
              <span className="muted small">None</span>
            )}
          </div>
          <span className="muted small" style={{ display: 'block', marginTop: 10 }}>
            Words in reviews
          </span>
          <div className="kwcloud" style={{ marginTop: 6 }}>
            {s.keywords.length ? (
              s.keywords.slice(0, 10).map(k => (
                <span key={k.word} className="kw" style={{ ['--w' as string]: '13px', cursor: 'default' }}>
                  {k.word} <span>{k.count}</span>
                </span>
              ))
            ) : (
              <span className="muted small">No written reviews</span>
            )}
          </div>
        </div>
      </div>
      <div className="card mv-list">
        <div className="mv-f">
          <div className="tabs">
            {[0, 5, 4, 3, 2, 1].map(k => (
              <button key={k} type="button" className={cx('tab', f.stars === k && 'on')} data-st={k} onClick={() => setF({ ...f, stars: k })}>
                {k ? `${k}★` : 'All'}
                {!!k && (
                  <>
                    {' '}
                    <span className="cnt">{dist[k - 1]}</span>
                  </>
                )}
              </button>
            ))}
          </div>
          <label className="chk">
            <input type="checkbox" id="mvw" checked={f.written} onChange={e => setF({ ...f, written: e.target.checked })} /> Only with a written review
          </label>
        </div>
        <div className="muted small" style={{ margin: '10px 0 4px' }}>
          {d.total} entr{d.total === 1 ? 'y' : 'ies'}, newest first
        </div>
        {rows.length ? (
          rows.map(r => (
            <div className="mv-row" key={r.id}>
              <div className="mv-st">
                {r.rating ? (
                  <b className={cx(r.rating <= 2 && 'hot')}>
                    {'★'.repeat(r.rating)}
                    <span>{'★'.repeat(5 - r.rating)}</span>
                  </b>
                ) : (
                  <span className="tag">From a complaint</span>
                )}
                <span className="muted small">
                  {dayName(r.day)}
                  {r.location ? ' · ' + r.location : ''}
                  {r.name ? ' · ' + r.name : ''}
                </span>
              </div>
              {r.comment && <div className="mv-c">“{r.comment}”</div>}
              {!!r.chips.length && (
                <div className="fm-tags">
                  {r.chips.map(c => (
                    <span className="plate" key={c}>
                      {c}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))
        ) : (
          <EmptyState title="Nothing here" line="No feedback matches this filter." />
        )}
        {q.hasNextPage && (
          <p style={{ textAlign: 'center' }}>
            <button type="button" className="btn" id="mvmore" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
              Show more ({d.total - rows.length} left)
            </button>
          </p>
        )}
      </div>
    </>
  );
}
