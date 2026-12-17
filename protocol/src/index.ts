export const ORG_ID = 'flytbase';

export type FlightStatus = 'standby' | 'taking_off' | 'in_flight' | 'landing';

export type DroneAttribute =
  | 'heartbeat'
  | 'global_position'
  | 'attitude'
  | 'battery'
  | 'flight_status'
  | 'alerts'
  | 'video';

export type DockAttribute = 'heartbeat' | 'dock';

export type TelemetryAttribute = DroneAttribute | DockAttribute;

export const DRONE_ATTRIBUTES: DroneAttribute[] = [
  'heartbeat',
  'global_position',
  'attitude',
  'battery',
  'flight_status',
  'alerts',
  'video',
];

export const DOCK_ATTRIBUTES: DockAttribute[] = ['heartbeat', 'dock'];

/** Attributes are open-ended (FR-3.3): devices may report ones this build has no type for. */
export function topic(orgId: string, deviceId: string, attribute: TelemetryAttribute | (string & {})): string {
  return `${orgId}/${deviceId}/telemetry/${attribute}`;
}

export interface ParsedTopic {
  orgId: string;
  deviceId: string;
  attribute: TelemetryAttribute;
}

export function parseTopic(t: string): ParsedTopic | null {
  const parts = t.split('/');
  if (parts.length !== 4 || parts[2] !== 'telemetry') return null;
  return { orgId: parts[0], deviceId: parts[1], attribute: parts[3] as TelemetryAttribute };
}

export interface HeartbeatPayload {
  connected: boolean;
  system_time: number;
  device_heartbeat_timestamp: number;
}

export interface GlobalPositionPayload {
  position: {
    latitude: number;
    longitude: number;
    height: number;
    elevation: number;
    gps_satellites: number;
  };
  speed: { horizontal: number; vertical: number };
  home_position: { latitude: number; longitude: number; distance: number };
  timestamp: number;
}

export interface AttitudePayload {
  roll: number;
  pitch: number;
  yaw: number;
}

export interface BatteryPayload {
  percent: number;
  voltage: number;
  temperature: number;
  remaining_flight_time: number;
}

export interface FlightStatusPayload {
  flight_status: FlightStatus;
  mode: 'auto' | 'manual';
  in_air: boolean;
  armed: boolean;
}

export interface AlertPayload {
  level: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  timestamp: number;
}

export interface VideoPayload {
  enabled: boolean;
  url: string | null;
}

export type DockStatus = 'closed' | 'opening' | 'open' | 'closing';

export interface DockPayload {
  status: DockStatus;
  dock_location: { latitude: number; longitude: number; altitude: number };
  weather: {
    temperature: number;
    humidity: number;
    rainfall: number;
    wind: { speed: number; direction: number };
  };
}

export type CommandType = 'takeoff' | 'land';

export interface Command {
  deviceId: string;
  type: CommandType;
}

export interface CommandAck {
  ok: boolean;
  error?: string;
}

export interface SimControl {
  action: 'start' | 'stop' | 'reset';
  speed?: number;
}

export interface VideoControl {
  action: 'start' | 'stop';
  deviceId?: string;
}

export interface DeviceInfo {
  id: string;
  type: 'drone' | 'dock';
  name: string;
  dockId?: string;
  droneId?: string;
  /** Telemetry attributes this device publishes. Absent = the default set for its type. */
  attributes?: string[];
}

/**
 * Simulated drones report different telemetry (PRD §9, FR-3.3):
 * - standard: today's set
 * - extended: adds a `payload` attribute and an extra battery field
 * - minimal: no `attitude`
 */
export type DroneProfile = 'standard' | 'extended' | 'minimal';
export const DRONE_PROFILES: DroneProfile[] = ['standard', 'extended', 'minimal'];

export interface DroneSnapshot {
  id: string;
  status: FlightStatus;
  latitude: number;
  longitude: number;
  height: number;
  heading: number;
  battery: number;
}

export interface SimSnapshot {
  running: boolean;
  speed: number;
  tick: number;
  drones: Record<string, DroneSnapshot>;
}

export const DEVICES_TOPIC = 'devices';

export interface AddDroneRequest {
  name?: string;
  latitude?: number;
  longitude?: number;
  profile?: DroneProfile;
}

export interface PublishMessage {
  topic: string;
  payload: unknown;
}

export const CLIENT_EVENTS = {
  SUBSCRIBE: 'Subscribe',
  UNSUBSCRIBE: 'Unsubscribe',
  COMMAND: 'command',
} as const;

export const SIM_EVENTS = {
  PUBLISH: 'publish',
} as const;

export type FaultKind =
  | 'socket-kick'
  | 'socket-refuse'
  | 'socket-delay'
  | 'socket-drop'
  | 'sim-offline'
  | 'video-freeze'
  | 'video-stutter'
  | 'video-degrade'
  | 'video-flicker';

