import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { CLIENT_EVENTS, DEVICES_TOPIC, SIM_EVENTS, parseTopic, INCIDENT_NAMESPACE } from '@cockpit/protocol';
import type { Command, CommandAck, PublishMessage } from '@cockpit/protocol';
import type { RetainedStore } from './retained.js';
import type { FaultController } from '../control/faults.js';
import type { OperatorAuth } from '../operator/auth.js';

export interface SocketDeps {
  simSharedSecret: string;
  corsOrigin: string[];
  retained: RetainedStore;
  onCommand: (cmd: Command) => Promise<CommandAck>;
  onSimStatus: (connected: boolean) => void;
  /** Set after construction so the controller can kick sockets through the hub. */
  faults?: () => FaultController | undefined;
  /** Namespaces whose topic rooms receive telemetry. Defaults to the operator namespace only. */
  telemetryNamespaces?: string[];
  /** Operator sessions authenticate the `/` namespace; the organization comes from the session, never the client. */
  operatorAuth: OperatorAuth;
  /** The organization whose telemetry this backend carries. */
  orgId: string;
  /** How often to disconnect operator sockets whose session expired or was revoked. */
  operatorSweepMs?: number;
  /** Sees every simulator message as it arrives, before any network fault: what really happened, for the record. */
  onPublish?: (msg: PublishMessage) => void;
}

export interface SocketHub {
  io: Server;
  publish: (msg: PublishMessage) => void;
  kickClients: () => void;
  kickSimulator: () => void;
  close: () => void;
}

export function attachSocket(httpServer: HttpServer, deps: SocketDeps): SocketHub {
  const origin = deps.corsOrigin.includes('*') ? '*' : deps.corsOrigin;
  const io = new Server(httpServer, { cors: { origin } });

  const faults = () => deps.faults?.();

  const publish = (incoming: PublishMessage) => {
    try {
      deps.onPublish?.(incoming);
    } catch (e) {
      console.error('[backend] onPublish failed', e);
    }
    const f = faults();
    if (f?.shouldDrop(incoming.topic)) return;
    // `_rx`: when the backend received it, stamped before any delay fault, so clients can see delay as age even for
    // payloads that carry no source timestamp (ARCHITECTURE §5). Arrays (the device list) are left as they are.
    const p = incoming.payload;
    const msg = p && typeof p === 'object' && !Array.isArray(p) ? { ...incoming, payload: { ...(p as object), _rx: Date.now() } } : incoming;
    if (!msg.topic.endsWith('/alerts')) deps.retained.set(msg.topic, msg.payload);
    const namespaces = deps.telemetryNamespaces ?? ['/'];
    const emit = () => {
      for (const ns of namespaces) io.of(ns).to(msg.topic).emit(msg.topic, msg.payload);
    };
    const delay = f?.delayFor() ?? 0;
    if (delay > 0) setTimeout(emit, delay);
    else emit();
  };

  io.of('/').use((socket, next) => {
    if (faults()?.socketRefused()) return next(new Error('unavailable'));
    const session = deps.operatorAuth.verify(socket.handshake.auth?.operatorToken);
    if (!session) return next(new Error('unauthorized'));
    socket.data.operatorToken = socket.handshake.auth.operatorToken;
    socket.data.operator = session;
    next();
  });

  /** Server-side authorization: only the session's own organization, and the device list only for this backend's org. */
  const mayRead = (org: string, topic: string) =>
    topic === DEVICES_TOPIC ? org === deps.orgId : parseTopic(topic)?.orgId === org;

  io.of('/').on('connection', (socket) => {
    socket.on(CLIENT_EVENTS.SUBSCRIBE, ({ topic }: { topic?: unknown } = {}) => {
      if (typeof topic !== 'string') return;
      const session = deps.operatorAuth.verify(socket.data.operatorToken);
      if (!session) return void socket.disconnect(true);
      if (!mayRead(session.org, topic)) return;
      socket.join(topic);
      const last = deps.retained.get(topic);
      if (last !== undefined) socket.emit(topic, last);
    });

    socket.on(CLIENT_EVENTS.UNSUBSCRIBE, ({ topic }: { topic: string }) => {
      if (typeof topic === 'string') socket.leave(topic);
    });

    socket.on(CLIENT_EVENTS.COMMAND, async (cmd: Command, ack?: (a: CommandAck) => void) => {
      const reply = (a: CommandAck) => ack?.(a);
      if (!deps.operatorAuth.verify(socket.data.operatorToken)) {
        reply({ ok: false, error: 'unauthorized' });
        return void socket.disconnect(true);
      }
      if (!cmd || typeof cmd.deviceId !== 'string' || typeof cmd.type !== 'string') {
        return reply({ ok: false, error: 'invalid command' });
      }
      reply(await deps.onCommand(cmd));
    });
  });

  const sim = io.of('/sim');
  sim.use((socket, next) => {
    if (socket.handshake.auth?.secret !== deps.simSharedSecret) return next(new Error('unauthorized'));
    if (faults()?.simRefused()) return next(new Error('unavailable'));
    next();
  });
  sim.on('connection', (socket) => {
    deps.onSimStatus(true);
    socket.on(SIM_EVENTS.PUBLISH, (msg: PublishMessage) => {
      if (msg && typeof msg.topic === 'string') publish(msg);
    });
    socket.on('disconnect', () => deps.onSimStatus(sim.sockets.size > 0));
  });

  const disconnectOperators = (tokenHashes: Set<string>) => {
    if (tokenHashes.size === 0) return;
    for (const socket of io.of('/').sockets.values()) {
      if (tokenHashes.has(socket.data.operator?.tokenHash)) socket.disconnect(true);
    }
  };
  deps.operatorAuth.onRevoke((h) => disconnectOperators(new Set([h])));
  const sweep = setInterval(() => {
    disconnectOperators(deps.operatorAuth.invalidTokenHashes());
    deps.operatorAuth.prune();
  }, deps.operatorSweepMs ?? 15_000);
  sweep.unref();

  return {
    io,
    publish,
    // Every live client connection: the operator namespace and the incident namespace (participants).
    kickClients: () => {
      io.of('/').disconnectSockets(true);
      io.of(INCIDENT_NAMESPACE).disconnectSockets(true);
    },
    kickSimulator: () => sim.disconnectSockets(true),
    close: () => clearInterval(sweep),
  };
}
