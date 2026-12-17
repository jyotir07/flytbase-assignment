#!/usr/bin/env node
/**
 * Runs backend, simulator and frontend for harness runs, capturing what is needed to explain a crash:
 * per-service stdout and stderr, exit code and signal (exits.jsonl), and Node diagnostic reports on fatal
 * errors and uncaught exceptions. No file watchers: a crashed service stays down, so the crash is visible.
 *
 *   node scripts/run-stack.mjs               # until Ctrl+C; evidence/stack-runs/<timestamp>/
 *   node scripts/run-stack.mjs --self-test   # proves each capture path with deliberately crashing children
 *   create a file named STOP in the run folder to stop all services cleanly (signals are unreliable on Windows)
 *
 * Environment (OPERATOR_KEYS etc.) is passed through unchanged. Nothing here prints or stores its values.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const VITE = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const selfTest = process.argv.includes('--self-test');
const DIR = join(ROOT, 'evidence', selfTest ? 'stack-runner-selftest' : 'stack-runs', stamp);
const REPORTS = join(DIR, 'reports');
mkdirSync(REPORTS, { recursive: true });

/** Flags that make a dying Node process leave evidence behind. */
const diagnostics = ['--trace-uncaught', '--report-on-fatalerror', '--report-uncaught-exception', `--report-directory=${REPORTS}`];

const children = new Map();
let stopping = false;

function start(name, args, cwd, extraEnv = {}) {
  const out = createWriteStream(join(DIR, `${name}.out.log`));
  const err = createWriteStream(join(DIR, `${name}.err.log`));
  const startedAt = Date.now();
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(out);
  child.stderr.pipe(err);
  children.set(name, child);
  console.log(`[run-stack] ${name} started (pid ${child.pid})`);
  return new Promise((done) => {
    child.on('exit', (code, signal) => {
      const record = { service: name, pid: child.pid, code, signal, at: new Date().toISOString(), uptimeMs: Date.now() - startedAt, stoppedByRunner: stopping };
      appendFileSync(join(DIR, 'exits.jsonl'), JSON.stringify(record) + '\n');
      console.log(`[run-stack] ${name} exited code=${code} signal=${signal}${stopping ? ' (stopped by runner)' : ' (UNEXPECTED)'}`);
      children.delete(name);
      done(record);
    });
  });
}

function stopAll() {
  if (stopping) return;
  stopping = true;
  for (const child of children.values()) child.kill();
  setTimeout(() => process.exit(0), 3000).unref();
}

if (selfTest) {
  // Each child crashes in a different way; each must leave the expected evidence.
  const cases = [
    { name: 'uncaught-exception', code: "setTimeout(() => { throw new Error('selftest uncaught') }, 50)", expect: { report: true, stderr: /selftest uncaught/ } },
    { name: 'heap-exhaustion', code: 'const a = []; for (;;) a.push(new Array(1e5).fill(1))', flags: ['--max-old-space-size=24'], expect: { report: true, stderr: /heap|memory/i } },
    { name: 'clean-exit-with-output', code: "console.log('hello stdout'); console.error('hello stderr'); process.exit(3)", expect: { report: false, stdout: /hello stdout/, exitCode: 3 } },
  ];
  const outcome = [];
  for (const c of cases) {
    const before = existsSync(REPORTS) ? readdirSync(REPORTS).length : 0;
    const rec = await start(c.name, [...diagnostics, ...(c.flags ?? []), '-e', c.code], ROOT);
    await new Promise((r) => setTimeout(r, 300));
    const fs = await import('node:fs');
    const stderr = fs.readFileSync(join(DIR, `${c.name}.err.log`), 'utf8');
    const stdout = fs.readFileSync(join(DIR, `${c.name}.out.log`), 'utf8');
    const reportWritten = readdirSync(REPORTS).length > before;
    const ok =
      reportWritten === c.expect.report &&
      (!c.expect.stderr || c.expect.stderr.test(stderr)) &&
      (!c.expect.stdout || c.expect.stdout.test(stdout)) &&
      (c.expect.exitCode === undefined || rec.code === c.expect.exitCode) &&
      rec.code !== 0;
    outcome.push({ case: c.name, ok, exit: { code: rec.code, signal: rec.signal }, reportWritten, stderrBytes: stderr.length, stdoutBytes: stdout.length });
  }
  writeFileSync(join(DIR, 'selftest.json'), JSON.stringify(outcome, null, 2));
  for (const o of outcome) console.log(`${o.ok ? 'PASS' : 'FAIL'} ${o.case} ${JSON.stringify(o)}`);
  process.exit(outcome.every((o) => o.ok) ? 0 : 1);
}

writeFileSync(
  join(DIR, 'run.json'),
  JSON.stringify({ startedAt: new Date().toISOString(), node: process.version, platform: process.platform, operatorKeysConfigured: Boolean(process.env.OPERATOR_KEYS), diagnostics }, null, 2)
);
process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);
setInterval(() => existsSync(join(DIR, 'STOP')) && stopAll(), 1000);
console.log(`[run-stack] logging to ${DIR}`);
void start('backend', [...diagnostics, TSX, 'src/index.ts'], join(ROOT, 'backend'), { VIDEO_AUTOSTART: process.env.VIDEO_AUTOSTART ?? 'false' });
setTimeout(() => {
  void start('simulator', [...diagnostics, TSX, 'src/index.ts'], join(ROOT, 'simulator'));
  void start('frontend', [VITE, '--host', '--port', '5173'], join(ROOT, 'frontend'));
}, 3000);