export const FAULT_KINDS: FaultKind[] = [
  'socket-kick',
  'socket-refuse',
  'socket-delay',
  'socket-drop',
  'sim-offline',
  'video-freeze',
  'video-stutter',
  'video-degrade',
  'video-flicker',
];

export interface FaultRequest {
  kind: FaultKind;
  /** Video faults only: one drone, or every drone when omitted. */
  deviceId?: string;
  /** How long the fault stays active. Omitted = until cleared (kick is instantaneous). */
  seconds?: number;
  /** socket-delay: milliseconds; socket-drop: percent 0..100; video-flicker: restart period in seconds. */
  value?: number;
}

export interface ActiveFault {
  kind: FaultKind;
  deviceId?: string;
  /** Epoch ms when it clears itself, or null when it stays until cleared. */
  until: number | null;
  value?: number;
}

// ---- Live Incident Response ----

export const INCIDENT_NAMESPACE = '/incident';

export const INCIDENT_SOCKET_EVENTS = {
  /** client → server: `{ since }`, replay visible events with seq > since, then go live */
  RESUME: 'incident:resume',
  /** server → client: one `IncidentFrame` */
  FRAME: 'incident:frame',
  /** client → server: `ParticipantLocationReport`, acknowledged with `{ ok, accepted }` */
  LOCATION: 'incident:location',
  /** server → client: `{ reason: IncidentTerminalReason }`, sent just before the server closes the socket for good */
  TERMINAL: 'incident:terminal',
} as const;

/** Reasons the server gives when it ends a socket for good; the client must not reconnect. */
export type IncidentTerminalReason = 'ended' | 'left' | 'unauthorized' | 'forbidden';
const INCIDENT_TERMINAL_REASONS: string[] = ['ended', 'left', 'unauthorized', 'forbidden'] satisfies IncidentTerminalReason[];
export const isIncidentTerminalReason = (s: unknown): s is IncidentTerminalReason => typeof s === 'string' && INCIDENT_TERMINAL_REASONS.includes(s);

export type IncidentStatus = 'active' | 'ended';
export type ParticipantRole = 'owner' | 'drone_operator' | 'field' | 'remote';
export const PARTICIPANT_ROLES: ParticipantRole[] = ['owner', 'drone_operator', 'field', 'remote'];
export type ConnectionState = 'online' | 'offline';

export interface LatLon {
  latitude: number;
  longitude: number;
}

interface EventBase<T extends string, P> {
  incidentId: string;
  seq: number;
  /** Server commit time, epoch ms. */
  ts: number;
  type: T;
  actorId: string | null;
  payload: P;
}

export type IncidentEvent =
  | EventBase<'incident.created', { title: string; location: LatLon; /** Which operator credential opened it (audit). */ operatorKeyId?: string }>
  | EventBase<'incident.relocated', { location: LatLon }>
  | EventBase<'incident.owner_transferred', { fromParticipantId: string; toParticipantId: string }>
  | EventBase<'incident.ended', Record<string, never>>
  | EventBase<'participant.joined', { participantId: string; name: string; organization: string; role: ParticipantRole }>
  | EventBase<'participant.left', { participantId: string }>
  | EventBase<'participant.connection', { participantId: string; state: ConnectionState }>
  | EventBase<'participant.location', { participantId: string; latitude: number; longitude: number; accuracy: number | null }>
  | EventBase<'message.posted', MessagePayload>
  | EventBase<'message.receipt', { messageId: string; messageFrom: string; kind: ReceiptKind }>
  | EventBase<'observation.posted', ObservationPayload>
  | EventBase<'annotation.created', AnnotationPayload>
  | EventBase<'annotation.revised', AnnotationPayload & { version: number }>
  | EventBase<'annotation.retired', { annotationId: string }>
  | EventBase<'drone.event', DroneEventPayload>;

// ---- Communication (PRD §7.4) ----

export type MessageAudience = 'all' | 'direct' | 'group';
export type MessagePriority = 'normal' | 'urgent';
/** `delivered`: reached the recipient's device (automatic). `acknowledged`: the person pressed Acknowledge (D19). */
export type ReceiptKind = 'delivered' | 'acknowledged';

/** What a shared item refers to (FR-4.4): it stays understandable without its author. */
export interface ItemRefs {
  annotationId?: string;
  droneId?: string;
  location?: LatLon;
}

export interface MessagePayload {
  messageId: string;
  text: string;
  audience: MessageAudience;
  /** Empty for `all`; exactly one for `direct`; two or more for `group`. Never includes the sender. */
  recipients: string[];
  priority: MessagePriority;
  ackRequired: boolean;
  refs?: ItemRefs;
}

