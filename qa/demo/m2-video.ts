/**
 * M2 video freshness: does the product's video label tell the truth? Truth = the G0-validated sampler (frames the
 * <video> element actually presented). One operator page, only the drone-1 stream. Needs MediaMTX running.
 *
 * Safety property checked on every sample: the label never says "live" while no new frame has been presented for
 * > 2 s, or while frames arrive at < 7 fps. (Product thresholds: 1.5 s and 10 fps; the gap is tick and window
 * tolerance between two independent measurements of the same element.)
 *
 *   QA_OPERATOR_KEY=... npm run demo:m2-video -w qa
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { runDir } from '../src/evidence';
import { operatorAuthHeader, signInOperatorUi } from '../src/operator';
import { annotate, classify, falseLive as falseLiveAt, startVideoSampler, takeVideoSamples } from '../src/probes/video-sampler';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = runDir('m2-video');
const FALSE_LIVE_NO_FRAME_MS = 2000;
const FALSE_LIVE_FPS = 7;

type Status = 'pass' | 'fail' | 'inconclusive';
const checks: Array<{ id: string; status: Status; detail: unknown }> = [];
const results: Record<string, unknown> = { falseLiveNoFrameMs: FALSE_LIVE_NO_FRAME_MS, falseLiveFps: FALSE_LIVE_FPS };
const check = (id: string, status: Status, detail: unknown) => {
  checks.push({ id, status, detail });
  console.log(`${status.toUpperCase()} ${id} ${JSON.stringify(detail)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let op: { authorization: string };
const control = async (method: string, path: string, body?: unknown) =>
  (await fetch(`${API}/api/control${path}`, { method, headers: { 'content-type': 'application/json', ...op }, body: body === undefined ? undefined : JSON.stringify(body) })).json();

const falseLive = (a: ReturnType<typeof annotate>) => falseLiveAt(a, FALSE_LIVE_NO_FRAME_MS, FALSE_LIVE_FPS);
const labelCounts = (a: ReturnType<typeof annotate>) => a.reduce<Record<string, number>>((m, x) => ((m[x.label] = (m[x.label] ?? 0) + 1), m), {});

const t0 = Date.now();
const progress = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);

/**
 * A wait that timed out only means "the product never said live" if the page itself was responsive. If the in-page
 * sampler was starved over the same span, the run cannot tell product from environment: inconclusive (D25).
 */
async function liveCheck(id: string, page: Page, waited: number) {
  if (waited >= 0) return check(id, 'pass', { ms: waited });
  const q = classify(await takeVideoSamples(page));
  if (q.verdict === 'inconclusive') return check(id, 'inconclusive', { reason: `page starved while waiting: ${q.reason}` });
  check(id, 'fail', { ms: -1, truth: q.verdict, fps: q.fps });
}

async function waitLive(page: Page, timeoutMs: number): Promise<number> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if ((await page.getByTestId('video-state').getAttribute('data-freshness')) === 'live') return Date.now() - start;
    await sleep(250);
  }
  return -1;
}

