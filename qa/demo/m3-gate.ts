/**
 * M3 exit gate: communication and history. Actors: A (owner, browser), B (responder, browser, mocked location),
 * C (responder driven by the harness through the public API and socket: an independent third client), and later
 * D (a late joiner, browser). The harness keeps its own model of what each actor must see; it never reads it from
 * the product.
 *
 *   QA_OPERATOR_KEY=... npm run demo:m3 -w qa      (stack running with the matching OPERATOR_KEYS)
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { io, type Socket } from 'socket.io-client';
import { chromium, type Locator, type Page } from 'playwright';
import { runDir } from '../src/evidence';
import { signInOperatorUi } from '../src/operator';
import { installMapProbe, readScene } from '../src/probes/map-probe';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = runDir('m3');
const B_AT = { latitude: 18.5605, longitude: 73.6935 };

const checks: Array<{ id: string; expected: unknown; observed: unknown; pass: boolean }> = [];
const log: string[] = [];
const note = (m: string) => (log.push(`${new Date().toISOString()} ${m}`), console.log(m));
const check = (id: string, expected: unknown, observed: unknown) => {
  const pass = JSON.stringify(expected) === JSON.stringify(observed);
  checks.push({ id, expected, observed, pass });
  note(`${pass ? 'PASS' : 'FAIL'} ${id}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs: number): Promise<{ value: T; ms: number }> {
  const start = Date.now();
  let value = await fn();
  while (!ok(value) && Date.now() - start < timeoutMs) {
    await sleep(250);
    value = await fn();
  }
  return { value, ms: ok(value) ? Date.now() - start : -1 };
}
const clickLatencyMs: Record<string, number> = {};
async function click(target: Locator, label: string) {
  const start = Date.now();
  await target.click({ timeout: 120_000 });
  clickLatencyMs[label] = Date.now() - start;
}
const attr = (l: Locator, a: string) => l.getAttribute(a, { timeout: 2000 }).catch(() => null);

/** Every text a page received over its WebSockets: the network-level view of what reached that user. */
function wireTap(page: Page) {
  const received: string[] = [];
  page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => received.push(typeof payload === 'string' ? payload : payload.toString('utf8'))));
  return received;
}

