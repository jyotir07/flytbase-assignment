/**
 * Harness core: checks, evidence, polling. Every check names the scenario, the PRD requirement it protects, a
 * category (for the report and the detection matrix), what was expected, what was observed, and where it was seen.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright';
import { runDir } from '../evidence';

export type Category = 'lifecycle' | 'access' | 'geospatial' | 'telemetry' | 'freshness' | 'video' | 'sync' | 'history' | 'ux' | 'a11y' | 'perf' | 'recovery';
/** blocked: could not run because a dependency (e.g. the video server) is unavailable; never counted as passed. */
export type Verdict = 'pass' | 'fail' | 'inconclusive' | 'blocked' | 'not-implemented';

export interface CheckRecord {
  scenario: string;
  id: string;
  requirement: string;
  category: Category;
  verdict: Verdict;
  expected: unknown;
  observed: unknown;
  /** Who saw it (actor name) or which oracle disagreed. */
  where: string;
  evidence: string[];
  at: string;
  note?: string;
}

export class Run {
  readonly dir: string;
  readonly checks: CheckRecord[] = [];
  readonly log: string[] = [];
  readonly startedAt = new Date();
  scenario = 'setup';
  private shot = 0;

  constructor(
    readonly suite: string,
    readonly seed: number
  ) {
    this.dir = runDir('qa');
  }

  note(m: string): void {
    const line = `${new Date().toISOString()} [${this.scenario}] ${m}`;
    this.log.push(line);
    console.log(line);
  }

  /** Records a check; `pass` is decided by deep equality of expected and observed unless a verdict is given. */
  check(o: { id: string; requirement: string; category: Category; expected: unknown; observed: unknown; where: string; verdict?: Verdict; evidence?: string[]; note?: string }): boolean {
    const verdict = o.verdict ?? (JSON.stringify(o.expected) === JSON.stringify(o.observed) ? 'pass' : 'fail');
    this.checks.push({ scenario: this.scenario, id: o.id, requirement: o.requirement, category: o.category, verdict, expected: o.expected, observed: o.observed, where: o.where, evidence: o.evidence ?? [], at: new Date().toISOString(), note: o.note });
    this.note(`${verdict.toUpperCase()} ${o.id} (${o.requirement}) @${o.where}: expected ${short(o.expected)}, observed ${short(o.observed)}`);
    return verdict === 'pass';
  }

  /** Screenshot as evidence; never fails the run (a slow machine must not lose results). */
  async screenshot(page: Page, label: string): Promise<string | null> {
    const name = `${String(++this.shot).padStart(3, '0')}-${this.scenario}-${label}.png`.replace(/[^a-zA-Z0-9.-]/g, '_');
    const ok = await page.screenshot({ path: join(this.dir, name), timeout: 15_000 }).then(
      () => true,
      () => false
    );
    return ok ? name : null;
  }

  attach(name: string, data: unknown): string {
    const file = `${this.scenario}-${name}.json`.replace(/[^a-zA-Z0-9.-]/g, '_');
    writeFileSync(join(this.dir, file), JSON.stringify(data, null, 2));
    return file;
  }
}

const short = (v: unknown) => {
  const s = JSON.stringify(v);
  return s && s.length > 160 ? `${s.slice(0, 157)}…` : s;
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Rejects if `p` has not settled within `ms`: browser calls such as evaluate have no timeout of their own. */
export function withDeadline<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what}: no result within ${ms} ms`)), ms)));
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
}

/** Poll until ok() or timeout; returns the last value and how long it took (-1 on timeout). Never a fixed sleep. */
export async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs: number, everyMs = 250): Promise<{ value: T; ms: number }> {
  const start = Date.now();
  let value = await fn();
  while (!ok(value) && Date.now() - start < timeoutMs) {
    await sleep(everyMs);
    value = await fn();
  }
  return { value, ms: ok(value) ? Date.now() - start : -1 };
}

export const latency: Record<string, number> = {};

/** Software-rendered maps make pages slow on this laptop: clicks get a long timeout and their latency is recorded. */
export async function click(target: Locator, label: string): Promise<void> {
  const start = Date.now();
  await target.click({ timeout: 120_000 });
  latency[label] = Date.now() - start;
}

export const attr = (l: Locator, a: string) => l.getAttribute(a, { timeout: 3000 }).catch(() => null);
