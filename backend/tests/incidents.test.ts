import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as ioc, type Socket } from 'socket.io-client';
import { INCIDENT_NAMESPACE, INCIDENT_SOCKET_EVENTS } from '@cockpit/protocol';
import type { CreateIncidentResponse, IncidentFrame, IncidentView } from '@cockpit/protocol';
import { createApp } from '../src/app';
import { IncidentStore } from '../src/incidents/store';
import { hashOperatorKey } from '../src/operator/auth';

const OPERATOR_KEY = 'opk_test_key_for_incident_tests_0123';

let app: ReturnType<typeof createApp>;
let baseUrl = '';
/** Incidents are opened by an authenticated operator (D26); tests act as one. */
let op: { authorization: string };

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
    incidentOfflineGraceMs: 50,
    operatorKeys: [{ id: 'test', org: 'flytbase', sha256: hashOperatorKey(OPERATOR_KEY), expiresAt: null }],
  });
  await new Promise<void>((r) => app.httpServer.listen(0, r));
  const addr = app.httpServer.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  op = { authorization: `Bearer ${(await request(app.app).post('/api/operator/session').send({ key: OPERATOR_KEY })).body.token}` };
});

afterAll(() => app.close());

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function createIncident(title = 'Warehouse fire'): Promise<CreateIncidentResponse> {
  const res = await request(app.app)
    .post('/api/incidents')
    .set(op)
    .send({ title, location: { latitude: 18.5613, longitude: 73.6944 }, name: 'Asha', organization: 'Site Ops' });
  expect(res.status).toBe(201);
  return res.body;
}

function joinBody(secret: string, joinKey: string, name = 'Ravi') {
  return { secret, name, organization: 'Fire Dept', role: 'field', joinKey };
}

async function state(id: string, token: string): Promise<IncidentView> {
  const res = await request(app.app).get(`/api/incidents/${id}/state`).set(auth(token));
  expect(res.status).toBe(200);
  return res.body;
}

function connect(incidentId: string, token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = ioc(`${baseUrl}${INCIDENT_NAMESPACE}`, { auth: { incidentId, token }, transports: ['websocket'], reconnection: false });
    s.on('connect', () => resolve(s));
    s.on('connect_error', (e) => reject(e));
  });
}

function collectFrames(s: Socket): IncidentFrame[] {
  const frames: IncidentFrame[] = [];
  s.on(INCIDENT_SOCKET_EVENTS.FRAME, (f: IncidentFrame) => frames.push(f));
  return frames;
}

async function until(cond: () => boolean, ms = 2000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timed out');
    await sleep(10);
  }
}

describe('incident store immutability (SQLite triggers)', () => {
  it('rejects update/delete of events, inserts after end, reopening and deleting incidents', () => {
    const store = new IncidentStore(':memory:');
    store.insertIncident({ id: 'i1', status: 'active', join_secret_hash: 'x', created_at: 1 });
    store.appendEvent('i1', { type: 'incident.ended', actorId: null, ts: 2, payload: {} });
    expect(() => store.db.prepare("UPDATE events SET type = 'x'").run()).toThrow('append-only');
    expect(() => store.db.prepare('DELETE FROM events').run()).toThrow('append-only');
    store.markEnded('i1', 2);
    expect(() => store.appendEvent('i1', { type: 'incident.ended', actorId: null, ts: 3, payload: {} })).toThrow('incident ended');
    expect(() => store.db.prepare("UPDATE incidents SET status = 'active'").run()).toThrow('incident ended');
    expect(() => store.db.prepare('DELETE FROM incidents').run()).toThrow('cannot be deleted');
    expect(store.eventsSince('i1', 0)).toHaveLength(1);
    store.close();
  });
});

