/**
 * G0 (part 2): video identity across drones, slow-video (stutter) detection, the classifier's frozen verdict,
 * and starvation → inconclusive. Run against the UNTOUCHED starter (pristine worktree on :5173/:4000, MediaMTX).
 *
 * Budget: one map page (starter cockpit, 640x420) + one bare reference page; only the drone-1 and drone-2 streams.
 * Every window is classified first: a window the sampler could not resolve is reported inconclusive, never passed.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDir } from '../src/evidence';
import { chromium, type Page } from 'playwright';
import { openReferenceViewer, referenceTargets } from '../src/probes/reference-viewer';
import { DEFAULT_CLASSIFY, classify, hamming, startVideoSampler, takeVideoSamples, type Classification, type VideoSample } from '../src/probes/video-sampler';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const WHEP = process.env.WHEP_URL ?? 'http://localhost:8889';
const OUT = runDir('g0/video-identity-stutter');
const DRONES = ['drone-1', 'drone-2'];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = async (method: string, path: string, body?: unknown) =>
  (await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).json();

type Status = 'pass' | 'fail' | 'inconclusive';
const checks: Array<{ id: string; status: Status; detail: unknown }> = [];
const results: Record<string, unknown> = { thresholds: DEFAULT_CLASSIFY, hashBits: 144 };
const check = (id: string, status: Status, detail: unknown) => {
  checks.push({ id, status, detail });
  console.log(`${status.toUpperCase()} ${id} ${JSON.stringify(detail)}`);
};
const writeResults = () => writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), target: 'pristine starter 16db625', checks, results }, null, 2));
const shot = (page: Page, name: string) => page.screenshot({ path: join(OUT, name), timeout: 15_000 }).catch(() => console.log(`screenshot ${name} skipped`));

/** Collect a window from several (page, target) pairs at once. */
async function window(ms: number, sources: Array<[string, Page, string]>): Promise<Record<string, VideoSample[]>> {
  for (const [, page, target] of sources) await takeVideoSamples(page, target);
  await sleep(ms);
  const out: Record<string, VideoSample[]> = {};
  for (const [name, page, target] of sources) out[name] = await takeVideoSamples(page, target);
  return out;
}

/** Hamming distances between samples of a and b taken within 150 ms of each other. */
function paired(a: VideoSample[], b: VideoSample[]): number[] {
  const d: number[] = [];
  for (const x of a) {
    const y = b.reduce<VideoSample | null>((best, s) => (!best || Math.abs(s.t - x.t) < Math.abs(best.t - x.t) ? s : best), null);
    if (x.hash && y?.hash && Math.abs(y.t - x.t) <= 150) d.push(hamming(x.hash, y.hash));
  }
  return d.sort((p, q) => p - q);
}
const med = (d: number[]) => (d.length ? d[Math.floor(d.length / 2)] : null);

async function waitPresenting(page: Page, target: string, label: string, timeoutMs = 90_000) {
  const start = Date.now();
  let lastPresented = -1;
  while (Date.now() - start < timeoutMs) {
    const s = await takeVideoSamples(page, target);
    const p = s.at(-1)?.presented ?? -1;
    if (p > 10 && p !== lastPresented && lastPresented > 0) return Date.now() - start;
    if (p > 0) lastPresented = p;
    await sleep(500);
  }
  throw new Error(`${label}: video never started presenting frames`);
}

/** Identity: which reference does the product's picture match, and by what margin? */
function identify(w: Record<string, VideoSample[]>) {
  const toRef = Object.fromEntries(DRONES.map((d) => [d, paired(w.product, w[d])]));
  const medians = Object.fromEntries(DRONES.map((d) => [d, med(toRef[d])]));
  const ranked = DRONES.filter((d) => medians[d] !== null).sort((a, b) => medians[a]! - medians[b]!);
  return {
    matched: ranked[0] ?? null,
    medians,
    pairs: Object.fromEntries(DRONES.map((d) => [d, toRef[d].length])),
    margin: ranked.length === 2 ? medians[ranked[1]]! - medians[ranked[0]]! : null,
  };
}

