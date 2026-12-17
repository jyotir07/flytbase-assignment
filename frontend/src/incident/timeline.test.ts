import { describe, expect, it } from 'vitest';
import { applyIncidentEvent, emptyIncidentView } from '@cockpit/protocol';
import type { IncidentEvent } from '@cockpit/protocol';
import { describeEvents } from './timeline';

let seq = 0;
const ev = (e: Omit<IncidentEvent, 'incidentId' | 'seq' | 'ts'>): IncidentEvent => ({ incidentId: 'i', seq: ++seq, ts: seq * 1000, ...e }) as IncidentEvent;

describe('describeEvents', () => {
  it('reads the record in order, with names, and leaves out location pings and receipts', () => {
    const events: IncidentEvent[] = [
      ev({ type: 'incident.created', actorId: 'a', payload: { title: 'Fire', location: { latitude: 18.5613, longitude: 73.6944 } } }),
      ev({ type: 'participant.joined', actorId: 'a', payload: { participantId: 'a', name: 'Asha', organization: 'Site Ops', role: 'owner' } }),
      ev({ type: 'participant.joined', actorId: 'b', payload: { participantId: 'b', name: 'Ravi', organization: 'Fire', role: 'field' } }),
      ev({ type: 'participant.location', actorId: 'b', payload: { participantId: 'b', latitude: 1, longitude: 1, accuracy: null } }),
      ev({ type: 'message.posted', actorId: 'a', payload: { messageId: 'm', text: 'Pull back', audience: 'direct', recipients: ['b'], priority: 'urgent', ackRequired: true } }),
      ev({ type: 'message.receipt', actorId: 'b', payload: { messageId: 'm', messageFrom: 'a', kind: 'delivered' } }),
      ev({ type: 'annotation.created', actorId: 'b', payload: { annotationId: 'n', shape: 'polygon', coordinates: [[1, 1], [2, 1], [2, 2]], label: 'No-go', category: 'no_go' } }),
      ev({ type: 'annotation.revised', actorId: 'a', payload: { annotationId: 'n', shape: 'polygon', coordinates: [[1, 1], [3, 1], [3, 3]], label: 'No-go', category: 'no_go', version: 2 } }),
      ev({ type: 'drone.event', actorId: null, payload: { droneId: 'drone-1', kind: 'flight_status', status: 'in_flight' } }),
      ev({ type: 'participant.left', actorId: 'b', payload: { participantId: 'b' } }),
    ];
    const view = events.reduce(applyIncidentEvent, emptyIncidentView('i'));
    const lines = describeEvents(events, view).map((x) => `${x.actor ?? '—'} ${x.text}`);
    expect(lines).toEqual([
      'Asha started the incident "Fire" at 18.56130, 73.69440',
      'Asha joined (Site Ops, owner)',
      'Ravi joined (Fire, field)',
      'Asha to Ravi (URGENT, acknowledgement requested): Pull back',
      'Ravi marked polygon "No-go" (no-go)',
      'Asha changed "No-go" to version 2; the earlier version no longer applies',
      '— drone-1 is now in flight',
      'Ravi left',
    ]);
  });
});
