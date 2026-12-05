import { useState } from 'react';
import { api } from '../api';
import { session } from '../session';
import { Button, Field, Said, input } from '../ui/kit';

/** ONE Desk's own sign-in: email and password (no Microsoft sign-in). */
export function SignIn() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <form
        className="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-border bg-surface p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            session.signIn((await api<{ token: string }>('/auth/login', { method: 'POST', body: { email, password } })).token);
          } catch (er) {
            setError(er);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="flex items-center gap-3">
          <img src="/logo-mark.png" alt="" className="size-10 rounded-lg" />
          <h1 className="text-xl font-bold">Sign in to ONE Desk</h1>
        </div>
        <Field label="Email">
          <input className={input} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field label="Password">
          <input className={input} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <Said error={error} />
        <Button kind="primary" type="submit" disabled={busy}>
          Sign in
        </Button>
      </form>
    </main>
  );
}

/** Signed in with a temporary password: choose your own before anything else. */
export function ChoosePassword() {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <form
        className="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-border bg-surface p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            session.signIn((await api<{ token: string }>('/me/password', { method: 'POST', body: { current, password } })).token);
            location.reload();
          } catch (er) {
            setError(er);
          }
        }}
      >
        <h1 className="text-xl font-bold">Choose your own password</h1>
        <Field label="Temporary password">
          <input className={input} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="New password" hint="At least 8 characters, with letters and a digit">
          <input className={input} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Said error={error} />
        <Button kind="primary" type="submit">
          Save my password
        </Button>
      </form>
    </main>
  );
}
