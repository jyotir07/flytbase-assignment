import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import type { JoinIncidentRequest, ParticipantRole, SessionGrant } from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import { loadSession, saveSession } from '../incident/session';
import { TESTIDS } from '../testids';
import { injected } from '../injected';

const ROLES: Array<{ value: ParticipantRole; label: string }> = [
  { value: 'field', label: 'On the ground' },
  { value: 'remote', label: 'Command post / remote' },
  { value: 'drone_operator', label: 'Drone operator' },
];

export function JoinIncidentPage() {
  const { incidentId = '' } = useParams();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const secret = new URLSearchParams(hash.replace(/^#/, '')).get('k') ?? '';
  const [name, setName] = useState('');
  const [organization, setOrganization] = useState('');
  const [role, setRole] = useState<ParticipantRole>('field');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(secret ? null : 'This join link is incomplete. Ask for the link again.');
  // One key per form: a double-click or a retried request joins the same participant (server dedupes on it).
  const joinKey = useRef(crypto.randomUUID());
  const inFlight = useRef(false);

  useEffect(() => {
    if (loadSession(incidentId)) navigate(`/i/${incidentId}`, { replace: true });
  }, [incidentId, navigate]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if ((inFlight.current && !injected('double-join')) || !secret) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const body: JoinIncidentRequest = { secret, name, organization, role, joinKey: injected('double-join') ? crypto.randomUUID() : joinKey.current };
      const res = await apiFetch<SessionGrant>(`/api/incidents/${incidentId}/join`, { method: 'POST', body });
      saveSession(incidentId, { participantId: res.participantId, token: res.sessionToken });
      navigate(`/i/${incidentId}`, { replace: true });
    } catch (err) {
      setError((err as Error).message);
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <div className="form-page">
      <form className="form-card" onSubmit={submit}>
        <h1>Join incident</h1>
        <p className="muted">No account needed. Others in the incident will see your name and organization.</p>
        <label>
          Your name
          <input data-testid={TESTIDS.joinName} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
        </label>
        <label>
          Your organization
          <input data-testid={TESTIDS.joinOrg} value={organization} onChange={(e) => setOrganization(e.target.value)} placeholder="Fire Department" required />
        </label>
        <label>
          Where you are working from
          <select data-testid={TESTIDS.joinRole} value={role} onChange={(e) => setRole(e.target.value as ParticipantRole)}>
            {ROLES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        {error && (
          <div className="form-error" role="alert" data-testid={TESTIDS.formError}>
            {error}
          </div>
        )}
        <button className="btn btn-primary" type="submit" disabled={(pending && !injected('double-join')) || !secret} data-testid={TESTIDS.joinSubmit}>
          {pending ? 'Joining…' : 'Join'}
        </button>
      </form>
    </div>
  );
}
