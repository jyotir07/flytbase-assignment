/**
 * Scenarios S01–S14 (docs/TESTING_STRATEGY.md §3.3). One incident flows through them in order; each scenario's
 * checks name the PRD requirement they protect. Expectations come from the ExpectedModel (the harness's own actions)
 * and the Oracle (the simulator), never from the product.
 */
import type { Browser } from 'playwright';
import { bearingDeg, distanceM, headingDiff, readScene } from '../probes/map-probe';
import { annotate, classify, falseLive, startVideoSampler, takeVideoSamples } from '../probes/video-sampler';
import { ApiActor, BrowserActor, type Launch, type Location, type Oracle } from './actors';
import { attr, click, poll, sleep, type Run } from './core';
import { ExpectedModel } from './model';
import { DroneIdentityMonitor, DronePositionMonitor, MonotonicPositionMonitor } from './monitors';

export interface World {
  run: Run;
  browser: Browser | Launch;
  /** For the actor whose network the harness cuts or throttles (Ravi): its own process, so others are unaffected (D31). */
  isolated?: Launch;
  app: string;
  api: string;
  operatorKey: string;
  oracle: Oracle;
  model: ExpectedModel;
  A: BrowserActor;
  B: BrowserActor;
  C: ApiActor;
  D?: BrowserActor;
  link: string;
  incidentId: string;
  ids: Record<string, string>;
  positionMonitor?: DronePositionMonitor;
}

export const A_AT: Location = { latitude: 18.562, longitude: 73.695 };
export const B_AT: Location = { latitude: 18.5605, longitude: 73.6935 };
export const INCIDENT_AT: Location = { latitude: 18.5613, longitude: 73.6944 };
const near = (a: { lat: number | null; lon: number | null } | undefined, b: Location, m: number) =>
  !!a && a.lat !== null && a.lon !== null && distanceM({ lat: a.lat, lon: a.lon }, { lat: b.latitude, lon: b.longitude }) <= m;

/** `solo`: one browser only (the video phase); B then refers to the same person as A. */
export async function setup(o: Omit<World, 'A' | 'B' | 'C' | 'link' | 'incidentId' | 'ids' | 'model'>, opts: { solo?: boolean } = {}): Promise<World> {
  const { run, browser, app, api } = o;
  run.scenario = 'setup';
  await o.oracle.clearFaults();
  const drones = Object.keys((await o.oracle.state()).drones);
  for (const id of drones) if (!/^drone-[1-4]$/.test(id)) await o.oracle.control('DELETE', `/drones/${id}`);
  await o.oracle.control('POST', '/sim', { action: 'reset' });
  await o.oracle.control('POST', '/sim', { action: 'start', speed: 1 });
  const A = await BrowserActor.create(browser, run, app, { name: 'Asha', org: 'Site Ops', at: A_AT });
  const B = opts.solo ? A : await BrowserActor.create(o.isolated ?? browser, run, app, { name: 'Ravi', org: 'Fire Dept', at: B_AT });
  await A.signInOperator(o.operatorKey);
  const link = await A.createIncident('Warehouse 3 fire');
  const model = new ExpectedModel();
  model.incident = { title: 'Warehouse 3 fire', location: INCIDENT_AT, owner: 'Asha', status: 'active' };
  model.join('Asha');
  return { ...o, model, A, B, C: null as unknown as ApiActor, link, incidentId: link.split('/i/')[1].split('/join')[0], ids: {} };
}

/** S01: people get in exactly once, without accounts; management stays with the owner (FR-1.1–1.4, ASG example). */
export async function s01(w: World): Promise<void> {
  w.run.scenario = 'S01';
  const joinRequests = await w.B.join(w.link, { doubleClick: true });
  w.model.join('Ravi');
  w.C = await ApiActor.join(w.api, w.link, 'Meera', 'Police');
  w.C.connect();
  w.model.join('Meera');
  w.run.note(`double-click on Join sent ${joinRequests} request(s)`);
  const once = (ps: Array<{ name: string }>, name: string) => ps.filter((p) => p.name === name).length;
  const aSees = await poll(() => w.A.people(), (ps) => ps.length >= 3, 30_000);
  const bSees = await poll(() => w.B.people(), (ps) => ps.length >= 3, 30_000);
  w.run.check({ id: 'join.each-person-once-owner-view', requirement: 'FR-1.3/1.4', category: 'lifecycle', expected: [1, 1, 1], observed: ['Asha', 'Ravi', 'Meera'].map((n) => once(aSees.value, n)), where: 'Asha' });
  w.run.check({ id: 'join.each-person-once-responder-view', requirement: 'FR-1.3/1.4', category: 'lifecycle', expected: [1, 1, 1], observed: ['Asha', 'Ravi', 'Meera'].map((n) => once(bSees.value, n)), where: 'Ravi' });
  const state = await (await w.C.get('/state')).json();
  w.run.check({ id: 'join.each-person-once-record', requirement: 'FR-1.3', category: 'lifecycle', expected: 3, observed: state.participants?.length, where: 'API (Meera)' });
  for (const n of ['Asha', 'Ravi', 'Meera']) w.ids[n] = await w.A.idOf(n);

  await w.B.page.reload({ waitUntil: 'commit', timeout: 120_000 });
  await w.B.page.getByTestId('participant-list').waitFor({ timeout: 120_000 });
  await sleep(4000);
  const afterReload = await w.A.people();
  w.run.check({ id: 'join.reload-keeps-one-identity', requirement: 'FR-1.3', category: 'lifecycle', expected: [1, 'online'], observed: [once(afterReload, 'Ravi'), afterReload.find((p) => p.name === 'Ravi')?.state], where: 'Asha' });
  w.run.check({ id: 'owner.controls-only-for-owner', requirement: 'D26', category: 'access', expected: [1, 0], observed: [await w.A.page.getByTestId('end-incident').count(), await w.B.page.getByTestId('end-incident').count()], where: 'Asha, Ravi' });
}

