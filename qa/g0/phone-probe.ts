/**
 * Diagnostic for S12: on a 390 px phone, which element is wider than the screen, and which control cannot be used.
 *
 *   QA_OPERATOR_KEY=<key> npx tsx g0/phone-probe.ts
 */
import { chromium } from 'playwright';
import { BrowserActor, Oracle } from '../src/harness/actors';
import { Run } from '../src/harness/core';
import { setup } from '../src/harness/scenarios';
import { operatorAuthHeader } from '../src/operator';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:4000';

async function main() {
  const run = new Run('phone-probe', 1);
  const browser = await chromium.launch();
  const oracle = new Oracle(API, await operatorAuthHeader(API));
  const w = await setup({ run, browser, app: APP, api: API, operatorKey: process.env.QA_OPERATOR_KEY!, oracle }, { solo: true });
  const E = await BrowserActor.create(browser, run, APP, { name: 'Field Phone', org: 'Search Team', viewport: { width: 390, height: 844 }, mobile: true });
  await E.join(w.link);
  await E.page.waitForTimeout(3000);
  const wide = await E.page.evaluate(() =>
    Array.from(document.querySelectorAll('body *'))
      .map((el) => ({ el, r: (el as HTMLElement).getBoundingClientRect() }))
      .filter(({ r }) => r.right > 391 && r.width > 0)
      .slice(0, 12)
      .map(({ el, r }) => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className || ''}[${el.getAttribute('data-testid') ?? ''}] x=${Math.round(r.left)} w=${Math.round(r.width)}`)
  );
  console.log('screen', await E.page.evaluate(() => ({ inner: innerWidth, scroll: document.documentElement.scrollWidth, screen: screen.width })));
  console.log('wider than 390:\n  ' + wide.join('\n  '));
  for (const id of ['tab-messages', 'message-audience', 'message-text', 'message-send']) {
    const l = E.page.getByTestId(id);
    try {
      if (id === 'message-audience') await l.selectOption('all', { timeout: 5000 });
      else if (id === 'message-text') await l.fill('probe', { timeout: 5000 });
      else await l.click({ timeout: 5000 });
      console.log(`${id}: ok`);
    } catch (e) {
      console.log(`${id}: ${(e as Error).message.split('\n').filter((x) => /intercepts|not visible|outside|waiting|retrying/.test(x)).slice(0, 3).join(' | ')}`);
    }
  }
  await E.page.screenshot({ path: `${run.dir}/phone.png` });
  console.log(`screenshot ${run.dir}/phone.png`);
  await browser.close();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
