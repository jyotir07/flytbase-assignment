import type { IncidentEvent, IncidentView } from '@cockpit/protocol';

export type TimelineGroup = 'incident' | 'people' | 'messages' | 'marks' | 'observations' | 'drones';

export interface TimelineEntry {
  seq: number;
  ts: number;
  group: TimelineGroup;
  /** Who did it, by name; null for simulator activity. */
  actor: string | null;
  text: string;
}

const fmt = (n: number) => n.toFixed(5);

/**
 * One readable line per event, in record order (FR-5.1, FR-5.2). Names are resolved from the participants in the
 * view; a participant who later left keeps their name, because joining is in the record too.
 */
export function describeEvents(events: IncidentEvent[], view: IncidentView): TimelineEntry[] {
  const name = (id: string | null | undefined) => (id ? view.participants.find((p) => p.id === id)?.name ?? 'someone' : null);
  const annotationLabel = (id: string) => view.annotations.find((a) => a.id === id)?.current.label ?? id;
  return events
    .filter((e) => e.type !== 'participant.location' && e.type !== 'message.receipt')
    .map((e): TimelineEntry => {
      const base = { seq: e.seq, ts: e.ts, actor: name(e.actorId) };
      switch (e.type) {
        case 'incident.created':
          return { ...base, group: 'incident', text: `started the incident "${e.payload.title}" at ${fmt(e.payload.location.latitude)}, ${fmt(e.payload.location.longitude)}` };
        case 'incident.relocated':
          return { ...base, group: 'incident', text: `moved the incident to ${fmt(e.payload.location.latitude)}, ${fmt(e.payload.location.longitude)}` };
        case 'incident.owner_transferred':
          return { ...base, group: 'incident', text: `handed ownership to ${name(e.payload.toParticipantId)}` };
        case 'incident.ended':
          return { ...base, group: 'incident', text: 'ended the incident' };
        case 'participant.joined':
          return { ...base, group: 'people', text: `joined (${e.payload.organization}, ${e.payload.role.replace('_', ' ')})` };
        case 'participant.left':
          return { ...base, group: 'people', text: 'left' };
        case 'participant.connection':
          return { ...base, actor: name(e.payload.participantId), group: 'people', text: e.payload.state === 'online' ? 'connected' : 'disconnected' };
        case 'message.posted': {
          const to =
            e.payload.audience === 'all' ? 'everyone' : e.payload.recipients.map((r) => name(r)).join(', ');
          const flags = [e.payload.priority === 'urgent' ? 'URGENT' : '', e.payload.ackRequired ? 'acknowledgement requested' : ''].filter(Boolean).join(', ');
          return { ...base, group: 'messages', text: `to ${to}${flags ? ` (${flags})` : ''}: ${e.payload.text}` };
        }
        case 'observation.posted':
          return {
            ...base,
            group: 'observations',
            text: `observed: ${e.payload.text}${e.payload.location ? ` at ${fmt(e.payload.location.latitude)}, ${fmt(e.payload.location.longitude)}` : ''}${e.payload.droneId ? ` (via ${e.payload.droneId})` : ''}`,
          };
        case 'annotation.created':
          return { ...base, group: 'marks', text: `marked ${e.payload.shape} "${e.payload.label}" (${e.payload.category.replace('_', '-')})` };
        case 'annotation.revised':
          return { ...base, group: 'marks', text: `changed "${annotationLabel(e.payload.annotationId)}" to version ${e.payload.version}; the earlier version no longer applies` };
        case 'annotation.retired':
          return { ...base, group: 'marks', text: `removed "${annotationLabel(e.payload.annotationId)}"` };
        case 'drone.event': {
          const p = e.payload;
          const what =
            p.kind === 'flight_status' ? `is now ${p.status?.replace('_', ' ')}` : p.kind === 'alert' ? `${p.level}: ${p.message}` : p.kind === 'added' ? 'was added' : 'was removed';
          return { ...base, actor: null, group: 'drones', text: `${p.droneId} ${what}` };
        }
        default:
          return { ...base, group: 'incident', text: (e as IncidentEvent).type };
      }
    });
}
