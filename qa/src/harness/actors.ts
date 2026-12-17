/**
 * Actors: each is an independent user. Browser actors get their own context (storage, session, geolocation) and see
 * the product only through the page and its network traffic. The API actor is a third client using the public API
 * and socket, the way any other client would.
 */
import { io, type Socket } from 'socket.io-client';
import type { Browser, BrowserContext, Page } from 'playwright';
import { installMapProbe } from '../probes/map-probe';
import { click, poll, type Run } from './core';

export interface BrowserError {
  t: number;
  url: string;
  text: string;
}

export interface Location {
  latitude: number;
  longitude: number;
}

const KNOWN_EXTERNAL = /api\.cesium\.com\/v1\/assets\/1\/endpoint/;

export class BrowserActor {
  readonly errorLog: BrowserError[] = [];
  get errors(): string[] {
    return this.errorLog.map((e) => e.text);
  }
  /** Every WebSocket frame this page received: what reached this user over the network. */
  readonly wire: Array<{ t: number; text: string }> = [];
  id = '';

  private constructor(
    readonly name: string,
    readonly org: string,
    readonly ctx: BrowserContext,
    readonly page: Page,
    readonly run: Run,
    readonly app: string
  ) {
    page.on('pageerror', (e) => this.errorLog.push({ t: Date.now(), url: '', text: `pageerror ${e.message} [${run.scenario}]` }));
    page.on('response', async (r) => {
      if (r.status() < 400 || KNOWN_EXTERNAL.test(r.url())) return;
      const t = Date.now();
      const body = await r.text().catch(() => '');
      const url = r.url().split('?')[0];
      this.errorLog.push({ t, url, text: `${r.status()} ${url} [${run.scenario} ${new Date(t).toISOString()}] ${body.slice(0, 120)}` });
    });
    page.on('websocket', (ws) => (this.socketsOpened++, ws.on('framereceived', ({ payload }) => this.wire.push({ t: Date.now(), text: typeof payload === 'string' ? payload : payload.toString('utf8') }))));
  }

  /** WebSocket connections this page has opened: a reconnect opens a new one (seen on the network, not in the app). */
  socketsOpened = 0;

  /**
   * Pass a launcher to give the actor its own browser process, as a separate device would have. Contexts sharing one
   * browser are not independent: taking one offline delays WebSocket delivery to the others by ~1.5 s
   * (qa/g0/offline-lag-probe.ts: backend delivers on time to a plain client meanwhile).
   */
  static async create(browser: Browser | Launch, run: Run, app: string, o: { name: string; org: string; at?: Location; viewport?: { width: number; height: number }; mobile?: boolean }): Promise<BrowserActor> {
    const own = typeof browser === 'function' ? await browser() : null;
    const ctx = await (own ?? (browser as Browser)).newContext({ viewport: o.viewport ?? { width: 1000, height: 700 }, ...(o.mobile ? { isMobile: true, hasTouch: true } : {}), ...(o.at ? { geolocation: o.at, permissions: ['geolocation'] } : {}) });
    await installMapProbe(ctx);
    const actor = new BrowserActor(o.name, o.org, ctx, await ctx.newPage(), run, app);
    actor.ownBrowser = own;
    return actor;
  }

  private ownBrowser: Browser | null = null;

  async signInOperator(key: string): Promise<void> {
    await this.page.goto(`${this.app}/`, { waitUntil: 'commit', timeout: 120_000 });
    await this.page.getByTestId('operator-key').fill(key);
    await click(this.page.getByTestId('operator-sign-in'), `${this.name} operator sign-in`);
    await this.page.getByTestId('socket-status').waitFor({ timeout: 120_000 });
  }

  /** Opens an incident through the UI; returns the invitation link. */
  async createIncident(title: string): Promise<string> {
    await this.page.goto(`${this.app}/incidents/new`, { waitUntil: 'commit', timeout: 120_000 });
    await this.page.getByTestId('create-title').fill(title);
    await this.page.getByTestId('create-name').fill(this.name);
    await this.page.getByTestId('create-org').fill(this.org);
    await click(this.page.getByTestId('create-submit'), `${this.name} create`);
    await this.page.getByTestId('participant-list').waitFor({ timeout: 120_000 });
    return this.page.getByTestId('join-link').inputValue();
  }

