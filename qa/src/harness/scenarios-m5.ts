/**
 * M5 reliability scenarios (TESTING_STRATEGY §3.3): server refusing reconnects, weak networks, many people at once,
 * a phone-sized client, and a long-running soak. Same rules as scenarios.ts: expectations come from the harness's own
 * actions and the simulator, never from the product.
 */
import type { CDPSession } from 'playwright';
import { ApiActor, BrowserActor } from './actors';
import { attr, click, poll, sleep } from './core';
import type { World } from './scenarios';

const pct = (v: number[], p: number) => (v.length ? [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * p))] : null);

/** Age of the newest drone-1 position this actor's browser has received (from the simulator's own timestamp). */
function positionAgeMs(a: BrowserActor, drone = 'drone-1'): number | null {
  for (let i = a.wire.length - 1; i >= 0; i--) {
    const f = a.wire[i].text;
    if (!f.includes(drone) || !f.includes('global_position')) continue;
    const ts = /"timestamp":(\d+)/.exec(f);
    if (ts) return Date.now() - Number(ts[1]);
  }
  return null;
}

/** S07b: while the server refuses every reconnect, nothing said is lost; once it accepts again, all arrive once (§8.3). */
export async function s07b(w: World): Promise<void> {
  w.run.scenario = 'S07b';
  // Asha is cut off too: her map is rightly stale until she reconnects, so the position monitor pauses (as in S11).
  w.positionMonitor?.suspend();
  const socketsBefore = w.B.socketsOpened;
  await w.oracle.fault('socket-refuse', { seconds: 8 });
  await w.oracle.fault('socket-kick');
  await w.B.tab('messages'); // message rows are rendered only on the Messages tab
  const text = 'Sent while the server refused reconnects';
  await w.A.sendMessage({ text });
  w.model.messages.push({ text, from: 'Asha', audience: 'all', to: [] });
  const b = await poll(() => w.B.messageRow(text).count(), (n) => n >= 1, 60_000);
  const c = await poll(async () => w.C.countSeen(text), (n) => n >= 1, 60_000);
  await sleep(2000);
  w.run.check({
    id: 'recovery.after-refused-reconnects-arrives-once',
    requirement: 'NFR-8.3b',
    category: 'recovery',
    expected: [1, 1],
    observed: [await w.B.messageRow(text).count(), w.C.countSeen(text)],
    where: 'Ravi, Meera',
    note: `caught up after ${b.ms} ms (Ravi), ${c.ms} ms (Meera); refusal window 8 s`,
  });
  const offline = b.ms >= 5000 && w.B.socketsOpened > socketsBefore;
  w.run.check({ id: 'recovery.refusal-took-effect', requirement: 'harness: fault validity', category: 'recovery', expected: 'Ravi disconnected for ≥ 5 s, then reconnected', observed: { caughtUpAfterMs: b.ms, newConnections: w.B.socketsOpened - socketsBefore }, where: 'Ravi (network)', verdict: offline ? 'pass' : 'inconclusive', note: offline ? undefined : 'Ravi was not cut off: the catch-up check above proves nothing' });
  await w.oracle.clearFaults();
  await poll(() => attr(w.A.page.getByTestId('freshness-position'), 'data-freshness'), (s) => s === 'live', 30_000);
  w.positionMonitor?.resume();
}

/**
 * S13: a responder's connection turns weak after the page has loaded (1.5 s latency, low bandwidth). Messages over the
 * weak link still arrive exactly once both ways. Chromium's emulation slows HTTP but not WebSocket frames (measured
 * here every run), so "label honest under a weak live link" is reported not-implemented: it needs a per-actor proxy.
 */