describe('who may open an incident (D26)', () => {
  const body = { title: 'Fire', location: { latitude: 1, longitude: 1 }, name: 'Asha', organization: 'Site Ops' };

  it('refuses creation without an operator session, with a bad token, and with an incident participant token', async () => {
    const existing = await createIncident();
    expect((await request(app.app).post('/api/incidents').send(body)).status).toBe(401);
    expect((await request(app.app).post('/api/incidents').set('authorization', 'Bearer nope').send(body)).status).toBe(401);
    expect((await request(app.app).post('/api/incidents').set('authorization', `Bearer ${existing.sessionToken}`).send(body)).status).toBe(401);
  });

  it('records which operator credential opened the incident', async () => {
    const inc = await createIncident();
    const events = (await request(app.app).get(`/api/incidents/${inc.incidentId}/events`).set(auth(inc.sessionToken))).body.events;
    expect(events[0]).toMatchObject({ type: 'incident.created', payload: { operatorKeyId: 'test' } });
  });

  it('lets an external responder join with only the invitation link: no operator credential involved', async () => {
    const inc = await createIncident();
    const res = await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'ext-1'));
    expect(res.status).toBe(200);
    expect((await state(inc.incidentId, res.body.sessionToken)).participants.map((p) => p.name)).toContain('Ravi');
  });

  it('does not let a participant token stand in for an operator session anywhere operator-only', async () => {
    const inc = await createIncident();
    const j = (await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'ext-2'))).body;
    for (const t of [inc.sessionToken, j.sessionToken]) {
      expect((await request(app.app).get('/api/control/state').set(auth(t))).status).toBe(401);
      expect((await request(app.app).post('/api/incidents').set(auth(t)).send(body)).status).toBe(401);
    }
  });
});

describe('owner-scoped management', () => {
  async function withResponder() {
    const inc = await createIncident();
    const j = (await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, `r-${Math.random()}`))).body;
    return { inc, j };
  }
  const post = (id: string, path: string, token: string, body?: unknown) => request(app.app).post(`/api/incidents/${id}/${path}`).set(auth(token)).send(body ?? {});

  it('only the owner can move the incident; the move is recorded and the old location kept in the record', async () => {
    const { inc, j } = await withResponder();
    expect((await post(inc.incidentId, 'location', j.sessionToken, { latitude: 2, longitude: 3 })).status).toBe(403);
    expect((await post(inc.incidentId, 'location', inc.sessionToken, { latitude: 99, longitude: 3 })).status).toBe(400);
    expect((await post(inc.incidentId, 'location', inc.sessionToken, { latitude: 2, longitude: 3 })).status).toBe(200);
    expect((await state(inc.incidentId, j.sessionToken)).location).toEqual({ latitude: 2, longitude: 3 });
    const events = (await request(app.app).get(`/api/incidents/${inc.incidentId}/events`).set(auth(j.sessionToken))).body.events;
    expect(events[0].payload.location).toEqual({ latitude: 18.5613, longitude: 73.6944 });
    expect(events.at(-1)).toMatchObject({ type: 'incident.relocated', actorId: inc.participantId });
  });

  it('only the owner can hand over, only to a present participant; afterwards the new owner manages and the old one cannot', async () => {
    const { inc, j } = await withResponder();
    expect((await post(inc.incidentId, 'transfer', j.sessionToken, { participantId: j.participantId })).status).toBe(403);
    expect((await post(inc.incidentId, 'transfer', inc.sessionToken, { participantId: 'nobody' })).status).toBe(409);
    expect((await post(inc.incidentId, 'transfer', inc.sessionToken, { participantId: inc.participantId })).status).toBe(400);
    expect((await post(inc.incidentId, 'transfer', inc.sessionToken, { participantId: j.participantId })).status).toBe(200);
    expect((await state(inc.incidentId, inc.sessionToken)).ownerId).toBe(j.participantId);
    expect((await post(inc.incidentId, 'end', inc.sessionToken)).status).toBe(403);
    expect((await post(inc.incidentId, 'location', inc.sessionToken, { latitude: 1, longitude: 1 })).status).toBe(403);
    // The former owner is an ordinary participant now and may leave.
    expect((await post(inc.incidentId, 'leave', inc.sessionToken)).status).toBe(200);
    expect((await post(inc.incidentId, 'end', j.sessionToken)).status).toBe(200);
  });

  it('cannot hand over to someone who has left', async () => {
    const { inc, j } = await withResponder();
    await post(inc.incidentId, 'leave', j.sessionToken);
    expect((await post(inc.incidentId, 'transfer', inc.sessionToken, { participantId: j.participantId })).status).toBe(409);
  });

  it('the owner cannot leave an active incident without handing over or ending it', async () => {
    const { inc } = await withResponder();
    const r = await post(inc.incidentId, 'leave', inc.sessionToken);
    expect(r.status).toBe(409);
    expect((await state(inc.incidentId, inc.sessionToken)).participants[0].leftAt).toBeNull();
  });

  it('management actions are refused after the incident has ended', async () => {
    const { inc, j } = await withResponder();
    await post(inc.incidentId, 'end', inc.sessionToken);
    expect((await post(inc.incidentId, 'location', inc.sessionToken, { latitude: 1, longitude: 1 })).status).toBe(409);
    expect((await post(inc.incidentId, 'transfer', inc.sessionToken, { participantId: j.participantId })).status).toBe(409);
  });
});

