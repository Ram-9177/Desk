// HR: candidates from the job-applications mailbox, with their resumes (kept in OneDrive, opened through ONE Desk), the
// profile HR fills in, the stage, rating and interview, and notes.
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useHost } from '../shared/host.tsx';
import { EmptyState, Icon, shortDate } from '../shared/desk.tsx';
import { Sel, SubNav, type Me } from './core.tsx';

export const STAGES: [string, string][] = [
  ['new', 'New'],
  ['shortlisted', 'Shortlisted'],
  ['interview', 'Interview'],
  ['offered', 'Offered'],
  ['hired', 'Hired'],
  ['rejected', 'Rejected'],
  ['on_hold', 'On hold'],
];
const STAGE = Object.fromEntries(STAGES);
const StageChip = ({ st }: { st: string }) => <span className={`mchip stage-${st}`}>{STAGE[st] || st}</span>;
const stars = (n?: number | null) => (n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '');
interface AppRow {
  id: string;
  full_name?: string;
  email: string;
  current_org?: string;
  post: string;
  department?: string;
  experience_years?: number | null;
  highest_qualification?: string;
  stage: string;
  rating?: number | null;
  interview_at?: string | null;
  resume_id?: string;
  resume_name?: string;
  created_at: string;
}
export function HrList({ me }: { me: Me }) {
  const { api, tenant } = useHost();
  const [st, setSt] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(sessionStorage.getItem('hrf') || '{}');
    } catch {
      return {};
    }
  });
  const set = (k: string, v: string) =>
    setSt(o => {
      const n = { ...o, [k]: v };
      sessionStorage.setItem('hrf', JSON.stringify(n));
      return n;
    });
  const qs = new URLSearchParams(Object.entries(st).filter(([, v]) => v)).toString();
  const q = useQuery<{ applications: AppRow[]; posts: { post: string; n: number; new?: number }[]; stages: Record<string, number> }>({
    queryKey: ['mail', tenant(), 'hr', qs],
    queryFn: () => api('/maildesk/hr?' + qs),
    placeholderData: p => p,
  });
  const d = q.data;
  return (
    <>
      <SubNav me={me} />
      {d && (
        <div className="card mt">
          <div className="mt-h">
            <div className="mt-t">
              <h2>Candidates</h2>
              <span className="mt-n">{d.applications.length}</span>
            </div>
            <div className="mt-tools">
              <label className="search">
                <Icon name="search" size={18} />
                <input
                  id="hq"
                  type="search"
                  aria-label="Search candidates"
                  placeholder="Name, email, post, skill or organisation"
                  defaultValue={st.q || ''}
                  onKeyDown={e => e.key === 'Enter' && set('q', e.currentTarget.value.trim())}
                  onBlur={e => set('q', e.currentTarget.value.trim())}
                />
              </label>
              <Sel
                name="post"
                opts={[['', 'All posts'], ...d.posts.map(p => [p.post, `${p.post} (${p.n}${p.new ? `, ${p.new} new` : ''})`] as [string, string])]}
                cur={st.post}
                id="hpost"
                aria-label="Post"
                onChange={e => set('post', e.target.value)}
              />
            </div>
          </div>
          <div className="tabs mt-tabs">
            {[['', 'In progress'] as [string, string], ...STAGES, ['all', 'All'] as [string, string]].map(([k, l]) => (
              <button key={k} className={'tab' + ((st.stage || '') === k ? ' on' : '')} data-stage={k} onClick={() => set('stage', k)}>
                <span>{l}</span>
                {k && k !== 'all' && !!d.stages[k] && <span className="cnt">{d.stages[k]}</span>}
              </button>
            ))}
          </div>
          {d.applications.length ? (
            <>
              <div className="tblbox">
                <table className="ttable">
                  <thead>
                    <tr>
                      <th>Candidate</th>
                      <th>Post</th>
                      <th>Experience</th>
                      <th>Stage</th>
                      <th>Resume</th>
                      <th>Applied</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.applications.map(a => {
                      const href = `#/c/mail/hr/${a.id}`;
                      return (
                        <tr key={a.id} data-href={href} onClick={e => !(e.target as HTMLElement).closest('a') && (location.hash = href)}>
                          <td>
                            <a href={href} className="tt-main">
                              <b>{a.full_name || a.email}</b>
                              <span className="tt-svc">
                                {a.email}
                                {a.current_org ? ` · ${a.current_org}` : ''}
                              </span>
                            </a>
                          </td>
                          <td>
                            {a.post}
                            {a.department && <div className="muted small">{a.department}</div>}
                          </td>
                          <td>
                            {a.experience_years != null ? `${a.experience_years} ${Number(a.experience_years) === 1 ? 'yr' : 'yrs'}` : '—'}
                            {a.highest_qualification && <div className="muted small">{a.highest_qualification}</div>}
                          </td>
                          <td>
                            <StageChip st={a.stage} />
                            {!!a.rating && <div className="small">{stars(a.rating)}</div>}
                            {a.interview_at && <div className="muted small">Interview {shortDate(a.interview_at)}</div>}
                          </td>
                          <td>
                            {a.resume_id ? (
                              <span className="small">
                                <Icon name="file" size={14} /> {a.resume_name}
                              </span>
                            ) : (
                              <span className="muted small">No resume</span>
                            )}
                          </td>
                          <td>
                            <span className="tt-when">{shortDate(a.created_at)}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="tcards">
                {d.applications.map(a => (
                  <a key={a.id} className="tcard" href={`#/c/mail/hr/${a.id}`}>
                    <span className="tc-r1">
                      <b>{a.full_name || a.email}</b>
                      <span className="sp"></span>
                      <StageChip st={a.stage} />
                    </span>
                    <span className="tc-r2">
                      <span className="tc-loc">
                        {a.post}
                        {a.experience_years != null ? ` · ${a.experience_years} yrs` : ''}
                      </span>
                    </span>
                    <span className="tc-r3">
                      <span className="tc-who">{a.resume_id ? 'Resume ✓' : 'No resume'}</span>
                      <span className="tc-when">{shortDate(a.created_at)}</span>
                    </span>
                  </a>
                ))}
              </div>
            </>
          ) : (
            <div className="mt-empty">
              <EmptyState title="No candidates here" line="Applications to the job-applications mailbox appear here, with their resumes." />
            </div>
          )}
        </div>
      )}
    </>
  );
}
interface Cand {
  application: AppRow & { resume_file_id?: string; stage_by_name?: string; stage_at?: string };
  candidate: {
    full_name?: string;
    email: string;
    phone?: string;
    highest_qualification?: string;
    experience_years?: number | null;
    current_org?: string;
    location?: string;
    skills: string[];
    summary?: string;
  };
  can_edit: boolean;
  files: { id: string; file_name: string; size_bytes: number; mime: string }[];
  thread?: { ref: string } | null;
  notes: { author?: string; created_at: string; body: string }[];
  others: { id: string; post: string; stage: string; created_at: string }[];
}
export function Candidate({ me, id }: { me: Me; id: string }) {
  const { api, toast, tenant } = useHost();
  const q = useQuery<Cand>({ queryKey: ['mail', tenant(), 'cand', id], queryFn: () => api('/maildesk/hr/' + encodeURIComponent(id)) });
  const [fileId, setFileId] = useState(''),
    [view, setView] = useState<{ url?: string; msg?: string; err?: boolean }>({ msg: 'Opening…' });
  const d = q.data;
  const file = d ? d.files.find(f => f.id === fileId) || d.files.find(f => f.id === d.application.resume_file_id) || d.files[0] : undefined;
  // the resume: fetched through ONE Desk (signed in), shown as a PDF in the page or offered as a download
  useEffect(() => {
    if (!file) return;
    let url = '';
    if (file.mime !== 'application/pdf') return setView({ msg: `${file.file_name} is a Word document: press Download to open it.` });
    setView({ msg: 'Opening…' });
    api<Response>(`/maildesk/hr/${id}/files/${file.id}`, { raw: true })
      .then(async r => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error?.message || 'Could not open the resume');
        url = URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: 'application/pdf' }));
        setView({ url });
      })
      .catch(er => setView({ msg: (er as Error).message, err: true }));
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [file?.id, file?.mime, file?.file_name, api, id]);
  if (q.error) return <p className="err">{(q.error as Error).message}</p>;
  if (!d) return <SubNav me={me} />;
  const a = d.application,
    c = d.candidate,
    ro = !d.can_edit;
  const go = async (fn: () => Promise<unknown>, m: string) => {
    try {
      await fn();
      toast(m);
    } catch (er) {
      toast((er as Error).message);
    }
    void q.refetch();
  };
  const local = (iso?: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16) : '');
  return (
    <>
      <SubNav me={me} />
      <div className="mthread">
        <div className="card">
          <div className="mt-h">
            <div>
              <div className="eyebrow">
                {a.post}
                {a.department ? ` · ${a.department}` : ''}
              </div>
              <h2 style={{ margin: '4px 0' }}>{c.full_name || c.email}</h2>
              <div className="mbar">
                <StageChip st={a.stage} />
                {!!a.rating && <span>{stars(a.rating)}</span>}
                <span className="muted small">
                  {c.email}
                  {c.phone ? ` · ${c.phone}` : ''} · applied {shortDate(a.created_at)}
                  {a.stage_by_name ? ` · ${STAGE[a.stage]} by ${a.stage_by_name} ${shortDate(a.stage_at)}` : ''}
                </span>
              </div>
            </div>
            {d.thread && (
              <a className="btn" href={`#/c/mail/t/${d.thread.ref}`}>
                <Icon name="mail" size={16} />
                Open the mail {d.thread.ref} (reply from here)
              </a>
            )}
          </div>
          {d.can_edit && (
            <div className="mbar" style={{ marginTop: 10 }}>
              {STAGES.map(([k, l]) => (
                <button
                  key={k}
                  type="button"
                  className={'btn' + (a.stage === k ? ' primary' : '')}
                  data-st={k}
                  onClick={() => void go(() => api(`/maildesk/hr/${id}`, { method: 'PATCH', body: { stage: k } }), `Stage: ${STAGE[k]}`)}
                >
                  {l}
                </button>
              ))}
            </div>
          )}
        </div>
        <section className="card">
          <div className="chead">
            <Icon name="file" size={16} />
            <span>Resume</span>
            {d.files.length > 1 && <span className="muted small">{d.files.length} files</span>}
          </div>
          {file ? (
            <>
              <div className="mbar">
                {d.files.map(f => (
                  <button key={f.id} type="button" className={'btn' + (f.id === file.id ? ' primary' : '')} data-file={f.id} onClick={() => setFileId(f.id)}>
                    {f.file_name} <span className="muted small">{Math.max(1, Math.round(f.size_bytes / 1024))} KB</span>
                  </button>
                ))}
                <button
                  type="button"
                  className="btn"
                  id="fdl"
                  onClick={async () => {
                    try {
                      const r = await api<Response>(`/maildesk/hr/${id}/files/${file.id}?download=1`, { raw: true });
                      if (!r.ok) throw new Error('Could not download');
                      const x = document.createElement('a');
                      x.href = URL.createObjectURL(await r.blob());
                      x.download = file.file_name;
                      x.click();
                    } catch (er) {
                      toast((er as Error).message);
                    }
                  }}
                >
                  <Icon name="download" size={16} />
                  Download
                </button>
              </div>
              <div id="fview" className="mresume">
                {view.url ? (
                  <iframe title={`Resume of ${c.full_name || c.email}`} src={view.url}></iframe>
                ) : (
                  <p className={view.err ? 'err small' : 'muted small'}>{view.msg}</p>
                )}
              </div>
            </>
          ) : (
            <p className="muted small">No resume came with the mail. Ask for one from the mail, or check OneDrive is connected.</p>
          )}
        </section>
        <form
          className="card"
          id="cf"
          onSubmit={e => {
            e.preventDefault();
            if (!d.can_edit) return;
            const v = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
            void go(
              () =>
                api(`/maildesk/hr/${id}`, { method: 'PATCH', body: { ...v, interview_at: v.interview_at ? new Date(v.interview_at).toISOString() : null } }),
              'Profile saved',
            );
          }}
        >
          <div className="chead">
            <Icon name="user" size={16} />
            <span>Profile</span>
            <span className="muted small">{d.can_edit ? 'HR fills this in from the resume' : 'read only'}</span>
          </div>
          <div className="row">
            <div>
              <label>Full name</label>
              <input name="full_name" defaultValue={c.full_name || ''} disabled={ro} />
            </div>
            <div>
              <label>Phone</label>
              <input name="phone" defaultValue={c.phone || ''} disabled={ro} />
            </div>
          </div>
          <div className="row">
            <div>
              <label>Highest qualification</label>
              <input name="highest_qualification" defaultValue={c.highest_qualification || ''} disabled={ro} />
            </div>
            <div>
              <label>Experience (years)</label>
              <input name="experience_years" type="number" min="0" max="60" step="0.5" defaultValue={c.experience_years ?? ''} disabled={ro} />
            </div>
          </div>
          <div className="row">
            <div>
              <label>Current organisation</label>
              <input name="current_org" defaultValue={c.current_org || ''} disabled={ro} />
            </div>
            <div>
              <label>Location</label>
              <input name="location" defaultValue={c.location || ''} disabled={ro} />
            </div>
          </div>
          <label>
            Skills <small>(comma-separated)</small>
          </label>
          <input name="skills" defaultValue={c.skills.join(', ')} disabled={ro} />
          <label>Summary</label>
          <textarea name="summary" rows={3} maxLength={2000} defaultValue={c.summary || ''} disabled={ro} />
          <div className="row">
            <div>
              <label>Post</label>
              <input name="post" defaultValue={a.post} disabled={ro} />
            </div>
            <div>
              <label>Department</label>
              <input name="department" defaultValue={a.department || ''} disabled={ro} />
            </div>
          </div>
          <div className="row">
            <div>
              <label>Rating</label>
              <Sel
                name="rating"
                opts={[['', '—'], ...[1, 2, 3, 4, 5].map(n => [String(n), stars(n)] as [string, string])]}
                cur={a.rating ? String(a.rating) : ''}
                disabled={ro}
              />
            </div>
            <div>
              <label>Interview</label>
              <input type="datetime-local" name="interview_at" defaultValue={local(a.interview_at)} disabled={ro} />
            </div>
          </div>
          {d.can_edit && (
            <p className="mbar">
              <button className="btn primary">Save profile</button>
              <span className="sp"></span>
              <button
                type="button"
                className="btn"
                id="cdel"
                onClick={() => {
                  if (!confirm(`Delete ${c.full_name || c.email} and all their applications, notes and resumes (also from OneDrive)? This cannot be undone.`))
                    return;
                  api(`/maildesk/hr/${id}/candidate`, { method: 'DELETE' }).then(
                    () => {
                      toast('Candidate deleted');
                      location.hash = '#/c/mail/hr';
                    },
                    er => toast((er as Error).message),
                  );
                }}
              >
                Delete candidate
              </button>
            </p>
          )}
        </form>
        <section className="card">
          <div className="chead">
            <Icon name="pencil" size={16} />
            <span>Notes</span>
            <span className="muted small">HR only, never mailed</span>
          </div>
          {d.notes.length ? (
            d.notes.map((n, i) => (
              <div className="mnote" key={i}>
                <b>{n.author || ''}</b> <span className="muted small">{shortDate(n.created_at)}</span>
                <div style={{ whiteSpace: 'pre-line' }}>{n.body}</div>
              </div>
            ))
          ) : (
            <p className="muted small">No notes yet.</p>
          )}
          {d.can_edit && (
            <form
              id="hn"
              className="mbar"
              onSubmit={e => {
                e.preventDefault();
                const f = e.currentTarget,
                  v = (f.elements.namedItem('body') as HTMLInputElement).value;
                void go(() => api(`/maildesk/hr/${id}/notes`, { method: 'POST', body: { body: v } }), 'Note added').then(() => f.reset());
              }}
            >
              <input name="body" required maxLength={4000} placeholder="e.g. Good teaching demo; check references" aria-label="Note" />
              <button className="btn">Add</button>
            </form>
          )}
        </section>
        {!!d.others.length && (
          <section className="card">
            <div className="chead">
              <Icon name="history" size={16} />
              <span>Other applications</span>
            </div>
            {d.others.map(o => (
              <p key={o.id}>
                <a href={`#/c/mail/hr/${o.id}`}>{o.post}</a> <StageChip st={o.stage} /> <span className="muted small">{shortDate(o.created_at)}</span>
              </p>
            ))}
          </section>
        )}
      </div>
    </>
  );
}
