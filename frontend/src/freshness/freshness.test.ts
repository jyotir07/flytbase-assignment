import { describe, expect, it } from 'vitest';
import { THRESHOLDS, freshnessOf, videoFreshness } from './freshness';

const t = THRESHOLDS.position; // live ≤ 2 s, delayed ≤ 6 s
const at = (ageMs: number | null, extra: Partial<Parameters<typeof freshnessOf>[0]> = {}) =>
  freshnessOf({ sourceTs: ageMs === null ? null : 100_000 - ageMs, now: 100_000, connected: true, thresholds: t, ...extra }).state;

describe('freshnessOf', () => {
  it('maps age onto live / delayed / stale at the documented boundaries', () => {
    expect(at(0)).toBe('live');
    expect(at(2000)).toBe('live');
    expect(at(2001)).toBe('delayed');
    expect(at(6000)).toBe('delayed');
    expect(at(6001)).toBe('stale');
  });

  it('never reports live when the viewer is disconnected, however recent the value', () => {
    expect(at(0, { connected: false })).toBe('disconnected');
  });

  it('is unavailable when nothing ever arrived or the source does not provide it', () => {
    expect(at(null)).toBe('unavailable');
    expect(at(0, { available: false })).toBe('unavailable');
  });

  it('treats a source timestamp in the future (clock skew) as age 0, not negative', () => {
    expect(freshnessOf({ sourceTs: 200_000, now: 100_000, connected: true, thresholds: t })).toEqual({ state: 'live', ageMs: 0 });
  });
});

describe('videoFreshness', () => {
  const now = 100_000;
  const v = (health: Partial<import('./freshness').VideoHealth> | undefined, enabled = true) =>
    videoFreshness({ enabled, now, health: health && { lastFrameAt: now - 100, fps: 24, player: 'playing', ...health } }).state;

  it('is live only when frames keep arriving at a usable rate', () => {
    expect(v({})).toBe('live');
    expect(v({ fps: 3 })).toBe('delayed');
  });

  it('a frozen picture leaves live within 1.5 s and is stale after 4 s, even while the connection stays up', () => {
    expect(v({ lastFrameAt: now - 1600 })).toBe('delayed');
    expect(v({ lastFrameAt: now - 4100 })).toBe('stale');
  });

  it('reconnecting or not yet playing is disconnected; video switched off is unavailable', () => {
    expect(v({ player: 'reconnecting' })).toBe('disconnected');
    expect(v({ lastFrameAt: null, player: 'connecting' })).toBe('disconnected');
    expect(v(undefined)).toBe('disconnected');
    expect(v({}, false)).toBe('unavailable');
  });
});
