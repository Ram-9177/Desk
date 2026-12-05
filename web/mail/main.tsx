// The Mail desk (#/c/mail…): the shared mailboxes handled inside ONE Desk. The build makes public/apps/mail-app.js;
// ONE Desk's page for #/c/mail mounts it (public/react.js).
//   #/c/mail              the mail list by lane, with reply-target chips
//   #/c/mail/t/<ref>      one thread: messages, reply (sent from the mailbox), notes, status, Forward to service
//   #/c/mail/confirm      auto-replies waiting for a click
//   #/c/mail/hr[/<id>]    HR candidates and their applications
//   #/c/mail/settings     mailboxes, officers, targets, templates, rules, AI providers, connections
import { useParams, type RouteObject } from 'react-router';
import type { Host } from '../shared/host.tsx';
import { mountApp } from '../shared/mount.tsx';
import { EmptyState } from '../shared/desk.tsx';
import { useMe, type Me } from './core.tsx';
import { MailList, OffPage } from './Home.tsx';
import { Thread } from './Thread.tsx';
import { Confirm } from './Confirm.tsx';
import { Settings } from './Settings.tsx';
import { Candidate, HrList } from './Hr.tsx';

// who is asking decides what shows: AI Mail off, no mailbox of theirs, or the page
function Gate({ page }: { page: (me: Me) => React.ReactNode }) {
  const q = useMe();
  if (q.error) return <p className="err">{(q.error as Error).message}</p>;
  if (!q.data) return null;
  const me = q.data;
  if (me.off) return <OffPage me={me} />;
  if (!me.role)
    return (
      <div className="card">
        <EmptyState title="No mailboxes for you" line="Ask your admin to add you as a nodal officer of a mailbox." />
      </div>
    );
  return <>{page(me)}</>;
}
const ThreadPage = () => <Thread mref={useParams().ref || ''} />;
const CandPage = ({ me }: { me: Me }) => <Candidate me={me} id={useParams().id || ''} />;
const routes: RouteObject[] = [
  { path: '/t/:ref', element: <Gate page={() => <ThreadPage />} /> },
  { path: '/confirm', element: <Gate page={me => <Confirm me={me} />} /> },
  { path: '/hr/:id', element: <Gate page={me => <CandPage me={me} />} /> },
  { path: '/hr', element: <Gate page={me => <HrList me={me} />} /> },
  { path: '/settings', element: <Gate page={me => (me.setup ? <Settings me={me} /> : <MailList me={me} />)} /> },
  { path: '*', element: <Gate page={me => <MailList me={me} />} /> },
];
export const mount = (el: HTMLElement, host: Host) => mountApp(el, host, '#/c/mail', routes);
