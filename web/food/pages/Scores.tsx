// Feedback & Scores: the overall score, a card per meal (tap for its entries), what students are saying, the complaints
// raised (tickets, apart), the trend line, the day-by-meal grid, ratings per meal, tags, latest comments.
import { useState } from 'react';
import { useHost } from '../../shared/host.tsx';
import { Icon, cx, download, fmt, plural, ymdLabel } from '../../shared/desk.tsx';
import type { Dashboard, Meal } from '../api.ts';
import { HBars, Legend, LineChart, StarSpread, dayName, stars } from '../charts.tsx';
import type { FoodState } from '../App.tsx';

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export function Scores({ d, st, set, from, to }: { d: Dashboard; st: FoodState; set: (p: Partial<FoodState>) => void; from: string; to: string }) {
  const { api, toast } = useHost();
  const pr = d.period,
    ML = d.meals,
    good = new Set(d.good_chips || []),
    mName = (k: string) => ML.find(m => m.key === k)?.name || k;
  const [kw, setKw] = useState<number | null>(null);
  const dist = ML.reduce((acc, m) => acc.map((v, i) => v + (pr.rating_counts[m.key]?.[i] || 0)), [0, 0, 0, 0, 0]);
  const happy = pr.rated ? Math.round((100 * (dist[3] + dist[4])) / pr.rated) : null;
  // Needs attention: every meal whose average (not the rounded one) is under 3.5, worst first. With enough ratings in the
  // period a meal needs at least 5 to be named, so one unhappy rating does not put a meal on the list.
  const few = pr.rated < 20 ? 1 : 5,
    meanOf = (m: Meal) => pr.per_meal[m.key].mean ?? pr.per_meal[m.key].avg ?? 0,
    low = ML.filter(m => pr.per_meal[m.key].count >= few && meanOf(m) < 3.5).sort((x, y) => meanOf(x) - meanOf(y));
  // each meal's share of the ratings; the shares add up to 100 (the largest remainders get the spare points), a small one reads "<1%"
  const share = (() => {
    const raw = ML.map(m => (pr.rated ? (100 * pr.per_meal[m.key].count) / pr.rated : 0)),
      fl = raw.map(Math.floor);
    let spare = pr.rated ? 100 - sum(fl) : 0;
    raw
      .map((v, i) => [v - fl[i], i])
      .sort((a, b) => b[0] - a[0])
      .forEach(([, i]) => {
        if (spare-- > 0) fl[i]++;
      });
    return Object.fromEntries(ML.map((m, i) => [m.key, pr.per_meal[m.key].count && !fl[i] ? '<1%' : fl[i] + '%']));
  })();
  const cs = d.complaint_split;
  const range = pr.days[0] === pr.days.at(-1) ? ymdLabel(pr.days[0]) : `${ymdLabel(pr.days[0])} – ${ymdLabel(pr.days.at(-1))}`;
  const setDates = (a: string, b: string) => {
    if (a > b) {
      [a, b] = [b, a];
      toast('From was after To, so the two dates were swapped');
    }
    if ((+new Date(b) - +new Date(a)) / 864e5 > 400) return toast('Pick dates at most 400 days apart');
    set({ from: a, to: b });
  };
  return (
    <>
      <div className="filters" style={{ marginTop: 4 }}>
        <select id="frange" aria-label="Period" value={st.range} onChange={e => set({ range: e.target.value as FoodState['range'] })}>
          <option value="day">Today</option>
          <option value="week">Last 7 days</option>
          <option value="month">Last 30 days</option>
          <option value="custom">Custom dates</option>
        </select>
        {st.range === 'custom' && (
          <>
            <input type="date" id="ffrom" aria-label="From" value={from} onChange={e => setDates(e.target.value || from, to)} />
            <input type="date" id="fto" aria-label="To" value={to} onChange={e => setDates(from, e.target.value || to)} />
          </>
        )}
        <select id="floc" aria-label="Mess or canteen" value={st.location || ''} onChange={e => set({ location: e.target.value || undefined })}>
          <option value="">All messes / canteens</option>
          {d.locations.map(l => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <button
          className="btn"
          id="fcsv"
          type="button"
          onClick={() =>
            void download(
              api,
              `/food/feedback.csv?${new URLSearchParams({ from, to, ...(st.location ? { location: st.location } : {}) })}`,
              `food-feedback-${from}-to-${to}.csv`,
            ).catch(e => toast(e.message))
          }
        >
          <Icon name="copy" /> Export CSV
        </button>
      </div>
      <div className="fsec-h">
        <h2>Feedback</h2>
        <span className="muted small">Ratings and reviews from students · not tickets · {range}</span>
      </div>
      <div className="fsplit">
        <div className="card fov">
          <span className="muted small">Overall</span>
          <b className="fm-avg">{stars(pr.avg)}</b>
          <div className="fov-n">
            <span>
              <b>{pr.rated}</b> feedback
            </span>
            <span>
              <b>{happy == null ? '—' : happy + '%'}</b> happy (4–5 ★)
            </span>
          </div>
          <StarSpread d={dist} />
        </div>
        {ML.filter(m => m.active !== false || pr.per_meal[m.key].count).map(m => {
          const x = pr.per_meal[m.key],
            n = x.entries ?? x.count,
            open = () => {
              set({ meal: m.key });
              window.scrollTo(0, 0);
            };
          return (
            <div
              key={m.key}
              className="card fmeal"
              style={{ ['--mc' as string]: m.color }}
              data-meal={m.key}
              role="button"
              tabIndex={0}
              aria-label={`See all ${m.name} feedback`}
              onClick={open}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  open();
                }
              }}
            >
              <div className="fm-h">
                <span>
                  <i className="mdot" style={{ background: m.color }} />
                  {m.name}
                </span>
                <span className="muted small">
                  {plural(x.count, 'rating')} · {share[m.key]}
                </span>
              </div>
              <b className={cx('fm-avg', x.avg != null && x.avg < 3 && 'hot')}>{stars(x.avg)}</b>
              <StarSpread d={pr.rating_counts[m.key] || [0, 0, 0, 0, 0]} />
              <div className="fm-tags">
                {x.chips.length ? (
                  x.chips.map(c => (
                    <span className="plate" key={c.chip}>
                      {c.chip} {c.count}
                    </span>
                  ))
                ) : (
                  <span className="muted small">No tags yet</span>
                )}
              </div>
              {!!x.keywords?.length && (
                <div className="fm-kw">
                  <span className="muted small">In reviews:</span>{' '}
                  {x.keywords.slice(0, 3).map((k, i) => (
                    <span key={k.word}>
                      {i > 0 && ' · '}
                      <b>“{k.word}”</b> {k.count}
                    </span>
                  ))}
                </div>
              )}
              <div className="fm-more">
                See all {n} {n === 1 ? 'entry' : 'entries'} <Icon name="chev" size={14} />
              </div>
            </div>
          );
        })}
      </div>
      {!!low.length && (
        <div className="ftip">
          <Icon name="alert" />
          <span>
            <b>Needs attention:</b>{' '}
            {low.map((m, i) => {
              const x = pr.per_meal[m.key],
                issue = x.chips.find(c => !good.has(c.chip));
              return (
                <span key={m.key}>
                  {i > 0 && ' · '}
                  <b>{m.name}</b> {x.avg!.toFixed(1)} ★ from {plural(x.count, 'rating')}
                  {issue && `, mostly “${issue.chip}”`}
                </span>
              );
            })}
          </span>
        </div>
      )}
      <div className="card fkw">
        <div className="chead">
          <span className="tile t-slate">
            <Icon name="idea" />
          </span>
          <span>What students are saying</span>
          <span className="sp" />
          <span className="muted small">most used words in {plural(pr.reviews, 'written review')}</span>
        </div>
        {pr.keywords.length ? (
          <>
            <div className="kwcloud">
              {pr.keywords.map((k, i) => (
                <button
                  key={k.word}
                  type="button"
                  className={cx('kw', kw === i && 'on')}
                  data-kw={i}
                  style={{ ['--w' as string]: `${Math.round(13 + (9 * k.count) / pr.keywords[0].count)}px` }}
                  onClick={() => setKw(i)}
                >
                  {k.word} <span>{k.count}</span>
                </button>
              ))}
            </div>
            <div className="kwex muted small" id="kwex">
              {kw == null ? (
                'Tap a word to read what students wrote.'
              ) : (
                <>
                  <b>“{pr.keywords[kw].word}”</b> in {plural(pr.keywords[kw].count, 'review')}
                  {pr.keywords[kw].examples.map((e, i) => (
                    <div className="brow" key={i}>
                      <div>
                        “{e.comment}”
                        <div className="muted small">
                          {mName(e.meal)}
                          {e.rating ? ' · ' + e.rating + ' ★' : ''}
                        </div>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </>
        ) : (
          <p className="muted small" style={{ margin: '6px 0 0' }}>
            No written reviews in this period.
          </p>
        )}
      </div>
      <div className="fsec-h">
        <h2>Complaints</h2>
        <span className="muted small">Problems reported as tickets · handled one by one in the Complaints tab</span>
      </div>
      <div className="card fcomp">
        <div className="fc-n">
          <div>
            <b>{cs.total}</b>
            <span>raised</span>
          </div>
          <div>
            <b className={cx(!!cs.open && 'hot')}>{cs.open}</b>
            <span>still open</span>
          </div>
          <div>
            <b>{cs.closed}</b>
            <span>closed</span>
          </div>
          {!!cs.rejected && (
            <div>
              <b>{cs.rejected}</b>
              <span>not accepted</span>
            </div>
          )}
          <button type="button" className="btn soft" data-t="complaints" onClick={() => set({ tab: 'complaints' })}>
            Open complaints <Icon name="chev" />
          </button>
        </div>
        {cs.total ? (
          <div className="two">
            <div>
              <div className="slabel">By problem</div>
              <HBars rows={cs.by_category.map(c => [c.label, c.count])} colorOf={() => 'var(--danger)'} />
            </div>
            <div>
              <div className="slabel">By meal</div>
              <HBars rows={cs.by_meal.map(c => [c.label, c.count])} colorOf={l => ML.find(m => m.name === l)?.color || 'var(--st-neutral)'} />
            </div>
          </div>
        ) : (
          <p className="muted small" style={{ margin: '8px 0 0' }}>
            No complaints in this period.
          </p>
        )}
      </div>
      <div className="fsec-h">
        <h2>Trends and comments</h2>
      </div>
      <div className="card">
        <b>Average score per meal</b>{' '}
        <span className="muted small">
          {ymdLabel(pr.days[0])} – {ymdLabel(pr.days.at(-1))} · {pr.rated} ratings · overall {stars(pr.avg)}
        </span>
        <LineChart days={pr.days} series={pr.series} meals={ML} />
        <Legend meals={ML} />
      </div>
      <div className="card">
        <b>By day and meal</b> <span className="muted small">average stars (number of ratings), newest day first</span>
        <div className="scrollx">
          <table className="rtable dmgrid">
            <thead>
              <tr>
                <th>Day</th>
                {ML.map(m => (
                  <th key={m.key}>
                    <i className="mdot" style={{ background: m.color }} />
                    {m.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pr.days
                .slice()
                .reverse()
                .slice(0, 31)
                .map(dy => {
                  const i = pr.days.indexOf(dy);
                  return (
                    <tr key={dy}>
                      <td>{dayName(dy)}</td>
                      {ML.map(m => {
                        const v = pr.series[m.key][i],
                          n = pr.counts[m.key][i];
                        return (
                          <td key={m.key} className={v == null ? 'muted' : v < 3 ? 'hot' : undefined}>
                            {v == null ? (
                              '—'
                            ) : (
                              <>
                                {v.toFixed(1)} ★ <span className="muted small">({n})</span>
                              </>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>
      <div className="two">
        <div className="card">
          <b>Ratings per meal</b>
          <HBars rows={ML.map(m => [m.name, pr.per_meal[m.key].count])} colorOf={l => ML.find(m => m.name === l)?.color} />
        </div>
        <div className="card">
          <b>Tags picked</b> <span className="muted small">issues in amber, praise in green</span>
          <HBars rows={pr.chips.map(c => [c.chip, c.count])} colorOf={l => (good.has(l) ? 'var(--ok)' : 'var(--warn)')} />
        </div>
      </div>
      <div className="card">
        <b>Latest comments</b>
        {pr.comments.length ? (
          pr.comments.map((c, i) => (
            <div className="brow" key={i}>
              <div>
                <div>“{c.comment}”</div>
                <div className="muted small">
                  {fmt(c.at)} · {c.meal_name || mName(c.meal)}
                  {c.meal_date ? ' of ' + c.meal_date : ''}
                  {c.rating ? ' · ' + c.rating + ' ★' : ''}
                  {c.location ? ' · ' + c.location : ''}
                  {c.name ? ' · ' + c.name : ''}
                  {c.converted && (
                    <>
                      {' · '}
                      <i>sent as feedback instead of a complaint</i>
                    </>
                  )}
                </div>
              </div>
            </div>
          ))
        ) : (
          <p className="muted small">No comments in this period.</p>
        )}
      </div>
    </>
  );
}
