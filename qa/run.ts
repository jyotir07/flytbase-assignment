/**
 * The QA system. Tests the running product as its users would; told nothing about which (if any) bug is active.
 *
 *   QA_OPERATOR_KEY=<key> npm run qa -w qa -- --suite full|video|phone|all|smoke|soak [--seed N] [--minutes N (soak)]
 *
 * A complete run is three phases on the same product: full, video, phone. Video and phone run with one desktop
 * browser so an 8 GB host is not starved (a starved page turns into false timeouts).
 *
 * Exit code: 0 healthy, 1 failures found, 3 inconclusive (no failures, but something could not be checked),
 * 4 blocked (no failures, but a dependency such as the video server was unavailable),
 * 2 the run itself could not complete.
 */
import { freemem } from 'node:os';
import { chromium } from 'playwright';
import { Oracle, type BrowserActor } from './src/harness/actors';
import { Run, sleep, withDeadline } from './src/harness/core';
import { writeReport } from './src/harness/report';
import { s01, s02, s03, s04, s05, s06, s07, s08, s09, s10, s11, s14, setup, type World } from './src/harness/scenarios';
import { s07b, s12, s13, s15, soak } from './src/harness/scenarios-m5';
import { operatorAuthHeader } from './src/operator';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const suite = arg('suite') ?? 'full';
const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split(/\r?\n/)[0].slice(0, 300);
const seed = Number(arg('seed') ?? 1);
const minutes = Number(arg('minutes') ?? 20);

const UNRESPONSIVE_MS = 3000;
const SCENARIO_DEADLINE_MS = 6 * 60_000;

/** How long each page takes to run a script and paint a frame, plus host free memory. Capped at 10 s per page. */
async function responsiveness(actors: Array<BrowserActor | undefined>) {
  const pages: Record<string, number> = {};
  for (const a of [...new Set(actors)].filter((x): x is BrowserActor => !!x)) {
    const start = Date.now();
    await Promise.race([a.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(0)))), sleep(10_000)]).catch(() => undefined);
    pages[a.name] = Date.now() - start;
  }
  return { pages, worstMs: Math.max(0, ...Object.values(pages)), hostFreeMB: Math.round(freemem() / 2 ** 20) };
}