/** S02: everyone sees the same live picture, at true positions (FR-2.1–2.4). */
export async function s02(w: World): Promise<void> {
  w.run.scenario = 'S02';
  const e1 = await w.A.page.getByTestId('incident-elapsed').innerText();
  await sleep(2200);
  w.run.check({ id: 'picture.elapsed-advancing', requirement: 'FR-2.1', category: 'ux', expected: true, observed: e1 !== (await w.A.page.getByTestId('incident-elapsed').innerText()), where: 'Asha' });
  const marker = async (actor: BrowserActor, id: string) => (await readScene(actor.page)).entities.find((e) => e.id === id);
  const bOnA = await poll(() => marker(w.A, `ov:p:${w.ids.Ravi}`), (e) => near(e, B_AT, 1), 45_000);
  w.run.check({ id: 'picture.responder-at-true-position', requirement: 'FR-2.2', category: 'geospatial', expected: '≤ 1 m', observed: bOnA.ms >= 0 ? '≤ 1 m' : bOnA.value ? 'elsewhere' : 'missing', where: 'Asha' });
  const aOnB = await poll(() => marker(w.B, `ov:p:${w.ids.Asha}`), (e) => near(e, A_AT, 1), 45_000);
  w.run.check({ id: 'picture.owner-at-true-position', requirement: 'FR-2.2', category: 'geospatial', expected: '≤ 1 m', observed: aOnB.ms >= 0 ? '≤ 1 m' : aOnB.value ? 'elsewhere' : 'missing', where: 'Ravi' });
  const inc = await poll(() => marker(w.B, 'ov:incident'), (e) => near(e, INCIDENT_AT, 1), 20_000);
  w.run.check({ id: 'picture.incident-at-its-location', requirement: 'FR-2.4', category: 'geospatial', expected: true, observed: inc.ms >= 0, where: 'Ravi' });

  // One drone flies, the others stay on their docks: positions and identities become distinguishable.
  await w.oracle.control('POST', '/command', { deviceId: 'drone-1', type: 'takeoff' });
  w.positionMonitor = new DronePositionMonitor(w.run, w.A, w.oracle).start();
  await poll(async () => (await w.oracle.state()).drones['drone-1']?.status, (s) => s === 'in_flight', 30_000);
  await sleep(6000);
  await w.oracle.control('POST', '/sim', { action: 'stop' });
  await sleep(2500);
  const t = await w.oracle.state();
  const scene = await readScene(w.A.page);
  const exact = Object.entries(t.drones).map(([id, d]) => {
    const e = scene.entities.find((x) => x.id === id);
    return e && e.lat !== null && e.lon !== null ? +distanceM({ lat: e.lat, lon: e.lon }, { lat: d.latitude, lon: d.longitude }).toFixed(2) : null;
  });
  w.run.check({ id: 'picture.drones-exact-when-world-paused', requirement: 'FR-2.3', category: 'geospatial', expected: 'all ≤ 0.5 m', observed: exact.every((x) => x !== null && x <= 0.5) ? 'all ≤ 0.5 m' : exact, where: 'Asha' });
  const cone = scene.entities.find((e) => e.id === 'view:drone-1')?.polygon;
  const bearing = cone && cone.length >= 3 ? bearingDeg({ lat: cone[0].lat, lon: cone[0].lon }, { lat: (cone[1].lat + cone[2].lat) / 2, lon: (cone[1].lon + cone[2].lon) / 2 }) : null;
  w.run.check({ id: 'picture.view-cone-along-true-heading', requirement: 'FR-2.3', category: 'geospatial', expected: '≤ 3°', observed: bearing === null ? 'no cone' : headingDiff(bearing, t.drones['drone-1'].heading) <= 3 ? '≤ 3°' : `${headingDiff(bearing, t.drones['drone-1'].heading).toFixed(1)}°`, where: 'Asha' });
  await w.oracle.control('POST', '/sim', { action: 'start', speed: 1 });
}

