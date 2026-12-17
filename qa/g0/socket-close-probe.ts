/**
 * Diagnostic for the "400 Session ID unknown" seen when an incident ends: logs every socket.io HTTP request and
 * websocket on the owner's page from incident creation through the end, so the failing request can be attributed.
 *
 *   QA_OPERATOR_KEY=<key> npx tsx g0/socket-close-probe.ts
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { BrowserActor } from '../src/harness/actors';
import { Run, click, sleep } from '../src/harness/core';

const APP = process.env.APP_URL ?? 'http://localhost:5173';

async function main() {
  const run = new Run('socket-close-probe', 1);
  const browser = await chromium.launch();
  const A = await BrowserActor.create(browser, run, APP, { name: 'Asha', org: 'Site Ops' });
  const t0 = Date.now();
  const log: string[] = [];
  const at = () => `${String(Date.now() - t0).padStart(6)}ms`;
  const q = (u: string) => {
    const p = new URL(u);
    return `${p.pathname.replace(/\/socket\.io\/?/, 'sio')} transport=${p.searchParams.get('transport')} sid=${p.searchParams.get('sid') ?? '-'}`;
  };
  A.page.on('request', (r) => r.url().includes('/socket.io/') && log.push(`${at()} REQ  ${r.method()} ${q(r.url())}`));
  A.page.on('response', async (r) => {
    if (!r.url().includes('/socket.io/')) return;
    const body = r.status() >= 400 ? await r.text().catch(() => '') : '';
    log.push(`${at()} RESP ${r.status()} ${r.request().method()} ${q(r.url())} ${body}`);
  });
  A.page.on('requestfailed', (r) => r.url().includes('/socket.io/') && log.push(`${at()} FAIL ${r.method()} ${q(r.url())} ${r.failure()?.errorText}`));
  A.page.on('websocket', (ws) => {
    log.push(`${at()} WS open ${q(ws.url())}`);
    ws.on('framereceived', ({ payload }) => {
      const s = String(payload);
      if (/^(1|41|44|4\d?0\/incident|3|2)$|^4[0-9]/.test(s.slice(0, 2)) && s.length < 60) log.push(`${at()} WS <- ${s} (${q(ws.url())})`);
    });
    ws.on('close', () => log.push(`${at()} WS close ${q(ws.url())}`));
  });

  await A.signInOperator(process.env.QA_OPERATOR_KEY!);
  await A.createIncident('Probe incident');
  await sleep(8000);
  log.push(`${at()} ---- ending incident`);
  await click(A.page.getByTestId('end-incident'), 'end');
  await click(A.page.getByTestId('end-incident'), 'confirm end');
  await sleep(8000);
  await browser.close();
  writeFileSync(join(run.dir, 'socket-log.txt'), log.join('\n'));
  console.log(log.join('\n'));
  console.log(`errors: ${JSON.stringify(A.errors)}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
