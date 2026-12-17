import { useState } from 'react';
import type { IncidentView } from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import { TESTIDS } from '../testids';

/** Shown only to the current owner: move the incident (FR-2.4) and hand over at shift change (PRD §6.7). */
export function OwnerPanel({ view, selfId, token }: { view: IncidentView; selfId: string; token: string }) {
  const [lat, setLat] = useState(String(view.location.latitude));
  const [lon, setLon] = useState(String(view.location.longitude));
  const [target, setTarget] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const candidates = view.participants.filter((p) => p.id !== selfId && p.leftAt === null);

  const post = async (path: string, body: unknown, done: string) => {
    setMessage(null);
    try {
      await apiFetch(`/api/incidents/${view.id}/${path}`, { method: 'POST', body, token });
      setMessage(done);
    } catch (e) {
      setMessage((e as Error).message);
    }
  };

  return (
    <section className="panel" data-testid={TESTIDS.ownerPanel}>
      <h2>Incident owner</h2>
      <div className="form-row">
        <input aria-label="Incident latitude" data-testid={TESTIDS.relocateLat} value={lat} onChange={(e) => setLat(e.target.value)} inputMode="decimal" />
        <input aria-label="Incident longitude" data-testid={TESTIDS.relocateLon} value={lon} onChange={(e) => setLon(e.target.value)} inputMode="decimal" />
      </div>
      <button
        className="btn btn-small"
        data-testid={TESTIDS.relocateSubmit}
        onClick={() => void post('location', { latitude: Number(lat), longitude: Number(lon) }, 'Incident location updated')}
      >
        Move incident here
      </button>
      <div className="form-row" style={{ marginTop: 8 }}>
        <select aria-label="Hand over to" data-testid={TESTIDS.transferSelect} value={target} onChange={(e) => (setTarget(e.target.value), setConfirming(false))}>
          <option value="">Hand over to…</option>
          {candidates.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.organization}
            </option>
          ))}
        </select>
      </div>
      <button
        className={`btn btn-small ${confirming ? 'btn-danger' : ''}`}
        disabled={!target}
        data-testid={TESTIDS.transferSubmit}
        onClick={() => (confirming ? void post('transfer', { participantId: target }, 'Ownership handed over') : setConfirming(true))}
      >
        {confirming ? 'Confirm hand-over' : 'Hand over ownership'}
      </button>
      {message && (
        <p className="muted" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
