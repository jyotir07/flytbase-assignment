/**
 * M2 exit gate (no video; see m2-video.ts). Two browser contexts, owner and responder, each with a mocked
 * geolocation. Every check compares what a user sees with an independent source: the simulator snapshot,
 * the positions the harness itself gave each browser, or the harness's own actions.
 *
 *   QA_OPERATOR_KEY=... npm run demo:m2 -w qa      (stack running with the matching OPERATOR_KEYS)
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright';
import { runDir } from '../src/evidence';
import { operatorAuthHeader, signInOperatorUi } from '../src/operator';
import { bearingDeg, distanceM, headingDiff, installMapProbe, readScene, type SceneEntity } from '../src/probes/map-probe';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = runDir('m2');
const OWNER_AT = { latitude: 18.562, longitude: 73.695 };
const RESPONDER_AT = { latitude: 18.5605, longitude: 73.6935 };
const MOVED_TO = { latitude: 18.563, longitude: 73.696 };

const checks: Array<{ id: string; expected: unknown; observed: unknown; pass: boolean }> = [];
const log: string[] = [];
const note = (m: string) => {
  log.push(`${new Date().toISOString()} ${m}`);
  console.log(m);
};
const check = (id: string, expected: unknown, observed: unknown) => {
  const pass = JSON.stringify(expected) === JSON.stringify(observed);
  checks.push({ id, expected, observed, pass });
  note(`${pass ? 'PASS' : 'FAIL'} ${id}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs: number): Promise<{ value: T; ms: number }> {
  const start = Date.now();
  let value = await fn();
  while (!ok(value) && Date.now() - start < timeoutMs) {
    await sleep(250);
    value = await fn();
  }
  return { value, ms: ok(value) ? Date.now() - start : -1 };
}

let op: { authorization: string };
const clickLatencyMs: Record<string, number> = {};
/**
 * Two software-rendered maps saturate this laptop's CPU, and Playwright's actionability checks wait on the page.
 * Clicks get a long timeout and their latency is recorded, so slowness is evidence, not a hidden flake.
 */
