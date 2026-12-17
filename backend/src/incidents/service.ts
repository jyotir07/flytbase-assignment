import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { ANNOTATION_CATEGORIES, PARTICIPANT_ROLES, applyIncidentEvent, emptyIncidentView, eventVisibleTo } from '@cockpit/protocol';
import type {
  AnnotationRequest,
  AnnotationShape,
  ConnectionState,
  DroneEventPayload,
  IntegrityReport,
  LatLon,
  PostMessageRequest,
  PostObservationRequest,
  PostReceiptRequest,
  WriteResult,
  CreateIncidentRequest,
  CreateIncidentResponse,
  IncidentEvent,
  IncidentView,
  JoinIncidentRequest,
  SessionGrant,
} from '@cockpit/protocol';
import { bug } from '../bugs.js';
import type { IncidentStore, NewEvent } from './store.js';

export class IncidentError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409,
    message: string
  ) {
    super(message);
  }
}

export interface Session {
  incidentId: string;
  participantId: string;
}

const newSecret = () => randomBytes(16).toString('base64url');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

function text(v: unknown, field: string, max = 80): string {
  if (typeof v !== 'string' || !v.trim()) throw new IncidentError(400, `${field} is required`);
  return v.trim().slice(0, max);
}

const MAX_TEXT = 1000;
const MAX_VERTICES = 200;

/** Free text the user wrote: required, and refused (not silently cut) when too long. */
function body(v: unknown, field: string, max = MAX_TEXT): string {
  if (typeof v !== 'string' || !v.trim()) throw new IncidentError(400, `${field} is required`);
  if (v.trim().length > max) throw new IncidentError(400, `${field} is longer than ${max} characters`);
  return v.trim();
}

function optionalLocation(v: unknown, field: string): LatLon | null {
  if (v === undefined || v === null) return null;
  const l = v as { latitude?: unknown; longitude?: unknown };
  return { latitude: coord(l.latitude, `${field}.latitude`, 90), longitude: coord(l.longitude, `${field}.longitude`, 180) };
}

function coordinates(v: unknown, shape: AnnotationShape): Array<[number, number]> {
  if (!Array.isArray(v)) throw new IncidentError(400, 'coordinates must be a list of [longitude, latitude]');
  const min = shape === 'point' ? 1 : shape === 'line' ? 2 : 3;
  const max = shape === 'point' ? 1 : MAX_VERTICES;
  if (v.length < min || v.length > max) throw new IncidentError(400, `a ${shape} needs ${min === max ? min : `${min}–${max}`} coordinates`);
  return v.map((c) => {
    if (!Array.isArray(c) || c.length !== 2) throw new IncidentError(400, 'each coordinate is [longitude, latitude]');
    return [coord(c[0], 'longitude', 180), coord(c[1], 'latitude', 90)] as [number, number];
  });
}

function coord(v: unknown, field: string, limit: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > limit) throw new IncidentError(400, `${field} is invalid`);
  return v;
}

/**
 * Incident lifecycle. Every state change is an event appended inside a transaction;
 * the in-memory views are a cache of `applyIncidentEvent` over the log.
 */
export class IncidentService {
  private views = new Map<string, IncidentView>();
  private lastLocationAt = new Map<string, number>();
  private listeners = new Set<(e: IncidentEvent) => void>();

  constructor(
    private store: IncidentStore,
    private now: () => number = () => Date.now(),
    /** Location reports are recorded at most this often per participant (ARCHITECTURE §2.1). */
    private locationMinIntervalMs = 5000
  ) {}