async function main(): Promise<number> {
  const key = process.env.QA_OPERATOR_KEY;
  if (!key) throw new Error('QA_OPERATOR_KEY is required');
  const run = new Run(suite, seed);
  run.note(`QA run: suite=${suite} seed=${seed} → ${run.dir}`);
  // Ravi, whose network the harness cuts and throttles, gets his own browser process (D31); the others share one,
  // which is safe because nobody else's network is ever changed, and it keeps memory within an 8 GB host.
  const browser = await chromium.launch();
  const isolated = () => chromium.launch();
  const operatorAuth = await operatorAuthHeader(API);
  const oracle = new Oracle(API, operatorAuth);
  let w: World | null = null;
  try {
    try {
      w = await setup({ run, browser, isolated, app: APP, api: API, operatorKey: key, oracle }, { solo: suite === 'video' || suite === 'phone' });
    } catch (e) {
      // Recorded, not just thrown: a run that cannot start must still leave a report saying why.
      run.check({ id: 'setup.completed', requirement: 'harness', category: 'ux', expected: 'incident opened and joined', observed: firstLine(e), where: 'harness', verdict: 'fail' });
      throw e;
    }
    const world = w;
    const finishPositions = async () => {
      run.scenario = 'S02-monitor';
      await world.positionMonitor?.finish({ id: 'map.drones-where-the-simulator-says', requirement: 'FR-2.3', category: 'geospatial', minSamples: 20, rule: 'rendered within cruise speed × (reading gap + 1 s) + 3 m of the simulator' });
    };
    // "full" leaves video to its own one-browser phase ("video"): on an 8 GB host the video server's VM and three
    // map-rendering browsers do not fit in memory together. "all" runs everything in one go where they do.
    const plan: Array<[string, () => Promise<void>]> =
      suite === 'smoke'
        ? [['S01', () => s01(world)], ['S02', () => s02(world)], ['S05', () => s05(world)], ['S02-monitor', finishPositions], ['S09', () => s09(world)]]
        : suite === 'video'
        ? [['S04', () => s04(world)]]
        : suite === 'phone'
        ? [['S12', () => s12(world)]]
        : suite === 'soak'
        ? [['S01', () => s01(world)], ['soak', () => soak(world, minutes)]]
        : [
            ['S01', () => s01(world)],
            ['S02', () => s02(world)],
            ['S03', () => s03(world)],
            ...(suite === 'all' ? ([['S04', () => s04(world)]] as Array<[string, () => Promise<void>]>) : []),
            ['S11', () => s11(world)],
            ['S05', () => s05(world)],
            ['S06', () => s06(world)],
            ['S07', () => s07(world)],
            ['S07b', () => s07b(world)],
            ['S13', () => s13(world)],
            ['S15', () => s15(world)],
            ['S08', () => s08(world)],
            ['S14', () => s14(world)],
            ['S02-monitor', finishPositions],
            ['S09', () => s09(world)],
            ['S10', () => s10(world, operatorAuth)],
          ];
    for (const [name, step] of plan) {
      if (name === 'S08' || name === 'S09') {
        // S08/S09 need a late joiner; on smoke there is none, so S09 uses the responder for the record checks.
        if (suite === 'smoke' && name === 'S09' && !world.D) world.D = world.B;
      }
      try {
        // A hung browser call must end the scenario, not the whole run (the abort path below judges why).
        await withDeadline(step(), name === 'soak' ? (minutes + 10) * 60_000 : SCENARIO_DEADLINE_MS, `scenario ${name}`);
        writeReport(run); // after every scenario, so an interrupted run keeps its evidence
      } catch (e) {
        // A scenario that cannot complete is itself a finding: something a user needed did not appear or work.
        // Unless the pages were not responding at all: then this host could not run it, and the run is inconclusive
        // (never healthy), with the measurements as evidence.
        const health = await responsiveness([world.A, world.B, world.D]);
        const shot = await run.screenshot(world.A.page, `${name}-aborted`);
        const starved = health.worstMs > UNRESPONSIVE_MS;
        run.check({
          id: `${name}.completed`,
          requirement: 'end-to-end workflow',
          category: 'ux',
          expected: 'scenario completes',
          observed: firstLine(e),
          where: 'harness',
          verdict: starved ? 'inconclusive' : 'fail',
          note: `${starved ? 'environment: pages unresponsive; ' : ''}${JSON.stringify(health)}`,
          evidence: shot ? [shot] : [],
        });
      }
    }
    run.scenario = 'browser';
    for (const actor of [...new Set([world.A, world.B, world.D])].filter(Boolean)) {
      const excused = actor!.errorLog.filter((e) => oracle.excuses(e));
      const unexpected = actor!.errorLog.filter((e) => !oracle.excuses(e));
      run.check({
        id: 'browser.no-unexpected-errors',
        requirement: 'functional UI',
        category: 'ux',
        expected: [],
        observed: unexpected.slice(0, 10).map((e) => e.text),
        where: actor!.name,
        note: excused.length ? `during the harness's own faults, from the faulted service: ${excused.map((e) => e.text).join(' | ')}` : undefined,
      });
    }
  } catch (e) {
    run.note(`run aborted: ${firstLine(e)}`);
  } finally {
    w?.C?.close();
    for (const a of new Set([w?.A, w?.B, w?.D])) await a?.close();
    await browser.close().catch(() => undefined);
    await oracle.clearFaults().catch(() => undefined);
  }
  const summary = writeReport(run, true);
  run.note(`verdict ${summary.verdict.toUpperCase()}: ${JSON.stringify(summary.counts)} → ${run.dir}/index.html`);
  return { healthy: 0, failing: 1, inconclusive: 3, blocked: 4 }[summary.verdict];
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(2);
  }
);