async function main() {
  const browser = await chromium.launch();
  const newActor = async (geolocation?: { latitude: number; longitude: number }) => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 }, ...(geolocation ? { geolocation, permissions: ['geolocation'] } : {}) });
    await installMapProbe(ctx);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => r.status() >= 400 && !/api\.cesium\.com\/v1\/assets\/1\/endpoint/.test(r.url()) && errors.push(`${r.status()} ${r.url().split('?')[0]}`));
    return { ctx, page, errors, wire: wireTap(page) };
  };
  const A = await newActor({ latitude: 18.562, longitude: 73.695 });
  const B = await newActor(B_AT);

  // Setup: A opens the incident, B joins by link in a browser, C joins by link through the API.
  await signInOperatorUi(A.page, APP);
  await A.page.goto(`${APP}/incidents/new`, { waitUntil: 'commit', timeout: 120_000 });
  await A.page.getByTestId('create-title').fill('M3 gate incident');
  await A.page.getByTestId('create-name').fill('Asha');
  await A.page.getByTestId('create-org').fill('Site Ops');
  await A.page.getByTestId('create-submit').click();
  await A.page.getByTestId('participant-list').waitFor({ timeout: 120_000 });
  const link = await A.page.getByTestId('join-link').inputValue();
  const incidentId = link.split('/i/')[1].split('/join')[0];
  const secret = link.split('#k=')[1];
  await B.page.goto(link, { waitUntil: 'commit', timeout: 120_000 });
  await B.page.getByTestId('join-name').fill('Ravi');
  await B.page.getByTestId('join-org').fill('Fire Dept');
  await B.page.getByTestId('join-submit').click();
  await B.page.getByTestId('participant-list').waitFor({ timeout: 120_000 });

  const cJoin = await (
    await fetch(`${API}/api/incidents/${incidentId}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret, name: 'Meera', organization: 'Police', role: 'remote', joinKey: `c-${Date.now()}` }) })
  ).json();
  const C = { id: cJoin.participantId as string, token: cJoin.sessionToken as string };
  const cPost = async (path: string, body: object) =>
    fetch(`${API}/api/incidents/${incidentId}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${C.token}` }, body: JSON.stringify(body) });
  // C behaves like a client: it confirms delivery of every message addressed to it.
  const cSeen = new Map<string, { text: string; audience: string }>();
  const cSocket: Socket = io(`${API}/incident`, { auth: { incidentId, token: C.token }, transports: ['websocket'] });
  cSocket.on('connect', () => cSocket.emit('incident:resume', { since: 0 }));
  cSocket.on('incident:frame', (f: { event: { type: string; actorId: string; payload: { messageId: string; text: string; audience: string } } }) => {
    if (f.event.type !== 'message.posted' || f.event.actorId === C.id) return;
    cSeen.set(f.event.payload.messageId, { text: f.event.payload.text, audience: f.event.payload.audience });
    void cPost('/receipts', { messageId: f.event.payload.messageId, kind: 'delivered' });
  });

  const ids = async (page: Page, name: string) =>
    (await page.locator(`[data-testid^="participant-row-"][data-name="${name}"]`).getAttribute('data-testid', { timeout: 60_000 }))!.replace('participant-row-', '');
  await poll(() => A.page.locator('[data-testid^="participant-row-"]').count(), (n) => n === 3, 30_000);
  const bId = await ids(A.page, 'Ravi');
  const cId = await ids(A.page, 'Meera');
  check('setup.three-participants', [true, C.id], [bId.length > 0, cId]);

  const sendMessage = async (page: Page, o: { text: string; audience?: 'all' | 'direct' | 'group'; to?: string[]; urgent?: boolean; ack?: boolean }, label: string) => {
    await click(page.getByTestId('tab-messages'), `${label}: open messages`);
    await page.getByTestId('message-audience').selectOption(o.audience ?? 'all');
    for (const id of o.to ?? []) await page.getByTestId(`recipient-${id}`).check();
    if (o.urgent) await page.getByTestId('message-urgent').check();
    if (o.ack) await page.getByTestId('message-ack-required').check();
    await page.getByTestId('message-text').fill(o.text);
    await click(page.getByTestId('message-send'), `${label}: send`);
  };
  const rowByText = (page: Page, text: string) => page.locator('[data-testid^="message-row-"]', { hasText: text });

  // 1. Urgent broadcast with acknowledgement (§6.4 "one to everyone", "did it land?").
  const urgent = 'All crews pull back to the gate';
  await sendMessage(A.page, { text: urgent, urgent: true, ack: true }, 'urgent');
  const banner = await poll(() => B.page.getByTestId('urgent-banner').innerText().catch(() => ''), (t) => t.includes(urgent), 30_000);
  check('urgent.banner-reaches-responder', true, banner.ms >= 0);
  await poll(async () => [...cSeen.values()].some((m) => m.text === urgent), (v) => v, 30_000);
  const aRow = rowByText(A.page, urgent);
  const deliveredAll = await poll(async () => [await attr(aRow, 'data-delivered'), await attr(aRow, 'data-expected')], (v) => v[0] === '2' && v[1] === '2', 30_000);
  check('urgent.sender-sees-delivered-2-of-2', ['2', '2'], deliveredAll.value);
  check('urgent.delivery-is-not-acknowledgement', '0', await attr(aRow, 'data-acknowledged'));
  await click(B.page.getByTestId('urgent-ack'), 'B acknowledges');
  check('urgent.sender-sees-acknowledged-1-of-2', '1', (await poll(() => attr(aRow, 'data-acknowledged'), (v) => v === '1', 30_000)).value);
  const urgentId = (await aRow.getAttribute('data-testid'))!.replace('message-row-', '');
  await cPost('/receipts', { messageId: urgentId, kind: 'acknowledged' });
  check('urgent.sender-sees-acknowledged-2-of-2', '2', (await poll(() => attr(aRow, 'data-acknowledged'), (v) => v === '2', 30_000)).value);
  check('urgent.banner-gone-after-ack', 0, (await poll(() => B.page.getByTestId('urgent-banner').count(), (n) => n === 0, 15_000)).value);

  // 2. Direct message A → C: C receives it; it never reaches B's browser, not even on the wire (§6.4 "one to one").
  const dm = 'Meera, can you hold the north road?';
  await sendMessage(A.page, { text: dm, audience: 'direct', to: [cId] }, 'dm');
  check('direct.recipient-receives', true, (await poll(async () => [...cSeen.values()].some((m) => m.text === dm), (v) => v, 30_000)).ms >= 0);
  await sleep(2000);
  check('direct.never-reaches-other-participant-wire', false, B.wire.some((f) => f.includes(dm)));
  check('direct.not-listed-for-other-participant', 0, await rowByText(B.page, dm).count());

  // 3. Group B → {A, C} (§6.4 "one to a group").
  const group = 'Hazmat team: stay near tank 3';
  await sendMessage(B.page, { text: group, audience: 'group', to: [await ids(B.page, 'Asha'), cId] }, 'group');
  check('group.member-A-receives', 1, (await poll(() => rowByText(A.page, group).count(), (n) => n === 1, 30_000)).value);
  check('group.member-C-receives', true, (await poll(async () => [...cSeen.values()].some((m) => m.text === group), (v) => v, 30_000)).ms >= 0);

  // 4. Annotations (§6.2): an area everyone sees at the same place; a revision replaces it; removal hides it.
  const area: Array<[number, number]> = [[73.694, 18.5615], [73.6955, 18.5615], [73.6955, 18.5625]];
  await click(A.page.getByTestId('tab-notes'), 'A notes tab');
  await A.page.getByTestId('annotation-shape').selectOption('polygon');
  await A.page.getByTestId('annotation-category').selectOption('no_go');
  await A.page.getByTestId('annotation-label').fill('No-go north');
  await A.page.getByTestId('annotation-coords').fill(area.map(([lon, lat]) => `${lat}, ${lon}`).join('\n'));
  await click(A.page.getByTestId('annotation-submit'), 'A places area');
  await click(B.page.getByTestId('tab-notes'), 'B notes tab');
  const bRow = B.page.locator('[data-testid^="annotation-row-"]', { hasText: 'No-go north' });
  await bRow.waitFor({ timeout: 30_000 });
  const annId = (await bRow.getAttribute('data-testid'))!.replace('annotation-row-', '');
  const vertices = async (page: Page) => (await readScene(page)).entities.find((e) => e.id === `ov:a:${annId}`)?.polygon?.map((v) => [+v.lon.toFixed(6), +v.lat.toFixed(6)]) ?? null;
  const onB = await poll(() => vertices(B.page), (v) => v !== null && v.length === 3, 30_000);
  check('annotation.same-geometry-for-everyone', area, onB.value);

  const wider: Array<[number, number]> = [...area, [73.694, 18.5625]];
  await click(B.page.getByTestId(`annotation-edit-${annId}`), 'B edits area');
  await B.page.getByTestId('annotation-coords').fill(wider.map(([lon, lat]) => `${lat}, ${lon}`).join('\n'));
  await click(B.page.getByTestId('annotation-submit'), 'B saves v2');
  const onA = await poll(() => vertices(A.page), (v) => v !== null && v.length === 4, 30_000);
  check('annotation.revision-reaches-others', wider, onA.value);
  const aAnn = A.page.getByTestId(`annotation-row-${annId}`);
  check('annotation.version-2-current', '2', await attr(aAnn, 'data-version'));
  check('annotation.old-version-marked-superseded', 1, await A.page.getByTestId(`annotation-superseded-${annId}-1`).count());
  check('annotation.revision-attributed-to-reviser', true, (await aAnn.innerText()).includes('v2 by Ravi'));
  await click(A.page.getByTestId(`annotation-retire-${annId}`), 'A removes area');
  check('annotation.removed-from-map', null, (await poll(() => vertices(B.page), (v) => v === null, 30_000)).value);
  check('annotation.removal-kept-in-list', 'yes', (await poll(() => attr(B.page.getByTestId(`annotation-row-${annId}`), 'data-retired'), (v) => v === 'yes', 15_000)).value);

  // 5. Observation tied to where it was made (§6.3).
  const obs = 'Gas cylinder venting behind building C';
  await B.page.getByTestId('observation-text').fill(obs);
  await click(B.page.getByTestId('observation-submit'), 'B shares observation');
  await click(A.page.getByTestId('tab-notes'), 'A notes tab again');
  const aObs = A.page.locator('[data-testid^="observation-row-"]', { hasText: obs });
  await aObs.waitFor({ timeout: 30_000 });
  check('observation.attributed', 'Ravi', await aObs.getAttribute('data-by'));
  const obsId = (await aObs.getAttribute('data-testid'))!.replace('observation-row-', '');
  const obsMarker = await poll(async () => (await readScene(A.page)).entities.find((e) => e.id === `ov:o:${obsId}`), (e) => !!e, 15_000);
  const m = obsMarker.value;
  check('observation.on-map-where-made', true, !!m && Math.abs(m.lat! - B_AT.latitude) < 1e-5 && Math.abs(m.lon! - B_AT.longitude) < 1e-5);

  // 6. Network recovery (§6.4 "did it land?", §8.3): B goes offline; messages flow both ways once it returns, once each.
  const whileAway = 'Update while Ravi was offline';
  const fromOffline = 'Written by Ravi while offline';
  await B.ctx.setOffline(true);
  await sendMessage(A.page, { text: whileAway }, 'A while B offline');
  await sendMessage(B.page, { text: fromOffline }, 'B while offline');
  check('offline.own-message-shown-as-sending', 'sending', await attr(rowByText(B.page, fromOffline), 'data-status'));
  const awayRow = rowByText(A.page, whileAway);
  const partial = await poll(() => attr(awayRow, 'data-delivered'), (v) => v === '1', 30_000);
  check('offline.sender-sees-not-yet-delivered-to-B', ['1', true], [partial.value, (await awayRow.innerText()).includes('waiting for Ravi')]);
  await sleep(5000);
  await B.ctx.setOffline(false);
  const backOnB = await poll(() => rowByText(B.page, whileAway).count(), (n) => n >= 1, 60_000);
  check('offline.missed-message-arrives-once', 1, backOnB.value);
  check('offline.queued-message-arrives-once', 1, (await poll(() => rowByText(A.page, fromOffline).count(), (n) => n >= 1, 60_000)).value);
  await sleep(2000);
  check('offline.no-duplicates-after-recovery', [1, 1], [await rowByText(B.page, whileAway).count(), await rowByText(A.page, fromOffline).count()]);
  check('offline.own-message-now-sent', 'sent', (await poll(() => attr(rowByText(B.page, fromOffline), 'data-status'), (v) => v === 'sent', 30_000)).value);
  check('offline.delivery-completes', '2', (await poll(() => attr(awayRow, 'data-delivered'), (v) => v === '2', 30_000)).value);
  note(`recovery: B saw the missed message after ${backOnB.ms} ms`);

  // 7. Late joiner (§6.7 hazmat lead, FR-5.1): sees what happened, in order, and nothing private.
  await B.ctx.close();
  const D = await newActor();
  await D.page.goto(link, { waitUntil: 'commit', timeout: 120_000 });
  await D.page.getByTestId('join-name').fill('Hazmat Lead');
  await D.page.getByTestId('join-org').fill('Gas Utility');
  await D.page.getByTestId('join-submit').click();
  await D.page.getByTestId('participant-list').waitFor({ timeout: 120_000 });
  await click(D.page.getByTestId('tab-messages'), 'D messages');
  const dTexts = await poll(() => D.page.locator('[data-testid^="message-row-"]').allInnerTexts(), (t) => t.length >= 3, 30_000);
  const sees = (t: string) => dTexts.value.some((x) => x.includes(t));
  check('latejoin.sees-every-broadcast', [true, true, true], [sees(urgent), sees(whileAway), sees(fromOffline)]);
  check('latejoin.sees-no-private-message', [false, false], [sees(dm), sees(group)]);
  check('latejoin.private-texts-never-on-wire', false, D.wire.some((f) => f.includes(dm) || f.includes(group)));
  await click(D.page.getByTestId('tab-timeline'), 'D timeline');
  const seqs = (await D.page.getByTestId('timeline-row').evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.seq))));
  check('latejoin.timeline-in-order', true, seqs.length > 10 && seqs.every((s, i) => i === 0 || s > seqs[i - 1]));
  const groups = await D.page.getByTestId('timeline-row').evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLElement).dataset.group))].sort());
  check('latejoin.timeline-covers-people-messages-marks-observations', ['incident', 'marks', 'messages', 'observations', 'people'], groups.filter((g) => g !== 'drones'));

  // 8. End and review (FR-5.2, FR-5.3, NFR-8.5): read-only, complete, verified.
  await click(A.page.getByTestId('tab-people'), 'A people');
  await click(A.page.getByTestId('end-incident'), 'end');
  await click(A.page.getByTestId('end-incident'), 'confirm end');
  await D.page.getByTestId('incident-ended-banner').waitFor({ timeout: 60_000 });
  await click(D.page.getByTestId('tab-timeline'), 'D record');
  const integrity = D.page.getByTestId('record-integrity');
  await integrity.waitFor({ timeout: 30_000 });
  check('review.record-verified', 'yes', await integrity.getAttribute('data-ok'));
  check('review.timeline-ends-with-end', 'incident', await D.page.getByTestId('timeline-row').last().getAttribute('data-group'));
  await click(D.page.getByTestId('tab-messages'), 'D messages after end');
  check('review.no-compose-after-end', 0, await D.page.getByTestId('message-compose').count());
  const late = await cPost('/messages', { clientId: `after-${Date.now()}`, text: 'too late', audience: 'all' });
  check('review.write-after-end-refused', 409, late.status);

  await A.page.screenshot({ path: join(OUT, 'owner.png'), timeout: 15_000 }).catch(() => undefined);
  await D.page.screenshot({ path: join(OUT, 'late-joiner-record.png'), timeout: 15_000 }).catch(() => undefined);
  check('browser.no-unexpected-errors', [], [...A.errors.map((e) => `A ${e}`), ...D.errors.map((e) => `D ${e}`)]);
  cSocket.close();
  await browser.close();
}

main()
  .then(() => {
    writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), clickLatencyMs, checks, log }, null, 2));
    const failed = checks.filter((c) => !c.pass).length;
    console.log(`click latency (ms): ${JSON.stringify(clickLatencyMs)}`);
    console.log(`${checks.length - failed}/${checks.length} checks passed`);
    process.exit(failed ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    writeFileSync(join(OUT, 'results.json'), JSON.stringify({ crash: String(e?.stack ?? e), clickLatencyMs, checks, log }, null, 2));
    process.exit(2);
  });