export interface ObservationPayload {
  observationId: string;
  text: string;
  location: LatLon | null;
  /** The drone the observation was made from or about, and where it was at that moment. */
  droneId: string | null;
  dronePosition: LatLon | null;
}

export type AnnotationShape = 'point' | 'line' | 'polygon';
export type AnnotationCategory = 'hazard' | 'no_go' | 'staging' | 'search' | 'note';
export const ANNOTATION_CATEGORIES: AnnotationCategory[] = ['hazard', 'no_go', 'staging', 'search', 'note'];

export const minVertices = (shape: AnnotationShape): number => (shape === 'point' ? 1 : shape === 'line' ? 2 : 3);

export interface AnnotationPayload {
  annotationId: string;
  shape: AnnotationShape;
  /** [longitude, latitude] pairs: 1 for a point, >= 2 for a line, >= 3 for a polygon. */
  coordinates: Array<[number, number]>;
  label: string;
  category: AnnotationCategory;
}

export interface DroneEventPayload {
  droneId: string;
  kind: 'flight_status' | 'alert' | 'added' | 'removed';
  status?: string;
  level?: 'info' | 'warning' | 'error';
  code?: string;
  message?: string;
}

/** Requests. `clientId` makes every write idempotent: a retry returns the original event instead of a duplicate. */
export interface PostMessageRequest {
  clientId: string;
  text: string;
  audience: MessageAudience;
  recipients?: string[];
  priority?: MessagePriority;
  ackRequired?: boolean;
  refs?: ItemRefs;
}
export interface PostReceiptRequest {
  messageId: string;
  kind: ReceiptKind;
}
export interface PostObservationRequest {
  clientId: string;
  text: string;
  location?: LatLon | null;
  droneId?: string | null;
  dronePosition?: LatLon | null;
}
export interface AnnotationRequest {
  clientId: string;
  shape: AnnotationShape;
  coordinates: Array<[number, number]>;
  label: string;
  category: AnnotationCategory;
}
export interface WriteResult {
  seq: number;
  /** True when this clientId had already been recorded; nothing new was written. */
  duplicate: boolean;
}

/**
 * Who may see an event. Single rule for live delivery, resume, history and state (ARCHITECTURE §2.3).
 * Direct and group messages: sender and recipients. Receipts: the message's sender and the receipt's author.
 */
export function eventVisibleTo(e: IncidentEvent, participantId: string): boolean {
  if (e.type === 'message.posted' && e.payload.audience !== 'all') {
    return e.actorId === participantId || e.payload.recipients.includes(participantId);
  }
  if (e.type === 'message.receipt') return e.actorId === participantId || e.payload.messageFrom === participantId;
  return true;
}

/** A broadcast reaches everyone but its sender; direct and group messages reach their listed recipients. */
export function isRecipient(m: Pick<MessageView, 'audience' | 'from' | 'recipients'>, participantId: string): boolean {
  return m.audience === 'all' ? m.from !== participantId : m.recipients.includes(participantId);
}

export interface IntegrityReport {
  ok: boolean;
  events: number;
  /** Seq of the first event whose hash or order does not verify. */
  brokenAt: number | null;
  reason: string | null;
}

export interface ParticipantLocationReport {
  latitude: number;
  longitude: number;
  /** Metres, from the device; null if unknown. */
  accuracy?: number | null;
}

export type IncidentEventType = IncidentEvent['type'];

/** `prev` is the seq of the previous event sent to this connection (0 if none). Apply only if it equals your last seq. */
export interface IncidentFrame {
  prev: number;
  event: IncidentEvent;
}

export interface ParticipantView {
  id: string;
  name: string;
  organization: string;
  role: ParticipantRole;
  joinedAt: number;
  leftAt: number | null;
  connection: ConnectionState;
  /** Last shared position and when the server recorded it; null if never shared. */
  location: { latitude: number; longitude: number; accuracy: number | null; at: number } | null;
}

export interface MessageView extends MessagePayload {
  seq: number;
  ts: number;
  from: string;
  /** participantId → when that recipient's device received it. */
  delivered: Record<string, number>;
  /** participantId → when that person acknowledged it. */
  acknowledged: Record<string, number>;
}

export interface ObservationView extends ObservationPayload {
  seq: number;
  ts: number;
  by: string;
}

export interface AnnotationVersion {
  version: number;
  coordinates: Array<[number, number]>;
  label: string;
  category: AnnotationCategory;
  by: string;
  at: number;
}

export interface AnnotationView {
  id: string;
  shape: AnnotationShape;
  current: AnnotationVersion;
  createdBy: string;
  createdAt: number;
  /** Earlier versions, oldest first; they no longer apply (PRD §6.2 'the area changes'). */
  superseded: AnnotationVersion[];
  retired: { by: string; at: number } | null;
}

