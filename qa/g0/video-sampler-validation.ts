/**
 * G0: validate video-frame sampling against the UNTOUCHED starter cockpit (pristine worktree on :5173/:4000,
 * MediaMTX in Docker). Ground truth for "the stream is frozen" = the starter's own video-freeze fault, applied by us.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDir } from '../src/evidence';
import { chromium, type Page } from 'playwright';
import { hamming, startVideoSampler, summarise, takeVideoSamples, type VideoSample } from '../src/probes/video-sampler';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = runDir('g0/video-sampler');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = async (method: string, path: string, body?: unknown) =>
  (await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).json();

const results: Record<string, unknown> = {};
const checks: Array<{ id: string; pass: boolean; detail: unknown }> = [];
const check = (id: string, pass: boolean, detail: unknown) => {
  checks.push({ id, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

async function openCockpit(page: Page) {
  await page.goto(`${APP}/`, { waitUntil: 'commit', timeout: 120_000 });
  await page.getByTestId('video-state').waitFor({ timeout: 120_000 });
  // Wait for the stream to actually present frames before measuring anything.
  await startVideoSampler(page);
  const start = Date.now();
  for (;;) {
    const s = await takeVideoSamples(page);
    if (s.some((x) => (x.presented ?? 0) > 10)) break;
    if (Date.now() - start > 90_000) throw new Error('video never started presenting frames');
    await sleep(500);
  }
}

/** Pairs samples from two pages that were taken within 150 ms of each other. */
function pairDistances(a: VideoSample[], b: VideoSample[]): number[] {
  const out: number[] = [];
  for (const x of a) {
    const y = b.reduce<VideoSample | null>((best, s) => (!best || Math.abs(s.t - x.t) < Math.abs(best.t - x.t) ? s : best), null);
    if (y && x.hash && y.hash && Math.abs(y.t - x.t) <= 150) out.push(hamming(x.hash, y.hash));
  }
  return out.sort((p, q) => p - q);
}
const stats = (d: number[]) => ({ n: d.length, min: d[0], p50: d[Math.floor(d.length / 2)], max: d.at(-1) });

const writeResults = () =>
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), target: 'pristine starter 16db625', checks, results }, null, 2));
/** Screenshots are evidence, not checks: a slow machine must not lose the results. */
const shot = (page: Page, name: string) => page.screenshot({ path: join(OUT, name), timeout: 15_000 }).catch(() => console.log(`screenshot ${name} skipped (timeout)`));