export async function s13(w: World): Promise<void> {
  w.run.scenario = 'S13';
  await click(w.B.page.getByTestId('device-row-drone-1'), 'Ravi selects drone-1');
  await poll(() => attr(w.B.page.getByTestId('freshness-position'), 'data-freshness'), (s) => s === 'live', 20_000);
  const before: number[] = [];
  for (let i = 0; i < 12; i++) {
    const a = positionAgeMs(w.B);
    if (a !== null) before.push(a);
    await sleep(250);
  }
  const cdp: CDPSession = await w.B.ctx.newCDPSession(w.B.page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 1500, downloadThroughput: 48 * 1024, uploadThroughput: 24 * 1024 });
  try {
    const samples: Array<{ age: number | null; label: string | null }> = [];
    const toB = 'Weak-link check: Ravi, confirm your position';
    const sentAt = Date.now();
    await w.A.sendMessage({ text: toB });
    w.model.messages.push({ text: toB, from: 'Asha', audience: 'all', to: [] });
    const fromB = 'Ravi on a weak link: holding at the gate';
    const bSentAt = Date.now();
    // How long Ravi's own message request takes over the throttled link: proof the weak network is in effect.
    const postMs = w.B.page
      .waitForResponse((r) => r.url().includes('/messages') && r.request().method() === 'POST', { timeout: 60_000 })
      .then(() => Date.now() - bSentAt)
      .catch(() => -1);
    const sendB = w.B.sendMessage({ text: fromB }).then(() => w.model.messages.push({ text: fromB, from: 'Ravi', audience: 'all', to: [] }));
    for (let i = 0; i < 60; i++) {
      samples.push({ age: positionAgeMs(w.B), label: await attr(w.B.page.getByTestId('freshness-position'), 'data-freshness') });
      await sleep(250);
    }
    await sendB;
    const inB = await poll(() => w.B.messageRow(toB).count(), (n) => n >= 1, 30_000);
    const inA = await poll(() => w.A.messageRow(fromB).count(), (n) => n >= 1, 30_000);
    const ages = samples.map((s) => s.age).filter((x): x is number => x !== null);
    const fromBMs = await postMs;
    const applied = fromBMs >= 1500;
    w.run.check({
      id: 'weak.condition-took-effect',
      requirement: '§8.1 weak network',
      category: 'perf',
      expected: "Ravi's message request takes ≥ 1.5 s under the throttle",
      observed: `${fromBMs} ms`,
      where: 'Ravi',
      verdict: applied ? 'pass' : 'inconclusive',
      note: applied ? undefined : "the emulated weak network did not slow Ravi's requests: the delivery check below proves little",
    });
    w.run.check({
      id: 'weak.position-label-honest-on-weak-live-link',
      requirement: 'NFR-8.1b, §6.6',
      category: 'freshness',
      expected: 'never live while held position data is older than 2 s, with the live link degraded',
      observed: { liveDataAgeP50Before: pct(before, 0.5), liveDataAgeP50Throttled: pct(ages, 0.5) },
      where: 'Ravi',
      verdict: 'not-implemented',
      note: "browser network emulation does not delay WebSocket frames (ages above); degrading one actor's live link needs a proxy, not built. Covered for everyone by S11 (socket-delay).",
    });
    await sleep(2000);
    w.run.check({
      id: 'weak.messages-arrive-once-both-ways',
      requirement: 'FR-4.2, NFR-8.3b',
      category: 'sync',
      expected: [1, 1],
      observed: [await w.B.messageRow(toB).count(), await w.A.messageRow(fromB).count()],
      where: 'Ravi, Asha',
      note: `to Ravi in ${inB.ms >= 0 ? Date.now() - sentAt : 'n/a'} ms of sending; from Ravi visible to Asha after ${inA.ms} ms more`,
    });
  } finally {
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
  const back = await poll(() => attr(w.B.page.getByTestId('freshness-position'), 'data-freshness'), (s) => s === 'live', 30_000);
  w.run.check({ id: 'weak.recovers-to-live', requirement: 'NFR-8.1', category: 'freshness', expected: 'live', observed: back.value, where: 'Ravi', note: `after ${back.ms} ms` });
}

