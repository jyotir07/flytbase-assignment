import type { Server, Socket } from 'socket.io';
import { CLIENT_EVENTS, DEVICES_TOPIC, INCIDENT_NAMESPACE, INCIDENT_SOCKET_EVENTS, eventVisibleTo, parseTopic } from '@cockpit/protocol';
import type { IncidentEvent, IncidentFrame, IncidentTerminalReason } from '@cockpit/protocol';
import { bug } from '../bugs.js';
import type { RetainedStore } from '../socket/retained.js';
import { IncidentError, type IncidentService, type Session } from './service.js';

interface Conn {
  socket: Socket;
  session: Session;
  /** Seq of the last event sent on this connection; the next frame's `prev`. */
  lastSentSeq: number;
  /** Not in the fan-out until it has resumed, so replay and live frames cannot interleave. */
  live: boolean;
}

export interface IncidentSocketOptions {
  /** Grace before a participant whose last socket closed is recorded offline (absorbs reloads). */
  offlineGraceMs?: number;
  /** Telemetry: only this org's topics may be subscribed from an incident session. */
  orgId?: string;
  retained?: RetainedStore;
  /** Operator fault `socket-refuse`: new incident connections are refused while it is active. */
  refused?: () => boolean;
}

/** Single visibility rule for live fan-out, resume and history (protocol `eventVisibleTo`). */
export const canSee = (event: IncidentEvent, participantId: string): boolean => bug('dm-leak') || eventVisibleTo(event, participantId);

export function attachIncidentSocket(io: Server, service: IncidentService, opts: IncidentSocketOptions = {}) {
  const graceMs = opts.offlineGraceMs ?? 3000;
  const telemetryTopic = (t: unknown): t is string =>
    typeof t === 'string' && (t === DEVICES_TOPIC || (opts.orgId !== undefined && parseTopic(t)?.orgId === opts.orgId));
  const nsp = io.of(INCIDENT_NAMESPACE);
  const byIncident = new Map<string, Set<Conn>>();
  const offlineTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Set on shutdown: closing sockets must not schedule presence writes against a store that is going away. */
  let closed = false;

  const conns = (incidentId: string) => {
    let set = byIncident.get(incidentId);
    if (!set) byIncident.set(incidentId, (set = new Set()));
    return set;
  };

  const send = (c: Conn, event: IncidentEvent) => {
    const frame: IncidentFrame = { prev: c.lastSentSeq, event };
    c.lastSentSeq = event.seq;
    c.socket.emit(INCIDENT_SOCKET_EVENTS.FRAME, frame);
  };

  const terminate = (c: Conn, reason: IncidentTerminalReason) => {
    c.socket.data.terminal = reason;
    c.socket.emit('incident:terminal', { reason });
    c.socket.disconnect(true);
  };

  const participantConnected = (incidentId: string, participantId: string) =>
    [...conns(incidentId)].some((c) => c.session.participantId === participantId);

  service.onEvent((event) => {
    const set = byIncident.get(event.incidentId);
    if (!set) return;
    for (const c of set) if (c.live && canSee(event, c.session.participantId)) send(c, event);
    if (event.type === 'incident.ended' && !bug('end-keeps-telemetry')) for (const c of [...set]) terminate(c, 'ended');
    if (event.type === 'participant.left') {
      for (const c of [...set]) if (c.session.participantId === event.payload.participantId) terminate(c, 'left');
    }
  });

  nsp.use((socket, next) => {
    const { incidentId, token } = (socket.handshake.auth ?? {}) as { incidentId?: unknown; token?: unknown };
    try {
      if (opts.refused?.()) return next(Object.assign(new Error('unavailable'), { data: { reason: 'unavailable' } }));
      if (typeof incidentId !== 'string') throw new IncidentError(400, 'incidentId is required');
      const session = service.authenticate(incidentId, token);
      if (!service.isActive(incidentId)) throw new IncidentError(409, 'ended');
      socket.data.session = session;
      socket.data.token = token;
      next();
    } catch (e) {
      const status = e instanceof IncidentError ? e.status : 500;
      const reason = status === 409 ? 'ended' : status === 403 ? 'forbidden' : 'unauthorized';
      next(Object.assign(new Error(reason), { data: { reason } }));
    }
  });

  nsp.on('connection', (socket) => {
    const session = socket.data.session as Session;
    const conn: Conn = { socket, session, lastSentSeq: 0, live: false };
    conns(session.incidentId).add(conn);

    const timerKey = `${session.incidentId}:${session.participantId}`;
    clearTimeout(offlineTimers.get(timerKey));
    offlineTimers.delete(timerKey);

    socket.on(INCIDENT_SOCKET_EVENTS.RESUME, (msg: { since?: unknown }) => {
      const since = typeof msg?.since === 'number' && msg.since >= 0 ? Math.floor(msg.since) : 0;
      // Synchronous block: no event can be committed between this read and going live.
      conn.lastSentSeq = since;
      conn.live = false;
      const replay = bug('resume-ignores-cursor') && since > 0 ? [] : service.eventsSince(session.incidentId, since);
      for (const e of replay) {
        if (canSee(e, session.participantId)) send(conn, e);
      }
      conn.live = true;
    });

    // Telemetry rides on the same authenticated namespace, so ending/leaving (which disconnects these
    // sockets) revokes it. Each subscribe re-checks the session: a socket must never outlive its access.
    socket.on(CLIENT_EVENTS.SUBSCRIBE, ({ topic }: { topic?: unknown } = {}) => {
      if (!telemetryTopic(topic)) return;
      try {
        service.authenticate(session.incidentId, socket.data.token);
      } catch {
        return void terminate(conn, 'unauthorized');
      }
      if (!service.isActive(session.incidentId)) return void terminate(conn, 'ended');
      socket.join(topic);
      const last = opts.retained?.get(topic);
      if (last !== undefined) socket.emit(topic, last);
    });
    socket.on(INCIDENT_SOCKET_EVENTS.LOCATION, (report: unknown, ack?: (r: { ok: boolean; accepted?: boolean; error?: string }) => void) => {
      try {
        service.authenticate(session.incidentId, socket.data.token);
        ack?.({ ok: true, ...service.reportLocation(session, report) });
      } catch (e) {
        ack?.({ ok: false, error: e instanceof IncidentError ? e.message : 'failed' });
      }
    });
    socket.on(CLIENT_EVENTS.UNSUBSCRIBE, ({ topic }: { topic?: unknown } = {}) => {
      if (typeof topic === 'string') socket.leave(topic);
    });

    service.setConnection(session.incidentId, session.participantId, 'online');

    socket.on('disconnect', () => {
      conns(session.incidentId).delete(conn);
      if (closed || socket.data.terminal || participantConnected(session.incidentId, session.participantId)) return;
      offlineTimers.set(
        timerKey,
        setTimeout(() => {
          offlineTimers.delete(timerKey);
          if (!participantConnected(session.incidentId, session.participantId)) {
            service.setConnection(session.incidentId, session.participantId, 'offline');
          }
        }, graceMs)
      );
    });
  });

  return {
    close: () => {
      closed = true;
      for (const t of offlineTimers.values()) clearTimeout(t);
      offlineTimers.clear();
    },
  };
}
