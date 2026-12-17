/**
 * M1 exit gate: two independent browser contexts drive the real stack.
 * Writes screenshots and results.json to evidence/m1/. Exits non-zero if any check fails.
 *
 *   npm run dev            (backend :4000, simulator, frontend :5173)
 *   npm run demo:m1 -w qa
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDir } from '../src/evidence';
import { operatorAuthHeader, signInOperatorUi } from '../src/operator';
import { chromium, request, type Page } from 'playwright';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = runDir('m1');

interface Check {
  id: string;
  description: string;
  expected: unknown;
  observed: unknown;
  pass: boolean;
}
const checks: Check[] = [];
const log: string[] = [];
const note = (m: string) => {
  const line = `${new Date().toISOString()} ${m}`;
  log.push(line);
  console.log(line);
};
function check(id: string, description: string, expected: unknown, observed: unknown) {
  const pass = JSON.stringify(expected) === JSON.stringify(observed);
  checks.push({ id, description, expected, observed, pass });
  note(`${pass ? 'PASS' : 'FAIL'} ${id}: ${description} — expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
}

async function rows(page: Page) {
  return page.locator('[data-testid="participant-list"] > li').evaluateAll((els) =>
    els.map((e) => ({ name: (e as HTMLElement).dataset.name, state: (e as HTMLElement).dataset.state }))
  );
}

async function waitRows(page: Page, pred: (r: Array<{ name?: string; state?: string }>) => boolean, ms = 10_000) {
  const start = Date.now();
  let last: Array<{ name?: string; state?: string }> = [];
  while (Date.now() - start < ms) {
    last = await rows(page);
    if (pred(last)) return { rows: last, ms: Date.now() - start };
    await page.waitForTimeout(100);
  }
  return { rows: last, ms: -1 };
}

const count = (r: Array<{ name?: string }>, name: string) => r.filter((x) => x.name === name).length;
const stateOf = (r: Array<{ name?: string; state?: string }>, name: string) => r.find((x) => x.name === name)?.state;

async function main() {
  const health = await (await fetch(`${API}/api/health`)).json();
  note(`health: ${JSON.stringify(health)}`);

  const browser = await chromium.launch();
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const owner = await ctxA.newPage();
  const responder = await ctxB.newPage();
  const consoleErrors: string[] = [];
  const badResponses: string[] = [];
  for (const [who, p] of [['A', owner], ['B', responder]] as const) {
    p.on('console', (m) => m.type() === 'error' && consoleErrors.push(`${who}: ${m.text()}`));
    p.on('pageerror', (e) => consoleErrors.push(`${who} pageerror: ${e.message}`));
    p.on('response', (r) => r.status() >= 400 && badResponses.push(`${who}: ${r.status()} ${r.url().split('?')[0]}`));
  }

  // 1. Owner (context A) signs in as an operator, then creates the incident through the UI.
  await signInOperatorUi(owner, APP);
  await owner.goto(`${APP}/incidents/new`);
  await owner.getByTestId('create-title').fill('Warehouse 3 fire');
  await owner.getByTestId('create-name').fill('Asha');
  await owner.getByTestId('create-org').fill('Site Ops');
  await owner.getByTestId('create-submit').click();
  await owner.waitForURL(/\/i\/[0-9a-f-]{36}$/);
  const incidentId = owner.url().split('/i/')[1];
  const link = await owner.getByTestId('join-link').inputValue();
  note(`incident ${incidentId} created; join link ${link.replace(/#k=.*/, '#k=<secret>')}`);
  check('create.link-format', 'join link carries the secret in the URL fragment', true, /\/i\/[0-9a-f-]{36}\/join#k=[A-Za-z0-9_-]{22}$/.test(link));
  await owner.screenshot({ path: join(OUT, '01-owner-created.png') });

  // 2. Responder (context B) opens the link and double-clicks Join.
  const joinPosts: string[] = [];
  responder.on('request', (r) => r.method() === 'POST' && r.url().includes('/join') && joinPosts.push(r.url()));
  await responder.goto(link);
  await responder.getByTestId('join-name').fill('Ravi');
  await responder.getByTestId('join-org').fill('Fire Dept');
  await responder.getByTestId('join-role').selectOption('field');
  await responder.getByTestId('join-submit').dblclick();
  await responder.waitForURL(new RegExp(`/i/${incidentId}$`));
  check('join.double-click.requests', 'a double-click on Join sends one join request (button disabled while pending)', 1, joinPosts.length);

  // 3. Each context sees the other, online, exactly once.
  const bothOnline = (r: Array<{ name?: string; state?: string }>) => stateOf(r, 'Asha') === 'online' && stateOf(r, 'Ravi') === 'online';
  const seenByA = await waitRows(owner, bothOnline);
  const seenByB = await waitRows(responder, bothOnline);
  check('presence.A-sees-B', 'owner sees Ravi online', 'online', stateOf(seenByA.rows, 'Ravi'));
  check('presence.B-sees-A', 'responder sees Asha online', 'online', stateOf(seenByB.rows, 'Asha'));
  check('join.double-click.once-A', 'Ravi appears exactly once in the owner view', 1, count(seenByA.rows, 'Ravi'));
  check('join.double-click.once-B', 'Ravi appears exactly once in the responder view', 1, count(seenByB.rows, 'Ravi'));
  note(`B visible to A after ${seenByA.ms} ms of polling`);
  await owner.screenshot({ path: join(OUT, '02-owner-sees-responder.png') });
  await responder.screenshot({ path: join(OUT, '03-responder-sees-owner.png') });

  const ownerToken = await owner.evaluate((id) => JSON.parse(localStorage.getItem(`lir.session.${id}`)!).token as string, incidentId);
  const responderToken = await responder.evaluate((id) => JSON.parse(localStorage.getItem(`lir.session.${id}`)!).token as string, incidentId);
  const api = await request.newContext({ baseURL: API });
  const authed = (t: string) => ({ headers: { authorization: `Bearer ${t}` } });
  const apiState = await (await api.get(`/api/incidents/${incidentId}/state`, authed(ownerToken))).json();
  check('join.double-click.once-api', 'server record has one participant named Ravi', 1, apiState.participants.filter((p: { name: string }) => p.name === 'Ravi').length);

  // 3b. Server-side dedupe without the UI's protection: two concurrent POSTs with the same joinKey.
  const secret = link.split('#k=')[1];
  const body = { secret, name: 'Meera', organization: 'Police', role: 'remote', joinKey: 'demo-same-key' };
  const [r1, r2] = await Promise.all([
    api.post(`/api/incidents/${incidentId}/join`, { data: body }),
    api.post(`/api/incidents/${incidentId}/join`, { data: body }),
  ]);
  const [j1, j2] = [await r1.json(), await r2.json()];
  check('join.api-double-submit', 'two concurrent joins with the same joinKey return the same participant', true, r1.ok() && r2.ok() && j1.participantId === j2.participantId);
  const meera = await waitRows(owner, (r) => count(r, 'Meera') >= 1);
  await owner.waitForTimeout(500);
  check('join.api-double-submit.once-A', 'Meera appears exactly once in the owner view', 1, count(await rows(owner), 'Meera'));
  note(`Meera visible after ${meera.ms} ms`);

  // 4. Reload keeps the same participant.
  const t0 = Date.now();
  // Wait for the app's own state, not the window load event (Cesium tile/terrain loading can hold `load` back).
  await responder.reload({ waitUntil: 'commit', timeout: 120_000 });
  await responder.getByTestId('participant-list').waitFor({ timeout: 120_000 });
  const back = await waitRows(responder, bothOnline, 20_000);
  note(`responder back online after reload in ${Date.now() - t0} ms`);
  await owner.waitForTimeout(4000); // longer than the 3 s offline grace
  const afterReload = await rows(owner);
  check('reload.no-duplicate', 'after reload Ravi still appears exactly once', 1, count(afterReload, 'Ravi'));
  check('reload.online', 'after reload Ravi is online in the owner view', 'online', stateOf(afterReload, 'Ravi'));
  check('reload.responder-restored', 'responder view restored after reload', 'online', stateOf(back.rows, 'Asha'));
  const ev1 = (await (await api.get(`/api/incidents/${incidentId}/events`, authed(ownerToken))).json()).events as Array<{
    type: string;
    payload: { participantId?: string; state?: string };
  }>;
  const raviId = apiState.participants.find((p: { name: string }) => p.name === 'Ravi').id;
  const raviConn = ev1.filter((e) => e.type === 'participant.connection' && e.payload.participantId === raviId).map((e) => e.payload.state);
  note(`Ravi connection events across the reload: ${JSON.stringify(raviConn)}`);

  // 5. Cross-incident access is refused.
  const other = await (
    await api.post('/api/incidents', {
      headers: await operatorAuthHeader(API),
      data: { title: 'Other incident', location: { latitude: 1, longitude: 1 }, name: 'X', organization: 'Y' },
    })
  ).json();
  const cross = await api.get(`/api/incidents/${other.incidentId}/state`, authed(responderToken));
  check('access.cross-incident', "responder's token is refused on another incident", 403, cross.status());
  const crossPage = await ctxB.newPage();
  await crossPage.goto(`${APP}/i/${other.incidentId}`);
  check('access.cross-incident.ui', 'responder browser has no way into the other incident', true, await crossPage.getByTestId('incident-no-session').isVisible());
  await crossPage.close();

  // 6. Leave: the owner sees it.
  await responder.getByTestId('leave-incident').click();
  await responder.getByTestId('incident-left-notice').waitFor();
  const left = await waitRows(owner, (r) => stateOf(r, 'Ravi') === 'left');
  check('leave.visible', 'owner sees Ravi as left', 'left', stateOf(left.rows, 'Ravi'));
  note(`leave visible to owner after ${left.ms} ms`);
  check('leave.token-revoked', "a left participant's token is rejected", 401, (await api.get(`/api/incidents/${incidentId}/state`, authed(responderToken))).status());
  await owner.screenshot({ path: join(OUT, '04-owner-sees-leave.png') });
  await responder.screenshot({ path: join(OUT, '05-responder-left.png') });

  // 7. End: owner ends it; live access stops; the record stays readable and read-only.
  await owner.getByTestId('end-incident').click();
  await owner.getByTestId('end-incident').click(); // confirm
  await owner.getByTestId('incident-ended-banner').waitFor();
  check('end.owner-banner', 'owner sees the ended banner', true, await owner.getByTestId('incident-ended-banner').isVisible());
  check('end.status', 'header status is ended', 'ended', await owner.getByTestId('incident-status').innerText());
  check('end.link-closed', 'incident connection is closed', 'incident closed', await owner.getByTestId('incident-link-status').innerText());
  const endedRows = await rows(owner);
  check('end.no-live-presence', 'after end nobody is shown online (PRD §8.1: old info never looks live)', 0, endedRows.filter((r) => r.state === 'online').length);
  await owner.screenshot({ path: join(OUT, '06-owner-ended.png') });

  const ctxC = await browser.newContext();
  const late = await ctxC.newPage();
  await late.goto(link);
  await late.getByTestId('join-name').fill('Late Person');
  await late.getByTestId('join-org').fill('Gas Utility');
  await late.getByTestId('join-submit').click();
  await late.getByTestId('form-error').waitFor();
  check('end.join-refused', 'join link is refused after end', 'incident has ended', await late.getByTestId('form-error').innerText());
  await late.screenshot({ path: join(OUT, '07-join-after-end-refused.png') });

  check('end.write-refused', 'writes after end are refused', 409, (await api.post(`/api/incidents/${incidentId}/leave`, authed(ownerToken))).status());
  const finalState = await (await api.get(`/api/incidents/${incidentId}/state`, authed(ownerToken))).json();
  check('end.record-readable', 'the record is still readable with the owner session', 'ended', finalState.status);
  const events = (await (await api.get(`/api/incidents/${incidentId}/events`, authed(ownerToken))).json()).events as Array<{ seq: number; type: string; ts: number }>;
  check('record.last-event', 'last event in the record is incident.ended', 'incident.ended', events.at(-1)?.type);
  check('record.gapless', 'seq is 1..n with no gaps', true, events.every((e, i) => e.seq === i + 1));
  check('record.ts-ordered', 'timestamps never go backwards', true, events.every((e, i) => i === 0 || e.ts >= events[i - 1].ts));
  writeFileSync(join(OUT, 'event-log.json'), JSON.stringify(events, null, 2));

  // The only tolerated failure: Cesium ion rejects CesiumJS's bundled default token for World Terrain; the starter
  // falls back to flat terrain (docs/reference.md, MAP_TERRAIN). It happens on the untouched starter page too.
  const KNOWN_EXTERNAL = [/^[AB]: 401 https:\/\/api\.cesium\.com\/v1\/assets\/1\/endpoint$/];
  const unexpectedResponses = badResponses.filter((r) => !KNOWN_EXTERNAL.some((k) => k.test(r)));
  // Generic "Failed to load resource" lines are covered by the URL-level response check above.
  const unexpectedConsole = consoleErrors.filter((e) => !/Failed to load resource/.test(e));
  check('http.no-unexpected-failures', 'no failed HTTP responses except the known Cesium ion token rejection', [], unexpectedResponses);
  check('console.no-errors', 'no console errors or page errors in either context', [], unexpectedConsole);
  writeFileSync(join(OUT, 'browser-errors-all.json'), JSON.stringify({ badResponses, consoleErrors }, null, 2));

  await browser.close();
  await api.dispose();

  const failed = checks.filter((c) => !c.pass);
  const result = { ranAt: new Date().toISOString(), app: APP, api: API, health, incidentId, passed: checks.length - failed.length, failed: failed.length, checks, log };
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(result, null, 2));
  note(`${result.passed}/${checks.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ crashed: String(e?.stack ?? e), checks, log }, null, 2));
  process.exit(2);
});