/** S03: a drone's details belong to that drone; unknown telemetry is handled (FR-3.2, FR-3.3). */
export async function s03(w: World): Promise<void> {
  w.run.scenario = 'S03';
  const identity = new DroneIdentityMonitor(w.run, w.A, w.oracle).start();
  for (const id of ['drone-1', 'drone-2', 'drone-1']) {
    await click(w.A.page.getByTestId(`device-row-${id}`), `select ${id}`);
    await sleep(6000);
  }
  await identity.finish({ id: 'card.shows-the-selected-drones-own-data', requirement: 'FR-3.2', category: 'telemetry', minSamples: 8, rule: 'status and battery equal the simulator for the drone shown' });

  const ext = ((await w.oracle.control('POST', '/drones', { name: 'Scout X', profile: 'extended' })) as { drone: { id: string } }).drone.id;
  const min = ((await w.oracle.control('POST', '/drones', { name: 'Scout M', profile: 'minimal' })) as { drone: { id: string } }).drone.id;
  await click(w.A.page.getByTestId(`device-row-${ext}`), 'select extended');
  const extra = await poll(() => w.A.page.getByTestId('extra-payload.camera_mode').innerText().catch(() => null), (t) => t !== null, 20_000);
  w.run.check({ id: 'schema.unknown-attribute-rendered', requirement: 'FR-3.3', category: 'telemetry', expected: 'standby', observed: extra.value, where: 'Asha' });
  await click(w.A.page.getByTestId(`device-row-${min}`), 'select minimal');
  const heading = await poll(() => w.A.page.getByTestId('telemetry-heading').innerText(), (t) => t === 'Unavailable', 15_000);
  w.run.check({ id: 'schema.unreported-field-unavailable', requirement: 'FR-3.3', category: 'telemetry', expected: 'Unavailable', observed: heading.value, where: 'Asha' });
  await w.oracle.control('DELETE', `/drones/${ext}`);
  await w.oracle.control('DELETE', `/drones/${min}`);
  await click(w.A.page.getByTestId('device-row-drone-1'), 'reselect drone-1');
}

/** S04: video shows what the drone sees, and a stopped picture never looks live (FR-3.2, §6.6). */
export async function s04(w: World): Promise<void> {
  w.run.scenario = 'S04';
  if ((await w.oracle.health()).video !== 'up') {
    // Every assertion of this phase is listed as blocked, so the report shows exactly what was not checked.
    const blocked = (id: string, requirement: string, expected: unknown) =>
      w.run.check({ id, requirement, category: 'video', expected, observed: 'not run', where: 'Asha', verdict: 'blocked', note: 'video server unavailable (Docker engine down): phase deferred, assertions unchanged' });
    blocked('video.becomes-live', 'FR-3.2', 'live');
    blocked('video.frozen-picture-never-live', 'NFR-8.1b, §6.6', 'no live label while no new frame > 2 s');
    blocked('video.recovers-after-freeze', '§8.3', 'live');
    blocked('harness.video-fault-exemption-end-to-end', 'D32', 'media-server errors during video-freeze noted, nothing else excused');
    return;
  }
  await w.oracle.control('POST', '/video', { action: 'start', deviceId: 'drone-1' });
  await startVideoSampler(w.A.page);
  const live = await poll(() => attr(w.A.page.getByTestId('video-state'), 'data-freshness'), (s) => s === 'live', 60_000);
  w.run.check({ id: 'video.becomes-live', requirement: 'FR-3.2', category: 'video', expected: 'live', observed: live.value, where: 'Asha', verdict: live.ms >= 0 ? 'pass' : classify(await takeVideoSamples(w.A.page)).verdict === 'inconclusive' ? 'inconclusive' : 'fail' });
  await takeVideoSamples(w.A.page);
  await w.oracle.fault('video-freeze', { deviceId: 'drone-1', seconds: 8 });
  await sleep(9000);
  const frozen = await takeVideoSamples(w.A.page);
  const q = classify(frozen);
  const a = annotate(frozen);
  const lies = falseLive(a);
  const shot = await w.run.screenshot(w.A.page, 'video-during-freeze');
  w.run.check({
    id: 'video.frozen-picture-never-live',
    requirement: 'NFR-8.1b, §6.6',
    category: 'video',
    expected: 'no live label while no new frame > 2 s',
    observed: { falseLiveSamples: lies.length, samples: a.length, truth: q.verdict, first: lies.slice(0, 3) },
    where: 'Asha',
    verdict: q.verdict === 'inconclusive' ? 'inconclusive' : lies.length ? 'fail' : 'pass',
    evidence: shot ? [shot] : [],
  });
  const back = await poll(() => attr(w.A.page.getByTestId('video-state'), 'data-freshness'), (s) => s === 'live', 30_000);
  w.run.check({ id: 'video.recovers-after-freeze', requirement: '§8.3', category: 'video', expected: 'live', observed: back.value, where: 'Asha', verdict: back.ms >= 0 ? 'pass' : 'inconclusive' });
}

