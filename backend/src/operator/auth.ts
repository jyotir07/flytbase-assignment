import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** One configured operator key. Only the SHA-256 of the key is ever held server-side. */
export interface OperatorKey {
  id: string;
  org: string;
  sha256: string;
  /** Epoch ms after which the key no longer opens sessions; null = no expiry. */
  expiresAt: number | null;
}

export interface OperatorSession {
  keyId: string;
  org: string;
  expiresAt: number;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/**
 * `OPERATOR_KEYS` format: entries separated by `;`, each `id:org:sha256hex[:expiry]`, where expiry is
 * `YYYY-MM-DD` (end of that day, UTC) or epoch milliseconds. Malformed entries fail startup loudly rather than
 * being skipped, so a typo cannot leave a key active that the operator believed expired or removed.
 */
export function parseOperatorKeys(raw: string | undefined): OperatorKey[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const parts = entry.split(':');
      const [id, org, hash, expiry] = parts;
      if (parts.length < 3 || parts.length > 4 || !id || !org || !/^[0-9a-f]{64}$/.test(hash)) {
        throw new Error(`OPERATOR_KEYS: malformed entry for key "${id || '?'}"`);
      }
      let expiresAt: number | null = null;
      if (expiry) {
        expiresAt = /^\d+$/.test(expiry) ? Number(expiry) : /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? Date.parse(`${expiry}T23:59:59.999Z`) : NaN;
        if (Number.isNaN(expiresAt)) throw new Error(`OPERATOR_KEYS: bad expiry for key "${id}"`);
      }
      return { id, org, sha256: hash, expiresAt };
    });
}

export class OperatorAuthError extends Error {}

/**
 * Exchanges an operator key for a short-lived session token. Sessions live in memory: a restart signs every
 * operator out, which is acceptable for a control room and avoids storing operator tokens on disk.
 */
export class OperatorAuth {
  private sessions = new Map<string, OperatorSession & { revoked: boolean }>();
  private revokeListeners = new Set<(tokenHash: string) => void>();

  constructor(
    private keys: OperatorKey[],
    private ttlMs: number,
    private now: () => number = () => Date.now()
  ) {}

  get enabled(): boolean {
    return this.keys.length > 0;
  }

  createSession(key: unknown): { token: string; org: string; expiresAt: number } {
    if (typeof key !== 'string' || key.length < 16) throw new OperatorAuthError('invalid operator key');
    const h = sha256(key);
    const k = this.keys.find((x) => sameHex(x.sha256, h));
    if (!k) throw new OperatorAuthError('invalid operator key');
    if (k.expiresAt !== null && k.expiresAt <= this.now()) throw new OperatorAuthError('operator key expired');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Math.min(this.now() + this.ttlMs, k.expiresAt ?? Infinity);
    this.sessions.set(sha256(token), { keyId: k.id, org: k.org, expiresAt, revoked: false });
    return { token, org: k.org, expiresAt };
  }

  /** Returns the session for a token, or null if missing, unknown, expired, revoked, or its key is gone/expired. */
  verify(token: unknown): (OperatorSession & { tokenHash: string }) | null {
    if (typeof token !== 'string' || !token) return null;
    const tokenHash = sha256(token);
    const s = this.sessions.get(tokenHash);
    if (!s || s.revoked || s.expiresAt <= this.now()) return null;
    const k = this.keys.find((x) => x.id === s.keyId);
    if (!k || (k.expiresAt !== null && k.expiresAt <= this.now())) return null;
    return { keyId: s.keyId, org: s.org, expiresAt: s.expiresAt, tokenHash };
  }

  revoke(token: unknown): boolean {
    const v = this.verify(token);
    if (!v) return false;
    this.sessions.get(v.tokenHash)!.revoked = true;
    for (const l of this.revokeListeners) l(v.tokenHash);
    return true;
  }

  /** Token hashes of sessions that are no longer valid; used to disconnect their sockets. */
  invalidTokenHashes(): Set<string> {
    const out = new Set<string>();
    for (const [h, s] of this.sessions) {
      const k = this.keys.find((x) => x.id === s.keyId);
      if (s.revoked || s.expiresAt <= this.now() || !k || (k.expiresAt !== null && k.expiresAt <= this.now())) out.add(h);
    }
    return out;
  }

  onRevoke(fn: (tokenHash: string) => void): void {
    this.revokeListeners.add(fn);
  }

  /** Drop long-dead entries so the map cannot grow without bound. */
  prune(): void {
    const cutoff = this.now() - 24 * 3600_000;
    for (const [h, s] of this.sessions) if (s.expiresAt < cutoff) this.sessions.delete(h);
  }
}

export const hashOperatorKey = sha256;