describe('incident lifecycle over HTTP', () => {
  it('creates an incident whose owner is the first participant', async () => {
    const inc = await createIncident();
    expect(inc.joinSecret).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const v = await state(inc.incidentId, inc.sessionToken);
    expect(v).toMatchObject({ title: 'Warehouse fire', status: 'active', ownerId: inc.participantId });
    expect(v.participants).toEqual([expect.objectContaining({ id: inc.participantId, name: 'Asha', role: 'owner' })]);
  });

  it('validates create and join input', async () => {
    expect((await request(app.app).post('/api/incidents').set(op).send({ title: '', location: { latitude: 0, longitude: 0 }, name: 'a', organization: 'b' })).status).toBe(400);
    const inc = await createIncident();
    const bad = { ...joinBody(inc.joinSecret, 'k'), role: 'owner' };
    expect((await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(bad)).status).toBe(400);
  });

  it('refuses a wrong secret and an unknown incident identically', async () => {
    const inc = await createIncident();
    const wrong = await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody('nope', 'k1'));
    const unknown = await request(app.app).post('/api/incidents/does-not-exist/join').send(joinBody(inc.joinSecret, 'k1'));
    expect([wrong.status, unknown.status]).toEqual([403, 403]);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('joins exactly once for concurrent submits with the same joinKey', async () => {
    const inc = await createIncident();
    const url = `/api/incidents/${inc.incidentId}/join`;
    const [a, b] = await Promise.all([
      request(app.app).post(url).send(joinBody(inc.joinSecret, 'same-key')),
      request(app.app).post(url).send(joinBody(inc.joinSecret, 'same-key')),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.participantId).toBe(b.body.participantId);
    expect(a.body.sessionToken).not.toBe(b.body.sessionToken);
    const v = await state(inc.incidentId, a.body.sessionToken);
    await state(inc.incidentId, b.body.sessionToken);
    expect(v.participants.filter((p) => p.name === 'Ravi')).toHaveLength(1);
    const ev = await request(app.app).get(`/api/incidents/${inc.incidentId}/events`).set(auth(inc.sessionToken));
    expect(ev.body.events.filter((e: { type: string }) => e.type === 'participant.joined')).toHaveLength(2);
  });

  it('treats a different joinKey with the same name as a different person', async () => {
    const inc = await createIncident();
    const url = `/api/incidents/${inc.incidentId}/join`;
    await request(app.app).post(url).send(joinBody(inc.joinSecret, 'k1'));
    await request(app.app).post(url).send(joinBody(inc.joinSecret, 'k2'));
    expect((await state(inc.incidentId, inc.sessionToken)).participants).toHaveLength(3);
  });

  it('scopes sessions to their incident', async () => {
    const a = await createIncident('A');
    const b = await createIncident('B');
    expect((await request(app.app).get(`/api/incidents/${b.incidentId}/state`).set(auth(a.sessionToken))).status).toBe(403);
    expect((await request(app.app).post(`/api/incidents/${b.incidentId}/end`).set(auth(a.sessionToken))).status).toBe(403);
    expect((await request(app.app).get(`/api/incidents/${a.incidentId}/state`).set(auth('garbage'))).status).toBe(401);
    expect((await request(app.app).get(`/api/incidents/${a.incidentId}/state`)).status).toBe(401);
  });

  it('leave records the event and revokes every session of that participant', async () => {
    const inc = await createIncident();
    const j = (await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'k'))).body;
    expect((await request(app.app).post(`/api/incidents/${inc.incidentId}/leave`).set(auth(j.sessionToken))).status).toBe(200);
    expect((await request(app.app).get(`/api/incidents/${inc.incidentId}/state`).set(auth(j.sessionToken))).status).toBe(401);
    const p = (await state(inc.incidentId, inc.sessionToken)).participants.find((x) => x.id === j.participantId);
    expect(p?.leftAt).toEqual(expect.any(Number));
    const again = await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'k'));
    expect(again.status).toBe(409);
  });

  it('only the owner can end; the final event is last and the record becomes read-only', async () => {
    const inc = await createIncident();
    const j = (await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'k'))).body;
    expect((await request(app.app).post(`/api/incidents/${inc.incidentId}/end`).set(auth(j.sessionToken))).status).toBe(403);
    expect((await request(app.app).post(`/api/incidents/${inc.incidentId}/end`).set(auth(inc.sessionToken))).status).toBe(200);

    expect((await request(app.app).post(`/api/incidents/${inc.incidentId}/end`).set(auth(inc.sessionToken))).status).toBe(409);
    expect((await request(app.app).post(`/api/incidents/${inc.incidentId}/leave`).set(auth(j.sessionToken))).status).toBe(409);
    expect((await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'new'))).status).toBe(409);

    const v = await state(inc.incidentId, j.sessionToken);
    expect(v.status).toBe('ended');
    const events = (await request(app.app).get(`/api/incidents/${inc.incidentId}/events`).set(auth(j.sessionToken))).body.events;
    expect(events.at(-1)).toMatchObject({ type: 'incident.ended', actorId: inc.participantId });
    expect(events.map((e: { seq: number }) => e.seq)).toEqual(events.map((_: unknown, i: number) => i + 1));
  });
});

