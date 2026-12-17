/**
 * Browser-level regression: after an incident ends, no drone telemetry reaches either participant's page.
 * Observes only network traffic (WebSocket frames), so it does not depend on how the product implements revocation.
 *
 *   npm run dev      then      npm run demo:telemetry -w qa
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDir } from '../src/evidence';
import { operatorAuthHeader, signInOperatorUi } from '../src/operator';
import { chromium, request, type Page } from 'playwright';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = runDir('m2-telemetry-revocation');

/** socket.io event frames look like `42/ns,["flytbase/drone-1/telemetry/battery",{...}]`; we only need the event name. */
const TELEMETRY_FRAME = /\["flytbase\/[^/"]+\/telemetry\/[a-z_]+"/;

interface Tap {
  frames: Array<{ t: number; url: string; topic: string; prefix: string }>;
}

function tap(page: Page): Tap {
  const t: Tap = { frames: [] };
  page.on('websocket', (ws) => {
    ws.on('framereceived', ({ payload }) => {
      const text = typeof payload === 'string' ? payload : payload.toString('utf8');
      const m = TELEMETRY_FRAME.exec(text);
      // The prefix carries the socket.io namespace (`42/incident,[...` vs `42[...` for the operator namespace).
      if (m) t.frames.push({ t: Date.now(), url: ws.url(), topic: m[0].slice(2, -1), prefix: text.slice(0, text.indexOf('[')) });
    });
  });
  return t;
}

