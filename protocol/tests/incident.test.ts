import { describe, expect, it } from 'vitest';
import { applyIncidentEvent, emptyIncidentView } from '../src/index';
import type { IncidentEvent } from '../src/index';

const base = { incidentId: 'i', actorId: 'p1' };

describe('applyIncidentEvent', () => {
  it('folds the lifecycle into a view', () => {
    const events: IncidentEvent[] = [
      { ...base, seq: 1, ts: 10, type: 'incident.created', payload: { title: 'Fire', location: { latitude: 1, longitude: 2 } } },
      { ...base, seq: 2, ts: 10, type: 'participant.joined', payload: { participantId: 'p1', name: 'A', organization: 'O', role: 'owner' } },
      { ...base, seq: 3, ts: 11, type: 'participant.connection', payload: { participantId: 'p1', state: 'online' } },
      { ...base, seq: 4, ts: 12, actorId: 'p2', type: 'participant.joined', payload: { participantId: 'p2', name: 'B', organization: 'F', role: 'field' } },
      { ...base, seq: 5, ts: 13, actorId: 'p2', type: 'participant.left', payload: { participantId: 'p2' } },
      { ...base, seq: 6, ts: 14, type: 'incident.ended', payload: {} },
    ];
    const v = events.reduce(applyIncidentEvent, emptyIncidentView('i'));
    expect(v).toMatchObject({ title: 'Fire', status: 'ended', createdAt: 10, endedAt: 14, ownerId: 'p1', seq: 6 });
    expect(v.participants).toEqual([
      expect.objectContaining({ id: 'p1', connection: 'online', leftAt: null }),
      expect.objectContaining({ id: 'p2', connection: 'offline', leftAt: 13 }),
    ]);
  });

  it('moves the incident and hands ownership over', () => {
    const events: IncidentEvent[] = [
      { ...base, seq: 1, ts: 10, type: 'incident.created', payload: { title: 'Fire', location: { latitude: 1, longitude: 2 } } },
      { ...base, seq: 2, ts: 11, type: 'incident.relocated', payload: { location: { latitude: 3, longitude: 4 } } },
      { ...base, seq: 3, ts: 12, type: 'incident.owner_transferred', payload: { fromParticipantId: 'p1', toParticipantId: 'p2' } },
    ];
    const v = events.reduce(applyIncidentEvent, emptyIncidentView('i'));
    expect(v).toMatchObject({ location: { latitude: 3, longitude: 4 }, ownerId: 'p2', createdAt: 10 });
  });

  it('ignores a repeated join for the same participant id', () => {
    const join: IncidentEvent = { ...base, seq: 1, ts: 1, type: 'participant.joined', payload: { participantId: 'p1', name: 'A', organization: 'O', role: 'field' } };
    const v = [join, { ...join, seq: 2 }].reduce(applyIncidentEvent, emptyIncidentView('i'));
    expect(v.participants).toHaveLength(1);
  });
});