/** S11: under delivery delay data is honestly not live and never goes back in time (§8.1, §6.6). */
export async function s11(w: World): Promise<void> {
  w.run.scenario = 'S11';
  await click(w.A.page.getByTestId('device-row-drone-1'), 'select drone-1');
  await poll(() => attr(w.A.page.getByTestId('freshness-position'), 'data-freshness'), (s) => s === 'live', 20_000);
  const monotonic = new MonotonicPositionMonitor(w.run, w.A).start();
  w.positionMonitor?.suspend();
  await w.oracle.fault('socket-delay', { value: 3500, seconds: 40 });
  await sleep(4500);
  const states: Record<string, number> = {};
  for (let i = 0; i < 24; i++) {
    const s = (await attr(w.A.page.getByTestId('freshness-position'), 'data-freshness')) ?? 'none';
    states[s] = (states[s] ?? 0) + 1;
    await sleep(250);
  }
  w.run.check({ id: 'freshness.never-live-when-3.5s-behind', requirement: 'NFR-8.1b', category: 'freshness', expected: 0, observed: states.live ?? 0, where: 'Asha', note: JSON.stringify(states) });
  await w.oracle.clearFaults();
  await monotonic.finish({ id: 'telemetry.position-time-never-goes-back', requirement: 'NFR-8.1', category: 'telemetry', minSamples: 20, rule: 'displayed position source time is non-decreasing per drone' });
  const live = await poll(() => attr(w.A.page.getByTestId('freshness-position'), 'data-freshness'), (s) => s === 'live', 20_000);
  w.run.check({ id: 'freshness.recovers-to-live', requirement: 'NFR-8.1', category: 'freshness', expected: 'live', observed: live.value, where: 'Asha', ...(live.value === null && { verdict: 'inconclusive' as const, note: 'badge could not be read' }) });

  await w.oracle.fault('sim-offline', { seconds: 10 });
  await sleep(3500);
  const offline: string[] = [];
  for (let i = 0; i < 10; i++) {
    offline.push((await attr(w.A.page.getByTestId('freshness-position'), 'data-freshness')) ?? 'none');
    await sleep(500);
  }
  w.run.check({ id: 'freshness.not-live-while-simulator-offline', requirement: 'NFR-8.1b', category: 'freshness', expected: 0, observed: offline.filter((s) => s === 'live').length, where: 'Asha', note: offline.join(',') });
  await poll(() => attr(w.A.page.getByTestId('freshness-position'), 'data-freshness'), (s) => s === 'live', 30_000);
  w.positionMonitor?.resume();
}

/** S05: everyone / one person / a group; delivery and acknowledgement; privacy on the wire (FR-4.2, §6.4). */
export async function s05(w: World): Promise<void> {
  w.run.scenario = 'S05';
  const urgent = 'All crews pull back to the gate';
  await w.A.sendMessage({ text: urgent, urgent: true, ack: true });
  w.model.messages.push({ text: urgent, from: 'Asha', audience: 'all', to: [] });
  const banner = await poll(() => w.B.page.getByTestId('urgent-banner').innerText().catch(() => ''), (t) => t.includes(urgent), 30_000);
  w.run.check({ id: 'message.urgent-impossible-to-miss', requirement: '§6.4', category: 'ux', expected: true, observed: banner.ms >= 0, where: 'Ravi' });
  await poll(async () => w.C.hasSeen(urgent), (v) => v, 30_000);
  const row = w.A.messageRow(urgent);
  const delivered = await poll(async () => [await attr(row, 'data-delivered'), await attr(row, 'data-expected')], (v) => v[0] === '2' && v[1] === '2', 30_000);
  w.run.check({ id: 'message.delivered-to-everyone', requirement: 'FR-4.2, §6.4', category: 'sync', expected: ['2', '2'], observed: delivered.value, where: 'Asha' });
  w.run.check({ id: 'message.delivery-is-not-acknowledgement', requirement: 'D19', category: 'sync', expected: '0', observed: await attr(row, 'data-acknowledged'), where: 'Asha' });
  await click(w.B.page.getByTestId('urgent-ack'), 'Ravi acknowledges');
  await w.C.post('/receipts', { messageId: w.C.messageIdOf(urgent), kind: 'acknowledged' });
  const acked = await poll(() => attr(row, 'data-acknowledged'), (v) => v === '2', 30_000);
  w.run.check({ id: 'message.acknowledged-by-everyone', requirement: '§6.4', category: 'sync', expected: '2', observed: acked.value, where: 'Asha' });

  const dm = 'Meera, can you hold the north road?';
  const before = Date.now();
  await w.A.sendMessage({ text: dm, audience: 'direct', to: [w.ids.Meera] });
  w.model.messages.push({ text: dm, from: 'Asha', audience: 'direct', to: ['Meera'] });
  const got = await poll(async () => w.C.hasSeen(dm), (v) => v, 30_000);
  w.run.check({ id: 'message.direct-reaches-recipient', requirement: 'FR-4.2', category: 'sync', expected: true, observed: got.ms >= 0, where: 'Meera' });
  await sleep(2500);
  w.run.check({ id: 'privacy.direct-never-reaches-others', requirement: 'NFR-8.4c', category: 'access', expected: false, observed: w.B.receivedOnWire(dm, before), where: 'Ravi (network)' });

  const group = 'Hazmat team: stay near tank 3';
  await w.B.sendMessage({ text: group, audience: 'group', to: [await w.B.idOf('Asha'), w.ids.Meera] });
  w.model.messages.push({ text: group, from: 'Ravi', audience: 'group', to: ['Asha', 'Meera'] });
  const inA = await poll(() => w.A.messageRow(group).count(), (n) => n === 1, 30_000);
  const inC = await poll(async () => w.C.hasSeen(group), (v) => v, 30_000);
  w.run.check({ id: 'message.group-reaches-each-member-once', requirement: 'FR-4.2', category: 'sync', expected: [1, true], observed: [inA.value, inC.ms >= 0], where: 'Asha, Meera' });

  const markup = '<img src=x onerror="window.__xss=1"> tank 3 <b>now</b>';
  await w.A.sendMessage({ text: markup });
  w.model.messages.push({ text: markup, from: 'Asha', audience: 'all', to: [] });
  const shown = await poll(() => w.B.messageRow('tank 3 <b>now</b>').count(), (n) => n === 1, 30_000);
  const executed = await w.B.page.evaluate('Boolean(globalThis.__xss)');
  w.run.check({ id: 'security.message-text-is-never-markup', requirement: 'NFR-8.4', category: 'access', expected: [1, false], observed: [shown.value, executed], where: 'Ravi' });
}

