import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as ioc, type Socket } from 'socket.io-client';
import { DEVICES_TOPIC, INCIDENT_NAMESPACE } from '@cockpit/protocol';
import { createApp } from '../src/app';
import { hashOperatorKey, parseOperatorKeys } from '../src/operator/auth';

const KEY = 'opk_flytbase_operator_key_0123456789';
const OTHER_ORG_KEY = 'opk_other_org_operator_key_0123456789';
const EXPIRED_KEY = 'opk_expired_operator_key_0123456789';
const T = 'flytbase/drone-1/telemetry/battery';

let nowMs = Date.now();

/** Incidents are opened by an operator (D26). */
async function openIncident() {
  const token = await session();
  return (
    await request(app.app)
      .post('/api/incidents')
      .set('authorization', `Bearer ${token}`)
      .send({ title: 'x', location: { latitude: 1, longitude: 1 }, name: 'a', organization: 'b' })
  ).body;
}
let app: ReturnType<typeof createApp>;
let baseUrl = '';

beforeAll(async () => {
  app = createApp({
    simSharedSecret: 'sim-secret',
    simUrl: 'http://127.0.0.1:1',
    corsOrigin: ['*'],
    orgId: 'flytbase',
    videoApiUrl: 'http://127.0.0.1:1',
    videoRtspInternal: 'rtsp://localhost:8554',
    videoWhepPublicUrl: 'http://localhost:8889',
    videoSampleFiles: ['/samples/sample-1.mp4'],
    operatorKeys: [
      { id: 'ops', org: 'flytbase', sha256: hashOperatorKey(KEY), expiresAt: null },
      { id: 'other', org: 'otherorg', sha256: hashOperatorKey(OTHER_ORG_KEY), expiresAt: null },
      { id: 'old', org: 'flytbase', sha256: hashOperatorKey(EXPIRED_KEY), expiresAt: Date.now() - 1000 },
    ],
    operatorSessionTtlMs: 60_000,
    operatorSweepMs: 50,
    now: () => nowMs,
  });
  await new Promise<void>((r) => app.httpServer.listen(0, r));
  const addr = app.httpServer.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(() => app.close());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timed out');
    await sleep(10);
  }
}

function connect(auth: Record<string, unknown>, ns = ''): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = ioc(`${baseUrl}${ns}`, { auth, transports: ['websocket'], reconnection: false });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}

async function session(key = KEY): Promise<string> {
  const res = await request(app.app).post('/api/operator/session').send({ key });
  expect(res.status).toBe(201);
  return res.body.token;
}

function subscribe(s: Socket, topic: string) {
  const got: unknown[] = [];
  s.on(topic, (p: unknown) => got.push(p));
  s.emit('Subscribe', { topic });
  return got;
}

/** Publish until `receiver` has seen `value`: no fixed sleep racing the subscription. */
async function publishUntilSeen(sim: Socket, topic: string, value: number, receiver: unknown[]) {
  await until(() => {
    sim.emit('publish', { topic, payload: { percent: value } });
    return receiver.some((p) => (p as { percent?: number }).percent === value);
  });
}

const sim = () => connect({ secret: 'sim-secret' }, '/sim');

describe('operator key configuration', () => {
  it('parses id:org:hash[:expiry] and rejects malformed entries loudly', () => {
    const h = hashOperatorKey('x'.repeat(20));
    expect(parseOperatorKeys(`a:flytbase:${h}; b:other:${h}:2026-12-31`)).toEqual([
      { id: 'a', org: 'flytbase', sha256: h, expiresAt: null },
      { id: 'b', org: 'other', sha256: h, expiresAt: Date.parse('2026-12-31T23:59:59.999Z') },
    ]);
    expect(() => parseOperatorKeys('a:flytbase:nothex')).toThrow('malformed');
    expect(() => parseOperatorKeys(`a:flytbase:${h}:tomorrow`)).toThrow('bad expiry');
    expect(parseOperatorKeys(undefined)).toEqual([]);
  });
});