async function timedClick(target: Locator, label: string) {
  const start = Date.now();
  await target.click({ timeout: 120_000 });
  clickLatencyMs[label] = Date.now() - start;
}
/** Drones added by an earlier (possibly crashed) run would change the device list; keep the starter's four. */
async function removeAddedDrones() {
  const drones = Object.keys((await control('GET', '/state')).drones ?? {});
  for (const id of drones) if (!/^drone-[1-4]$/.test(id)) await control('DELETE', `/drones/${id}`);
}
const control = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${API}/api/control${path}`, { method, headers: { 'content-type': 'application/json', ...op }, body: body === undefined ? undefined : JSON.stringify(body) });
  return res.json();
};
const truth = async () => (await control('GET', '/state')).drones as Record<string, { status: string; latitude: number; longitude: number; heading: number; battery: number }>;
const entity = async (page: Page, id: string): Promise<SceneEntity | undefined> => (await readScene(page)).entities.find((e) => e.id === id);
const freshness = (page: Page, source: string) => page.getByTestId(`freshness-${source}`).getAttribute('data-freshness').catch(() => null);
const metres = (e: SceneEntity | undefined, at: { latitude: number; longitude: number }) =>
  e?.lat == null || e.lon == null ? null : +distanceM({ lat: e.lat, lon: e.lon }, { lat: at.latitude, lon: at.longitude }).toFixed(2);

async function main() {
  op = await operatorAuthHeader(API);
  await control('DELETE', '/fault');
  await removeAddedDrones();
  await control('POST', '/sim', { action: 'reset' });
  await control('POST', '/sim', { action: 'start', speed: 1 });

  const browser = await chromium.launch();
  const newContext = async (at: { latitude: number; longitude: number }) => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 720 }, geolocation: at, permissions: ['geolocation'] });
    await installMapProbe(ctx);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => r.status() >= 400 && !/api\.cesium\.com\/v1\/assets\/1\/endpoint/.test(r.url()) && errors.push(`${r.status()} ${r.url().split('?')[0]}`));
    return { ctx, page, errors };
  };
  const A = await newContext(OWNER_AT);
  const B = await newContext(RESPONDER_AT);

  // 1. Owner signs in as operator and opens the incident; responder joins with the link only.
  await signInOperatorUi(A.page, APP);
  await A.page.goto(`${APP}/incidents/new`, { waitUntil: 'commit', timeout: 120_000 });
  await A.page.getByTestId('create-title').fill('M2 gate incident');
  await A.page.getByTestId('create-name').fill('Asha');
  await A.page.getByTestId('create-org').fill('Site Ops');
  await A.page.getByTestId('create-submit').click();
  await A.page.getByTestId('participant-list').waitFor({ timeout: 120_000 });
  const created = { latitude: 18.5613, longitude: 73.6944 };
  const link = await A.page.getByTestId('join-link').inputValue();
  await B.page.goto(link, { waitUntil: 'commit', timeout: 120_000 });
  await B.page.getByTestId('join-name').fill('Ravi');
  await B.page.getByTestId('join-org').fill('Fire Dept');
  await B.page.getByTestId('join-submit').click();
  await B.page.getByTestId('participant-list').waitFor({ timeout: 120_000 });

  // 2. FR-2.1: status and running time.
  const e1 = await A.page.getByTestId('incident-elapsed').innerText();
  await sleep(2500);
  const e2 = await A.page.getByTestId('incident-elapsed').innerText();
  check('elapsed.shown-and-advancing', true, /^running \d+:\d\d:\d\d$/.test(e1) && e2 !== e1);

  // 3. FR-2.2 / 2.4: each sees the other at the position the harness gave that browser, and the incident marker.
  const rowId = async (page: Page, name: string) =>
    (await page.locator(`[data-testid^="participant-row-"][data-name="${name}"]`).getAttribute('data-testid'))!.replace('participant-row-', '');
  const ravi = await rowId(A.page, 'Ravi');
  const asha = await rowId(B.page, 'Asha');
  const seenB = await poll(() => entity(A.page, `ov:p:${ravi}`), (e) => !!e, 45_000);
  check('location.owner-sees-responder-at-true-position', true, (metres(seenB.value, RESPONDER_AT) ?? Infinity) < 1);
  const seenA = await poll(() => entity(B.page, `ov:p:${asha}`), (e) => !!e, 45_000);
  check('location.responder-sees-owner-at-true-position', true, (metres(seenA.value, OWNER_AT) ?? Infinity) < 1);
  check('location.responder-badge-live-for-owner', 'live', (await poll(() => freshness(A.page, `location-${ravi}`), (s) => s === 'live', 15_000)).value);
  const incB = await entity(B.page, 'ov:incident');
  check('incident.marker-at-incident-location', true, (metres(incB, created) ?? Infinity) < 1);
  note(`markers: responder ${metres(seenB.value, RESPONDER_AT)} m, owner ${metres(seenA.value, OWNER_AT)} m, incident ${metres(incB, created)} m from truth`);

  // 4. FR-2.4: the owner moves the incident; the responder's map follows.
  await A.page.getByTestId('relocate-lat').fill(String(MOVED_TO.latitude));
  await A.page.getByTestId('relocate-lon').fill(String(MOVED_TO.longitude));
  await A.page.getByTestId('relocate-submit').click();
  const moved = await poll(() => entity(B.page, 'ov:incident'), (e) => (metres(e, MOVED_TO) ?? Infinity) < 1, 15_000);
  check('incident.relocation-reaches-responder', true, moved.ms >= 0);
  check('incident.responder-has-no-owner-controls', 0, await B.page.getByTestId('owner-panel').count());

  // 5. FR-3.2 + §8.1: drone card freshness, live normally, never live under a 3.5 s delivery delay, ordered.
  await timedClick(A.page.getByTestId('device-row-drone-1'), 'select drone-1');
  const livePos = await poll(() => freshness(A.page, 'position'), (s) => s === 'live', 20_000);
  check('card.position-live-normally', 'live', livePos.value);
  check('card.telemetry-live-normally', 'live', (await poll(() => freshness(A.page, 'telemetry'), (s) => s === 'live', 20_000)).value);
  await control('POST', '/fault', { kind: 'socket-delay', value: 3500, seconds: 30 });
  await sleep(4000);
  const samples: Array<{ state: string | null; ts: number }> = [];
  for (let i = 0; i < 28; i++) {
    const el = A.page.getByTestId('freshness-position');
    samples.push({ state: await el.getAttribute('data-freshness'), ts: Number(await el.getAttribute('data-source-ts')) });
    await sleep(250);
  }
  const states = samples.reduce<Record<string, number>>((m, s) => ((m[s.state ?? 'none'] = (m[s.state ?? 'none'] ?? 0) + 1), m), {});
  check('delay.position-never-live-while-3.5s-behind', 0, states.live ?? 0);
  check('delay.displayed-position-never-goes-back-in-time', true, samples.every((s, i) => i === 0 || s.ts >= samples[i - 1].ts));
  note(`position freshness under socket-delay 3500 ms: ${JSON.stringify(states)}`);
  await control('DELETE', '/fault');
  check('delay.recovers-to-live', 'live', (await poll(() => freshness(A.page, 'position'), (s) => s === 'live', 20_000)).value);

  // 6. FR-3.3: drones reporting a different schema render without breaking.
  const ext = (await control('POST', '/drones', { name: 'Scout X', profile: 'extended' })).drone.id as string;
  const min = (await control('POST', '/drones', { name: 'Scout M', profile: 'minimal' })).drone.id as string;
  await timedClick(A.page.getByTestId(`device-row-${ext}`), 'select extended drone');
  const extraMode = await poll(() => A.page.getByTestId('extra-payload.camera_mode').innerText().catch(() => null), (t) => t !== null, 20_000);
  check('schema.unknown-attribute-rendered', 'standby', extraMode.value);
  check('schema.unknown-field-of-known-attribute-rendered', '212', await A.page.getByTestId('extra-battery.cycle_count').innerText().catch(() => null));
  await timedClick(A.page.getByTestId(`device-row-${min}`), 'select minimal drone');
  check('schema.missing-attribute-shown-unavailable', 'Unavailable', (await poll(() => A.page.getByTestId('telemetry-heading').innerText(), (t) => t === 'Unavailable', 10_000)).value);
  check('schema.reported-values-still-shown', true, /\d+ %/.test(await A.page.getByTestId('telemetry-battery').innerText()));
  await control('DELETE', `/drones/${ext}`);
  await control('DELETE', `/drones/${min}`);

  // 7. FR-2.3 "what it is seeing": the view cone points where the simulator says the drone is heading (world paused).
  await timedClick(A.page.getByTestId('device-row-drone-1'), 'reselect drone-1');
  await control('POST', '/command', { deviceId: 'drone-1', type: 'takeoff' });
  await poll(truth, (t) => t['drone-1'].status === 'in_flight', 30_000);
  await sleep(3000);
  await control('POST', '/sim', { action: 'stop' });
  await sleep(2500);
  const t = (await truth())['drone-1'];
  const cone = await entity(A.page, 'view:drone-1');
  const drone = await entity(A.page, 'drone-1');
  const v = cone?.polygon;
  const coneBearing = v && v.length >= 3 ? bearingDeg({ lat: v[0].lat, lon: v[0].lon }, { lat: (v[1].lat + v[2].lat) / 2, lon: (v[1].lon + v[2].lon) / 2 }) : null;
  check('cone.points-along-true-heading', true, coneBearing !== null && headingDiff(coneBearing, t.heading) < 3);
  check('cone.apex-at-drone', true, !!v && !!drone && distanceM({ lat: v[0].lat, lon: v[0].lon }, { lat: drone.lat!, lon: drone.lon! }) < 1);
  check('drone.rendered-at-true-position', true, (metres(drone, { latitude: t.latitude, longitude: t.longitude }) ?? Infinity) < 0.5);
  note(`cone bearing ${coneBearing?.toFixed(1)}°, simulator heading ${t.heading}°`);

  // 8. §6.6: low battery warns that this drone's view will end. Simulated time runs 60x to reach 20 %.
  await control('POST', '/sim', { action: 'start', speed: 60 });
  await poll(truth, (s) => s['drone-1'].battery <= 19, 60_000);
  const warn = await poll(() => A.page.getByTestId('drone-warnings').innerText().catch(() => ''), (w) => /Low battery|Critical battery/.test(w), 15_000);
  check('battery.card-warns-view-ending', true, warn.ms >= 0);
  check('battery.video-tile-warns-view-ending', true, await A.page.getByTestId('video-view-ending').isVisible().catch(() => false));
  await control('POST', '/sim', { action: 'reset' });
  await control('POST', '/sim', { action: 'start', speed: 1 });

  // 9. §6.7 shift change: ownership moves to the responder; management follows it.
  await A.page.getByTestId('transfer-select').selectOption(ravi);
  await A.page.getByTestId('transfer-submit').click();
  await A.page.getByTestId('transfer-submit').click();
  check('transfer.new-owner-gets-controls', true, (await poll(() => B.page.getByTestId('owner-panel').count(), (n) => n === 1, 15_000)).ms >= 0);
  check('transfer.old-owner-loses-controls', 0, (await poll(() => A.page.getByTestId('owner-panel').count(), (n) => n === 0, 15_000)).value);
  check('transfer.end-button-moves', [0, 1], [await A.page.getByTestId('end-incident').count(), await B.page.getByTestId('end-incident').count()]);

  // 10. D26: only operators open incidents; the responder's browser cannot.
  const probe = await B.ctx.newPage();
  await probe.goto(`${APP}/incidents/new`, { waitUntil: 'commit', timeout: 60_000 });
  // isVisible() does not wait; wait for the rendered state explicitly.
  const told = await probe.getByTestId('operator-required').waitFor({ state: 'visible', timeout: 60_000 }).then(() => true, () => false);
  check('create.responder-browser-told-operator-required', true, told);
  await probe.close();
  const anon = await fetch(`${API}/api/incidents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x', location: created, name: 'x', organization: 'x' }) });
  check('create.api-without-operator-refused', 401, anon.status);

  await A.page.screenshot({ path: join(OUT, 'owner.png'), timeout: 15_000 }).catch(() => undefined);
  await B.page.screenshot({ path: join(OUT, 'responder-now-owner.png'), timeout: 15_000 }).catch(() => undefined);
  check('browser.no-unexpected-errors', [], [...A.errors.map((e) => `A ${e}`), ...B.errors.map((e) => `B ${e}`)]);
  await browser.close();
}

main()
  .then(() => {
    writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), clickLatencyMs, checks, log }, null, 2));
    console.log(`click latency (ms): ${JSON.stringify(clickLatencyMs)}`);
    const failed = checks.filter((c) => !c.pass).length;
    console.log(`${checks.length - failed}/${checks.length} checks passed`);
    process.exit(failed ? 1 : 0);
  })
  .catch(async (e) => {
    console.error(e);
    writeFileSync(join(OUT, 'results.json'), JSON.stringify({ crash: String(e?.stack ?? e), clickLatencyMs, checks, log }, null, 2));
    await fetch(`${API}/api/control/fault`, { method: 'DELETE', headers: op }).catch(() => undefined);
    await removeAddedDrones().catch(() => undefined);
    process.exit(2);
  });
