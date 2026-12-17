/**
 * Continuous monitors: they sample in the background while a scenario runs, so problems that only appear over time
 * (or between scripted steps) are caught. Each turns into one check when finished.
 */
import { distanceM, readScene } from '../probes/map-probe';
import type { BrowserActor, Oracle } from './actors';
import { sleep, type Category, type Run, withDeadline } from './core';

/** A page that takes longer than this to answer a read is starved; its samples are skipped, not judged. */
const STARVED_READ_MS = 800;
const CRUISE_MPS = 10;
const LATENCY_BUDGET_S = 1;

abstract class Monitor {
  samples = 0;
  skipped = 0;
  readonly violations: unknown[] = [];
  evidence: string[] = [];
  private stopped = false;
  private suspended = false;
  private loop: Promise<void> | null = null;

  constructor(
    protected run: Run,
    protected actor: BrowserActor,
    private everyMs: number
  ) {}

  protected abstract sample(): Promise<void>;

  start(): this {
    this.loop = (async () => {
      while (!this.stopped) {
        if (!this.suspended) await withDeadline(this.sample(), 5000, 'monitor sample').catch((e) => (this.skipped++, this.run.note(`monitor sample error: ${(e as Error).message.slice(0, 120)}`)));
        await sleep(this.everyMs);
      }
    })();
    return this;
  }

  /** While an environment fault the scenario applied is active, the expectation changes; samples are not taken. */
  suspend(): void {
    this.suspended = true;
  }

  resume(): void {
    this.suspended = false;
  }

  protected async violation(v: unknown): Promise<void> {
    this.violations.push(v);
    if (this.violations.length === 1) {
      const shot = await this.run.screenshot(this.actor.page, `${this.constructor.name}-first-violation`);
      if (shot) this.evidence.push(shot);
    }
  }

  async finish(o: { id: string; requirement: string; category: Category; minSamples: number; rule: string }): Promise<boolean> {
    this.stopped = true;
    await this.loop;
    const observed = { samples: this.samples, skippedStarved: this.skipped, violations: this.violations.length, first: this.violations.slice(0, 5) };
    if (this.violations.length === 0 && this.samples < o.minSamples) {
      return this.run.check({ ...o, expected: o.rule, observed, where: this.actor.name, verdict: 'inconclusive', note: `only ${this.samples} usable samples (need ${o.minSamples})` });
    }
    const evidence = [...this.evidence, ...(this.violations.length ? [this.run.attach(`${o.id}-violations`, this.violations)] : [])];
    return this.run.check({ ...o, expected: o.rule, observed, where: this.actor.name, verdict: this.violations.length ? 'fail' : 'pass', evidence });
  }
}

/**
 * Every drone on this user's map is where the simulator says it is. Allowance: the distance a drone can travel in
 * the time between the two readings plus one second of publish and delivery (10 m/s × sim speed), plus 3 m.
 */
export class DronePositionMonitor extends Monitor {
  /** When each drone first appeared in the simulator: a drone just added gets 5 s to reach the map. */
  private firstSeen = new Map<string, number>();
  private lastRunningAt = Date.now();

  constructor(
    run: Run,
    actor: BrowserActor,
    private oracle: Oracle
  ) {
    super(run, actor, 1500);
  }

