/**
 * Diagnostic for the intermittent S14 failure (badge reads return null): after the scenarios that precede S14,
 * is Asha's page unresponsive, or do the test ids match more or fewer elements than one?
 *
 *   QA_OPERATOR_KEY=<key> npx tsx g0/s14-probe.ts
 */
import { chromium } from 'playwright';
import { Oracle } from '../src/harness/actors';
import { Run, sleep } from '../src/harness/core';
import { s01, s08, setup } from '../src/harness/scenarios';
import { s15 } from '../src/harness/scenarios-m5';
import { operatorAuthHeader } from '../src/operator';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';

async function main() {
  const run = new Run('s14-probe', 1);
  const browser = await chromium.launch();
  const auth = await operatorAuthHeader(API);
  const w = await setup({ run, browser, isolated: () => chromium.launch(), app: APP, api: API, operatorKey: process.env.QA_OPERATOR_KEY!, oracle: new Oracle(API, auth) });
  await s01(w);
  await s15(w);
  await s08(w);
  await new Promise<void>((resolve) => w.C.socket?.timeout(5000).emit('incident:location', { latitude: 18.5598, longitude: 73.6948, accuracy: 5 }, () => resolve()));
  await w.A.tab('people');
  const badgeId = `freshness-location-${w.ids.Meera}`;
  for (let i = 0; i < 12; i++) {
    const t0 = Date.now();
    await w.A.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(0))));
    const rafMs = Date.now() - t0;
    const t1 = Date.now();
    const counts = await w.A.page.evaluate((id) => ({
      badge: document.querySelectorAll(`[data-testid="${id}"]`).length,
      tabPeople: document.querySelectorAll('[data-testid="tab-people"]').length,
      rows: document.querySelectorAll('[data-testid^="participant-row-"]').length,
      state: document.querySelector(`[data-testid="${id}"]`)?.getAttribute('data-freshness') ?? null,
      domNodes: document.getElementsByTagName('*').length,
    }), badgeId);
    console.log(`t+${i * 3}s raf=${rafMs}ms evalMs=${Date.now() - t1}`, JSON.stringify(counts));
    await sleep(3000);
  }
  w.C.close();
  await w.A.close();
  await w.B.close();
  await w.D?.close();
  await browser.close();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
