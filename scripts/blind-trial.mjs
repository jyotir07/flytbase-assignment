#!/usr/bin/env node
/**
 * Blind trials (M6, operator side). Seals a randomized plan of trials (healthy, or one bug each), and for each:
 * switches the bugs on in the product, restarts the stack, runs the unchanged QA system with no knowledge of the plan
 * (injection variables stripped from its environment), keeps its report, and stops the stack. After all trials it
 * opens the plan and scores detection.
 *
 *   QA_OPERATOR_KEY=... OPERATOR_KEYS=... node scripts/blind-trial.mjs [--healthy 3] [--seed 7] [--only id,id]
 *
 * Never manages Docker. If the video server is down, every trial's video phase reports BLOCKED (not passed).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUGS } from './bugs.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const healthyCount = Number(arg('healthy', '3'));
const seed = Number(arg('seed', String(Date.now() % 100000)));
const only = arg('only', '')?.split(',').filter(Boolean);
const OUT = join(ROOT, 'evidence', 'blind-trials', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(OUT, { recursive: true });
const INJECTED = join(ROOT, 'frontend', 'public', 'injected.js');
const EMPTY_INJECTED = '// Injected-bug switches for blind trials (M6). Empty = healthy product.\nwindow.__injected = [];\n';

// Seeded shuffle, so the trial order is reproducible from the seed.
let s = seed;
const rand = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const bugs = only?.length ? BUGS.filter((b) => only.includes(b.id)) : BUGS;
const plan = [...Array.from({ length: healthyCount }, () => []), ...bugs.map((b) => [b.id])]
  .map((v) => ({ v, k: rand() }))
  .sort((a, b) => a.k - b.k)
  .map(({ v }, i) => ({ trial: `T${String(i + 1).padStart(2, '0')}`, bugs: v }));
writeFileSync(join(OUT, 'sealed.json'), JSON.stringify({ seed, plan }, null, 2));
console.log(`[blind] ${plan.length} trials sealed in ${OUT}/sealed.json (seed ${seed})`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ready(timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const h = await (await fetch('http://localhost:4000/api/health')).json();
      const f = await fetch('http://localhost:5173/');
      if (h.simulator === 'connected' && f.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(2000);
  }
  return false;
}

function startStack(bugIds) {
  const backendBugs = BUGS.filter((b) => bugIds.includes(b.id) && b.side === 'backend').map((b) => b.id);
  const frontendBugs = BUGS.filter((b) => bugIds.includes(b.id) && b.side === 'frontend').map((b) => b.id);
  writeFileSync(INJECTED, `// Injected-bug switches for blind trials (M6). Empty = healthy product.\nwindow.__injected = ${JSON.stringify(frontendBugs)};\n`);
  const child = spawn(process.execPath, [join(ROOT, 'scripts', 'run-stack.mjs')], { cwd: ROOT, env: { ...process.env, INJECT_BUGS: backendBugs.join(',') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let dir = '';
  child.stdout.on('data', (d) => {
    const m = /logging to (.+)/.exec(String(d));
    if (m) dir = m[1].trim();
  });
  return { child, dir: () => dir };
}

async function stopStack(stack) {
  const dir = stack.dir();
  if (dir) writeFileSync(join(dir, 'STOP'), '');
  await new Promise((r) => {
    stack.child.once('exit', r);
    setTimeout(() => (stack.child.kill(), r()), 15_000);
  });
}

function runQa(trial, suite) {
  // The QA system gets no injection variables and no plan: only the product URL and an operator key.
  const env = { ...process.env };
  delete env.INJECT_BUGS;
  delete env.OPERATOR_KEYS;
  return new Promise((resolveRun) => {
    const log = [];
    const child = spawn(process.execPath, [join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'run.ts', '--suite', suite, '--seed', String(seed)], { cwd: join(ROOT, 'qa'), env });
    child.stdout.on('data', (d) => log.push(String(d)));
    child.stderr.on('data', (d) => log.push(String(d)));
    const killer = setTimeout(() => child.kill(), 30 * 60_000);
    child.on('exit', (code) => {
      clearTimeout(killer);
      const text = log.join('');
      writeFileSync(join(OUT, `${trial}.${suite}.qa.log`), text);
      const dir = /QA run: .* → (.+)$/m.exec(text)?.[1]?.trim();
      resolveRun({ code, dir });
    });
  });
}

const readSummary = (dir) => (dir && existsSync(join(dir, 'summary.json')) ? JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) : null);
// Most severe first: a failure anywhere fails the trial; a phase that could not run never counts as healthy.
const combine = (phases) => {
  const v = phases.map((p) => p.summary?.verdict ?? 'no-report');
  for (const k of ['failing', 'no-report', 'inconclusive', 'blocked']) if (v.includes(k)) return k;
  return 'healthy';
};

const results = [];
for (const t of plan) {
  console.log(`[blind] ${t.trial}: starting (plan sealed)`);
  const stack = startStack(t.bugs);
  if (!(await ready())) {
    results.push({ trial: t.trial, error: 'stack did not become ready' });
    await stopStack(stack);
    continue;
  }
  const phases = [];
  for (const suite of ['full', 'video', 'phone']) {
    const qa = await runQa(t.trial, suite);
    phases.push({ suite, qaExit: qa.code, report: qa.dir, summary: readSummary(qa.dir) });
  }
  await stopStack(stack);
  writeFileSync(INJECTED, EMPTY_INJECTED);
  const exits = stack.dir() && existsSync(join(stack.dir(), 'exits.jsonl')) ? readFileSync(join(stack.dir(), 'exits.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const verdict = combine(phases);
  const failures = phases.flatMap((p) => p.summary?.failures ?? []);
  results.push({
    trial: t.trial,
    verdict,
    failures,
    phases: phases.map(({ summary, ...p }) => ({ ...p, verdict: summary?.verdict ?? 'no-report', counts: summary?.counts ?? {} })),
    report: phases.map((p) => p.report).filter(Boolean).join(' + '),
    stackDir: stack.dir(),
    unexpectedExits: exits.filter((e) => !e.stoppedByRunner),
  });
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  console.log(`[blind] ${t.trial}: QA verdict ${verdict} (${failures.length} failing checks)`);
}
writeFileSync(INJECTED, EMPTY_INJECTED);

// Unseal and score.
const rows = plan.map((t) => {
  const r = results.find((x) => x.trial === t.trial) ?? {};
  const failed = (r.failures ?? []).map((f) => f.id);
  const bug = BUGS.find((b) => b.id === t.bugs[0]);
  const expectedHit = bug ? bug.expect.filter((id) => failed.includes(id)) : [];
  const other = bug ? failed.filter((id) => !bug.expect.includes(id)) : failed;
  const phase = (name) => r.phases?.find((p) => p.suite === name)?.verdict ?? 'no-report';
  const videoBlocked = phase('video') === 'blocked';
  const outcome = !bug ? null : r.verdict === 'failing' ? 'detected' : bug.needsVideo && videoBlocked ? 'blocked' : 'missed';
  return {
    trial: t.trial,
    injected: t.bugs[0] ?? 'none (healthy)',
    level: bug?.level ?? null,
    verdict: r.verdict ?? r.error,
    phases: { full: phase('full'), video: phase('video'), phone: phase('phone') },
    outcome,
    detected: bug ? r.verdict === 'failing' : null,
    detectedByIntendedCheck: bug ? expectedHit.length > 0 : null,
    intendedChecksFailed: expectedHit,
    otherFailures: other,
    falsePositive: !bug && r.verdict === 'failing',
    // Healthy as far as it could be checked: every runnable phase healthy, the rest blocked (never passed).
    healthyWhereRunnable: !bug && phase('full') === 'healthy' && phase('phone') === 'healthy' && ['healthy', 'blocked'].includes(phase('video')),
    report: r.report,
    unexpectedStackExits: r.unexpectedExits ?? [],
  };
});
const allBugRows = rows.filter((r) => r.injected !== 'none (healthy)');
const blockedBugRows = allBugRows.filter((r) => r.outcome === 'blocked');
const bugRows = allBugRows.filter((r) => r.outcome !== 'blocked');
const healthyRows = rows.filter((r) => r.injected === 'none (healthy)');
const score = {
  seed,
  trials: rows.length,
  bugsDetected: `${bugRows.filter((r) => r.detected).length}/${bugRows.length}`,
  bugsDetectedByIntendedCheck: `${bugRows.filter((r) => r.detectedByIntendedCheck).length}/${bugRows.length}`,
  bugsBlocked: blockedBugRows.map((r) => r.injected),
  healthyRunsReportedHealthy: `${healthyRows.filter((r) => r.verdict === 'healthy').length}/${healthyRows.length}`,
  healthyRunsHealthyWhereRunnable: `${healthyRows.filter((r) => r.healthyWhereRunnable).length}/${healthyRows.length}`,
  falsePositives: `${healthyRows.filter((r) => r.falsePositive).length}/${healthyRows.length}`,
  inconclusiveTrials: rows.filter((r) => r.verdict === 'inconclusive').map((r) => r.trial),
  rows,
};
writeFileSync(join(OUT, 'matrix.json'), JSON.stringify(score, null, 2));
const md = [
  `# Blind trial results (seed ${seed})`,
  '',
  `Bugs detected: **${score.bugsDetected}** (by the intended check: ${score.bugsDetectedByIntendedCheck}). Blocked (video phase unavailable, excluded from the rate): ${score.bugsBlocked.join(', ') || 'none'}. Healthy runs healthy in every runnable phase: **${score.healthyRunsHealthyWhereRunnable}** (fully healthy incl. video: ${score.healthyRunsReportedHealthy}; false positives ${score.falsePositives}). Inconclusive trials: ${score.inconclusiveTrials.join(', ') || 'none'}.`,
  '',
  '| Trial | Injected | Level | Outcome | Full | Video | Phone | Intended check failed | Other failures | Unexpected stack exits |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.trial} | ${r.injected} | ${r.level ?? '—'} | ${r.outcome ?? (r.falsePositive ? 'FALSE POSITIVE' : r.healthyWhereRunnable ? 'healthy (runnable phases)' : r.verdict)} | ${r.phases.full} | ${r.phases.video} | ${r.phases.phone} | ${r.intendedChecksFailed?.join(', ') || (r.injected === 'none (healthy)' ? '—' : '**none**')} | ${r.otherFailures?.join(', ') || '—'} | ${r.unexpectedStackExits?.length ?? 0} |`),
].join('\n');
writeFileSync(join(OUT, 'matrix.md'), md);
console.log(md);