  onEvent(fn: (e: IncidentEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  create(req: CreateIncidentRequest, by: { operatorKeyId: string }): CreateIncidentResponse {
    const title = text(req?.title, 'title', 120);
    const name = text(req?.name, 'name');
    const organization = text(req?.organization, 'organization');
    const location = {
      latitude: coord(req?.location?.latitude, 'location.latitude', 90),
      longitude: coord(req?.location?.longitude, 'location.longitude', 180),
    };
    const incidentId = randomUUID();
    const participantId = randomUUID();
    const joinSecret = newSecret();
    const sessionToken = newSecret();
    const ts = this.now();

    const events = this.store.tx(() => {
      this.store.insertIncident({ id: incidentId, status: 'active', join_secret_hash: sha256(joinSecret), created_at: ts });
      this.store.insertParticipant(participantId, incidentId, `owner:${participantId}`);
      this.store.insertSession(sha256(sessionToken), participantId, incidentId, ts);
      return [
        this.store.appendEvent(incidentId, { type: 'incident.created', actorId: participantId, ts, payload: { title, location, operatorKeyId: by.operatorKeyId } }),
        this.store.appendEvent(incidentId, {
          type: 'participant.joined',
          actorId: participantId,
          ts,
          payload: { participantId, name, organization, role: 'owner' },
        }),
      ];
    });
    this.publish(events);
    return { incidentId, participantId, sessionToken, joinSecret };
  }

  /** Idempotent per `joinKey`: a repeat returns the same participant with an additional session. */
  join(incidentId: string, req: JoinIncidentRequest): SessionGrant {
    const incident = this.store.getIncident(incidentId);
    // Unknown incident and wrong secret look the same, so a link cannot be used to probe for incidents.
    if (!incident || typeof req?.secret !== 'string' || !sameHash(sha256(req.secret), incident.join_secret_hash)) {
      throw new IncidentError(403, 'invalid join link');
    }
    if (incident.status !== 'active') throw new IncidentError(409, 'incident has ended');
    const name = text(req.name, 'name');
    const organization = text(req.organization, 'organization');
    const role = PARTICIPANT_ROLES.includes(req.role) && req.role !== 'owner' ? req.role : null;
    if (!role) throw new IncidentError(400, 'role is invalid');
    const joinKey = text(req.joinKey, 'joinKey', 64);
    const sessionToken = newSecret();
    const ts = this.now();

    const { participantId, events } = this.store.tx(() => {
      const existing = this.store.findParticipantByJoinKey(incidentId, joinKey);
      if (existing && this.view(incidentId).participants.find((p) => p.id === existing)?.leftAt != null) {
        throw new IncidentError(409, 'this participant has left; join again with a new form');
      }
      const id = existing ?? randomUUID();
      if (!existing) this.store.insertParticipant(id, incidentId, joinKey);
      this.store.insertSession(sha256(sessionToken), id, incidentId, ts);
      const evs = existing
        ? []
        : [this.store.appendEvent(incidentId, { type: 'participant.joined', actorId: id, ts, payload: { participantId: id, name, organization, role } })];
      return { participantId: id, events: evs };
    });
    this.publish(events);
    return { incidentId, participantId, sessionToken };
  }

  /** Resolves a token for a specific incident. 401 unknown/revoked, 403 wrong incident. */
  authenticate(incidentId: string, token: unknown): Session {
    if (typeof token !== 'string' || !token) throw new IncidentError(401, 'missing session');
    const s = this.store.getSession(sha256(token));
    if (!s || s.revoked_at !== null) throw new IncidentError(401, 'invalid session');
    if (s.incident_id !== incidentId && !bug('cross-incident-token')) throw new IncidentError(403, 'session is for another incident');
    return { incidentId, participantId: s.participant_id };
  }

  view(incidentId: string): IncidentView {
    let v = this.views.get(incidentId);
    if (!v) {
      if (!this.store.getIncident(incidentId)) throw new IncidentError(404, 'unknown incident');
      v = this.store.eventsSince(incidentId, 0).reduce(applyIncidentEvent, emptyIncidentView(incidentId));
      this.views.set(incidentId, v);
    }
    return v;
  }

  eventsSince(incidentId: string, since: number): IncidentEvent[] {
    return this.store.eventsSince(incidentId, since);
  }

  isActive(incidentId: string): boolean {
    return this.store.getIncident(incidentId)?.status === 'active';
  }

  leave(session: Session): void {
    const ts = this.now();
    const events = this.store.tx(() => {
      this.assertActive(session.incidentId);
      // The owner leaving would leave nobody able to end the incident.
      if (this.view(session.incidentId).ownerId === session.participantId) {
        throw new IncidentError(409, 'the incident owner must hand over ownership or end the incident before leaving');
      }
      this.store.revokeParticipantSessions(session.participantId, ts);
      return [this.store.appendEvent(session.incidentId, { type: 'participant.left', actorId: session.participantId, ts, payload: { participantId: session.participantId } })];
    });
    this.publish(events);
  }

  /** A participant's shared position (FR-2.2). Throttled per participant; returns whether it was recorded. */
  reportLocation(session: Session, report: unknown): { accepted: boolean } {
    const r = report as { latitude?: unknown; longitude?: unknown; accuracy?: unknown } | undefined;
    const latitude = coord(r?.latitude, 'latitude', 90);
    const longitude = coord(r?.longitude, 'longitude', 180);
    const accuracy = typeof r?.accuracy === 'number' && Number.isFinite(r.accuracy) && r.accuracy >= 0 ? r.accuracy : null;
    const ts = this.now();
    const last = this.lastLocationAt.get(session.participantId);
    if (last !== undefined && ts - last < this.locationMinIntervalMs) return { accepted: false };
    const events = this.store.tx(() => {
      this.assertActive(session.incidentId);
      const p = this.view(session.incidentId).participants.find((x) => x.id === session.participantId);
      if (!p || p.leftAt !== null) throw new IncidentError(409, 'participant has left');
      return [
        this.store.appendEvent(session.incidentId, {
          type: 'participant.location',
          actorId: session.participantId,
          ts,
          payload: { participantId: session.participantId, latitude, longitude, accuracy },
        }),
      ];
    });
    this.lastLocationAt.set(session.participantId, ts);
    this.publish(events);
    return { accepted: true };
  }

  /**
   * The one write path for user contributions. In a single transaction: a `clientId` already recorded returns the
   * original (retries never duplicate, and are not re-judged against later state); otherwise validate, check the
   * author is still present, append.
   */
  private write(session: Session, clientId: unknown, build: () => Omit<NewEvent, 'ts' | 'actorId'>): WriteResult {
    const id = text(clientId, 'clientId', 64);
    const ts = this.now();
    const result = this.store.tx(() => {
      const existing = this.store.findByClientId(session.incidentId, id);
      if (existing) return { event: existing, duplicate: true };
      this.assertPresent(session);
      const e = { ...build(), actorId: session.participantId, ts } as NewEvent;
      return this.store.appendIdempotent(session.incidentId, e, id);
    });
    if (!result.duplicate) this.publish([result.event]);
    return { seq: result.event.seq, duplicate: result.duplicate };
  }

  /** FR-4.2: to everyone, one person, or a group. Recipients must be present; the sender is never a recipient. */
  postMessage(session: Session, req: PostMessageRequest): WriteResult {
    return this.write(session, req?.clientId, () => {
      const message = body(req.text, 'text');
      const audience = req.audience;
      if (!['all', 'direct', 'group'].includes(audience)) throw new IncidentError(400, 'audience must be all, direct or group');
      const recipients = audience === 'all' ? [] : [...new Set(Array.isArray(req.recipients) ? req.recipients : [])];
      if (audience === 'direct' && recipients.length !== 1) throw new IncidentError(400, 'a direct message has exactly one recipient');
      if (audience === 'group' && (recipients.length < 2 || recipients.length > 50)) throw new IncidentError(400, 'a group message has 2–50 recipients');
      const present = new Set(this.view(session.incidentId).participants.filter((p) => p.leftAt === null).map((p) => p.id));
      for (const r of recipients) {
        if (typeof r !== 'string' || r === session.participantId || !present.has(r)) throw new IncidentError(400, 'recipients must be other participants who are present');
      }
      const priority = req.priority ?? 'normal';
      if (priority !== 'normal' && priority !== 'urgent') throw new IncidentError(400, 'priority must be normal or urgent');
      const refs = req.refs ? this.refs(session.incidentId, req.refs) : undefined;
      return {
        type: 'message.posted',
        payload: { messageId: String(req.clientId), text: message, audience, recipients, priority, ackRequired: req.ackRequired === true, ...(refs ? { refs } : {}) },
      };
    });
  }

  /** D19: `delivered` is automatic from the recipient's device; `acknowledged` is the person pressing a button. */
  postReceipt(session: Session, req: PostReceiptRequest): WriteResult {
    const messageId = text(req?.messageId, 'messageId', 64);
    if (req.kind !== 'delivered' && req.kind !== 'acknowledged') throw new IncidentError(400, 'kind must be delivered or acknowledged');
    // Deterministic id: a repeated receipt (replay after reconnect, double tap) is a no-op.
    // Hashed rather than concatenated: a fixed-length id that cannot truncate two people's receipts into one.
    return this.write(session, `rcpt:${sha256([messageId, session.participantId, req.kind].join('|')).slice(0, 48)}`, () => {
      const m = this.view(session.incidentId).messages.find((x) => x.messageId === messageId);
      if (!m) throw new IncidentError(404, 'no such message');
      const isRecipient = m.audience === 'all' ? m.from !== session.participantId : m.recipients.includes(session.participantId);
      if (!isRecipient) throw new IncidentError(403, 'only a recipient can confirm a message');
      return { type: 'message.receipt', payload: { messageId, messageFrom: m.from, kind: req.kind } };
    });
  }

  /** FR-4.1: what someone sees on site, tied to where (and, optionally, which drone and where it was). */
  postObservation(session: Session, req: PostObservationRequest): WriteResult {
    return this.write(session, req?.clientId, () => {
      const droneId = req.droneId === undefined || req.droneId === null ? null : text(req.droneId, 'droneId', 64);
      return {
        type: 'observation.posted',
        payload: {
          observationId: String(req.clientId),
          text: body(req.text, 'text'),
          location: optionalLocation(req.location, 'location'),
          droneId,
          dronePosition: droneId ? optionalLocation(req.dronePosition, 'dronePosition') : null,
        },
      };
    });
  }

  /** FR-4.3: point at a place, line or area that everyone sees identically. */
  createAnnotation(session: Session, req: AnnotationRequest): WriteResult {
    return this.write(session, req?.clientId, () => {
      if (!['point', 'line', 'polygon'].includes(req.shape)) throw new IncidentError(400, 'shape must be point, line or polygon');
      if (!ANNOTATION_CATEGORIES.includes(req.category)) throw new IncidentError(400, `category must be one of ${ANNOTATION_CATEGORIES.join(', ')}`);
      return {
        type: 'annotation.created',
        payload: { annotationId: String(req.clientId), shape: req.shape, coordinates: coordinates(req.coordinates, req.shape), label: body(req.label, 'label', 80), category: req.category },
      };
    });
  }

  /** §6.2 "the area changes": a new version replaces the current one, which stays in the record as superseded. */
  reviseAnnotation(session: Session, annotationId: string, req: Omit<AnnotationRequest, 'shape'>): WriteResult {
    const actor = bug('history-attribution') ? { ...session, participantId: this.liveAnnotation(session.incidentId, annotationId).createdBy } : session;
    return this.write(actor, req?.clientId, () => {
      const a = this.liveAnnotation(session.incidentId, annotationId);
      const category = req.category ?? a.current.category;
      if (!ANNOTATION_CATEGORIES.includes(category)) throw new IncidentError(400, 'category is invalid');
      return {
        type: 'annotation.revised',
        payload: {
          annotationId,
          shape: a.shape,
          coordinates: coordinates(req.coordinates, a.shape),
          label: req.label === undefined ? a.current.label : body(req.label, 'label', 80),
          category,
          version: a.current.version + 1,
        },
      };
    });
  }

  retireAnnotation(session: Session, annotationId: string, clientId: unknown): WriteResult {
    return this.write(session, clientId, () => {
      this.liveAnnotation(session.incidentId, annotationId);
      return { type: 'annotation.retired', payload: { annotationId } };
    });
  }

  /** Simulator activity becomes part of every active incident's record (FR-5.2). */
  recordDroneEvent(payload: DroneEventPayload): void {
    for (const incidentId of this.store.activeIncidentIds()) {
      try {
        const event = this.store.tx(() => this.store.appendEvent(incidentId, { type: 'drone.event', actorId: null, ts: this.now(), payload }));
        this.publish([event]);
      } catch (e) {
        // An incident that ended between listing and writing simply does not get the event.
        if (!(e instanceof Error && /incident ended/.test(e.message))) console.error('[incidents] drone event not recorded', e);
      }
    }
  }

  /** The state as this participant may see it: built only from events visible to them. */
  viewFor(incidentId: string, participantId: string): IncidentView {
    this.view(incidentId);
    return this.store
      .eventsSince(incidentId, 0)
      .filter((e) => bug('dm-leak') || eventVisibleTo(e, participantId))
      .reduce(applyIncidentEvent, emptyIncidentView(incidentId));
  }

  verify(incidentId: string): IntegrityReport {
    this.view(incidentId);
    return this.store.verify(incidentId);
  }

  private refs(incidentId: string, r: NonNullable<PostMessageRequest['refs']>) {
    const out: NonNullable<PostMessageRequest['refs']> = {};
    if (r.annotationId !== undefined) {
      if (!this.view(incidentId).annotations.some((a) => a.id === r.annotationId)) throw new IncidentError(400, 'referenced annotation does not exist');
      out.annotationId = r.annotationId;
    }
    if (r.droneId !== undefined) out.droneId = text(r.droneId, 'refs.droneId', 64);
    if (r.location !== undefined) out.location = optionalLocation(r.location, 'refs.location')!;
    return out;
  }

  private liveAnnotation(incidentId: string, annotationId: string) {
    const a = this.view(incidentId).annotations.find((x) => x.id === annotationId);
    if (!a) throw new IncidentError(404, 'no such annotation');
    if (a.retired) throw new IncidentError(409, 'annotation has been removed');
    return a;
  }

  private assertPresent(session: Session): void {
    this.assertActive(session.incidentId);
    const p = this.view(session.incidentId).participants.find((x) => x.id === session.participantId);
    if (!p || p.leftAt !== null) throw new IncidentError(409, 'participant has left');
  }

  /** Owner only. Moves the incident's own location (FR-2.4); the old location stays in the record. */
  relocate(session: Session, location: unknown): void {
    const loc = location as { latitude?: unknown; longitude?: unknown } | undefined;
    const next = { latitude: coord(loc?.latitude, 'latitude', 90), longitude: coord(loc?.longitude, 'longitude', 180) };
    const ts = this.now();
    const events = this.store.tx(() => {
      this.assertOwner(session);
      return [this.store.appendEvent(session.incidentId, { type: 'incident.relocated', actorId: session.participantId, ts, payload: { location: next } })];
    });
    this.publish(events);
  }

  /** Owner only. Shift change (PRD §6.7): ownership moves to a participant who is still present. */
  transferOwnership(session: Session, toParticipantId: unknown): void {
    if (typeof toParticipantId !== 'string') throw new IncidentError(400, 'participantId is required');
    const ts = this.now();
    const events = this.store.tx(() => {
      this.assertOwner(session);
      if (toParticipantId === session.participantId) throw new IncidentError(400, 'already the owner');
      const target = this.view(session.incidentId).participants.find((p) => p.id === toParticipantId);
      if (!target || target.leftAt !== null) throw new IncidentError(409, 'ownership can only go to a participant who is present');
      return [
        this.store.appendEvent(session.incidentId, {
          type: 'incident.owner_transferred',
          actorId: session.participantId,
          ts,
          payload: { fromParticipantId: session.participantId, toParticipantId },
        }),
      ];
    });
    this.publish(events);
  }

  /** ARCHITECTURE §2.2.1: append `incident.ended` while still active, then flip status, in one transaction. */
  end(session: Session): void {
    const ts = this.now();
    const events = this.store.tx(() => {
      this.assertOwner(session);
      const ended = this.store.appendEvent(session.incidentId, { type: 'incident.ended', actorId: session.participantId, ts, payload: {} });
      this.store.markEnded(session.incidentId, ts);
      return [ended];
    });
    this.publish(events);
  }

  /** Presence change. Silently skipped for ended incidents: `incident.ended` already records that sessions stopped. */
  setConnection(incidentId: string, participantId: string, state: ConnectionState): void {
    if (!this.isActive(incidentId)) return;
    const p = this.view(incidentId).participants.find((x) => x.id === participantId);
    if (!p || p.leftAt !== null || p.connection === state) return;
    const event = this.store.tx(() =>
      this.store.appendEvent(incidentId, { type: 'participant.connection', actorId: participantId, ts: this.now(), payload: { participantId, state } })
    );
    this.publish([event]);
  }

  private assertOwner(session: Session): void {
    this.assertActive(session.incidentId);
    if (this.view(session.incidentId).ownerId !== session.participantId) throw new IncidentError(403, 'only the incident owner can do this');
  }

  private assertActive(incidentId: string): void {
    const incident = this.store.getIncident(incidentId);
    if (!incident) throw new IncidentError(404, 'unknown incident');
    if (incident.status !== 'active') throw new IncidentError(409, 'incident has ended');
  }

  /** Called only after commit, so listeners never see an event that was rolled back. */
  private publish(events: IncidentEvent[]): void {
    for (const e of events) {
      const current = this.views.get(e.incidentId);
      if (current) this.views.set(e.incidentId, applyIncidentEvent(current, e));
      for (const l of this.listeners) l(e);
    }
  }
}