describe('operator sessions over HTTP', () => {
  it('issues a session for a valid key and refuses invalid or expired keys', async () => {
    expect((await request(app.app).post('/api/operator/session').send({})).status).toBe(401);
    expect((await request(app.app).post('/api/operator/session').send({ key: 'opk_wrong_key_0123456789abcdef' })).status).toBe(401);
    const expired = await request(app.app).post('/api/operator/session').send({ key: EXPIRED_KEY });
    expect(expired.status).toBe(401);
    expect(expired.body.error).toBe('operator key expired');
    const ok = await request(app.app).post('/api/operator/session').send({ key: KEY });
    expect(ok.status).toBe(201);
    expect(ok.body.org).toBe('flytbase');
    expect(ok.body.token).not.toContain(KEY);
  });

  it('rejects control and device requests without a valid operator session', async () => {
    const incident = await openIncident();
    const attempts: Array<[string, string]> = [
      ['get', '/api/control/state'],
      ['post', '/api/control/command'],
      ['post', '/api/control/sim'],
      ['post', '/api/control/fault'],
      ['delete', '/api/control/fault'],
      ['post', '/api/control/drones'],
      ['post', '/api/control/video'],
      ['get', '/api/devices'],
    ];
    for (const credential of [undefined, 'not-a-token', incident.sessionToken]) {
      for (const [method, path] of attempts) {
        const r = request(app.app)[method as 'get'](path);
        if (credential) r.set('authorization', `Bearer ${credential}`);
        expect([path, credential ? 'bad' : 'none', (await r).status]).toEqual([path, credential ? 'bad' : 'none', 401]);
      }
    }
    expect((await request(app.app).get('/api/health')).status).toBe(200);
  });

  it('lets an authorized operator through to the control API', async () => {
    const token = await session();
    const auth = { authorization: `Bearer ${token}` };
    expect((await request(app.app).get('/api/control/fault').set(auth)).status).toBe(200);
    // Simulator is unreachable in this test: 502 proves the request got past authentication.
    expect((await request(app.app).get('/api/control/state').set(auth)).status).toBe(502);
  });
});

describe('operator socket', () => {
  it('rejects a connection without a credential, even if it claims an org', async () => {
    await expect(connect({})).rejects.toThrow('unauthorized');
    await expect(connect({ 'org-id': 'flytbase' })).rejects.toThrow('unauthorized');
  });

  it('rejects an invalid token and an incident participant token', async () => {
    await expect(connect({ operatorToken: 'nope' })).rejects.toThrow('unauthorized');
    const incident = await openIncident();
    await expect(connect({ operatorToken: incident.sessionToken })).rejects.toThrow('unauthorized');
  });

  it('delivers telemetry and the device list to an authorized operator', async () => {
    const s = await sim();
    const op = await connect({ operatorToken: await session() });
    const got = subscribe(op, T);
    const devices = subscribe(op, DEVICES_TOPIC);
    await publishUntilSeen(s, T, 91, got);
    s.emit('publish', { topic: DEVICES_TOPIC, payload: [{ id: 'drone-1', type: 'drone', name: 'Drone 1' }] });
    await until(() => devices.length > 0);
    op.close();
    s.close();
  });

  it('refuses another organization: its operator gets neither our telemetry nor our device list', async () => {
    const s = await sim();
    const ours = await connect({ operatorToken: await session(KEY) });
    const theirs = await connect({ operatorToken: await session(OTHER_ORG_KEY), 'org-id': 'flytbase' });
    const gotOurs = subscribe(ours, T);
    const gotTheirs = subscribe(theirs, T);
    const devicesTheirs = subscribe(theirs, DEVICES_TOPIC);
    await publishUntilSeen(s, T, 92, gotOurs);
    s.emit('publish', { topic: DEVICES_TOPIC, payload: [] });
    await publishUntilSeen(s, T, 93, gotOurs); // ordering on one connection: the devices publish was processed
    expect(gotTheirs).toEqual([]);
    expect(devicesTheirs).toEqual([]);
    ours.close();
    theirs.close();
    s.close();
  });

  it('disconnects an operator whose session is revoked, and refuses the token afterwards', async () => {
    const token = await session();
    const op = await connect({ operatorToken: token });
    const gone = new Promise((r) => op.on('disconnect', r));
    expect((await request(app.app).delete('/api/operator/session').set('authorization', `Bearer ${token}`)).status).toBe(200);
    await gone;
    await expect(connect({ operatorToken: token })).rejects.toThrow('unauthorized');
    expect((await request(app.app).get('/api/control/fault').set('authorization', `Bearer ${token}`)).status).toBe(401);
  });

  it('disconnects an operator when the session expires', async () => {
    const token = await session();
    const op = await connect({ operatorToken: token });
    const gone = new Promise((r) => op.on('disconnect', r));
    nowMs += 61_000; // past the 60 s TTL
    await gone;
    expect((await request(app.app).get('/api/control/fault').set('authorization', `Bearer ${token}`)).status).toBe(401);
    nowMs = Date.now();
  });
});

describe('simulator publishing is independent of operators', () => {
  it('keeps flowing to incident participants with no operator connected, and is retained for operators who arrive later', async () => {
    const s = await sim();
    const inc = await openIncident();
    const participant = await connect({ incidentId: inc.incidentId, token: inc.sessionToken }, INCIDENT_NAMESPACE);
    expect(app.io.of('/').sockets.size).toBe(0);
    const got = subscribe(participant, T);
    await publishUntilSeen(s, T, 94, got);
    expect(app.retained.get(T)).toEqual({ percent: 94, _rx: expect.any(Number) });

    const op = await connect({ operatorToken: await session() });
    const replay = subscribe(op, T);
    await until(() => replay.length > 0);
    expect(replay[0]).toEqual({ percent: 94, _rx: expect.any(Number) });
    op.close();
    participant.close();
    s.close();
  });
});
