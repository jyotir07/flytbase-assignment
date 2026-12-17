/**
 * Operator authentication, observed from outside: what a browser and a raw client can get with and without
 * an operator key. One browser page at a time (memory budget). Judges only by network traffic and visible UI.
 *
 *   QA_OPERATOR_KEY=... npm run demo:operator -w qa      (stack running with the matching OPERATOR_KEYS)
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import { runDir } from '../src/evidence';
import { chromium, type Page } from 'playwright';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const KEY = process.env.QA_OPERATOR_KEY ?? '';
const OUT = runDir('m2-operator-auth');
const TELEMETRY_FRAME = /\["flytbase\/[^/"]+\/telemetry\/[a-z_]+"/;

const checks: Array<{ id: string; expected: unknown; observed: unknown; pass: boolean }> = [];
const check = (id: string, expected: unknown, observed: unknown) => {
  const pass = JSON.stringify(expected) === JSON.stringify(observed);
  checks.push({ id, expected, observed, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function countTelemetry(page: Page) {
  const frames: number[] = [];
  page.on('websocket', (ws) =>
    ws.on('framereceived', ({ payload }) => {
      if (TELEMETRY_FRAME.test(typeof payload === 'string' ? payload : payload.toString('utf8'))) frames.push(Date.now());
    })
  );
  return frames;
}

/** A raw socket.io client, as an attacker on the network would use. */
function rawConnect(auth: Record<string, unknown>): Promise<string> {
  return new Promise((resolve) => {
    const s = io(API, { auth, transports: ['websocket'], reconnection: false });
    const done = (r: string) => {
      s.close();
      resolve(r);
    };
    s.on('connect', () => {
      let got = false;
      s.onAny((event: string) => TELEMETRY_FRAME.test(`["${event}"`) && (got = true));
      s.emit('Subscribe', { topic: 'flytbase/drone-1/telemetry/global_position' });
      setTimeout(() => done(got ? 'connected+telemetry' : 'connected-no-telemetry'), 3000);
    });
    s.on('connect_error', (e) => done(`refused:${e.message}`));
  });
}

async function main() {
  if (!KEY) throw new Error('QA_OPERATOR_KEY is required');

  // Raw clients against the operator namespace.
  check('raw.no-credential', 'refused:unauthorized', await rawConnect({}));
  check('raw.spoofed-org', 'refused:unauthorized', await rawConnect({ 'org-id': 'flytbase' }));
  check('raw.bad-token', 'refused:unauthorized', await rawConnect({ operatorToken: 'guess' }));

  // Control API without a session.
  for (const path of ['/api/control/state', '/api/devices']) {
    check(`http.no-session${path}`, 401, (await fetch(`${API}${path}`)).status);
  }
  const cmd = await fetch(`${API}/api/control/command`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: 'drone-1', type: 'takeoff' }) });
  check('http.no-session-command', 401, cmd.status);

  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1024, height: 700 } })).newPage();
  const frames = countTelemetry(page);

  // 1. Cockpit without a session: sign-in form, no telemetry on the wire.
  await page.goto(`${APP}/`, { waitUntil: 'commit', timeout: 120_000 });
  await page.getByTestId('operator-key').waitFor({ timeout: 120_000 });
  await sleep(4000);
  check('ui.signed-out-shows-sign-in', true, await page.getByTestId('operator-sign-in').isVisible());
  check('ui.signed-out-no-telemetry', 0, frames.length);

  // 2. Wrong key.
  await page.getByTestId('operator-key').fill('opk_definitely_not_a_valid_operator_key_000');
  await page.getByTestId('operator-sign-in').click();
  await page.getByTestId('form-error').waitFor({ timeout: 60_000 });
  check('ui.wrong-key-refused', 'invalid operator key', await page.getByTestId('form-error').innerText());

  // 3. Valid key: cockpit appears and telemetry flows.
  await page.getByTestId('operator-key').fill(KEY);
  await page.getByTestId('operator-sign-in').click();
  await page.getByTestId('socket-status').waitFor({ timeout: 120_000 });
  const start = Date.now();
  while (frames.length < 10 && Date.now() - start < 60_000) await sleep(250);
  check('ui.signed-in-receives-telemetry', true, frames.length >= 10);
  check('ui.key-not-stored', false, await page.evaluate((k) => JSON.stringify({ ...sessionStorage, ...localStorage }).includes(k), KEY));
  await page.screenshot({ path: join(OUT, 'operator-signed-in.png'), timeout: 15_000 }).catch(() => undefined);

  // 4. Sign out: telemetry stops (measured from when the sign-in form is back), session token is dead.
  const token = await page.evaluate(() => JSON.parse(sessionStorage.getItem('lir.operator') ?? '{}').token as string);
  await page.getByTestId('operator-sign-out').click();
  await page.getByTestId('operator-key').waitFor({ timeout: 60_000 });
  const signedOutAt = Date.now();
  await sleep(6000);
  check('ui.signed-out-telemetry-stops', 0, frames.filter((t) => t > signedOutAt + 1000).length);
  check('http.revoked-token-refused', 401, (await fetch(`${API}/api/control/state`, { headers: { authorization: `Bearer ${token}` } })).status);
  check('raw.revoked-token-refused', 'refused:unauthorized', await rawConnect({ operatorToken: token }));

  // 5. Control panel requires sign-in too.
  await page.goto(`${API}/dashboard`, { waitUntil: 'commit', timeout: 60_000 });
  await page.getByTestId('dash-signin').waitFor({ timeout: 60_000 });
  check('dashboard.signed-out-shows-sign-in', true, await page.getByTestId('dash-signin').isVisible());
  await page.getByTestId('dash-key').fill(KEY);
  await page.getByTestId('dash-key').press('Enter');
  await page.getByText('connected', { exact: true }).first().waitFor({ timeout: 60_000 });
  check('dashboard.signed-in-socket-connected', 'connected', await page.getByTestId('dash-socket').innerText());

  await browser.close();
}

main()
  .then(() => {
    writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), checks }, null, 2));
    const failed = checks.filter((c) => !c.pass).length;
    console.log(`${checks.length - failed}/${checks.length} checks passed`);
    process.exit(failed ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    writeFileSync(join(OUT, 'results.json'), JSON.stringify({ crash: String(e?.stack ?? e), checks }, null, 2));
    process.exit(2);
  });
