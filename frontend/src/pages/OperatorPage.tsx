import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../api/client';
import { loadOperatorSession as load, saveOperatorSession as save, type OperatorSession } from '../operator/session';
import { socketClient } from '../socket/socket-client';
import { TESTIDS } from '../testids';
import { CockpitPage } from './CockpitPage';

export function OperatorPage() {
  const [session, setSession] = useState<OperatorSession | null>(load);
  const [notice, setNotice] = useState<string | null>(null);

  const signOut = (message: string | null) => {
    save(null);
    setSession(null);
    setNotice(message);
  };

  useEffect(() => {
    if (!session) return;
    // The server refuses an expired or revoked session at the handshake; send the operator back to sign in.
    return socketClient.onStatus(() => {
      if (socketClient.rejection === 'unauthorized') signOut('Your operator session has ended. Sign in again.');
    });
  }, [session]);

  const telemetry = useMemo(() => (session ? { namespace: '', auth: { operatorToken: session.token } } : null), [session]);

  if (!session || !telemetry) {
    return (
      <OperatorSignIn
        notice={notice}
        onSignedIn={(s) => {
          save(s);
          setNotice(null);
          setSession(s);
        }}
      />
    );
  }

  const headerExtra = (
    <button
      className="btn btn-small"
      data-testid={TESTIDS.operatorSignOut}
      onClick={() => {
        void apiFetch('/api/operator/session', { method: 'DELETE', token: session.token }).catch(() => undefined);
        signOut(null);
      }}
    >
      Sign out
    </button>
  );

  return <CockpitPage telemetry={telemetry} devicesToken={session.token} headerExtra={headerExtra} />;
}

function OperatorSignIn({ notice, onSignedIn }: { notice: string | null; onSignedIn: (s: OperatorSession) => void }) {
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const res = await apiFetch<{ token: string; expiresAt: number }>('/api/operator/session', { method: 'POST', body: { key } });
      setKey('');
      onSignedIn({ token: res.token, expiresAt: res.expiresAt });
    } catch (err) {
      setError((err as Error).message);
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <div className="form-page">
      <form className="form-card" onSubmit={submit}>
        <h1>Operator sign-in</h1>
        <p className="muted">The cockpit shows live drone telemetry. Enter your operator key. Incident participants join through their incident link instead.</p>
        {notice && <div className="form-error">{notice}</div>}
        <label>
          Operator key
          <input
            data-testid={TESTIDS.operatorKey}
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            required
          />
        </label>
        {error && (
          <div className="form-error" role="alert" data-testid={TESTIDS.formError}>
            {error}
          </div>
        )}
        <button className="btn btn-primary" type="submit" disabled={pending} data-testid={TESTIDS.operatorSignIn}>
          {pending ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
