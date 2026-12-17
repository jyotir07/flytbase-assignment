/**
 * Diagnostic for the map lag seen in S07: while one responder is offline, does the owner's drone position arrive
 * late (delivery: wire lag grows) or arrive on time but render late (map error grows with wire lag flat)?
 * Phases: 20 s normal, 15 s with the responder's browser offline, 15 s after.
 *
 *   QA_OPERATOR_KEY=<key> npx tsx g0/offline-lag-probe.ts
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { io } from 'socket.io-client';
import { distanceM, readScene } from '../src/probes/map-probe';
import { BrowserActor, Oracle } from '../src/harness/actors';
import { Run, poll, sleep } from '../src/harness/core';
import { setup } from '../src/harness/scenarios';
import { operatorAuthHeader } from '../src/operator';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';

/** Newest drone-1 position frame on this actor's wire: arrival time minus source time. */
function wireLag(a: BrowserActor): { lagMs: number; ageMs: number } | null {
  for (let i = a.wire.length - 1; i >= 0; i--) {
    const f = a.wire[i];
    if (!f.text.includes('drone-1/telemetry/global_position') && !(f.text.includes('drone-1') && f.text.includes('global_position'))) continue;
    const ts = /"timestamp":(\d+)/.exec(f.text);
    if (!ts) continue;
    return { lagMs: f.t - Number(ts[1]), ageMs: Date.now() - f.t };
  }
  return null;
}

async function main() {
  const run = new Run('offline-lag-probe', 1);
  const browser = () => chromium.launch();
  const auth = await operatorAuthHeader(API);
  const oracle = new Oracle(API, auth);
  const w = await setup({ run, browser, app: APP, api: API, operatorKey: process.env.QA_OPERATOR_KEY!, oracle });
  await w.B.join(w.link);
  await oracle.control('POST', '/command', { deviceId: 'drone-1', type: 'takeoff' });
  await poll(async () => (await oracle.state()).drones['drone-1']?.status, (s) => s === 'in_flight', 30_000);
  await sleep(4000);

  // Control: a plain Node client (no browser) on the same drone topic. Its lag isolates backend from browser.
  const topic = /\["([^"]*drone-1[^"]*global_position)"/.exec(w.A.wire.map((f) => f.text).reverse().find((t) => t.includes('global_position') && t.includes('drone-1')) ?? '')?.[1];
  if (!topic) throw new Error('no drone-1 position topic seen on the wire');
  let ctl: { lagMs: number; at: number } | null = null;
  const node = io(`${API}/`, { auth: { operatorToken: auth.authorization.replace(/^Bearer /, '') }, transports: ['websocket'] });
  node.on('connect', () => node.emit('Subscribe', { topic }));
  node.on(topic, (payload: { timestamp?: number }) => {
    if (typeof payload?.timestamp === 'number') ctl = { lagMs: Date.now() - payload.timestamp, at: Date.now() };
  });
  await sleep(3000);

  const rows: string[] = ['phase,tMs,wireLagMs,lastFrameAgeMs,mapErrM,readMs,nodeLagMs'];
  const t0 = Date.now();
  const sample = async (phase: string) => {
    const start = Date.now();
    const [truth, scene] = await Promise.all([oracle.state(), readScene(w.A.page)]);
    const readMs = Date.now() - start;
    const e = scene.entities.find((x) => x.id === 'drone-1');
    const d = truth.drones['drone-1'];
    const err = e && e.lat !== null && e.lon !== null ? distanceM({ lat: e.lat, lon: e.lon }, { lat: d.latitude, lon: d.longitude }).toFixed(1) : 'na';
    const wl = wireLag(w.A);
    const c = ctl as { lagMs: number } | null;
    rows.push(`${phase},${Date.now() - t0},${wl?.lagMs ?? 'na'},${wl?.ageMs ?? 'na'},${err},${readMs},${c?.lagMs ?? 'na'}`);
  };
  const phase = async (name: string, ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await sample(name);
      await sleep(250);
    }
  };
  await phase('normal', 20_000);
  await w.B.ctx.setOffline(true);
  await phase('responder-offline', 15_000);
  await w.B.ctx.setOffline(false);
  await phase('after', 15_000);
  node.close();
  for (const a of [w.A, w.B]) await a.close();

  const out = join(run.dir, 'offline-lag.csv');
  writeFileSync(out, rows.join('\n'));
  const stats = (p: string, col: number) => {
    const v = rows.filter((r) => r.startsWith(`${p},`)).map((r) => Number(r.split(',')[col])).filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
    return v.length ? `p50 ${v[Math.floor(v.length / 2)]} p95 ${v[Math.floor(v.length * 0.95)]} max ${v[v.length - 1]} (n=${v.length})` : 'no data';
  };
  for (const p of ['normal', 'responder-offline', 'after']) {
    console.log(`${p.padEnd(18)} wireLagMs ${stats(p, 2)} | lastFrameAgeMs ${stats(p, 3)} | mapErrM ${stats(p, 4)} | readMs ${stats(p, 5)} | NODE lagMs ${stats(p, 6)}`);
  }
  console.log(`csv: ${out}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
