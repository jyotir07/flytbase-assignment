/**
 * Operator-side check that the double-click injections really reach a user (M6): with them switched on, a
 * double-click on Join must create two participants and one on "Place mark" two marks. Not part of the QA system.
 *
 *   QA_OPERATOR_KEY=<key> npx tsx scripts/validate-injection.ts   (stack running, injected.js set by the caller)
 */
import { chromium } from 'playwright';
import { ApiActor, BrowserActor, Oracle } from '../qa/src/harness/actors';
import { Run, sleep } from '../qa/src/harness/core';
import { setup } from '../qa/src/harness/scenarios';
import { operatorAuthHeader } from '../qa/src/operator';

const APP = 'http://localhost:5173';
const API = 'http://localhost:4000';

async function main() {
  const run = new Run('injection-validation', 1);
  const browser = await chromium.launch();
  const w = await setup({ run, browser, app: APP, api: API, operatorKey: process.env.QA_OPERATOR_KEY!, oracle: new Oracle(API, await operatorAuthHeader(API)) });
  const requests = await w.B.join(w.link, { doubleClick: true });
  const probe = await ApiActor.join(API, w.link, 'Probe', 'Ops');
  await sleep(2000);
  const state = await (await probe.get('/state')).json();
  const ravis = state.participants.filter((p: { name: string }) => p.name === 'Ravi').length;
  console.log(`double-join: ${requests} join request(s), ${ravis} participant(s) named Ravi`);

  await w.A.tab('notes');
  await w.A.page.getByTestId('annotation-shape').selectOption('polygon');
  await w.A.page.getByTestId('annotation-label').fill('Probe area');
  await w.A.page.getByTestId('annotation-coords').fill('18.5615, 73.694\n18.5615, 73.6955\n18.5625, 73.6955');
  const posts: string[] = [];
  w.A.page.on('request', (r) => r.method() === 'POST' && r.url().includes('/annotations') && posts.push(r.url()));
  console.log(`flags in page: ${await w.A.page.evaluate('JSON.stringify(window.__injected)')}`);
  await w.A.page.getByTestId('annotation-submit').dblclick();
  await sleep(500);
  console.log(`double-mark: ${posts.length} POST(s) to /annotations from one double-click`);
  await sleep(4000);
  const after = await (await probe.get('/state')).json();
  console.log(`double-mark: ${after.annotations.filter((a: { current: { label: string } }) => a.current.label === 'Probe area').length} mark(s) from one double-click`);
  await browser.close();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