async function main() {
  await call('DELETE', '/api/control/fault');
  for (const d of ['drone-3', 'drone-4']) await call('POST', '/api/control/video', { action: 'stop', deviceId: d });
  for (const d of DRONES) await call('POST', '/api/control/video', { action: 'start', deviceId: d });

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 640, height: 420 } });
  const reference = await openReferenceViewer(ctx, WHEP, DRONES);
  const ref = reference.page;
  await startVideoSampler(ref, referenceTargets(DRONES));
  for (const d of DRONES) results[`refStartMs_${d}`] = await waitPresenting(ref, d, `reference ${d}`);

  const product = await ctx.newPage();
  await product.goto(`${APP}/`, { waitUntil: 'commit', timeout: 120_000 });
  await product.getByTestId('video-state').waitFor({ timeout: 120_000 });
  await startVideoSampler(product);
  results.productStartMs = await waitPresenting(product, 'product', 'product (drone-1)');

  const srcs: Array<[string, Page, string]> = [['product', product, 'product'], ...DRONES.map((d) => [d, ref, d] as [string, Page, string])];

  // 1. Identity before and after switching drones in the product.
  const identityWindow = async (expected: string, tag: string) => {
    const attempts: unknown[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const w = await window(8000, srcs);
      const quality = Object.fromEntries(Object.entries(w).map(([k, smp]) => [k, classify(smp)]));
      const id = identify(w);
      const q = Object.fromEntries(Object.entries(quality).map(([k, c]) => [k, { verdict: c.verdict, reason: c.reason, medianIntervalMs: c.medianIntervalMs, maxIntervalMs: c.maxIntervalMs }]));
      attempts.push({ attempt, ...id, quality: q });
      // Only a window every source sampled well enough can carry a verdict.
      if (Object.values(quality).some((c) => c.verdict === 'inconclusive') || id.margin === null) continue;
      results[`identity_${tag}`] = { decidedOnAttempt: attempt, attempts };
      return check(`identity.${tag}`, id.matched === expected && id.margin >= 10 ? 'pass' : 'fail', { expected, attempt, ...id });
    }
    results[`identity_${tag}`] = { decidedOnAttempt: null, attempts };
    check(`identity.${tag}`, 'inconclusive', { reason: 'no window with conclusive sampling in 3 attempts' });
  };
  await identityWindow('drone-1', 'product-on-drone-1');
  await product.getByTestId('device-row-drone-2').click();
  results.switchToPresentingMs = await waitPresenting(product, 'product', 'product (drone-2)');
  await identityWindow('drone-2', 'product-on-drone-2');
  await shot(product, 'product-drone-2.png');

  // 2. Stutter: the starter re-encodes drone-2 at 3 fps. Expect `slow`, not `frozen`, and record what the UI claims.
  await call('POST', '/api/control/fault', { kind: 'video-stutter', deviceId: 'drone-2' });
  await sleep(3000);
  await waitPresenting(product, 'product', 'product after stutter restart');
  await sleep(2000);
  const stutterAttempts: unknown[] = [];
  let clean: { product: Classification; reference: Classification; control: Classification; labels: Record<string, number> } | null = null;
  for (let attempt = 1; attempt <= 3 && !clean; attempt++) {
    const sw = await window(8000, srcs);
    const c = { product: classify(sw.product), reference: classify(sw['drone-2']), control: classify(sw['drone-1']) };
    const labels = sw.product.reduce<Record<string, number>>((m, x) => ((m[x.label ?? 'none'] = (m[x.label ?? 'none'] ?? 0) + 1), m), {});
    const summary = (x: Classification) => ({ verdict: x.verdict, fps: x.fps, counterResets: x.counterResets, longestNoNewFrameMs: x.longestNoNewFrameMs, reason: x.reason });
    stutterAttempts.push({ attempt, product: summary(c.product), reference: summary(c.reference), control: summary(c.control), productLabels: labels });
    // A window in which either stream was replaced measures a reconnect, not the slow stream itself.
    if (c.product.counterResets === 0 && c.reference.counterResets === 0) clean = { ...c, labels };
  }
  results.stutter = { decidedOnAttempt: clean ? stutterAttempts.length : null, attempts: stutterAttempts };
  if (!clean) {
    check('stutter.slow-detected', 'inconclusive', { reason: 'every window contained a stream restart', attempts: stutterAttempts.length });
  } else {
    for (const [k, c] of Object.entries({ product: clean.product, reference: clean.reference })) {
      // A non-positive rate means the measurement itself is broken: never a pass.
      const status: Status = c.verdict === 'inconclusive' ? 'inconclusive' : c.verdict === 'slow' && (c.fps ?? 0) > 0 ? 'pass' : 'fail';
      check(`stutter.${k}-classified-slow`, status, { verdict: c.verdict, fps: c.fps, counterResets: c.counterResets, reason: c.reason });
    }
    check('stutter.unaffected-drone-still-live', clean.control.verdict === 'inconclusive' ? 'inconclusive' : clean.control.verdict === 'live' ? 'pass' : 'fail', { verdict: clean.control.verdict, fps: clean.control.fps });
    results.stutterStarterLabelsInCleanWindow = clean.labels;
  }
  await call('DELETE', '/api/control/fault');
  await sleep(3000);
  await waitPresenting(product, 'product', 'product after stutter cleared');

  // 3. Freeze, re-run only to validate the classifier's `frozen` verdict (run 1 established the signals).
  const faultAt = Date.now();
  await call('POST', '/api/control/fault', { kind: 'video-freeze', deviceId: 'drone-2', seconds: 8 });
  const fw = await window(6000, srcs);
  const freeze = { product: classify(fw.product), reference: classify(fw['drone-2']), control: classify(fw['drone-1']) };
  const liveLabelWhileFrozen = fw.product.filter((s) => s.label === 'live').length;
  results.freeze = { ...freeze, productSamplesLabelledLiveDuringWindow: liveLabelWhileFrozen, windowStartedAfterFaultMs: Date.now() - faultAt - 6000 };
  for (const [k, c] of Object.entries({ product: freeze.product, reference: freeze.reference })) {
    check(`freeze.${k}-classified-frozen`, c.verdict === 'inconclusive' ? 'inconclusive' : c.verdict === 'frozen' ? 'pass' : 'fail', { verdict: c.verdict, longestNoNewFrameMs: c.longestNoNewFrameMs });
  }
  check('freeze.unaffected-drone-not-frozen', freeze.control.verdict === 'live' ? 'pass' : freeze.control.verdict === 'inconclusive' ? 'inconclusive' : 'fail', { verdict: freeze.control.verdict });
  await sleep(6000);

  // 4. Starvation: saturate the reference page's main thread (1.2 s blocking slices), as heavy map rendering did in
  // run 2. The stream keeps playing; the in-page sampler cannot keep up. Must read as inconclusive, never frozen.
  await ref.evaluate(`globalThis.__starve = setInterval(() => { const t = performance.now(); while (performance.now() - t < 1200) {} }, 20)`);
  const starvedW = await window(10_000, [['starved', ref, 'drone-1']]);
  await ref.evaluate(`clearInterval(globalThis.__starve)`);
  const starved = classify(starvedW.starved);
  const intervals = starvedW.starved.slice(1).map((s, i) => s.t - starvedW.starved[i].t);
  results.starvation = { classification: starved, rawIntervalsMs: intervals };
  if (starved.verdict === 'frozen') check('starvation.never-frozen', 'fail', starved);
  else if (starved.verdict === 'inconclusive') check('starvation.classified-inconclusive', 'pass', { reason: starved.reason, medianIntervalMs: starved.medianIntervalMs, samples: starved.samples });
  else check('starvation.classified-inconclusive', 'inconclusive', { note: 'throttling did not degrade sampling enough to exercise the guard', verdict: starved.verdict, medianIntervalMs: starved.medianIntervalMs });

  await browser.close();
  await reference.close();
}

main()
  .then(() => {
    writeResults();
    const n = (s: Status) => checks.filter((c) => c.status === s).length;
    console.log(`${n('pass')} pass, ${n('fail')} fail, ${n('inconclusive')} inconclusive (of ${checks.length})`);
    process.exit(n('fail') ? 1 : 0);
  })
  .catch(async (e) => {
    console.error(e);
    results.crash = String(e?.message ?? e);
    writeResults();
    await call('DELETE', '/api/control/fault').catch(() => undefined);
    process.exit(2);
  });