async function main() {
  op = await operatorAuthHeader(API);
  await control('DELETE', '/fault');
  for (const d of ['drone-2', 'drone-3', 'drone-4']) await control('POST', '/video', { action: 'stop', deviceId: d });
  await control('POST', '/video', { action: 'start', deviceId: 'drone-1' });

  progress('control API ready; launching browser');
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 900, height: 600 } })).newPage();
  await signInOperatorUi(page, APP);
  progress('signed in as operator');
  await page.getByTestId('device-row-drone-1').click({ timeout: 120_000 });
  progress('drone-1 selected');
  await startVideoSampler(page);
  results.becameLiveMs = await waitLive(page, 90_000);
  await liveCheck('video.becomes-live', page, results.becameLiveMs as number);

  // 1. Normal stream.
  await takeVideoSamples(page);
  await sleep(8000);
  const normal = await takeVideoSamples(page);
  const normalQ = classify(normal);
  const na = annotate(normal);
  results.normal = { truth: normalQ.verdict, fps: normalQ.fps, labels: labelCounts(na) };
  if (normalQ.verdict === 'inconclusive') check('normal.mostly-live', 'inconclusive', { reason: normalQ.reason });
  else check('normal.mostly-live', na.filter((x) => x.label === 'live').length >= na.length * 0.8 ? 'pass' : 'fail', results.normal);
  check('normal.never-false-live', normalQ.verdict === 'inconclusive' ? 'inconclusive' : falseLive(na).length > 0 ? 'fail' : 'pass', { violations: falseLive(na).slice(0, 5), samples: na.length });

  progress('normal window done');
  // 2. Frozen: the starter removes the stream path for 8 s. The label must leave "live" promptly and never claim it.
  await takeVideoSamples(page);
  await control('POST', '/fault', { kind: 'video-freeze', deviceId: 'drone-1', seconds: 8 });
  await sleep(10_000);
  const frozen = await takeVideoSamples(page);
  const fa = annotate(frozen);
  const firstStill = fa.find((x) => x.noNewFrameMs > 0);
  const lastLiveAfterStop = fa.filter((x) => x.label === 'live' && firstStill && x.t > firstStill.t && x.noNewFrameMs > 0).at(-1);
  const leftLiveAfterMs = lastLiveAfterStop ? lastLiveAfterStop.noNewFrameMs : 0;
  results.freeze = { truth: classify(frozen).verdict, labels: labelCounts(fa), labelStillLiveAfterLastFrameMs: leftLiveAfterMs };
  const frozenQ = classify(frozen);
  check('freeze.never-false-live', frozenQ.verdict === 'inconclusive' ? 'inconclusive' : falseLive(fa).length > 0 ? 'fail' : 'pass', { violations: falseLive(fa).slice(0, 5), samples: fa.length });
  check('freeze.label-leaves-live-within-2s', leftLiveAfterMs > 2000 ? 'fail' : fa.length < 8 ? 'inconclusive' : 'pass', { labelStillLiveAfterLastFrameMs: leftLiveAfterMs, samples: fa.length });
  results.freezeRecoveredLiveMs = await waitLive(page, 30_000);
  await liveCheck('freeze.recovers-to-live', page, results.freezeRecoveredLiveMs as number);

  progress('freeze done');
  // 3. Slow: 3 fps re-encode. Moving but behind = Delayed, never live. Up to 3 windows; assert on one without a restart.
  await control('POST', '/fault', { kind: 'video-stutter', deviceId: 'drone-1' });
  await sleep(6000);
  const attempts: unknown[] = [];
  let decided = false;
  for (let attempt = 1; attempt <= 3 && !decided; attempt++) {
    await takeVideoSamples(page);
    await sleep(8000);
    const slow = await takeVideoSamples(page);
    const q = classify(slow);
    const sa = annotate(slow);
    attempts.push({ attempt, truth: q.verdict, fps: q.fps, counterResets: q.counterResets, labels: labelCounts(sa) });
    if (q.counterResets > 0 || q.verdict === 'inconclusive') continue;
    decided = true;
    check('slow.truth-is-slow', q.verdict === 'slow' ? 'pass' : 'fail', { verdict: q.verdict, fps: q.fps });
    check('slow.never-false-live', falseLive(sa).length === 0 ? 'pass' : 'fail', { violations: falseLive(sa).slice(0, 5) });
    check('slow.labelled-delayed', (labelCounts(sa).delayed ?? 0) >= sa.length * 0.8 ? 'pass' : 'fail', labelCounts(sa));
  }
  results.slow = attempts;
  if (!decided) check('slow.labelled-delayed', 'inconclusive', { reason: 'no clean window in 3 attempts' });
  await control('DELETE', '/fault');
  results.slowRecoveredLiveMs = await waitLive(page, 30_000);
  await liveCheck('slow.recovers-to-live', page, results.slowRecoveredLiveMs as number);

  // 4. Starvation (owner follow-up): saturate the page's main thread (1.2 s blocking slices), as two software-rendered
  // maps did on this laptop. The stream keeps playing; the in-page sampler cannot keep up. The same decision rules as
  // the healthy phases must then say "inconclusive", never "fail".
  progress('starving the page');
  await takeVideoSamples(page);
  await page.evaluate(`globalThis.__starve = setInterval(() => { const t = performance.now(); while (performance.now() - t < 1200) {} }, 20)`);
  await sleep(10_000);
  const starved = await takeVideoSamples(page);
  const starvedQ = classify(starved);
  const sa = annotate(starved);
  const before = checks.length;
  if (starvedQ.verdict === 'inconclusive') check('starved.mostly-live', 'inconclusive', { reason: starvedQ.reason });
  else check('starved.mostly-live', sa.filter((x) => x.label === 'live').length >= sa.length * 0.8 ? 'pass' : 'fail', { truth: starvedQ.verdict });
  check('starved.never-false-live', starvedQ.verdict === 'inconclusive' ? 'inconclusive' : falseLive(sa).length > 0 ? 'fail' : 'pass', { violations: falseLive(sa).slice(0, 5), samples: sa.length });
  // A short wait for "live" during starvation exercises the timeout branch of liveCheck.
  await liveCheck('starved.label-live-check', page, await waitLive(page, 1));
  await page.evaluate(`clearInterval(globalThis.__starve)`);
  const starvedChecks = checks.slice(before);
  results.starvation = { classification: starvedQ, checks: starvedChecks.map((c) => `${c.id}: ${c.status}`) };
  check(
    'starvation.reported-inconclusive-not-failed',
    starvedChecks.some((c) => c.status === 'fail') ? 'fail' : starvedChecks.some((c) => c.status === 'inconclusive') ? 'pass' : 'inconclusive',
    { verdict: starvedQ.verdict, reason: starvedQ.reason, samples: starvedQ.samples, medianIntervalMs: starvedQ.medianIntervalMs, starvedChecks: starvedChecks.map((c) => `${c.id}: ${c.status}`) }
  );
  results.afterStarvationLiveMs = await waitLive(page, 30_000);
  await liveCheck('starvation.recovers-to-live', page, results.afterStarvationLiveMs as number);

  await page.screenshot({ path: join(OUT, 'video-after-recovery.png'), timeout: 15_000 }).catch(() => undefined);
  await browser.close();
}

const write = () => writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), checks, results }, null, 2));
main()
  .then(() => {
    write();
    const n = (s: Status) => checks.filter((c) => c.status === s).length;
    console.log(`${n('pass')} pass, ${n('fail')} fail, ${n('inconclusive')} inconclusive (of ${checks.length})`);
    process.exit(n('fail') ? 1 : 0);
  })
  .catch(async (e) => {
    console.error(e);
    results.crash = String(e?.stack ?? e);
    write();
    await control('DELETE', '/fault').catch(() => undefined);
    process.exit(2);
  });