/** S15: eight more people join and speak at the same moment: everyone ends with the same messages, each once (§6.4, §8.3). */
export async function s15(w: World): Promise<void> {
  w.run.scenario = 'S15';
  const crews = await Promise.all(Array.from({ length: 8 }, (_, i) => ApiActor.join(w.api, w.link, `Crew ${i + 1}`, 'Mutual Aid')));
  for (const c of crews) {
    c.connect();
    w.model.join(c.name);
  }
  await sleep(3000);
  const texts = crews.map((c) => `${c.name} checking in (scale test)`);
  const posted = Date.now();
  const results = await Promise.all(crews.map((c, i) => c.post('/messages', { clientId: `scale-${i}-${posted}`, text: texts[i], audience: 'all' })));
  texts.forEach((text, i) => w.model.messages.push({ text, from: crews[i].name, audience: 'all', to: [] }));
  w.run.check({ id: 'scale.concurrent-posts-accepted', requirement: 'FR-4.2', category: 'sync', expected: texts.map(() => 201), observed: results.map((r) => r.status), where: 'API (8 crews)' });
  await w.A.tab('messages'); // message rows are rendered only on the Messages tab
  const allInA = await poll(async () => Promise.all(texts.map((t) => w.A.messageRow(t).count())), (n) => n.every((x) => x >= 1), 30_000);
  const everyCrewHasAll = await poll(async () => crews.map((c) => texts.filter((t, i) => crews[i] !== c && c.countSeen(t) >= 1).length), (n) => n.every((x) => x === 7), 30_000);
  await sleep(2000);
  w.run.check({ id: 'scale.browser-shows-each-once', requirement: 'FR-4.2, NFR-8.3b', category: 'sync', expected: texts.map(() => 1), observed: await Promise.all(texts.map((t) => w.A.messageRow(t).count())), where: 'Asha', note: `all visible after ${allInA.ms} ms` });
  w.run.check({
    id: 'scale.every-participant-converges-once',
    requirement: 'FR-4.2, NFR-8.3b',
    category: 'sync',
    expected: crews.map(() => [7, 7]),
    observed: crews.map((c) => [texts.filter((t, i) => crews[i] !== c && c.countSeen(t) >= 1).length, texts.filter((t, i) => crews[i] !== c && c.countSeen(t) === 1).length]),
    where: 'API (8 crews)',
    note: `converged after ${everyCrewHasAll.ms} ms`,
  });
  await w.A.tab('people'); // participant rows are rendered only on the People tab
  const people = await poll(() => w.A.people(), (ps) => ps.length >= 11, 30_000);
  w.run.check({ id: 'scale.everyone-listed-once', requirement: 'FR-1.4', category: 'lifecycle', expected: crews.map(() => 1), observed: crews.map((c) => people.value.filter((p) => p.name === c.name).length), where: 'Asha' });
  w.run.check({ id: 'scale.delivery-latency', requirement: '§8 performance', category: 'perf', expected: '≤ 2 s for all 8 to reach the browser', observed: `${allInA.ms} ms`, where: 'Asha', verdict: allInA.ms >= 0 && allInA.ms <= 2000 ? 'pass' : 'fail' });
  for (const c of crews) c.close();
}