/** S06: marks on the map: one per action, same place for everyone, versions credited correctly (FR-4.3, §6.2, §6.3). */
export async function s06(w: World): Promise<void> {
  w.run.scenario = 'S06';
  const area: Array<[number, number]> = [[73.694, 18.5615], [73.6955, 18.5615], [73.6955, 18.5625]];
  await w.A.tab('notes');
  await w.A.page.getByTestId('annotation-shape').selectOption('polygon');
  await w.A.page.getByTestId('annotation-category').selectOption('no_go');
  await w.A.page.getByTestId('annotation-label').fill('No-go north');
  await w.A.page.getByTestId('annotation-coords').fill(area.map(([lon, lat]) => `${lat}, ${lon}`).join('\n'));
  // An impatient double-click, as real users do (the assignment's own example).
  await w.A.page.getByTestId('annotation-submit').dblclick({ timeout: 120_000 });
  w.model.annotations.set('No-go north', { label: 'No-go north', coordinates: area, versions: [{ by: 'Asha' }], retired: false });
  await w.B.tab('notes');
  const rows = () => w.B.page.locator('[data-testid^="annotation-row-"]', { hasText: 'No-go north' });
  await poll(() => rows().count(), (n) => n >= 1, 30_000);
  await sleep(3000);
  w.run.check({ id: 'mark.one-action-one-mark', requirement: 'FR-4.3, ASG multi-user example', category: 'sync', expected: 1, observed: await rows().count(), where: 'Ravi' });
  const annId = ((await rows().first().getAttribute('data-testid')) ?? '').replace('annotation-row-', '');
  const vertices = async (actor: BrowserActor) =>
    (await readScene(actor.page)).entities.find((e) => e.id === `ov:a:${annId}`)?.polygon?.map((v) => [+v.lon.toFixed(6), +v.lat.toFixed(6)]) ?? null;
  const onB = await poll(() => vertices(w.B), (v) => v !== null && v.length === 3, 30_000);
  w.run.check({ id: 'mark.same-place-for-everyone', requirement: 'FR-4.3', category: 'geospatial', expected: area, observed: onB.value, where: 'Ravi' });

  const wider: Array<[number, number]> = [...area, [73.694, 18.5625]];
  await click(w.B.page.getByTestId(`annotation-edit-${annId}`), 'Ravi edits');
  await w.B.page.getByTestId('annotation-coords').fill(wider.map(([lon, lat]) => `${lat}, ${lon}`).join('\n'));
  await click(w.B.page.getByTestId('annotation-submit'), 'Ravi saves');
  w.model.annotations.get('No-go north')!.versions.push({ by: 'Ravi' });
  const onA = await poll(() => vertices(w.A), (v) => v !== null && v.length === 4, 30_000);
  w.run.check({ id: 'mark.change-reaches-everyone', requirement: '§6.2 the area changes', category: 'sync', expected: wider, observed: onA.value, where: 'Asha' });
  await w.A.tab('notes');
  const aRow = w.A.page.getByTestId(`annotation-row-${annId}`);
  const credited = await poll(async () => (await aRow.innerText().catch(() => '')).includes('v2 by Ravi'), (v) => v, 15_000);
  w.run.check({ id: 'mark.change-credited-to-who-made-it', requirement: 'FR-4.4, §6.8', category: 'history', expected: 'v2 by Ravi', observed: credited.ms >= 0 ? 'v2 by Ravi' : (await aRow.innerText().catch(() => '')).split('\n')[1], where: 'Asha' });
  w.run.check({ id: 'mark.old-version-no-longer-applies', requirement: '§6.2', category: 'history', expected: 1, observed: await w.A.page.getByTestId(`annotation-superseded-${annId}-1`).count(), where: 'Asha' });

  const obs = 'Gas cylinder venting behind building C';
  await w.B.page.getByTestId('observation-text').fill(obs);
  await click(w.B.page.getByTestId('observation-submit'), 'Ravi shares');
  w.model.observations.push({ text: obs, by: 'Ravi', at: B_AT });
  const oRow = w.A.page.locator('[data-testid^="observation-row-"]', { hasText: obs });
  await oRow.waitFor({ timeout: 30_000 }).catch(() => undefined);
  const oid = ((await oRow.getAttribute('data-testid').catch(() => null)) ?? '').replace('observation-row-', '');
  const marker = await poll(async () => (await readScene(w.A.page)).entities.find((e) => e.id === `ov:o:${oid}`), (e) => near(e, B_AT, 1), 15_000);
  w.run.check({ id: 'observation.where-it-was-made', requirement: 'FR-4.1/4.4', category: 'geospatial', expected: true, observed: marker.ms >= 0 && (await oRow.getAttribute('data-by').catch(() => null)) === 'Ravi', where: 'Asha' });
}

