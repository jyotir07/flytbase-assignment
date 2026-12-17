import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { IncidentEvent, IncidentStatus, IntegrityReport } from '@cockpit/protocol';

export interface IncidentRow {
  id: string;
  status: IncidentStatus;
  join_secret_hash: string;
  created_at: number;
  ended_at: number | null;
}

export interface SessionRow {
  token_hash: string;
  participant_id: string;
  incident_id: string;
  revoked_at: number | null;
}

interface EventRow {
  incident_id: string;
  seq: number;
  type: string;
  actor_id: string | null;
  ts: number;
  client_id: string | null;
  payload: string;
  prev_hash: string | null;
  hash: string | null;
}

/** Everything that defines an event, in a fixed order: the hash covers it all (D16). */
function eventHash(prevHash: string, r: Pick<EventRow, 'incident_id' | 'seq' | 'ts' | 'type' | 'actor_id' | 'client_id' | 'payload'>): string {
  const canonical = JSON.stringify([r.incident_id, r.seq, r.ts, r.type, r.actor_id, r.client_id, r.payload]);
  return createHash('sha256').update(prevHash).update('\n').update(canonical).digest('hex');
}

const toEvent = (r: EventRow): IncidentEvent =>
  ({ incidentId: r.incident_id, seq: r.seq, type: r.type, actorId: r.actor_id, ts: r.ts, payload: JSON.parse(r.payload) }) as IncidentEvent;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('active','ended')),
  join_secret_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incidents(id),
  join_key TEXT NOT NULL,
  UNIQUE (incident_id, join_key)
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  participant_id TEXT NOT NULL REFERENCES participants(id),
  incident_id TEXT NOT NULL REFERENCES incidents(id),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS events (
  incident_id TEXT NOT NULL REFERENCES incidents(id),
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  actor_id TEXT,
  ts INTEGER NOT NULL,
  client_id TEXT,
  visibility TEXT,
  payload TEXT NOT NULL,
  PRIMARY KEY (incident_id, seq),
  UNIQUE (incident_id, client_id)
);

CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_closed BEFORE INSERT ON events
WHEN (SELECT status FROM incidents WHERE id = NEW.incident_id) IS NOT 'active'
BEGIN SELECT RAISE(ABORT, 'incident ended'); END;
CREATE TRIGGER IF NOT EXISTS incidents_no_reopen BEFORE UPDATE ON incidents
WHEN OLD.status = 'ended'
BEGIN SELECT RAISE(ABORT, 'incident ended'); END;
CREATE TRIGGER IF NOT EXISTS incidents_no_delete BEFORE DELETE ON incidents
BEGIN SELECT RAISE(ABORT, 'incidents cannot be deleted'); END;
`;

export type NewEvent = Omit<IncidentEvent, 'seq' | 'incidentId'>;

/** Thin persistence layer. All methods are synchronous; callers compose them inside `tx()`. */
export class IncidentStore {
  readonly db: Database.Database;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(SCHEMA);
    // Databases created before the hash chain get the columns added (ALTER is not blocked by the triggers).
    const cols = (this.db.prepare('PRAGMA table_info(events)').all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes('prev_hash')) this.db.exec('ALTER TABLE events ADD COLUMN prev_hash TEXT');
    if (!cols.includes('hash')) this.db.exec('ALTER TABLE events ADD COLUMN hash TEXT');
  }

  /** BEGIN IMMEDIATE: takes the write lock up front so seq assignment cannot race another writer. */
  tx<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate();
  }

  insertIncident(row: Omit<IncidentRow, 'ended_at'>): void {
    this.db
      .prepare('INSERT INTO incidents (id, status, join_secret_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(row.id, row.status, row.join_secret_hash, row.created_at);
  }

  getIncident(id: string): IncidentRow | undefined {
    return this.db.prepare('SELECT * FROM incidents WHERE id = ?').get(id) as IncidentRow | undefined;
  }

  markEnded(id: string, ts: number): void {
    this.db.prepare("UPDATE incidents SET status = 'ended', ended_at = ? WHERE id = ?").run(ts, id);
  }

  findParticipantByJoinKey(incidentId: string, joinKey: string): string | undefined {
    const row = this.db.prepare('SELECT id FROM participants WHERE incident_id = ? AND join_key = ?').get(incidentId, joinKey) as
      | { id: string }
      | undefined;
    return row?.id;
  }

  insertParticipant(id: string, incidentId: string, joinKey: string): void {
    this.db.prepare('INSERT INTO participants (id, incident_id, join_key) VALUES (?, ?, ?)').run(id, incidentId, joinKey);
  }

  insertSession(tokenHash: string, participantId: string, incidentId: string, now: number): void {
    this.db
      .prepare('INSERT INTO sessions (token_hash, participant_id, incident_id, created_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, participantId, incidentId, now);
  }

  getSession(tokenHash: string): SessionRow | undefined {
    return this.db.prepare('SELECT token_hash, participant_id, incident_id, revoked_at FROM sessions WHERE token_hash = ?').get(tokenHash) as
      | SessionRow
      | undefined;
  }

  revokeParticipantSessions(participantId: string, now: number): void {
    this.db.prepare('UPDATE sessions SET revoked_at = ? WHERE participant_id = ? AND revoked_at IS NULL').run(now, participantId);
  }

  appendEvent(incidentId: string, e: NewEvent): IncidentEvent {
    return this.append(incidentId, e, null).event;
  }

  /**
   * Idempotent append: if this incident already has an event with `clientId`, that event is returned and nothing is
   * written. A retried or replayed write (outbox flush, double submit) therefore never creates a duplicate.
   */
  findByClientId(incidentId: string, clientId: string): IncidentEvent | undefined {
    const row = this.db.prepare('SELECT * FROM events WHERE incident_id = ? AND client_id = ?').get(incidentId, clientId) as EventRow | undefined;
    return row ? toEvent(row) : undefined;
  }

  appendIdempotent(incidentId: string, e: NewEvent, clientId: string): { event: IncidentEvent; duplicate: boolean } {
    const existing = this.db.prepare('SELECT * FROM events WHERE incident_id = ? AND client_id = ?').get(incidentId, clientId) as EventRow | undefined;
    if (existing) return { event: toEvent(existing), duplicate: true };
    return { event: this.append(incidentId, e, clientId).event, duplicate: false };
  }

  private append(incidentId: string, e: NewEvent, clientId: string | null): { event: IncidentEvent } {
    const last = this.db.prepare('SELECT seq, hash FROM events WHERE incident_id = ? ORDER BY seq DESC LIMIT 1').get(incidentId) as
      | { seq: number; hash: string | null }
      | undefined;
    const row = { incident_id: incidentId, seq: (last?.seq ?? 0) + 1, ts: e.ts, type: e.type, actor_id: e.actorId, client_id: clientId, payload: JSON.stringify(e.payload) };
    const prevHash = last?.hash ?? '';
    this.db
      .prepare('INSERT INTO events (incident_id, seq, type, actor_id, ts, client_id, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.incident_id, row.seq, row.type, row.actor_id, row.ts, row.client_id, row.payload, prevHash, eventHash(prevHash, row));
    return { event: { ...e, incidentId, seq: row.seq } as IncidentEvent };
  }

  eventsSince(incidentId: string, since: number): IncidentEvent[] {
    const rows = this.db.prepare('SELECT * FROM events WHERE incident_id = ? AND seq > ? ORDER BY seq').all(incidentId, since) as EventRow[];
    return rows.map(toEvent);
  }

  /** Recomputes the chain: detects any edited, removed, reordered or inserted event in the stored record. */
  verify(incidentId: string): IntegrityReport {
    const rows = this.db.prepare('SELECT * FROM events WHERE incident_id = ? ORDER BY seq').all(incidentId) as EventRow[];
    let prev = '';
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.seq !== i + 1) return { ok: false, events: rows.length, brokenAt: r.seq, reason: `expected seq ${i + 1}, found ${r.seq}` };
      if (r.prev_hash !== prev) return { ok: false, events: rows.length, brokenAt: r.seq, reason: 'link to the previous event does not match' };
      if (r.hash !== eventHash(prev, r)) return { ok: false, events: rows.length, brokenAt: r.seq, reason: 'event content does not match its hash' };
      prev = r.hash!;
    }
    return { ok: true, events: rows.length, brokenAt: null, reason: null };
  }

  activeIncidentIds(): string[] {
    return (this.db.prepare("SELECT id FROM incidents WHERE status = 'active'").all() as Array<{ id: string }>).map((r) => r.id);
  }

  close(): void {
    this.db.close();
  }
}
