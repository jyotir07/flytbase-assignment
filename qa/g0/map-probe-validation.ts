/**
 * G0: validate the map scene probe against the UNTOUCHED starter cockpit (run the pristine worktree on :5173/:4000).
 * Truth = simulator snapshot (/api/control/state), which does not pass through the frontend.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDir } from '../src/evidence';
import { chromium } from 'playwright';
import { distanceM, installMapProbe, readScene, type SceneReading } from '../src/probes/map-probe';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = runDir('g0/map-probe');

interface Drone { id: string; status: string; latitude: number; longitude: number; height: number }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const api = async (path: string, body?: unknown) =>
  (await fetch(`${API}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const truth = async (): Promise<Record<string, Drone>> => (await api('/api/control/state')).drones;

const results: Record<string, unknown> = {};
const checks: Array<{ id: string; pass: boolean; detail: unknown }> = [];
const check = (id: string, pass: boolean, detail: unknown) => {
  checks.push({ id, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

/** Per drone: horizontal error vs truth, and height relative to its own dock entity vs truth height. */
function compare(scene: SceneReading, t: Record<string, Drone>) {
  const byId = new Map(scene.entities.map((e) => [e.id, e]));
  return Object.values(t).map((d) => {
    const e = byId.get(d.id);
    const dock = byId.get(d.id.replace('drone', 'dock'));
    if (!e || e.lat === null || e.lon === null) return { id: d.id, missing: true };
    return {
      id: d.id,
      status: d.status,
      horizontalErrM: +distanceM({ lat: e.lat, lon: e.lon }, { lat: d.latitude, lon: d.longitude }).toFixed(3),
      relHeightErrM: dock?.height != null && e.height != null ? +(e.height - dock.height - d.height).toFixed(3) : null,
      inView: e.inView,
    };
  });
}