async function main() {
  const checks: Array<{ id: string; expected: unknown; observed: unknown; pass: boolean }> = [];
  const check = (id: string, expected: unknown, observed: unknown) => {
    const pass = JSON.stringify(expected) === JSON.stringify(observed);
    checks.push({ id, expected, observed, pass });
    console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };

  const api = await request.newContext({ baseURL: API });
  const browser = await chromium.launch();
  const newPage = async () => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    return { page, t: tap(page) };
  };

  // Both participants get in through the UI, exactly as users do.
  const owner = await newPage();
  await signInOperatorUi(owner.page, APP);
  await owner.page.goto(`${APP}/incidents/new`, { waitUntil: 'commit', timeout: 120_000 });
  await owner.page.getByTestId('create-title').fill('Revocation check');
  await owner.page.getByTestId('create-name').fill('Owner');
  await owner.page.getByTestId('create-org').fill('Site Ops');
  await owner.page.getByTestId('create-submit').click();
  await owner.page.getByTestId('participant-list').waitFor({ timeout: 120_000 });
  const link = await owner.page.getByTestId('join-link').inputValue();

  const responder = await newPage();
  await responder.page.goto(link, { waitUntil: 'commit', timeout: 120_000 });
  await responder.page.getByTestId('join-name').fill('Responder');
  await responder.page.getByTestId('join-org').fill('Fire Dept');
  await responder.page.getByTestId('join-submit').click();
  await responder.page.getByTestId('participant-list').waitFor({ timeout: 120_000 });

  // Telemetry must be flowing before the end, otherwise "none after" proves nothing.
  const waitFrames = async (t: Tap, n: number) => {
    const start = Date.now();
    while (t.frames.length < n && Date.now() - start < 60_000) await new Promise((r) => setTimeout(r, 200));
  };
  await waitFrames(owner.t, 10);
  await waitFrames(responder.t, 10);
  check('before.owner-receives', true, owner.t.frames.length >= 10);
  check('before.responder-receives', true, responder.t.frames.length >= 10);
  const sockets = [...new Set(responder.t.frames.map((f) => new URL(f.url).pathname + new URL(f.url).search.replace(/&?(EIO|transport|sid|t)=[^&]*/g, '')))];

  const endButton = owner.page.getByTestId('end-incident');
  if (!(await endButton.isVisible())) {
    for (const [who, p] of [['owner', owner.page], ['responder', responder.page]] as const) {
      await p.screenshot({ path: join(OUT, `failure-${who}.png`) });
      const ids = await p.locator('[data-testid]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')).filter((t) => !/^(device-row|telemetry-|map-)/.test(t!)));
      console.log(`${who} url=${p.url()} testids=${JSON.stringify(ids)}`);
    }
  }
  const timing: Record<string, number> = {};
  owner.page.on('request', (r) => r.url().endsWith('/end') && (timing.endRequestSent = Date.now()));
  owner.page.on('response', (r) => r.url().endsWith('/end') && (timing.endResponseReceived = Date.now()));
  const clickedAt = Date.now();
  await endButton.click();
  timing.firstClickDone = Date.now();
  await endButton.click(); // confirm
  timing.confirmClickDone = Date.now();

  // Oracle: from the moment the product tells a user live access has stopped, no telemetry may reach them.
  // Measured per page, from when that page shows the ended banner (not from the click: on a slow machine
  // the request and its propagation take seconds, and telemetry before that is legitimate).
  const IN_FLIGHT_GRACE_MS = 1000;
  const endedBannerAt = async (page: Page) => {
    await page.getByTestId('incident-ended-banner').waitFor({ timeout: 120_000 });
    return Date.now();
  };
  const [ownerEndedAt, responderEndedAt] = await Promise.all([endedBannerAt(owner.page), endedBannerAt(responder.page)]);
  check('end.owner-sees-ended', true, await owner.page.getByTestId('incident-ended-banner').isVisible());
  check('end.responder-sees-ended', true, await responder.page.getByTestId('incident-ended-banner').isVisible());
  const rel = (t?: number) => (t ? t - clickedAt : null);
  const latency = {
    firstClickDoneMs: rel(timing.firstClickDone),
    confirmClickDoneMs: rel(timing.confirmClickDone),
    endRequestSentMs: rel(timing.endRequestSent),
    endResponseMs: rel(timing.endResponseReceived),
    ownerBannerMs: ownerEndedAt - clickedAt,
    responderBannerMs: responderEndedAt - clickedAt,
  };
  console.log(`click → ended banner: ${JSON.stringify(latency)}`);

  // The simulator publishes position at 2 Hz per drone; 8 s would carry dozens of frames if anything leaked.
  await new Promise((r) => setTimeout(r, 8000));
  const afterOwner = owner.t.frames.filter((f) => f.t > ownerEndedAt + IN_FLIGHT_GRACE_MS);
  const afterResponder = responder.t.frames.filter((f) => f.t > responderEndedAt + IN_FLIGHT_GRACE_MS);
  check('after.owner-receives-none', 0, afterOwner.length);
  check('after.responder-receives-none', 0, afterResponder.length);

  const sim = await (await api.get('/api/control/state', { headers: await operatorAuthHeader(API) })).json();
  check('control.simulator-still-running', true, sim.running === true);

  await responder.page.screenshot({ path: join(OUT, 'responder-after-end.png') });
  await browser.close();
  await api.dispose();

  const result = {
    ranAt: new Date().toISOString(),
    latency,
    inFlightGraceMs: IN_FLIGHT_GRACE_MS,
    framesBeforeClick: { owner: owner.t.frames.filter((f) => f.t <= clickedAt).length, responder: responder.t.frames.filter((f) => f.t <= clickedAt).length },
    framesBetweenClickAndBanner: {
      owner: owner.t.frames.filter((f) => f.t > clickedAt && f.t <= ownerEndedAt).length,
      responder: responder.t.frames.filter((f) => f.t > clickedAt && f.t <= responderEndedAt).length,
    },
    framesAfterBannerPlusGrace: { owner: afterOwner.map((f) => f.topic), responder: afterResponder.map((f) => f.topic) },
    checks,
  };
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(result, null, 2));
  const failed = checks.filter((c) => !c.pass).length;
  console.log(`${checks.length - failed}/${checks.length} checks passed; telemetry socket(s): ${JSON.stringify(sockets)}`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