describe('incident socket', () => {
  it('replays with a gap-free per-connection chain, then continues live on the same chain', async () => {
    const inc = await createIncident();
    const s = await connect(inc.incidentId, inc.sessionToken);
    const frames = collectFrames(s);
    s.emit(INCIDENT_SOCKET_EVENTS.RESUME, { since: 0 });
    await until(() => frames.some((f) => f.event.type === 'participant.connection'));

    await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'k'));
    await until(() => frames.some((f) => f.event.type === 'participant.joined' && f.event.payload.name === 'Ravi'));

    frames.forEach((f, i) => expect(f.prev).toBe(i === 0 ? 0 : frames[i - 1].event.seq));
    expect(frames.map((f) => f.event.type)).toEqual(['incident.created', 'participant.joined', 'participant.connection', 'participant.joined']);
    s.close();
  });

  it('resumes from a cursor without resending older events', async () => {
    const inc = await createIncident();
    const s = await connect(inc.incidentId, inc.sessionToken);
    const frames = collectFrames(s);
    s.emit(INCIDENT_SOCKET_EVENTS.RESUME, { since: 2 });
    await until(() => frames.length >= 1);
    expect(frames[0]).toMatchObject({ prev: 2, event: { seq: 3, type: 'participant.connection' } });
    s.close();
  });

  it('records online on connect and offline only after the grace period', async () => {
    const inc = await createIncident();
    const s = await connect(inc.incidentId, inc.sessionToken);
    await until(() => app.incidents.view(inc.incidentId).participants[0].connection === 'online');
    s.close();
    expect(app.incidents.view(inc.incidentId).participants[0].connection).toBe('online');
    await until(() => app.incidents.view(inc.incidentId).participants[0].connection === 'offline');
  });

  it('a reload inside the grace period does not record offline', async () => {
    const inc = await createIncident();
    const s1 = await connect(inc.incidentId, inc.sessionToken);
    s1.close();
    const s2 = await connect(inc.incidentId, inc.sessionToken);
    await sleep(120);
    const types = app.incidents.eventsSince(inc.incidentId, 0).map((e) => e.type);
    expect(types.filter((t) => t === 'participant.connection')).toHaveLength(1);
    s2.close();
  });

  it('refuses another incident\'s token and unknown tokens at the handshake', async () => {
    const a = await createIncident('A');
    const b = await createIncident('B');
    await expect(connect(b.incidentId, a.sessionToken)).rejects.toThrow('forbidden');
    await expect(connect(a.incidentId, 'nope')).rejects.toThrow('unauthorized');
  });

  it('on end: sends incident.ended, disconnects live sockets, and refuses new ones', async () => {
    const inc = await createIncident();
    const j = (await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'k'))).body;
    const s = await connect(inc.incidentId, j.sessionToken);
    const frames = collectFrames(s);
    const disconnected = new Promise<string>((r) => s.on('disconnect', r));
    s.emit(INCIDENT_SOCKET_EVENTS.RESUME, { since: 0 });
    await until(() => frames.length >= 3);

    await request(app.app).post(`/api/incidents/${inc.incidentId}/end`).set(auth(inc.sessionToken));
    expect(await disconnected).toBe('io server disconnect');
    expect(frames.at(-1)?.event.type).toBe('incident.ended');
    await expect(connect(inc.incidentId, j.sessionToken)).rejects.toThrow('ended');

    await sleep(120);
    expect(app.incidents.eventsSince(inc.incidentId, 0).at(-1)?.type).toBe('incident.ended');
  });
});