async function main() {
  await api('/api/control/sim', { action: 'reset' });
  await api('/api/control/sim', { action: 'start' });

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const install = await installMapProbe(ctx);
  const page = await ctx.newPage();
  await page.goto(`${APP}/`, { waitUntil: 'commit', timeout: 120_000 });
  await page.getByTestId('map-canvas').waitFor({ timeout: 120_000 });

  // 1. Hook installs and sees the app's viewer with all devices.
  let scene = await readScene(page);
  for (let i = 0; i < 60 && scene.entities.filter((e) => /^(drone|dock)-\d+$/.test(e.id)).length < 8; i++) {
    await sleep(1000);
    scene = await readScene(page);
  }
  results.install = install;
  check('probe.installed', !!install.patched && !install.error && (await page.evaluate(() => (globalThis as any).__mapProbeInstalled === true)), install); // eslint-disable-line @typescript-eslint/no-explicit-any
  check('probe.sees-viewer', scene.viewers === 1, { viewers: scene.viewers });
  check('probe.sees-devices', scene.entities.filter((e) => /^(drone|dock)-\d+$/.test(e.id)).length === 8, scene.entities.map((e) => e.id));

  // 2. Exact check with the world paused: two drones airborne, then stop the simulator.
  await api('/api/control/command', { deviceId: 'drone-1', type: 'takeoff' });
  await api('/api/control/command', { deviceId: 'drone-2', type: 'takeoff' });
  await sleep(16_000);
  await api('/api/control/sim', { action: 'stop' });
  // Wait until the rendered scene stops changing (last published sample has been applied).
  let prev = '';
  for (let i = 0; i < 20; i++) {
    await sleep(700);
    scene = await readScene(page);
    const sig = JSON.stringify(scene.entities.filter((e) => e.id.startsWith('drone-')).map((e) => [e.lat, e.lon, e.height]));
    if (sig === prev) break;
    prev = sig;
  }
  const paused = compare(scene, await truth());
  results.paused = paused;
  const maxH = Math.max(...paused.map((p) => ('horizontalErrM' in p ? p.horizontalErrM! : Infinity)));
  const maxV = Math.max(...paused.map((p) => ('relHeightErrM' in p && p.relHeightErrM != null ? Math.abs(p.relHeightErrM) : Infinity)));
  check('paused.horizontal-exact', maxH < 0.5, { maxHorizontalErrM: maxH, perDrone: paused });
  check('paused.relative-height-exact', maxV < 0.5, { maxRelHeightErrM: maxV });
  await page.screenshot({ path: join(OUT, 'paused.png') });

  // 3. Sensitivity (negative control): the probe must clearly disagree with a deliberately stale truth.
  const staleTruth = await truth();
  await api('/api/control/sim', { action: 'start' });
  await sleep(4000);
  scene = await readScene(page);
  const vsStale = compare(scene, staleTruth).filter((p) => 'status' in p && p.status === 'in_flight');
  const vsFresh = compare(scene, await truth()).filter((p) => 'status' in p && p.status === 'in_flight');
  results.sensitivity = { vsStale, vsFresh };
  check(
    'sensitivity.detects-4s-stale-position',
    vsStale.every((p) => 'horizontalErrM' in p && p.horizontalErrM! > 20),
    { vsStale: vsStale.map((p) => ('horizontalErrM' in p ? p.horizontalErrM : null)), note: 'drones fly 10 m/s; 4 s stale ≈ 40 m' }
  );

  // 4. Moving: measured, not asserted exact. Error should be bounded by speed × (publish interval + delivery).
  const moving: number[] = [];
  for (let i = 0; i < 10; i++) {
    const [s, t] = await Promise.all([readScene(page), truth()]);
    for (const p of compare(s, t)) if ('status' in p && p.status === 'in_flight') moving.push(p.horizontalErrM!);
    await sleep(700);
  }
  moving.sort((a, b) => a - b);
  results.moving = { samples: moving.length, p50: moving[Math.floor(moving.length / 2)], max: moving.at(-1) };
  check('moving.bounded', (moving.at(-1) ?? Infinity) < 15, results.moving);

  // 5. Screen projection and the assets the scene references.
  const drones = scene.entities.filter((e) => /^(drone|dock)-\d+$/.test(e.id));
  results.projection = drones.map((e) => ({ id: e.id, screen: e.screen, inView: e.inView }));
  check('projection.devices-on-screen', drones.every((e) => e.inView), results.projection);
  const assets = [...new Set(drones.flatMap((e) => [e.billboardImage, e.modelUri]).filter((u): u is string => !!u && u.startsWith('http')))];
  const assetStatus = await Promise.all(
    assets.map(async (u) => {
      const r = await fetch(new URL(u, APP));
      return { url: u.replace(APP, ''), status: r.status, type: r.headers.get('content-type') };
    })
  );
  results.assets = assetStatus;
  check('assets.resolve-to-real-files', assetStatus.every((a) => a.status === 200 && !/text\/html/.test(a.type ?? '')), assetStatus);
  await page.screenshot({ path: join(OUT, 'moving.png') });

  // 6. Cost.
  const reads: number[] = [];
  for (let i = 0; i < 10; i++) reads.push((await readScene(page)).readMs);
  const fps = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let n = 0;
        const start = performance.now();
        const tick = () => (performance.now() - start < 3000 ? (n++, requestAnimationFrame(tick)) : resolve(n / 3));
        requestAnimationFrame(tick);
      })
  );
  const heapMB = await page.evaluate(() => Math.round(((performance as any).memory?.usedJSHeapSize ?? 0) / 1e6)); // eslint-disable-line @typescript-eslint/no-explicit-any
  results.cost = { readSceneMs: { median: reads.sort((a, b) => a - b)[5], max: reads.at(-1) }, animationFramesPerSec: +fps.toFixed(1), jsHeapMB: heapMB };
  console.log('cost', JSON.stringify(results.cost));

  await api('/api/control/sim', { action: 'reset' });
  await api('/api/control/sim', { action: 'start' });
  await browser.close();
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), target: 'pristine starter 16db625', checks, results }, null, 2));
  const failed = checks.filter((c) => !c.pass).length;
  console.log(`${checks.length - failed}/${checks.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