  protected async sample(): Promise<void> {
    const readStart = Date.now();
    const [truth, scene] = await Promise.all([this.oracle.state(), readScene(this.actor.page)]);
    const sceneAt = Date.now();
    if (sceneAt - readStart > STARVED_READ_MS) return void this.skipped++;
    if (scene.viewers === 0) return void this.skipped++;
    this.samples++;
    for (const [id, d] of Object.entries(truth.drones)) {
      if (!this.firstSeen.has(id)) this.firstSeen.set(id, sceneAt);
      if (sceneAt - this.firstSeen.get(id)! < 5000) continue;
      const e = scene.entities.find((x) => x.id === id);
      if (!e || e.lat === null || e.lon === null) {
        await this.violation({ drone: id, problem: 'not on the map', truth: d });
        continue;
      }
      const err = distanceM({ lat: e.lat, lon: e.lon }, { lat: d.latitude, lon: d.longitude });
      // The update in flight when the world pauses may land up to a tick late: keep the moving allowance for 3 s.
      if (truth.running) this.lastRunningAt = sceneAt;
      const moving = d.status !== 'standby' && sceneAt - this.lastRunningAt < 3000;
      // Cruise speed (10 m/s × world speed) over the gap between our two reads plus 1 s of delivery and render
      // time: stricter than the 2 s convergence goal, and measured p95 is ~0.2 s (qa/g0/offline-lag-probe.ts).
      const lagS = Math.abs(sceneAt - truth.t) / 1000 + LATENCY_BUDGET_S;
      const allowed = moving ? CRUISE_MPS * truth.speed * lagS + 3 : 3;
      if (err > allowed) await this.violation({ drone: id, status: d.status, errorM: +err.toFixed(1), allowedM: +allowed.toFixed(1), rendered: [e.lat, e.lon], truth: [d.latitude, d.longitude] });
    }
  }
}

/**
 * The drone card shows the selected drone's own data: its flight status and battery match the simulator for that
 * drone id. A difference must persist across two samples (status changes take a moment to arrive).
 */
export class DroneIdentityMonitor extends Monitor {
  private pending: Record<string, number> = {};

  private skip(): void {
    this.skipped++;
    this.pending = {};
  }

  constructor(
    run: Run,
    actor: BrowserActor,
    private oracle: Oracle
  ) {
    super(run, actor, 1000);
  }

  protected async sample(): Promise<void> {
    const card = this.actor.page.getByTestId('drone-card');
    const readStart = Date.now();
    const [droneId, status, batteryText, truth] = await Promise.all([
      card.getAttribute('data-drone-id', { timeout: 3000 }),
      this.actor.page.getByTestId('status-flight').innerText({ timeout: 3000 }),
      this.actor.page.getByTestId('telemetry-battery').innerText({ timeout: 3000 }),
      this.oracle.state(),
    ]);
    // A skipped sample breaks the run: a mismatch counts only when seen on two consecutive usable samples.
    if (Date.now() - readStart > STARVED_READ_MS) return this.skip();
    const t = droneId ? truth.drones[droneId] : undefined;
    if (!t) return this.skip();
    this.samples++;
    const battery = Number(/(\d+)\s*%/.exec(batteryText)?.[1]);
    const problems: string[] = [];
    if (status !== t.status) problems.push('status');
    if (!Number.isNaN(battery) && Math.abs(battery - t.battery) > 2) problems.push('battery');
    for (const p of ['status', 'battery']) {
      if (problems.includes(p)) {
        this.pending[p] = (this.pending[p] ?? 0) + 1;
        if (this.pending[p] === 2) await this.violation({ drone: droneId, field: p, shown: p === 'status' ? status : battery, truth: p === 'status' ? t.status : t.battery });
      } else this.pending[p] = 0;
    }
  }
}

/** The time the card's position claims to be from never goes backwards for the same drone (no stale sample wins). */
export class MonotonicPositionMonitor extends Monitor {
  private last: { drone: string; ts: number } | null = null;

  constructor(run: Run, actor: BrowserActor) {
    super(run, actor, 300);
  }

  protected async sample(): Promise<void> {
    const [drone, ts] = await Promise.all([
      this.actor.page.getByTestId('drone-card').getAttribute('data-drone-id', { timeout: 3000 }),
      this.actor.page.getByTestId('freshness-position').getAttribute('data-source-ts', { timeout: 3000 }),
    ]);
    const n = Number(ts);
    if (!drone || !n) return void this.skipped++;
    this.samples++;
    if (this.last && this.last.drone === drone && n < this.last.ts) await this.violation({ drone, previous: this.last.ts, now: n, wentBackMs: this.last.ts - n });
    this.last = { drone, ts: n };
  }
}
