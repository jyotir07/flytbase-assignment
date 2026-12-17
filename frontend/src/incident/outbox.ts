/**
 * Writes this participant has made but the server has not yet confirmed (PRD §8.3: a brief interruption must not
 * lose work). Each item is persisted before it is sent and keeps its clientId across retries and reloads, so the
 * server records it exactly once however many times it is sent.
 */
export interface OutboxItem {
  /** Also the item's identity on the server (idempotency key). */
  key: string;
  path: string;
  body: unknown;
  label: string;
  createdAt: number;
  attempts: number;
}

export type SendResult = { ok: true } | { ok: false; status: number | null; error: string };

export interface OutboxOptions {
  storageKey: string;
  send: (path: string, body: unknown) => Promise<SendResult>;
  /** A write the server refused for good (validation, permission): dropped, and reported. */
  onRejected?: (item: OutboxItem, error: string) => void;
  /** The incident is over or this session is gone: nothing more can be sent. */
  onClosed?: (status: number) => void;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

export class Outbox {
  private items: OutboxItem[] = [];
  /** The flush in progress, so a concurrent caller waits for it instead of returning early. */
  private flushing: Promise<void> | null = null;
  private listeners = new Set<(items: OutboxItem[]) => void>();
  private closed = false;

  constructor(private o: OutboxOptions) {
    try {
      this.items = JSON.parse(this.storage()?.getItem(o.storageKey) ?? '[]') as OutboxItem[];
    } catch {
      this.items = [];
    }
  }

  private storage() {
    if (this.o.storage !== undefined) return this.o.storage;
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  }

  private persist() {
    try {
      const s = this.storage();
      if (!s) return;
      if (this.items.length) s.setItem(this.o.storageKey, JSON.stringify(this.items));
      else s.removeItem(this.o.storageKey);
    } catch {
      // Storage unavailable or full: the queue still works in memory for this page.
    }
    for (const l of this.listeners) l(this.pending());
  }

  pending(): OutboxItem[] {
    return [...this.items];
  }

  has(key: string): boolean {
    return this.items.some((i) => i.key === key);
  }

  onChange(fn: (items: OutboxItem[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Queue a write. A key already queued is not queued twice. */
  enqueue(item: Omit<OutboxItem, 'createdAt' | 'attempts'>): void {
    if (this.closed || this.has(item.key)) return;
    this.items.push({ ...item, createdAt: Date.now(), attempts: 0 });
    this.persist();
    void this.flush();
  }

  /** Send queued items in order. Stops at the first network failure so order is kept; call again to retry. */
  flush(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (!this.flushing) this.flushing = this.drain().finally(() => (this.flushing = null));
    return this.flushing;
  }

  private async drain(): Promise<void> {
    while (this.items.length) {
      const item = this.items[0];
      item.attempts++;
      const r = await this.o.send(item.path, item.body);
      if (r.ok) {
        this.items.shift();
        this.persist();
        continue;
      }
      if (r.status === 409 || r.status === 401) {
        // Incident ended, or this session was revoked: these writes can never land.
        this.closed = true;
        this.items = [];
        this.persist();
        this.o.onClosed?.(r.status);
        return;
      }
      if (r.status !== null && r.status >= 400 && r.status < 500) {
        this.items.shift();
        this.persist();
        this.o.onRejected?.(item, r.error);
        continue;
      }
      // Network failure or server error: keep it, keep the order, try again later.
      this.persist();
      return;
    }
  }
}
