/**
 * Persistence across a real backend process restart. Starts its own backend on a spare port with a fresh
 * database file, so it never touches a running dev stack. No browser.
 *
 *   npm run demo:persistence -w qa
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runDir } from '../src/evidence';

const PORT = Number(process.env.PERSIST_PORT ?? 4555);
const API = `http://127.0.0.1:${PORT}`;
const OUT = runDir('m1-persistence');
const DB = join(mkdtempSync(join(tmpdir(), 'lir-persist-')), 'incidents.db');
const BACKEND = resolve(process.cwd(), '..', 'backend');
// Throwaway operator key for this private backend only; never written anywhere.
const OPERATOR_KEY = `opk_${randomBytes(32).toString('base64url')}`;
const OPERATOR_KEYS = `persist:flytbase:${createHash('sha256').update(OPERATOR_KEY).digest('hex')}`;

const checks: Array<{ id: string; expected: unknown; observed: unknown; pass: boolean }> = [];
const check = (id: string, expected: unknown, observed: unknown) => {
  const pass = JSON.stringify(expected) === JSON.stringify(observed);
  checks.push({ id, expected, observed, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
};

function startBackend(): Promise<ChildProcess> {
  const child = spawn(process.execPath, [resolve(BACKEND, '..', 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/index.ts'], {
    cwd: BACKEND,
    // Simulator and video deliberately unreachable: this check is about the incident record only.
    env: { ...process.env, OPERATOR_KEYS, PORT: String(PORT), INCIDENT_DB_PATH: DB, SIM_URL: 'http://127.0.0.1:1', VIDEO_API_URL: 'http://127.0.0.1:1', VIDEO_AUTOSTART: 'false' },
    stdio: 'ignore',
  });
  return new Promise((ok, fail) => {
    const start = Date.now();
    const poll = async () => {
      try {
        if ((await fetch(`${API}/api/health`)).ok) return ok(child);
      } catch {
        // not up yet
      }
      if (Date.now() - start > 60_000) return fail(new Error('backend did not start'));
      setTimeout(poll, 300);
    };
    void poll();
  });
}

const stop = (c: ChildProcess) => new Promise<void>((r) => (c.exitCode !== null ? r() : (c.once('exit', () => r()), c.kill())));
const operatorToken = async () =>
  (await (await fetch(`${API}/api/operator/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: OPERATOR_KEY }) })).json()).token as string;

const req = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

async function main() {
  let backend = await startBackend();
  const op = await operatorToken();
  const created = (await req('POST', '/api/incidents', { title: 'Persistence check', location: { latitude: 18.5, longitude: 73.7 }, name: 'Asha', organization: 'Site Ops' }, op)).body;
  const joined = (
    await req('POST', `/api/incidents/${created.incidentId}/join`, { secret: created.joinSecret, name: 'Ravi', organization: 'Fire Dept', role: 'field', joinKey: 'persist-1' })
  ).body;
  await req('POST', `/api/incidents/${created.incidentId}/leave`, undefined, joined.sessionToken);
  const active = await req('POST', '/api/incidents', { title: 'Still active', location: { latitude: 1, longitude: 1 }, name: 'X', organization: 'Y' }, op);
  await req('POST', `/api/incidents/${created.incidentId}/end`, undefined, created.sessionToken);
  const before = (await req('GET', `/api/incidents/${created.incidentId}/events`, undefined, created.sessionToken)).body.events;

  await stop(backend);
  check('restart.old-process-gone', true, (await fetch(`${API}/api/health`).then(() => false).catch(() => true)));
  backend = await startBackend();

  const after = await req('GET', `/api/incidents/${created.incidentId}/events`, undefined, created.sessionToken);
  check('persist.events-identical', JSON.stringify(before), JSON.stringify(after.body?.events));
  const state = (await req('GET', `/api/incidents/${created.incidentId}/state`, undefined, created.sessionToken)).body;
  check('persist.status-ended', 'ended', state?.status);
  check('persist.participants', ['Asha', 'Ravi'], state?.participants?.map((p: { name: string }) => p.name));
  check('persist.left-recorded', true, typeof state?.participants?.find((p: { name: string }) => p.name === 'Ravi')?.leftAt === 'number');
  check('persist.ended-still-read-only', 409, (await req('POST', `/api/incidents/${created.incidentId}/leave`, undefined, created.sessionToken)).status);
  check('persist.join-still-refused', 409, (await req('POST', `/api/incidents/${created.incidentId}/join`, { secret: created.joinSecret, name: 'Late', organization: 'Z', role: 'field', joinKey: 'persist-2' })).status);
  check('persist.revoked-session-still-revoked', 401, (await req('GET', `/api/incidents/${created.incidentId}/state`, undefined, joined.sessionToken)).status);
  const otherState = await req('GET', `/api/incidents/${active.body.incidentId}/state`, undefined, active.body.sessionToken);
  check('persist.active-incident-survives', 'active', otherState.body?.status);
  check('persist.cross-incident-still-refused', 403, (await req('GET', `/api/incidents/${active.body.incidentId}/state`, undefined, created.sessionToken)).status);
  await stop(backend);

  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), eventsBeforeRestart: before.length, checks }, null, 2));
  const failed = checks.filter((c) => !c.pass).length;
  console.log(`${checks.length - failed}/${checks.length} checks passed`);
  return failed;
}

main()
  .then((failed) => process.exit(failed ? 1 : 0))
  .catch((e) => {
    console.error(e);
    writeFileSync(join(OUT, 'results.json'), JSON.stringify({ crash: String(e?.stack ?? e), checks }, null, 2));
    process.exit(2);
  });