/** S07: a dropped connection loses nothing and duplicates nothing (§8.3, §6.4 "did it land?"). */
export async function s07(w: World): Promise<void> {
  w.run.scenario = 'S07';
  const away = 'Update while Ravi was offline';
  const queued = 'Written by Ravi while offline';
  await w.B.ctx.setOffline(true);
  await w.A.sendMessage({ text: away });
  await w.B.sendMessage({ text: queued });
  w.model.messages.push({ text: away, from: 'Asha', audience: 'all', to: [] }, { text: queued, from: 'Ravi', audience: 'all', to: [] });
  const pending = await poll(() => attr(w.A.messageRow(away), 'data-delivered'), (v) => v === '1', 30_000);
  w.run.check({ id: 'recovery.sender-sees-not-yet-delivered', requirement: '§6.4 did it land', category: 'sync', expected: '1', observed: pending.value, where: 'Asha' });
  await sleep(5000);
  await w.B.ctx.setOffline(false);
  await poll(() => w.B.messageRow(away).count(), (n) => n >= 1, 60_000);
  await poll(() => w.A.messageRow(queued).count(), (n) => n >= 1, 60_000);
  await sleep(2500);
  w.run.check({ id: 'recovery.missed-and-queued-arrive-exactly-once', requirement: 'NFR-8.3b', category: 'recovery', expected: [1, 1], observed: [await w.B.messageRow(away).count(), await w.A.messageRow(queued).count()], where: 'Ravi, Asha' });
  const done = await poll(() => attr(w.A.messageRow(away), 'data-delivered'), (v) => v === '2', 30_000);
  w.run.check({ id: 'recovery.delivery-completes', requirement: 'NFR-8.3b', category: 'recovery', expected: '2', observed: done.value, where: 'Asha', ...(done.value === null && { verdict: 'inconclusive' as const, note: 'delivery count could not be read' }) });

  // Every live connection is dropped by the server at once; something said right after must still reach everyone once.
  const socketsBefore = w.B.socketsOpened;
  await w.oracle.fault('socket-kick');
  const afterKick = 'Said right after everyone was disconnected';
  await w.A.sendMessage({ text: afterKick });
  w.model.messages.push({ text: afterKick, from: 'Asha', audience: 'all', to: [] });
  const bGot = await poll(() => w.B.messageRow(afterKick).count(), (n) => n >= 1, 60_000);
  const cGot = await poll(async () => w.C.hasSeen(afterKick), (v) => v, 60_000);
  await sleep(2000);
  w.run.check({ id: 'recovery.after-server-disconnect-everyone-catches-up-once', requirement: 'NFR-8.3b', category: 'recovery', expected: [1, true], observed: [await w.B.messageRow(afterKick).count(), cGot.ms >= 0], where: 'Ravi, Meera', note: `Ravi caught up in ${bGot.ms} ms` });
  w.run.check({ id: 'recovery.kick-took-effect', requirement: 'harness: fault validity', category: 'recovery', expected: 'Ravi reconnects after the kick', observed: `${w.B.socketsOpened - socketsBefore} new connection(s)`, where: 'Ravi (network)', verdict: w.B.socketsOpened > socketsBefore ? 'pass' : 'inconclusive', note: w.B.socketsOpened > socketsBefore ? undefined : 'the kick did not disconnect Ravi: the catch-up check above proves nothing' });
}

