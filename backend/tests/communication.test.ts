import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as ioc, type Socket } from 'socket.io-client';
import { INCIDENT_NAMESPACE, INCIDENT_SOCKET_EVENTS } from '@cockpit/protocol';
import type { IncidentFrame, IncidentView } from '@cockpit/protocol';
import { createApp } from '../src/app';
import { hashOperatorKey } from '../src/operator/auth';
import { IncidentStore } from '../src/incidents/store';

const OPERATOR_KEY = 'opk_test_key_for_communication_tests';
let app: ReturnType<typeof createApp>;
let baseUrl = '';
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timed out');
    await sleep(10);
  }
}
const auth = (t: string) => ({ authorization: `Bearer ${t}` });
let n = 0;
const cid = () => `c-${Date.now()}-${++n}`;

/** An incident with the owner (a) and two responders (b, c). */
async function incident() {
  const inc = (await request(app.app).post('/api/incidents').set(op).send({ title: 'Fire', location: { latitude: 18.56, longitude: 73.69 }, name: 'Asha', organization: 'Site Ops' })).body;
  const join = async (name: string) =>
    (await request(app.app).post(`/api/incidents/${inc.incidentId}/join`).send({ secret: inc.joinSecret, name, organization: 'Fire', role: 'field', joinKey: `${name}-${++n}` })).body;
  const b = await join('Ravi');
  const c = await join('Meera');
  const who = { a: { id: inc.participantId, token: inc.sessionToken }, b: { id: b.participantId, token: b.sessionToken }, c: { id: c.participantId, token: c.sessionToken } };
  return { id: inc.incidentId as string, ...who };
}
type P = { id: string; token: string };
const post = (id: string, path: string, who: P, body: object) => request(app.app).post(`/api/incidents/${id}/${path}`).set(auth(who.token)).send(body);
const stateOf = async (id: string, who: P): Promise<IncidentView> => (await request(app.app).get(`/api/incidents/${id}/state`).set(auth(who.token))).body;
const historyOf = async (id: string, who: P) => (await request(app.app).get(`/api/incidents/${id}/events`).set(auth(who.token))).body.events as Array<{ type: string; seq: number; payload: Record<string, unknown> }>;

function live(id: string, who: P): Promise<{ socket: Socket; frames: IncidentFrame[] }> {
  return new Promise((resolve, reject) => {
    const socket = ioc(`${baseUrl}${INCIDENT_NAMESPACE}`, { auth: { incidentId: id, token: who.token }, transports: ['websocket'], reconnection: false });
    const frames: IncidentFrame[] = [];
    socket.on(INCIDENT_SOCKET_EVENTS.FRAME, (f: IncidentFrame) => frames.push(f));
    socket.on('connect', () => {
      socket.emit(INCIDENT_SOCKET_EVENTS.RESUME, { since: 0 });
      resolve({ socket, frames });
    });
    socket.on('connect_error', reject);
  });
}
const chainIntact = (frames: IncidentFrame[]) => frames.every((f, i) => f.prev === (i === 0 ? 0 : frames[i - 1].event.seq));

