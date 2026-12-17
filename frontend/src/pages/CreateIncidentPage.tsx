import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { CreateIncidentRequest, CreateIncidentResponse } from '@cockpit/protocol';
import { ApiError, apiFetch } from '../api/client';
import { loadOperatorSession, saveOperatorSession } from '../operator/session';
import { saveSession } from '../incident/session';
import { TESTIDS } from '../testids';

// Default to the simulator's home so the incident starts where the drones are.
const DEFAULT_LOCATION = { latitude: 18.5613, longitude: 73.6944 };

export function CreateIncidentPage() {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [name, setName] = useState('');
  const [organization, setOrganization] = useState('');
  const [latitude, setLatitude] = useState(String(DEFAULT_LOCATION.latitude));
  const [longitude, setLongitude] = useState(String(DEFAULT_LOCATION.longitude));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  // Only an authenticated operator opens an incident; responders join through the link instead.
  const [operator, setOperator] = useState(loadOperatorSession);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const body: CreateIncidentRequest = { title, name, organization, location: { latitude: Number(latitude), longitude: Number(longitude) } };
      const res = await apiFetch<CreateIncidentResponse>('/api/incidents', { method: 'POST', body, token: operator?.token });
      saveSession(res.incidentId, { participantId: res.participantId, token: res.sessionToken, joinSecret: res.joinSecret });
      navigate(`/i/${res.incidentId}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        saveOperatorSession(null);
        setOperator(null);
      }
      setError((err as Error).message);
      inFlight.current = false;
      setPending(false);
    }
  };

  if (!operator) {
    return (
      <div className="form-page">
        <div className="form-card" data-testid={TESTIDS.operatorRequired}>
          <h1>Operator sign-in required</h1>
          <p className="muted">Incidents are started by the drone operator's team. If you were sent an invitation link, open that link to join.</p>
          <Link to="/">Sign in as operator</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="form-page">
      <form className="form-card" onSubmit={submit}>
        <h1>Start an incident</h1>
        <label>
          What is happening
          <input data-testid={TESTIDS.createTitle} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Warehouse 3 fire" required />
        </label>
        <label>
          Your name
          <input data-testid={TESTIDS.createName} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
        </label>
        <label>
          Your organization
          <input data-testid={TESTIDS.createOrg} value={organization} onChange={(e) => setOrganization(e.target.value)} required />
        </label>
        <div className="form-row">
          <label>
            Latitude
            <input data-testid={TESTIDS.createLat} value={latitude} onChange={(e) => setLatitude(e.target.value)} inputMode="decimal" required />
          </label>
          <label>
            Longitude
            <input data-testid={TESTIDS.createLon} value={longitude} onChange={(e) => setLongitude(e.target.value)} inputMode="decimal" required />
          </label>
        </div>
        {error && (
          <div className="form-error" role="alert" data-testid={TESTIDS.formError}>
            {error}
          </div>
        )}
        <button className="btn btn-primary" type="submit" disabled={pending} data-testid={TESTIDS.createSubmit}>
          {pending ? 'Starting…' : 'Start incident'}
        </button>
      </form>
    </div>
  );
}