  /** Joins with the link. `doubleClick` reproduces an impatient user (the assignment's own example). */
  async join(link: string, o: { role?: string; doubleClick?: boolean } = {}): Promise<number> {
    const joinPosts: string[] = [];
    const onReq = (r: { method(): string; url(): string }) => r.method() === 'POST' && r.url().endsWith('/join') && joinPosts.push(r.url());
    this.page.on('request', onReq);
    await this.page.goto(link, { waitUntil: 'commit', timeout: 120_000 });
    await this.page.getByTestId('join-name').fill(this.name);
    await this.page.getByTestId('join-org').fill(this.org);
    if (o.role) await this.page.getByTestId('join-role').selectOption(o.role);
    if (o.doubleClick) await this.page.getByTestId('join-submit').dblclick({ timeout: 120_000 });
    else await click(this.page.getByTestId('join-submit'), `${this.name} join`);
    await this.page.getByTestId('participant-list').waitFor({ timeout: 120_000 });
    this.page.off('request', onReq);
    return joinPosts.length;
  }

  async tab(id: 'people' | 'messages' | 'notes' | 'timeline'): Promise<void> {
    await click(this.page.getByTestId(`tab-${id}`), `${this.name} tab ${id}`);
  }

  /** Participant rows as this user sees them: name → { id, state }. */
  async people(): Promise<Array<{ id: string; name: string; state: string }>> {
    return this.page.locator('[data-testid^="participant-row-"]').evaluateAll((els) =>
      els.map((e) => ({ id: (e.getAttribute('data-testid') ?? '').replace('participant-row-', ''), name: (e as HTMLElement).dataset.name ?? '', state: (e as HTMLElement).dataset.state ?? '' }))
    );
  }

  async idOf(name: string): Promise<string> {
    const r = await poll(() => this.people(), (ps) => ps.some((p) => p.name === name), 60_000);
    return r.value.find((p) => p.name === name)?.id ?? '';
  }

  async sendMessage(o: { text: string; audience?: 'all' | 'direct' | 'group'; to?: string[]; urgent?: boolean; ack?: boolean }): Promise<void> {
    await this.tab('messages');
    await this.page.getByTestId('message-audience').selectOption(o.audience ?? 'all');
    for (const id of o.to ?? []) await this.page.getByTestId(`recipient-${id}`).check();
    if (o.urgent) await this.page.getByTestId('message-urgent').check();
    if (o.ack) await this.page.getByTestId('message-ack-required').check();
    await this.page.getByTestId('message-text').fill(o.text);
    await click(this.page.getByTestId('message-send'), `${this.name} send`);
  }

  messageRow(text: string) {
    return this.page.locator('[data-testid^="message-row-"]', { hasText: text });
  }

  receivedOnWire(text: string, since = 0): boolean {
    return this.wire.some((f) => f.t >= since && f.text.includes(text));
  }

  async close(): Promise<void> {
    await this.ctx.close().catch(() => undefined);
    await this.ownBrowser?.close().catch(() => undefined);
  }
}

export type Launch = () => Promise<Browser>;

/** A client that talks to the product only through its public API and socket. */
export class ApiActor {
  socket: Socket | null = null;
  readonly seen = new Map<string, { text: string; at: number }>();
  readonly frames: Array<{ type: string; seq: number }> = [];

  constructor(
    readonly name: string,
    readonly api: string,
    readonly incidentId: string,
    readonly id: string,
    readonly token: string
  ) {}