describe('participant location sharing (FR-2.2)', () => {
  type Ack = { ok: boolean; accepted?: boolean; error?: string };
  const report = (s: Socket, body: unknown) => new Promise<Ack>((r) => s.emit(INCIDENT_SOCKET_EVENTS.LOCATION, body, r));

  it('records a shared position once per interval and delivers it to the other participants', async () => {
    const inc = await createIncident();
    const j = (await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'loc-1'))).body;
    const owner = await connect(inc.incidentId, inc.sessionToken);
    const frames = collectFrames(owner);
    owner.emit(INCIDENT_SOCKET_EVENTS.RESUME, { since: 0 });
    const responder = await connect(inc.incidentId, j.sessionToken);

    expect(await report(responder, { latitude: 18.56, longitude: 73.69, accuracy: 8 })).toEqual({ ok: true, accepted: true });
    expect(await report(responder, { latitude: 18.57, longitude: 73.7 })).toEqual({ ok: true, accepted: false });
    await until(() => frames.some((f) => f.event.type === 'participant.location'));
    const v = await state(inc.incidentId, inc.sessionToken);
    expect(v.participants.find((p) => p.id === j.participantId)?.location).toMatchObject({ latitude: 18.56, longitude: 73.69, accuracy: 8 });
    expect(app.incidents.eventsSince(inc.incidentId, 0).filter((e) => e.type === 'participant.location')).toHaveLength(1);
    owner.close();
    responder.close();
  });

  it('rejects positions that are not coordinates', async () => {
    const inc = await createIncident();
    const s = await connect(inc.incidentId, inc.sessionToken);
    for (const bad of [{ latitude: 91, longitude: 0 }, { latitude: 'x', longitude: 0 }, null]) {
      expect((await report(s, bad)).ok).toBe(false);
    }
    expect(app.incidents.eventsSince(inc.incidentId, 0).some((e) => e.type === 'participant.location')).toBe(false);
    s.close();
  });

  it('a participant who left loses the connection they would report from, and nothing is recorded', async () => {
    const inc = await createIncident();
    const j = (await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'loc-2'))).body;
    const s = await connect(inc.incidentId, j.sessionToken);
    const gone = new Promise((r) => s.on('disconnect', r));
    await request(app.app).post(`/api/incidents/${inc.incidentId}/leave`).set(auth(j.sessionToken));
    await gone;
    expect(app.incidents.eventsSince(inc.incidentId, 0).some((e) => e.type === 'participant.location')).toBe(false);
  });
});

