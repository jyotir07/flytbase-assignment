import { useEffect, useState } from 'react';
import type { IntegrityReport } from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import { TESTIDS } from '../testids';
import { describeEvents, type TimelineGroup } from './timeline';
import { useWorkspace } from './workspace';

const GROUPS: Array<{ id: TimelineGroup | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'messages', label: 'Messages' },
  { id: 'observations', label: 'Observations' },
  { id: 'marks', label: 'Marks' },
  { id: 'people', label: 'People' },
  { id: 'drones', label: 'Drones' },
  { id: 'incident', label: 'Incident' },
];

/** FR-5.1 late joiners catch up; FR-5.2 the closed record, in order; NFR-8.5 shown with its integrity check. */
export function TimelinePanel() {
  const w = useWorkspace();
  const [group, setGroup] = useState<TimelineGroup | 'all'>('all');
  const entries = describeEvents(w.events, w.view).filter((e) => group === 'all' || e.group === group);
  return (
    <section className="panel" aria-label="Timeline">
      {w.ended && <IntegrityBadge />}
      <div className="chips" role="group" aria-label="Show">
        {GROUPS.map((g) => (
          <button key={g.id} className={`chip ${group === g.id ? 'active' : ''}`} data-testid={`timeline-filter-${g.id}`} onClick={() => setGroup(g.id)}>
            {g.label}
          </button>
        ))}
      </div>
      <ol className="timeline" data-testid={TESTIDS.timeline}>
        {entries.map((e) => (
          <li key={e.seq} className={`timeline-row timeline-${e.group}`} data-testid="timeline-row" data-seq={e.seq} data-group={e.group}>
            <time dateTime={new Date(e.ts).toISOString()}>{new Date(e.ts).toLocaleTimeString()}</time> <strong>{e.actor ?? 'Simulator'}</strong> {e.text}
          </li>
        ))}
      </ol>
    </section>
  );
}

function IntegrityBadge() {
  const w = useWorkspace();
  const [report, setReport] = useState<IntegrityReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    apiFetch<IntegrityReport>(`/api/incidents/${w.incidentId}/verify`, { token: w.token }).then(setReport, (e) => setError((e as Error).message));
  }, [w.incidentId, w.token]);
  if (error) return <p className="form-error">Record check unavailable: {error}</p>;
  if (!report) return <p className="muted">Checking the record…</p>;
  return (
    <p className={report.ok ? 'integrity-ok' : 'form-error'} data-testid={TESTIDS.integrity} data-ok={report.ok ? 'yes' : 'no'} data-events={report.events}>
      {report.ok ? `Closed record intact: ${report.events} events, read-only, in order` : `Record check FAILED at event ${report.brokenAt}: ${report.reason}`}
    </p>
  );
}