/** S12: someone joins from a phone: the layout fits, core actions work, controls have names and usable targets. */
export async function s12(w: World): Promise<void> {
  w.run.scenario = 'S12';
  const E = await BrowserActor.create(w.browser, w.run, w.app, { name: 'Field Phone', org: 'Search Team', viewport: { width: 390, height: 844 }, mobile: true });
  try {
    await E.join(w.link);
    w.model.join('Field Phone');
    await sleep(3000);
    // Against the device width: a too-wide page also inflates the layout viewport, so innerWidth would hide it.
    const width = await E.page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: 390 }));
    const shot = await w.run.screenshot(E.page, 'phone-layout');
    w.run.check({ id: 'responsive.no-horizontal-scroll', requirement: 'NFR-8.2 phone', category: 'ux', expected: `≤ ${width.inner + 1}`, observed: width.scroll, where: 'Field Phone (390×844)', verdict: width.scroll <= width.inner + 1 ? 'pass' : 'fail', evidence: shot ? [shot] : [] });
    const text = 'From the phone: north stairwell clear';
    await E.sendMessage({ text });
    w.model.messages.push({ text, from: 'Field Phone', audience: 'all', to: [] });
    await w.A.tab('messages'); // message rows are rendered only on the Messages tab
    const seen = await poll(() => w.A.messageRow(text).count(), (n) => n === 1, 30_000);
    w.run.check({ id: 'responsive.core-actions-work-on-phone', requirement: 'NFR-8.2', category: 'ux', expected: 1, observed: seen.value, where: 'Field Phone → Asha' });
    const audit = await E.page.evaluate(() => {
      const visible = (el: Element) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''}`;
      const named = (el: Element) => {
        const e = el as HTMLInputElement;
        if (el.getAttribute('aria-label')?.trim() || el.getAttribute('aria-labelledby') || el.getAttribute('title')?.trim()) return true;
        if ('labels' in e && e.labels && e.labels.length > 0) return true;
        if (el.tagName === 'BUTTON' && el.textContent?.trim()) return true;
        if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && e.placeholder?.trim()) return true;
        return false;
      };
      const controls = Array.from(document.querySelectorAll('button, input:not([type=hidden]), select, textarea')).filter(visible);
      const unnamed = controls.filter((c) => !named(c)).map(describe);
      const small = Array.from(document.querySelectorAll('button'))
        .filter(visible)
        .filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width < 24 || r.height < 24;
        })
        .map((b) => `${describe(b)} ${Math.round(b.getBoundingClientRect().width)}×${Math.round(b.getBoundingClientRect().height)}`);
      return { controls: controls.length, unnamed, small };
    });
    w.run.check({ id: 'a11y.controls-have-accessible-names', requirement: 'WCAG 4.1.2', category: 'a11y', expected: [], observed: audit.unnamed, where: 'Field Phone', note: `${audit.controls} visible controls checked (name from aria-label/labelledby/title, label, button text, or placeholder)` });
    w.run.check({ id: 'a11y.touch-targets-at-least-24px', requirement: 'WCAG 2.5.8', category: 'a11y', expected: [], observed: audit.small, where: 'Field Phone' });
    w.run.scenario = 'browser';
    w.run.check({ id: 'browser.no-unexpected-errors', requirement: 'functional UI', category: 'ux', expected: [], observed: E.errorLog.filter((e) => !w.oracle.excuses(e)).map((e) => e.text).slice(0, 10), where: E.name });
  } finally {
    await E.close();
  }
}

/**
 * Soak: the incident runs for `minutes` with steady activity. Every round a message must reach everyone exactly once;
 * live position must stay live; the backend must not restart; browser memory must not keep growing.
 * Memory rule (judgment, documented): JS heap after a forced GC may grow at most 25 % + 5 MB from the first sample
 * after a 2-minute warm-up to the last.
 */
export async function soak(w: World, minutes: number): Promise<void> {
  w.run.scenario = 'soak';
  await click(w.A.page.getByTestId('device-row-drone-1'), 'Asha selects drone-1');
  await w.oracle.control('POST', '/command', { deviceId: 'drone-1', type: 'takeoff' });
  const cdps = await Promise.all([w.A, w.B].map(async (a) => ({ a, cdp: await a.ctx.newCDPSession(a.page) })));
  for (const { cdp } of cdps) await cdp.send('Performance.enable');
  const memory: Array<{ t: number; who: string; heapMB: number; dom: number }> = [];
  const latencies: number[] = [];
  const misses: string[] = [];
  const notLive: string[] = [];
  const uptimes: number[] = [];
  const start = Date.now();
  const end = start + minutes * 60_000;
  let round = 0;
  while (Date.now() < end) {
    round++;
    const text = `Soak round ${round}: status check`;
    const sent = Date.now();
    await w.A.sendMessage({ text });
    w.model.messages.push({ text, from: 'Asha', audience: 'all', to: [] });
    const b = await poll(() => w.B.messageRow(text).count(), (n) => n >= 1, 15_000);
    const c = await poll(async () => w.C.countSeen(text), (n) => n >= 1, 15_000);
    if (b.ms < 0 || c.ms < 0) misses.push(`round ${round}: Ravi ${b.ms >= 0}, Meera ${c.ms >= 0}`);
    else latencies.push(Math.max(b.ms, c.ms));
    if ((await w.B.messageRow(text).count()) > 1 || w.C.countSeen(text) > 1) misses.push(`round ${round}: duplicated`);
    const label = await attr(w.A.page.getByTestId('freshness-position'), 'data-freshness');
    if (label !== 'live') notLive.push(`round ${round}: ${label}`);
    const h = (await w.oracle.health()) as { uptime?: number };
    if (typeof h.uptime === 'number') uptimes.push(h.uptime);
    if (round % 2 === 1) {
      for (const { a, cdp } of cdps) {
        await cdp.send('HeapProfiler.collectGarbage').catch(() => undefined);
        const m = (await cdp.send('Performance.getMetrics')) as { metrics: Array<{ name: string; value: number }> };
        const heap = m.metrics.find((x) => x.name === 'JSHeapUsedSize')?.value ?? 0;
        const dom = m.metrics.find((x) => x.name === 'Nodes')?.value ?? 0;
        memory.push({ t: Date.now() - start, who: a.name, heapMB: +(heap / 2 ** 20).toFixed(1), dom });
      }
    }
    w.run.note(`soak round ${round}: delivered in ${Math.max(b.ms, c.ms)} ms, position ${label}`);
    const wait = sent + 30_000 - Date.now();
    if (wait > 0) await sleep(Math.min(wait, Math.max(0, end - Date.now())));
  }
  w.run.attach('soak-memory.json', JSON.stringify(memory, null, 2));
  w.run.check({ id: 'soak.every-round-arrives-once', requirement: 'NFR-8.3, long-running', category: 'recovery', expected: [], observed: misses, where: 'Ravi, Meera', note: `${round} rounds over ${minutes} min` });
  w.run.check({ id: 'soak.delivery-latency-p95', requirement: '§8 performance', category: 'perf', expected: '≤ 2000 ms', observed: { p50: pct(latencies, 0.5), p95: pct(latencies, 0.95), max: pct(latencies, 1) }, where: 'Ravi, Meera', verdict: (pct(latencies, 0.95) ?? Infinity) <= 2000 ? 'pass' : 'fail' });
  w.run.check({ id: 'soak.position-stays-live', requirement: 'NFR-8.1', category: 'freshness', expected: [], observed: notLive, where: 'Asha' });
  w.run.check({ id: 'soak.backend-never-restarted', requirement: 'NFR-8.3', category: 'recovery', expected: true, observed: uptimes.every((u, i) => i === 0 || u > uptimes[i - 1]), where: 'oracle /api/health uptime', note: `${uptimes.length} readings` });
  for (const who of [w.A.name, w.B.name]) {
    const mine = memory.filter((m) => m.who === who && m.t >= 120_000);
    if (mine.length < 3) {
      w.run.check({ id: 'soak.browser-memory-stable', requirement: 'long-running', category: 'perf', expected: '≥ 3 samples after warm-up', observed: mine.length, where: who, verdict: 'inconclusive' });
      continue;
    }
    const first = mine[0];
    const last = mine[mine.length - 1];
    const limit = first.heapMB * 1.25 + 5;
    w.run.check({
      id: 'soak.browser-memory-stable',
      requirement: 'long-running',
      category: 'perf',
      expected: `heap ≤ ${limit.toFixed(1)} MB`,
      observed: { heapMB: [first.heapMB, last.heapMB], domNodes: [first.dom, last.dom] },
      where: who,
      verdict: last.heapMB <= limit ? 'pass' : 'fail',
    });
  }
  for (const { cdp } of cdps) await cdp.detach().catch(() => undefined);
}