describe('messages: who receives what (FR-4.2)', () => {
  it('broadcast reaches everyone; direct and group reach only their recipients, live, in history, in state and on late join', async () => {
    const inc = await incident();
    const [la, lb, lc] = await Promise.all([live(inc.id, inc.a), live(inc.id, inc.b), live(inc.id, inc.c)]);
    expect((await post(inc.id, 'messages', inc.a, { clientId: 'all-1', text: 'All crews pull back', audience: 'all', priority: 'urgent', ackRequired: true })).status).toBe(201);
    expect((await post(inc.id, 'messages', inc.a, { clientId: 'dm-1', text: 'Move the drone closer?', audience: 'direct', recipients: [inc.b.id] })).status).toBe(201);
    expect((await post(inc.id, 'messages', inc.b, { clientId: 'grp-1', text: 'Near the tanks', audience: 'group', recipients: [inc.a.id, inc.c.id] })).status).toBe(201);

    const ids = (frames: IncidentFrame[]) => frames.filter((f) => f.event.type === 'message.posted').map((f) => (f.event.payload as { messageId: string }).messageId);
    await until(() => ids(la.frames).length === 3 && ids(lb.frames).length === 3 && ids(lc.frames).length === 2);
    await sleep(100);
    expect(ids(la.frames)).toEqual(['all-1', 'dm-1', 'grp-1']);
    expect(ids(lb.frames)).toEqual(['all-1', 'dm-1', 'grp-1']);
    expect(ids(lc.frames)).toEqual(['all-1', 'grp-1']);
    // C never saw seq of the DM, yet its own chain has no gap: per-connection cursor (D17).
    expect(chainIntact(lc.frames)).toBe(true);

    expect((await historyOf(inc.id, inc.c)).some((e) => e.payload.messageId === 'dm-1')).toBe(false);
    expect((await stateOf(inc.id, inc.c)).messages.map((m) => m.messageId)).toEqual(['all-1', 'grp-1']);
    const late = await live(inc.id, inc.c);
    await until(() => late.frames.length > 0 && late.frames.at(-1)!.event.seq >= lc.frames.at(-1)!.event.seq);
    expect(ids(late.frames)).toEqual(['all-1', 'grp-1']);
    expect(chainIntact(late.frames)).toBe(true);
    for (const s of [la, lb, lc, late]) s.socket.close();
  });

  it('refuses malformed audiences and recipients', async () => {
    const inc = await incident();
    const bad = [
      { audience: 'direct', recipients: [inc.b.id, inc.c.id] },
      { audience: 'group', recipients: [inc.b.id] },
      { audience: 'direct', recipients: [inc.a.id] },
      { audience: 'direct', recipients: ['nobody'] },
      { audience: 'shout', recipients: [] },
    ];
    for (const b of bad) expect((await post(inc.id, 'messages', inc.a, { clientId: cid(), text: 'x', ...b })).status).toBe(400);
    expect((await post(inc.id, 'messages', inc.a, { clientId: cid(), text: '   ', audience: 'all' })).status).toBe(400);
    expect((await post(inc.id, 'messages', inc.a, { clientId: cid(), text: 'x'.repeat(1001), audience: 'all' })).status).toBe(400);
    await post(inc.id, 'leave', inc.c, {});
    expect((await post(inc.id, 'messages', inc.a, { clientId: cid(), text: 'x', audience: 'direct', recipients: [inc.c.id] })).status).toBe(400);
  });

  it('a repeated clientId is recorded once and answered as a duplicate (outbox retries)', async () => {
    const inc = await incident();
    const first = await post(inc.id, 'messages', inc.a, { clientId: 'same', text: 'once', audience: 'all' });
    const again = await post(inc.id, 'messages', inc.a, { clientId: 'same', text: 'once', audience: 'all' });
    expect(first.body).toEqual({ seq: first.body.seq, duplicate: false });
    expect(again.body).toEqual({ seq: first.body.seq, duplicate: true });
    expect((await historyOf(inc.id, inc.a)).filter((e) => e.type === 'message.posted')).toHaveLength(1);
  });
});

describe('delivery and acknowledgement (D19)', () => {
  it('records each recipient separately, refuses non-recipients, ignores repeats; acknowledging implies delivered', async () => {
    const inc = await incident();
    await post(inc.id, 'messages', inc.a, { clientId: 'm', text: 'Pull back', audience: 'all', ackRequired: true });
    expect((await post(inc.id, 'receipts', inc.b, { messageId: 'm', kind: 'delivered' })).body.duplicate).toBe(false);
    expect((await post(inc.id, 'receipts', inc.b, { messageId: 'm', kind: 'delivered' })).body.duplicate).toBe(true);
    expect((await post(inc.id, 'receipts', inc.c, { messageId: 'm', kind: 'acknowledged' })).status).toBe(201);
    expect((await post(inc.id, 'receipts', inc.a, { messageId: 'm', kind: 'delivered' })).status).toBe(403);
    expect((await post(inc.id, 'receipts', inc.b, { messageId: 'missing', kind: 'delivered' })).status).toBe(404);
    expect((await post(inc.id, 'receipts', inc.b, { messageId: 'm', kind: 'read' })).status).toBe(400);

    const senderView = (await stateOf(inc.id, inc.a)).messages[0];
    expect(Object.keys(senderView.delivered).sort()).toEqual([inc.b.id, inc.c.id].sort());
    expect(Object.keys(senderView.acknowledged)).toEqual([inc.c.id]);
    // Another recipient does not see who else has confirmed: receipts go to the sender and their author only.
    const bView = (await stateOf(inc.id, inc.b)).messages[0];
    expect(Object.keys(bView.delivered)).toEqual([inc.b.id]);
  });

  it('only the direct recipient may confirm a direct message', async () => {
    const inc = await incident();
    await post(inc.id, 'messages', inc.a, { clientId: 'd', text: 'Just you', audience: 'direct', recipients: [inc.b.id] });
    expect((await post(inc.id, 'receipts', inc.c, { messageId: 'd', kind: 'delivered' })).status).toBe(403);
    expect((await post(inc.id, 'receipts', inc.b, { messageId: 'd', kind: 'acknowledged' })).status).toBe(201);
  });
});

