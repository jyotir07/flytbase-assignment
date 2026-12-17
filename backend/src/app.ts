import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { INCIDENT_NAMESPACE } from '@cockpit/protocol';
import type { Command, CommandAck } from '@cockpit/protocol';
import { controlRouter } from './control/router.js';
import { FaultController } from './control/faults.js';
import { SimClient } from './control/sim-client.js';
import { VideoController } from './control/video.js';
import { RetainedStore } from './socket/retained.js';
import { attachSocket } from './socket/server.js';
import { incidentRouter } from './incidents/router.js';
import { IncidentService } from './incidents/service.js';
import { attachIncidentSocket } from './incidents/socket.js';
import { IncidentStore } from './incidents/store.js';
import { DroneBridge } from './incidents/drone-bridge.js';
import { OperatorAuth, type OperatorKey } from './operator/auth.js';
import { operatorRouter, requireOperator } from './operator/router.js';

export interface AppOptions {
  simSharedSecret: string;
  simUrl: string;
  corsOrigin: string[];
  orgId: string;
  videoApiUrl: string;
  videoRtspInternal: string;
  videoWhepPublicUrl: string;
  videoSampleFiles: string[];
  /** SQLite file for incidents; ':memory:' (default) keeps nothing between restarts. */
  incidentDbPath?: string;
  incidentOfflineGraceMs?: number;
  incidentLocationMinIntervalMs?: number;
  /** Operator keys (hashes only). Empty = operator access disabled, fail closed. */
  operatorKeys?: OperatorKey[];
  operatorSessionTtlMs?: number;
  operatorSweepMs?: number;
  now?: () => number;
}

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp(opts: AppOptions) {
  const app = express();
  const httpServer = createServer(app);
  const retained = new RetainedStore();
  const sim = new SimClient(opts.simUrl);
  const startedAt = Date.now();
  let simConnected = false;
  let faults: FaultController | undefined;
  let droneBridge: DroneBridge | undefined;
  const operatorAuth = new OperatorAuth(opts.operatorKeys ?? [], opts.operatorSessionTtlMs ?? 8 * 3600_000, opts.now);

  const hub = attachSocket(httpServer, {
    simSharedSecret: opts.simSharedSecret,
    corsOrigin: opts.corsOrigin,
    retained,
    onCommand: async (cmd: Command): Promise<CommandAck> => {
      try {
        return await sim.command(cmd);
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
    onSimStatus: (connected) => {
      simConnected = connected;
    },
    faults: () => faults,
    telemetryNamespaces: ['/', INCIDENT_NAMESPACE],
    operatorAuth,
    orgId: opts.orgId,
    operatorSweepMs: opts.operatorSweepMs,
    onPublish: (msg) => droneBridge?.observe(msg),
  });

  const incidentStore = new IncidentStore(opts.incidentDbPath ?? ':memory:');
  const incidents = new IncidentService(incidentStore, undefined, opts.incidentLocationMinIntervalMs);
  droneBridge = new DroneBridge(incidents);
  const incidentSocket = attachIncidentSocket(hub.io, incidents, {
    offlineGraceMs: opts.incidentOfflineGraceMs,
    orgId: opts.orgId,
    retained,
    refused: () => faults?.socketRefused() ?? false,
  });

  const video = new VideoController({
    apiUrl: opts.videoApiUrl,
    rtspInternal: opts.videoRtspInternal,
    whepPublicUrl: opts.videoWhepPublicUrl,
    sampleFiles: opts.videoSampleFiles,
    orgId: opts.orgId,
    publish: hub.publish,
  });

  faults = new FaultController({
    kickClients: hub.kickClients,
    kickSimulator: hub.kickSimulator,
    video,
    droneIds: async () => (await sim.devices()).filter((d) => d.type === 'drone').map((d) => d.id),
  });

  app.use(cors({ origin: opts.corsOrigin.includes('*') ? '*' : opts.corsOrigin }));
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.method !== 'GET') console.log(`[backend] ${req.method} ${req.path} from ${req.ip} ua=${(req.get('user-agent') ?? '').slice(0, 40)} ref=${req.get('referer') ?? '-'}`);
    next();
  });

  app.get('/api/health', async (_req, res) => {
    res.json({
      status: 'ok',
      simulator: simConnected ? 'connected' : 'disconnected',
      video: (await video.isUp()) ? 'up' : 'down',
      uptime: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  app.use('/api/operator', operatorRouter(operatorAuth));
  const operatorOnly = requireOperator(operatorAuth);

  app.get('/api/devices', operatorOnly, async (_req, res) => {
    try {
      const devices = await sim.devices();
      res.json({ devices, orgId: opts.orgId });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  app.use('/api/control', operatorOnly, controlRouter(sim, video, faults));
  app.use('/api/incidents', incidentRouter(incidents, operatorOnly));

  app.get('/dashboard', (_req, res) => res.sendFile(join(publicDir, 'dashboard.html')));
  app.use('/dashboard', express.static(publicDir));
  app.get('/', (_req, res) => res.redirect('/dashboard'));

  // Order matters: stop scheduling presence writes, then drop sockets, and only then close the database.
  const close = () => {
    hub.close();
    incidentSocket.close();
    hub.io.close();
    httpServer.close();
    incidentStore.close();
  };

  return { app, httpServer, io: hub.io, publish: hub.publish, sim, video, retained, faults, incidents, operatorAuth, close };
}