  static async join(api: string, link: string, name: string, org: string): Promise<ApiActor> {
    const incidentId = link.split('/i/')[1].split('/join')[0];
    const secret = link.split('#k=')[1];
    const r = await fetch(`${api}/api/incidents/${incidentId}/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret, name, organization: org, role: 'remote', joinKey: `${name}-${Date.now()}` }),
    });
    const j = await r.json();
    return new ApiActor(name, api, incidentId, j.participantId, j.sessionToken);
  }

  /** Connects like a client: receives the incident stream and confirms delivery of messages addressed to it. */
  connect(): void {
    const s = io(`${this.api}/incident`, { auth: { incidentId: this.incidentId, token: this.token }, transports: ['websocket'] });
    s.on('connect', () => s.emit('incident:resume', { since: this.frames.at(-1)?.seq ?? 0 }));
    // Like any well-behaved client: socket.io does not retry after a server kick or a refused handshake by itself.
    s.on('disconnect', (reason) => reason === 'io server disconnect' && setTimeout(() => s.connect(), 1000));
    s.on('connect_error', () => !s.active && setTimeout(() => s.connect(), 1000));
    s.on('incident:frame', (f: { event: { type: string; seq: number; actorId: string; payload: { messageId: string; text: string } } }) => {
      this.frames.push({ type: f.event.type, seq: f.event.seq });
      if (f.event.type === 'message.posted' && f.event.actorId !== this.id) {
        this.seen.set(f.event.payload.messageId, { text: f.event.payload.text, at: Date.now() });
        void this.post('/receipts', { messageId: f.event.payload.messageId, kind: 'delivered' });
      }
    });
    this.socket = s;
  }

  /** Distinct messages with this text: 1 means it arrived exactly once. */
  countSeen(text: string): number {
    return [...this.seen.values()].filter((m) => m.text === text).length;
  }

  hasSeen(text: string): boolean {
    return [...this.seen.values()].some((m) => m.text === text);
  }

  messageIdOf(text: string): string | undefined {
    return [...this.seen.entries()].find(([, m]) => m.text === text)?.[0];
  }

  post(path: string, body: object): Promise<Response> {
    return fetch(`${this.api}/api/incidents/${this.incidentId}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
      body: JSON.stringify(body),
    });
  }

  get(path: string): Promise<Response> {
    return fetch(`${this.api}/api/incidents/${this.incidentId}${path}`, { headers: { authorization: `Bearer ${this.token}` } });
  }

  close(): void {
    this.socket?.close();
  }
}

export interface DroneTruth {
  status: string;
  latitude: number;
  longitude: number;
  height: number;
  heading: number;
  battery: number;
}

/** The simulator, read through the operator control API: the truth the product is compared with. */
export class Oracle {
  constructor(
    readonly api: string,
    private auth: { authorization: string }
  ) {}

  async control(method: string, path: string, body?: unknown): Promise<unknown> {
    const r = await fetch(`${this.api}/api/control${path}`, { method, headers: { 'content-type': 'application/json', ...this.auth }, body: body === undefined ? undefined : JSON.stringify(body) });
    return r.json();
  }

  async state(): Promise<{ running: boolean; speed: number; drones: Record<string, DroneTruth>; t: number }> {
    const t = Date.now();
    const s = (await this.control('GET', '/state')) as { running: boolean; speed: number; drones: Record<string, DroneTruth> };
    return { ...s, t: (t + Date.now()) / 2 };
  }

  async health(): Promise<{ simulator: string; video: string }> {
    return (await fetch(`${this.api}/api/health`)).json();
  }

  /** Every fault this harness injected, with when it applied (plus recovery grace). */
  readonly faults: Array<{ kind: string; from: number; to: number }> = [];

  fault(kind: string, extra: Record<string, unknown> = {}) {
    const from = Date.now();
    const seconds = typeof extra.seconds === 'number' ? extra.seconds : 0;
    this.faults.push({ kind, from, to: from + seconds * 1000 + FAULT_GRACE_MS });
    return this.control('POST', '/fault', { kind, ...extra });
  }

  clearFaults() {
    const now = Date.now();
    for (const f of this.faults) f.to = Math.min(f.to, now + FAULT_GRACE_MS);
    return this.control('DELETE', '/fault');
  }

  /**
   * True when a failed request hit the very service the harness had faulted at that moment (e.g. a video request
   * while video-freeze had removed the stream). Errors anywhere else, or outside the window, still count.
   */
  excuses(e: BrowserError): boolean {
    const service = (kind: string) => (kind.startsWith('video-') ? /\/whep\b|:8889\// : kind.startsWith('socket-') ? /\/socket\.io\// : null);
    return this.faults.some((f) => e.t >= f.from && e.t <= f.to && !!service(f.kind)?.test(e.url));
  }
}

const FAULT_GRACE_MS = 5000;