describe('observations and annotations (FR-4.1, FR-4.3, FR-4.4)', () => {
  it('records an observation with where it was made and the drone it refers to', async () => {
    const inc = await incident();
    const r = await post(inc.id, 'observations', inc.b, {
      clientId: 'o1',
      text: 'Cylinder venting behind building C',
      location: { latitude: 18.5615, longitude: 73.6941 },
      droneId: 'drone-2',
      dronePosition: { latitude: 18.562, longitude: 73.695 },
    });
    expect(r.status).toBe(201);
    expect((await stateOf(inc.id, inc.c)).observations[0]).toMatchObject({ by: inc.b.id, location: { latitude: 18.5615 }, droneId: 'drone-2' });
    expect((await post(inc.id, 'observations', inc.b, { clientId: 'o2', text: 'x', location: { latitude: 200, longitude: 0 } })).status).toBe(400);
  });

  it('keeps every version of an annotation with who changed it; removal is recorded, not deleted', async () => {
    const inc = await incident();
    const area = [[73.69, 18.56], [73.7, 18.56], [73.7, 18.57]];
    expect((await post(inc.id, 'annotations', inc.a, { clientId: 'n1', shape: 'polygon', coordinates: area, label: 'No-go', category: 'no_go' })).status).toBe(201);
    expect((await post(inc.id, 'annotations', inc.a, { clientId: 'n2', shape: 'polygon', coordinates: area.slice(0, 2), label: 'bad', category: 'no_go' })).status).toBe(400);
    expect((await post(inc.id, 'annotations', inc.a, { clientId: 'n3', shape: 'point', coordinates: [[73.69, 18.56]], label: 'Tank 3', category: 'circle' })).status).toBe(400);
    const wider = [...area, [73.69, 18.57]];
    expect((await post(inc.id, 'annotations/n1/revise', inc.b, { clientId: 'n1-v2', coordinates: wider, label: 'No-go (wider)' })).status).toBe(201);
    const a = (await stateOf(inc.id, inc.c)).annotations[0];
    expect(a.current).toMatchObject({ version: 2, by: inc.b.id, label: 'No-go (wider)', category: 'no_go' });
    expect(a.superseded[0]).toMatchObject({ version: 1, by: inc.a.id, label: 'No-go' });
    expect((await post(inc.id, 'annotations/n1/retire', inc.c, { clientId: 'n1-x' })).status).toBe(201);
    expect((await stateOf(inc.id, inc.a)).annotations[0].retired).toMatchObject({ by: inc.c.id });
    expect((await post(inc.id, 'annotations/n1/revise', inc.a, { clientId: cid(), coordinates: area })).status).toBe(409);
    expect((await post(inc.id, 'annotations/none/revise', inc.a, { clientId: cid(), coordinates: area })).status).toBe(404);
  });

  it('a message can point at an annotation, and only at one that exists', async () => {
    const inc = await incident();
    await post(inc.id, 'annotations', inc.a, { clientId: 't3', shape: 'point', coordinates: [[73.69, 18.56]], label: 'Tank 3', category: 'hazard' });
    expect((await post(inc.id, 'messages', inc.a, { clientId: cid(), text: 'This one', audience: 'all', refs: { annotationId: 't3' } })).status).toBe(201);
    expect((await post(inc.id, 'messages', inc.a, { clientId: cid(), text: 'This one', audience: 'all', refs: { annotationId: 'nope' } })).status).toBe(400);
  });
});