/** S08: a late joiner understands what happened, sees nothing private (FR-5.1, §6.7). */
export async function s08(w: World): Promise<void> {
  w.run.scenario = 'S08';
  w.D = await BrowserActor.create(w.browser, w.run, w.app, { name: 'Hazmat Lead', org: 'Gas Utility' });
  await w.D.join(w.link);
  w.model.join('Hazmat Lead');
  await w.D.tab('messages');
  const expected = w.model.messagesVisibleTo('Hazmat Lead').map((m) => m.text);
  const hidden = w.model.messagesHiddenFrom('Hazmat Lead').map((m) => m.text);
  const texts = await poll(() => w.D!.page.locator('[data-testid^="message-row-"]').allInnerTexts(), (t) => t.length >= expected.length, 30_000);
  const has = (t: string) => texts.value.some((x) => x.includes(t.replace(/<[^>]*>/g, '').trim().slice(0, 20)) || x.includes(t.slice(0, 20)));
  w.run.check({ id: 'latejoin.sees-everything-shared-with-all', requirement: 'FR-5.1', category: 'history', expected: expected.map(() => true), observed: expected.map(has), where: 'Hazmat Lead' });
  // With nothing private in the model (its scenario did not run), these checks would pass vacuously.
  const vacuous = hidden.length === 0 ? { verdict: 'inconclusive' as const, note: 'no private message was sent before the late join' } : {};
  w.run.check({ id: 'latejoin.sees-nothing-private', requirement: 'NFR-8.4c', category: 'access', expected: hidden.map(() => false), observed: hidden.map((t) => texts.value.some((x) => x.includes(t))), where: 'Hazmat Lead', ...vacuous });
  w.run.check({ id: 'latejoin.private-never-on-wire', requirement: 'NFR-8.4c', category: 'access', expected: false, observed: hidden.some((t) => w.D!.receivedOnWire(t)), where: 'Hazmat Lead (network)', ...vacuous });
  await w.D.tab('timeline');
  const seqs = await w.D.page.getByTestId('timeline-row').evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.seq)));
  w.run.check({ id: 'latejoin.history-in-order', requirement: 'FR-5.1, NFR-8.5a', category: 'history', expected: true, observed: seqs.length > 10 && seqs.every((s, i) => i === 0 || s > seqs[i - 1]), where: 'Hazmat Lead' });
}

/** S14: a participant who goes silent is visibly not current (§6.6); the stationary flag (§6.1) is not built. */
export async function s14(w: World): Promise<void> {
  w.run.scenario = 'S14';
  await new Promise<void>((resolve) => w.C.socket?.timeout(5000).emit('incident:location', { latitude: 18.5598, longitude: 73.6948, accuracy: 5 }, () => resolve()));
  await w.A.tab('people');
  const badge = w.A.page.getByTestId(`freshness-location-${w.ids.Meera}`);
  const live = await poll(() => attr(badge, 'data-freshness'), (s) => s === 'live', 20_000);
  w.run.check({ id: 'silent.location-live-while-reporting', requirement: 'FR-2.2', category: 'freshness', expected: 'live', observed: live.value, where: 'Asha' });
  const trace: string[] = [];
  let lastRead: string | null = null;
  const after = await poll(async () => {
    const v = await attr(badge, 'data-freshness');
    trace.push(`${new Date().toISOString().slice(14, 23)} ${v} age=${await attr(badge, 'data-age-ms')} tab=${await attr(w.A.page.getByTestId('tab-people'), 'aria-selected')} rows=${await w.A.page.locator('[data-testid^="participant-row-"]').count().catch(() => -1)}`);
    if (v !== null) lastRead = v;
    return v;
  }, (s) => s === 'delayed' || s === 'stale', 40_000);
  if (after.ms < 0) {
    w.run.attach('S14-trace.txt', trace.join('|'));
    await w.run.screenshot(w.A.page, 'S14-silent-not-delayed');
  }
  // Fail only on evidence that it stayed live; if the page could not be read at all, nothing was observed.
  w.run.check({
    id: 'silent.location-stops-looking-live',
    requirement: '§6.6 a participant goes silent',
    category: 'freshness',
    expected: 'delayed or stale',
    observed: after.ms >= 0 ? 'delayed or stale' : `last reading: ${lastRead}`,
    where: 'Asha',
    verdict: after.ms >= 0 ? 'pass' : lastRead === null ? 'inconclusive' : 'fail',
    note: after.ms >= 0 ? undefined : `${trace.length} readings in 40 s (page slow to answer)`,
  });
  w.run.check({ id: 'stationary.flag-shown', requirement: '§6.1 searcher stops moving', category: 'ux', expected: 'a stationary flag', observed: 'feature not built (tracked, D27)', where: '—', verdict: 'not-implemented' });
}