export interface IncidentView {
  id: string;
  title: string;
  status: IncidentStatus;
  location: LatLon;
  createdAt: number;
  endedAt: number | null;
  ownerId: string | null;
  participants: ParticipantView[];
  messages: MessageView[];
  observations: ObservationView[];
  annotations: AnnotationView[];
  /** Seq of the last event folded in. */
  seq: number;
}

export interface CreateIncidentRequest {
  title: string;
  location: LatLon;
  name: string;
  organization: string;
}

export interface JoinIncidentRequest {
  secret: string;
  name: string;
  organization: string;
  role: ParticipantRole;
  /** Generated once per join form; repeating it returns the same participant. */
  joinKey: string;
}

export interface SessionGrant {
  incidentId: string;
  participantId: string;
  sessionToken: string;
}

export interface CreateIncidentResponse extends SessionGrant {
  joinSecret: string;
}

export function emptyIncidentView(id: string): IncidentView {
  return {
    id,
    title: '',
    status: 'active',
    location: { latitude: 0, longitude: 0 },
    createdAt: 0,
    endedAt: null,
    ownerId: null,
    participants: [],
    messages: [],
    observations: [],
    annotations: [],
    seq: 0,
  };
}

/** Pure reducer shared by server and client. Events must arrive in seq order. */
export function applyIncidentEvent(view: IncidentView, e: IncidentEvent): IncidentView {
  const next: IncidentView = { ...view, seq: e.seq };
  const updateParticipant = (id: string, patch: Partial<ParticipantView>) => {
    next.participants = view.participants.map((p) => (p.id === id ? { ...p, ...patch } : p));
  };
  switch (e.type) {
    case 'incident.created':
      return { ...next, title: e.payload.title, location: e.payload.location, createdAt: e.ts, ownerId: e.actorId };
    case 'incident.relocated':
      return { ...next, location: e.payload.location };
    case 'incident.owner_transferred':
      return { ...next, ownerId: e.payload.toParticipantId };
    case 'incident.ended':
      return { ...next, status: 'ended', endedAt: e.ts };
    case 'participant.joined': {
      const { participantId, name, organization, role } = e.payload;
      if (view.participants.some((p) => p.id === participantId)) return next;
      next.participants = [...view.participants, { id: participantId, name, organization, role, joinedAt: e.ts, leftAt: null, connection: 'offline', location: null }];
      return next;
    }
    case 'participant.left':
      updateParticipant(e.payload.participantId, { leftAt: e.ts, connection: 'offline' });
      return next;
    case 'participant.connection':
      updateParticipant(e.payload.participantId, { connection: e.payload.state });
      return next;
    case 'participant.location': {
      const { latitude, longitude, accuracy } = e.payload;
      updateParticipant(e.payload.participantId, { location: { latitude, longitude, accuracy, at: e.ts } });
      return next;
    }
    case 'message.posted':
      if (view.messages.some((m) => m.messageId === e.payload.messageId)) return next;
      return { ...next, messages: [...view.messages, { ...e.payload, seq: e.seq, ts: e.ts, from: e.actorId ?? '', delivered: {}, acknowledged: {} }] };
    case 'message.receipt': {
      const who = e.actorId ?? '';
      return {
        ...next,
        messages: view.messages.map((m) => {
          if (m.messageId !== e.payload.messageId) return m;
          // Acknowledging implies the message arrived, even if the delivery receipt was never recorded.
          const delivered = m.delivered[who] ? m.delivered : { ...m.delivered, [who]: e.ts };
          return e.payload.kind === 'acknowledged' ? { ...m, delivered, acknowledged: m.acknowledged[who] ? m.acknowledged : { ...m.acknowledged, [who]: e.ts } } : { ...m, delivered };
        }),
      };
    }
    case 'observation.posted':
      return { ...next, observations: [...view.observations, { ...e.payload, seq: e.seq, ts: e.ts, by: e.actorId ?? '' }] };
    case 'annotation.created': {
      const { annotationId, shape, coordinates, label, category } = e.payload;
      const current: AnnotationVersion = { version: 1, coordinates, label, category, by: e.actorId ?? '', at: e.ts };
      return { ...next, annotations: [...view.annotations, { id: annotationId, shape, current, createdBy: e.actorId ?? '', createdAt: e.ts, superseded: [], retired: null }] };
    }
    case 'annotation.revised': {
      const { annotationId, coordinates, label, category, version } = e.payload;
      return {
        ...next,
        annotations: view.annotations.map((a) =>
          a.id === annotationId ? { ...a, superseded: [...a.superseded, a.current], current: { version, coordinates, label, category, by: e.actorId ?? '', at: e.ts } } : a
        ),
      };
    }
    case 'annotation.retired':
      return { ...next, annotations: view.annotations.map((a) => (a.id === e.payload.annotationId ? { ...a, retired: { by: e.actorId ?? '', at: e.ts } } : a)) };
    case 'drone.event':
      return next;
  }
}