describe('incident telemetry access', () => {
  const T = 'flytbase/drone-1/telemetry/battery';

  function connectSim(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const s = ioc(`${baseUrl}/sim`, { auth: { secret: 'sim-secret' }, transports: ['websocket'], reconnection: false });
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
  }

  function subscribe(s: Socket, topic: string) {
    const got: Array<{ percent: number }> = [];
    s.on(topic, (p: { percent: number }) => got.push(p));
    s.emit('Subscribe', { topic });
    return got;
  }

  /** Publish until every receiver has seen `percent`: no fixed sleep racing the subscription. */
  async function publishUntilSeen(sim: Socket, percent: number, receivers: Array<Array<{ percent: number }>>) {
    await until(() => {
      sim.emit('publish', { topic: T, payload: { percent } });
      return receivers.every((g) => g.some((p) => p.percent === percent));
    });
  }

  it('delivers telemetry to a participant, and none after the incident ends', async () => {
    const sim = await connectSim();
    const inc = await createIncident();
    const j = (await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'k'))).body;
    const s = await connect(inc.incidentId, j.sessionToken);
    const got = subscribe(s, T);
    await publishUntilSeen(sim, 90, [got]);
    expect(got.at(-1)).toEqual({ percent: 90, _rx: expect.any(Number) });

    const disconnected = new Promise((r) => s.on('disconnect', r));
    await request(app.app).post(`/api/incidents/${inc.incidentId}/end`).set(auth(inc.sessionToken));
    await disconnected;
    const before = got.length;
    // Control receiver on the operator namespace proves the post-end messages really were published.
    const operatorToken = (await request(app.app).post('/api/operator/session').send({ key: OPERATOR_KEY })).body.token;
    const control = await new Promise<Socket>((resolve, reject) => {
      const c = ioc(baseUrl, { auth: { operatorToken }, transports: ['websocket'], reconnection: false });
      c.on('connect', () => resolve(c));
      c.on('connect_error', reject);
    });
    const controlGot = subscribe(control, T);
    await publishUntilSeen(sim, 42, [controlGot]);
    for (let i = 0; i < 5; i++) sim.emit('publish', { topic: T, payload: { percent: 80 - i } });
    await until(() => controlGot.some((p) => p.percent === 76));
    expect(got.length).toBe(before);
    control.close();

    // A new connection with the same (now ended) session cannot subscribe at all.
    await expect(connect(inc.incidentId, j.sessionToken)).rejects.toThrow('ended');
    sim.close();
  });

  it('stops telemetry for a participant who leaves, while others keep receiving', async () => {
    const sim = await connectSim();
    const inc = await createIncident();
    const j = (await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send(joinBody(inc.joinSecret, 'k'))).body;
    const leaver = await connect(inc.incidentId, j.sessionToken);
    const stayer = await connect(inc.incidentId, inc.sessionToken);
    const gotLeaver = subscribe(leaver, T);
    const gotStayer = subscribe(stayer, T);
    await publishUntilSeen(sim, 75, [gotLeaver, gotStayer]);

    const gone = new Promise((r) => leaver.on('disconnect', r));
    await request(app.app).post(`/api/incidents/${inc.incidentId}/leave`).set(auth(j.sessionToken));
    await gone;
    await publishUntilSeen(sim, 70, [gotStayer]);
    expect(gotLeaver.some((p) => p.percent === 70)).toBe(false);
    await expect(connect(inc.incidentId, j.sessionToken)).rejects.toThrow('unauthorized');
    stayer.close();
    sim.close();
  });

  it('ignores subscriptions to topics outside this org', async () => {
    const sim = await connectSim();
    const inc = await createIncident();
    const s = await connect(inc.incidentId, inc.sessionToken);
    const foreign = 'otherorg/drone-1/telemetry/battery';
    const gotForeign = subscribe(s, foreign);
    const gotOwn = subscribe(s, T);
    // Once our own topic arrives, the foreign publish sent before it has been processed too.
    sim.emit('publish', { topic: foreign, payload: { percent: 1 } });
    await publishUntilSeen(sim, 2, [gotOwn]);
    expect(gotForeign).toEqual([]);
    s.close();
    sim.close();
  });
});