describe('the record after the incident ends (FR-5.3, NFR-8.5)', () => {
  it('refuses every kind of contribution once ended, but stays readable', async () => {
    const inc = await incident();
    await post(inc.id, 'messages', inc.a, { clientId: 'before', text: 'x', audience: 'all' });
    await post(inc.id, 'end', inc.a, {});
    expect((await post(inc.id, 'messages', inc.b, { clientId: cid(), text: 'x', audience: 'all' })).status).toBe(409);
    expect((await post(inc.id, 'receipts', inc.b, { messageId: 'before', kind: 'delivered' })).status).toBe(409);
    expect((await post(inc.id, 'observations', inc.b, { clientId: cid(), text: 'x' })).status).toBe(409);
    expect((await post(inc.id, 'annotations', inc.b, { clientId: cid(), shape: 'point', coordinates: [[1, 1]], label: 'x', category: 'note' })).status).toBe(409);
    // A retry of something recorded before the end is still answered truthfully, as a duplicate.
    expect((await post(inc.id, 'messages', inc.a, { clientId: 'before', text: 'x', audience: 'all' })).body).toMatchObject({ duplicate: true });
    expect((await stateOf(inc.id, inc.b)).messages).toHaveLength(1);
    const verify = (await request(app.app).get(`/api/incidents/${inc.id}/verify`).set(auth(inc.b.token))).body;
    expect(verify).toMatchObject({ ok: true, brokenAt: null });
  });
});

describe('hash-chained record (D16)', () => {
  function seeded() {
    const store = new IncidentStore(':memory:');
    store.insertIncident({ id: 'i', status: 'active', join_secret_hash: 'x', created_at: 1 });
    for (let k = 0; k < 4; k++) store.appendEvent('i', { type: 'participant.connection', actorId: 'p', ts: 10 + k, payload: { participantId: 'p', state: 'online' } });
    return store;
  }

  it('verifies an untouched record', () => {
    const store = seeded();
    expect(store.verify('i')).toEqual({ ok: true, events: 4, brokenAt: null, reason: null });
    store.close();
  });

  it('detects an event edited or removed outside the application (e.g. in the database file)', () => {
    const edited = seeded();
    edited.db.exec('DROP TRIGGER events_no_update');
    edited.db.prepare("UPDATE events SET payload = ? WHERE seq = 2").run(JSON.stringify({ participantId: 'p', state: 'offline' }));
    expect(edited.verify('i')).toMatchObject({ ok: false, brokenAt: 2 });
    edited.close();

    const removed = seeded();
    removed.db.exec('DROP TRIGGER events_no_delete');
    removed.db.prepare('DELETE FROM events WHERE seq = 3').run();
    expect(removed.verify('i')).toMatchObject({ ok: false, brokenAt: 4 });
    removed.close();
  });
});

describe('simulator activity in the record (FR-5.2)', () => {
  it('records flight-status changes, alerts and drones added or removed into active incidents only', async () => {
    const active = await incident();
    const ended = await incident();
    await post(ended.id, 'end', ended.a, {});
    const sim = await new Promise<Socket>((resolve, reject) => {
      const s = ioc(`${baseUrl}/sim`, { auth: { secret: 'sim-secret' }, transports: ['websocket'], reconnection: false });
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
    const fs = 'flytbase/drone-1/telemetry/flight_status';
    sim.emit('publish', { topic: 'devices', payload: [{ id: 'drone-1', type: 'drone', name: 'D1' }] });
    sim.emit('publish', { topic: fs, payload: { flight_status: 'standby', mode: 'auto', in_air: false, armed: false } });
    sim.emit('publish', { topic: fs, payload: { flight_status: 'standby', mode: 'auto', in_air: false, armed: false } });
    sim.emit('publish', { topic: fs, payload: { flight_status: 'taking_off', mode: 'auto', in_air: true, armed: true } });
    sim.emit('publish', { topic: 'flytbase/drone-1/telemetry/alerts', payload: { level: 'warning', code: 'LOW_BATTERY', message: 'D1 battery at 20%', timestamp: 1 } });
    sim.emit('publish', { topic: 'devices', payload: [{ id: 'drone-1', type: 'drone', name: 'D1' }, { id: 'drone-9', type: 'drone', name: 'D9' }] });
    const droneEvents = async (id: string, who: P) => (await historyOf(id, who)).filter((e) => e.type === 'drone.event').map((e) => e.payload);
    let got = await droneEvents(active.id, active.b);
    for (let i = 0; i < 100 && got.length < 3; i++) {
      await sleep(20);
      got = await droneEvents(active.id, active.b);
    }
    expect(got).toEqual([
      { droneId: 'drone-1', kind: 'flight_status', status: 'taking_off' },
      { droneId: 'drone-1', kind: 'alert', level: 'warning', code: 'LOW_BATTERY', message: 'D1 battery at 20%' },
      { droneId: 'drone-9', kind: 'added' },
    ]);
    expect(await droneEvents(ended.id, ended.b)).toEqual([]);
    sim.close();
  });
});