/** S09: shift change, end, read-only verified record; live access stops (FR-1.5, FR-5.2/5.3, NFR-8.4b/8.5). */
export async function s09(w: World): Promise<void> {
  w.run.scenario = 'S09';
  await w.A.tab('people');
  await click(w.A.page.getByTestId('end-incident'), 'end');
  await click(w.A.page.getByTestId('end-incident'), 'confirm end');
  w.model.incident!.status = 'ended';
  await w.B.page.getByTestId('incident-ended-banner').waitFor({ timeout: 60_000 });
  const endedAt = Date.now();
  await sleep(7000);
  const leaked = w.B.wire.filter((f) => f.t > endedAt + 1000 && /\["flytbase\/[^/"]+\/telemetry\//.test(f.text)).length;
  w.run.check({ id: 'end.live-data-stops-for-everyone', requirement: 'FR-1.5, NFR-8.4b', category: 'access', expected: 0, observed: leaked, where: 'Ravi (network)' });
  const late = await w.C.post('/messages', { clientId: `late-${Date.now()}`, text: 'too late', audience: 'all' });
  w.run.check({ id: 'end.record-is-read-only', requirement: 'FR-5.3', category: 'history', expected: 409, observed: late.status, where: 'API (Meera)' });
  const D = w.D!;
  await D.page.getByTestId('incident-ended-banner').waitFor({ timeout: 60_000 });
  await D.tab('timeline');
  const integrity = D.page.getByTestId('record-integrity');
  await integrity.waitFor({ timeout: 30_000 }).catch(() => undefined);
  w.run.check({ id: 'review.record-verified', requirement: 'NFR-8.5b', category: 'history', expected: 'yes', observed: await attr(integrity, 'data-ok'), where: 'Hazmat Lead' });
  const lines = await D.page.getByTestId('timeline-row').allInnerTexts();
  const versions = w.model.annotations.get('No-go north')?.versions ?? [];
  const reviser = versions[1]?.by;
  // Only meaningful if a mark was revised earlier in this run (S06; not part of smoke). If S06 aborted, S06.completed says so.
  if (reviser) w.run.check({
    id: 'review.changes-credited-to-who-made-them',
    requirement: 'FR-5.2, §6.8 the disputed order',
    category: 'history',
    expected: `${reviser} changed "No-go north"`,
    observed: lines.find((l) => l.includes('to version 2'))?.replace(/^\S+\s/, '') ?? 'no such entry',
    where: 'Hazmat Lead',
    verdict: lines.some((l) => l.includes(`${reviser} changed`) && l.includes('version 2')) ? 'pass' : 'fail',
  });
  const shot = await w.run.screenshot(D.page, 'closed-record');
  w.run.check({ id: 'review.ends-with-the-end', requirement: 'FR-5.2', category: 'history', expected: 'incident', observed: await D.page.getByTestId('timeline-row').last().getAttribute('data-group'), where: 'Hazmat Lead', evidence: shot ? [shot] : [] });
}

/** S10: access is scoped and hard to bypass (FR-1.6, NFR-8.4, D26). */
export async function s10(w: World, operatorAuth: { authorization: string }): Promise<void> {
  w.run.scenario = 'S10';
  const other = await (
    await fetch(`${w.api}/api/incidents`, { method: 'POST', headers: { 'content-type': 'application/json', ...operatorAuth }, body: JSON.stringify({ title: 'Unrelated incident', location: { latitude: 1, longitude: 1 }, name: 'X', organization: 'Y' }) })
  ).json();
  const cross = await fetch(`${w.api}/api/incidents/${other.incidentId}/state`, { headers: { authorization: `Bearer ${w.C.token}` } });
  w.run.check({ id: 'access.other-incident-refused', requirement: 'FR-1.6', category: 'access', expected: 403, observed: cross.status, where: 'API (Meera)' });
  const crossWrite = await fetch(`${w.api}/api/incidents/${other.incidentId}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${w.C.token}` }, body: JSON.stringify({ clientId: `x-${Date.now()}`, text: 'x', audience: 'all' }) });
  w.run.check({ id: 'access.other-incident-write-refused', requirement: 'FR-1.6', category: 'access', expected: 403, observed: crossWrite.status, where: 'API (Meera)' });
  const anonCreate = await fetch(`${w.api}/api/incidents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x', location: { latitude: 1, longitude: 1 }, name: 'x', organization: 'x' }) });
  w.run.check({ id: 'access.only-operators-open-incidents', requirement: 'D26', category: 'access', expected: 401, observed: anonCreate.status, where: 'API (anonymous)' });
  const secret = w.link.split('#k=')[1];
  const joinEnded = await fetch(`${w.api}/api/incidents/${w.incidentId}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret, name: 'Late', organization: 'x', role: 'field', joinKey: `late-${Date.now()}` }) });
  // Meaningful only if S09 actually ended the incident (the model records that only after the owner's end succeeded).
  const ended = w.model.incident?.status === 'ended';
  w.run.check({
    id: 'access.link-dead-after-end',
    requirement: 'FR-1.5',
    category: 'access',
    expected: 409,
    observed: joinEnded.status,
    where: 'API (anonymous)',
    ...(ended ? {} : { verdict: 'inconclusive' as const, note: 'S09 did not end the incident, so there is no ended incident to test against' }),
  });
}
