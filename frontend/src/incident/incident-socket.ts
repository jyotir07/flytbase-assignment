import { io } from 'socket.io-client';
import { INCIDENT_NAMESPACE, INCIDENT_SOCKET_EVENTS } from '@cockpit/protocol';
import type { IncidentEvent, IncidentFrame, IncidentTerminalReason, ParticipantLocationReport } from '@cockpit/protocol';

export type IncidentLinkStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface IncidentConnectionOptions {
  url: string;
  incidentId: string;
  token: string;
  /** Seq of the last event applied locally; the resume cursor. */
  lastSeq: () => number;
  onEvent: (e: IncidentEvent) => void;
  onStatus: (s: IncidentLinkStatus) => void;
  onTerminal: (reason: IncidentTerminalReason) => void;
}

const TERMINAL: IncidentTerminalReason[] = ['ended', 'left', 'unauthorized', 'forbidden'];
const RETRY_MS = 1000;

export interface IncidentConnection {
  close: () => void;
  /** Shares this participant's position; resolves with whether the server recorded it (it throttles). */
  reportLocation: (r: ParticipantLocationReport) => Promise<{ ok: boolean; accepted?: boolean }>;
}

/**
 * Live link to one incident. Frames are applied only when `prev` matches our last seq
 * (ARCHITECTURE §2.3); anything else means we missed an event addressed to us, so we resume.
 */
export function connectIncident(o: IncidentConnectionOptions): IncidentConnection {
  let terminal = false;
  let resyncing = false;
  const socket = io(`${o.url}${INCIDENT_NAMESPACE}`, {
    auth: { incidentId: o.incidentId, token: o.token },
    reconnection: true,
    reconnectionDelay: RETRY_MS,
    reconnectionDelayMax: 5000,
  });

  const finish = (reason: IncidentTerminalReason) => {
    if (terminal) return;
    terminal = true;
    socket.removeAllListeners();
    socket.disconnect();
    o.onStatus('closed');
    o.onTerminal(reason);
  };

  const resume = () => {
    resyncing = true;
    socket.emit(INCIDENT_SOCKET_EVENTS.RESUME, { since: o.lastSeq() });
  };

  o.onStatus('connecting');

  socket.on('connect', () => {
    o.onStatus('connected');
    resume();
  });

  socket.on(INCIDENT_SOCKET_EVENTS.FRAME, (f: IncidentFrame) => {
    const last = o.lastSeq();
    if (f.prev === last) {
      resyncing = false;
      o.onEvent(f.event);
    } else if (f.event.seq > last && !resyncing) {
      resume();
    }
  });

  socket.on('incident:terminal', ({ reason }: { reason: IncidentTerminalReason }) => finish(reason));

  socket.on('connect_error', (err: Error) => {
    if (TERMINAL.includes(err.message as IncidentTerminalReason)) return finish(err.message as IncidentTerminalReason);
    o.onStatus('reconnecting');
    // A middleware rejection leaves the socket inactive; socket.io will not retry on its own.
    if (!socket.active) setTimeout(() => terminal || socket.connected || socket.connect(), RETRY_MS);
  });

  socket.on('disconnect', (reason: string) => {
    if (terminal || reason === 'io client disconnect') return;
    o.onStatus('reconnecting');
    // Server-side disconnects are not retried by socket.io. If the incident ended, the retry's handshake says so.
    if (reason === 'io server disconnect') setTimeout(() => terminal || socket.connect(), RETRY_MS);
  });

  return {
    close: () => {
      terminal = true;
      socket.removeAllListeners();
      socket.disconnect();
    },
    reportLocation: (r) =>
      new Promise((resolve) => {
        if (!socket.connected) return resolve({ ok: false });
        socket.timeout(5000).emit(INCIDENT_SOCKET_EVENTS.LOCATION, r, (err: Error | null, ack: { ok: boolean; accepted?: boolean }) => resolve(err ? { ok: false } : ack));
      }),
  };
}
