/** The five PRD §8.1 states. One function and one threshold table, used everywhere (ARCHITECTURE §3). */
export type Freshness = 'live' | 'delayed' | 'stale' | 'disconnected' | 'unavailable';

export interface Thresholds {
  /** Age up to which data is Live. */
  liveMs: number;
  /** Age up to which data is Delayed; older is Stale. */
  staleMs: number;
}

export const THRESHOLDS = {
  /** global_position, 2 Hz, aged by its own source timestamp. */
  position: { liveMs: 2000, staleMs: 6000 },
  /** battery / flight status / attitude, 1–2 Hz, aged by the backend receive stamp. */
  telemetry: { liveMs: 3000, staleMs: 8000 },
  /** Video, aged by the time the last new frame was presented. */
  video: { liveMs: 1500, staleMs: 4000 },
  /** Participant location, sent at most every 5 s. */
  participant: { liveMs: 15_000, staleMs: 60_000 },
} as const satisfies Record<string, Thresholds>;

export interface FreshnessInput {
  /** When the newest value was true at its source (epoch ms), or null if no value has ever arrived. */
  sourceTs: number | null;
  now: number;
  /** Is the path from source to this viewer up? */
  connected: boolean;
  /** False when the source does not exist or does not provide this information. */
  available?: boolean;
  thresholds: Thresholds;
}

export interface FreshnessResult {
  state: Freshness;
  /** Age of the last value, or null if there is none. */
  ageMs: number | null;
}

export function freshnessOf(i: FreshnessInput): FreshnessResult {
  const ageMs = i.sourceTs === null ? null : Math.max(0, i.now - i.sourceTs);
  if (i.available === false || ageMs === null) return { state: 'unavailable', ageMs };
  if (!i.connected) return { state: 'disconnected', ageMs };
  if (ageMs <= i.thresholds.liveMs) return { state: 'live', ageMs };
  if (ageMs <= i.thresholds.staleMs) return { state: 'delayed', ageMs };
  return { state: 'stale', ageMs };
}

export function formatAge(ms: number | null): string {
  if (ms === null) return '';
  if (ms < 1000) return 'now';
  if (ms < 60_000) return `${Math.round(ms / 1000)} s ago`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min ago`;
  return `${Math.round(ms / 3_600_000)} h ago`;
}

export interface VideoHealth {
  /** When the player last presented a new frame (epoch ms), or null if it has not since this stream started. */
  lastFrameAt: number | null;
  /** Frames presented per second over the last 2 s, or null before there is a window. */
  fps: number | null;
  player: 'connecting' | 'playing' | 'reconnecting';
}

/** Below this the picture is moving but behind: Delayed, not Live (G0 measured a 3 fps stream shown as "live"). */
export const VIDEO_MIN_LIVE_FPS = 10;

/** Video freshness from frame progress, never from connection state alone (PRD §6.6 "the frozen picture"). */
export function videoFreshness(i: { enabled: boolean; health: VideoHealth | undefined; now: number }): FreshnessResult {
  const h = i.health;
  if (!i.enabled) return { state: 'unavailable', ageMs: null };
  const ageMs = h?.lastFrameAt == null ? null : Math.max(0, i.now - h.lastFrameAt);
  if (!h || h.player !== 'playing' || ageMs === null) return { state: 'disconnected', ageMs };
  const t = THRESHOLDS.video;
  if (ageMs > t.staleMs) return { state: 'stale', ageMs };
  if (ageMs > t.liveMs || (h.fps !== null && h.fps < VIDEO_MIN_LIVE_FPS)) return { state: 'delayed', ageMs };
  return { state: 'live', ageMs };
}