async function main() {
  await call('DELETE', '/api/control/fault');
  for (const id of ['drone-1', 'drone-2']) await call('POST', '/api/control/video', { action: 'start', deviceId: id }); // only the streams G0 needs: the laptop cannot sustain four

  const browser = await chromium.launch();
  const viewerA = await (await browser.newContext({ viewport: { width: 640, height: 420 } })).newPage();
  await openCockpit(viewerA);

  // 1. Live baseline on drone-1 (the starter selects the first drone).
  await takeVideoSamples(viewerA);
  await sleep(8000);
  const live = await takeVideoSamples(viewerA);
  const liveSum = summarise(live);
  results.live = liveSum;
  check('live.frames-arrive', liveSum.framesPresented > 50, { framesPresentedIn8s: liveSum.framesPresented });
  check('live.content-changes', liveSum.changeRate > 0.3, { changeRate: liveSum.changeRate, distinct: liveSum.distinctHashes });
  check('live.readable', liveSum.readErrors === 0 && live.every((s) => s.srcKind === 'mediastream'), { readErrors: liveSum.readErrors });
  await shot(viewerA, '1-live.png');

  // 2. Frozen: the starter removes the stream path for 10 s. When do the signals stop, and what does the UI claim?
  const faultAt = Date.now();
  await call('POST', '/api/control/fault', { kind: 'video-freeze', deviceId: 'drone-1', seconds: 10 });
  await sleep(16_000);
  const frozen = await takeVideoSamples(viewerA);
  const firstStill = frozen.findIndex((s, i) => i > 0 && s.presented === frozen[i - 1].presented && s.hash === frozen[i - 1].hash);
  const stillFrom = firstStill > 0 ? frozen[firstStill - 1].t : null;
  // Samples where frames had stopped for > 1 s but the UI still said "live".
  let lastAdvance = faultAt;
  const liveWhileFrozen: number[] = [];
  for (let i = 1; i < frozen.length; i++) {
    if (frozen[i].presented !== frozen[i - 1].presented) lastAdvance = frozen[i].t;
    if (frozen[i].t - lastAdvance > 1000 && frozen[i].label === 'live') liveWhileFrozen.push(frozen[i].t - lastAdvance);
  }
  const resumed = frozen.findIndex((s, i) => i > firstStill && firstStill > 0 && s.presented !== frozen[i - 1].presented && s.t > faultAt + 10_000);
  const frozenSum = summarise(frozen);
  results.freeze = {
    detectedStillAfterMs: stillFrom ? stillFrom - faultAt : null,
    longestStillMs: frozenSum.longestStillMs,
    labels: frozenSum.labels,
    starterLabelSaidLiveWhileFrozenMs: liveWhileFrozen.length ? Math.max(...liveWhileFrozen) : 0,
    resumedAfterFaultMs: resumed > 0 ? frozen[resumed].t - faultAt : null,
  };
  check('freeze.detected', frozenSum.longestStillMs >= 3000, results.freeze);
  check('freeze.recovery-seen', resumed > 0, { resumedAfterFaultMs: results.freeze && (results.freeze as { resumedAfterFaultMs: number | null }).resumedAfterFaultMs });

  // 3. Identity across two independent viewers: same drone → close hashes; different drone → far.
  const viewerB = await (await browser.newContext({ viewport: { width: 640, height: 420 } })).newPage();
  await openCockpit(viewerB);
  await sleep(3000);
  await takeVideoSamples(viewerA);
  await takeVideoSamples(viewerB);
  await sleep(6000);
  const sameA = await takeVideoSamples(viewerA);
  const sameB = await takeVideoSamples(viewerB);
  const same = pairDistances(sameA, sameB);

  await viewerB.getByTestId('device-row-drone-2').click();
  // Wait until B presents frames from the new stream.
  const switchAt = Date.now();
  await sleep(1000);
  for (;;) {
    const s = await takeVideoSamples(viewerB);
    if (s.filter((x) => x.label === 'live').length >= 4) break;
    if (Date.now() - switchAt > 60_000) break;
    await sleep(500);
  }
  results.switchToLiveMs = Date.now() - switchAt;
  await takeVideoSamples(viewerA);
  await sleep(6000);
  const diffA = await takeVideoSamples(viewerA);
  const diffB = await takeVideoSamples(viewerB);
  const diff = pairDistances(diffA, diffB);
  const within = live.slice(1).map((s, i) => (s.hash && live[i].hash ? hamming(s.hash, live[i].hash) : 0)).sort((p, q) => p - q);
  results.identity = { sameDrone: stats(same), differentDrones: stats(diff), withinStreamConsecutive: stats(within), hashBits: 144 };
  check('identity.same-drone-close', same.length > 5 && same[Math.floor(same.length / 2)] <= 20, results.identity);
  check('identity.switch-changes-content', diff.length > 5 && (same.at(-1) ?? 0) < diff[0], {
    sameMax: same.at(-1),
    differentMin: diff[0],
    separated: (same.at(-1) ?? 0) < diff[0],
  });
  await shot(viewerB, '3-viewerB-drone-2.png');

  // 4. Stutter (3 fps re-encode): frames still arrive, but far slower than baseline.
  await call('POST', '/api/control/fault', { kind: 'video-stutter', deviceId: 'drone-1' });
  await sleep(6000);
  await takeVideoSamples(viewerA);
  await sleep(6000);
  const stutter = summarise(await takeVideoSamples(viewerA));
  await call('DELETE', '/api/control/fault');
  const baseFps = liveSum.framesPresented / 8;
  const stutterFps = stutter.framesPresented / 6;
  results.stutter = { baselineFps: +baseFps.toFixed(1), stutterFps: +stutterFps.toFixed(1), labels: stutter.labels };
  check('stutter.rate-drop-visible', stutterFps > 0 && stutterFps < baseFps / 3, results.stutter);

  await browser.close();
}

main()
  .then(() => {
    writeResults();
    const failed = checks.filter((c) => !c.pass).length;
    console.log(`${checks.length - failed}/${checks.length} checks passed`);
    process.exit(failed ? 1 : 0);
  })
  .catch(async (e) => {
    console.error(e);
    results.crash = String(e?.message ?? e);
    writeResults();
    await call('DELETE', '/api/control/fault').catch(() => undefined);
    process.exit(2);
  });
