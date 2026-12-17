/**
 * Video sampler: observes what the user's <video> element is actually presenting, with no product change.
 *
 * Two independent signals per sample:
 *  - frames arriving: requestVideoFrameCallback presented-frame count (stops when the stream stops);
 *  - content changing: 16x9 grayscale average-hash of the current frame, drawn through a canvas.
 * Plus what the UI claims at that moment (the label next to the video), so claims can be compared with reality.
 */
import type { Page } from 'playwright';

export interface VideoSample {
  t: number;
  /** Cumulative frames presented by the element, or null if no <video> is mounted. */
  presented: number | null;
  mediaTime: number | null;
  /** 144-bit average hash as hex, or null if the frame could not be read. */
  hash: string | null;
  readError: string | null;
  label: string | null;
  srcKind: 'mediastream' | 'url' | 'none';
}

/** In-page sampler. `targets` maps a name to a CSS selector; each target gets its own sample list. */
const START = (targets: Record<string, string>) => `
(() => {
  const targets = ${JSON.stringify(targets)};
  const W = 16, H = 9;
  const g = globalThis.__videoSampler ??= { buckets: {}, presented: new WeakMap(), media: new WeakMap(), watched: new WeakSet(), timers: [] };
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const watch = (v) => {
    if (g.watched.has(v) || !v.requestVideoFrameCallback) return;
    g.watched.add(v);
    g.presented.set(v, 0);
    const cb = (_now, meta) => { g.presented.set(v, meta.presentedFrames); g.media.set(v, meta.mediaTime); v.requestVideoFrameCallback(cb); };
    v.requestVideoFrameCallback(cb);
  };
  for (const [name, selector] of Object.entries(targets)) {
    g.buckets[name] = [];
    const sample = () => {
      const v = document.querySelector(selector);
      const labelEl = document.querySelector('[data-testid="video-state"]');
      const s = { t: Date.now(), presented: null, mediaTime: null, hash: null, readError: null, label: labelEl ? labelEl.textContent : null, srcKind: 'none' };
      if (v && v.tagName === 'VIDEO') {
        watch(v);
        s.presented = g.presented.get(v) ?? 0;
        s.mediaTime = g.media.get(v) ?? null;
        s.srcKind = v.srcObject ? 'mediastream' : v.src ? 'url' : 'none';
        if (v.videoWidth > 0) {
          try {
            ctx.drawImage(v, 0, 0, W, H);
            const px = ctx.getImageData(0, 0, W, H).data;
            const y = []; let sum = 0;
            for (let i = 0; i < px.length; i += 4) { const l = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]; y.push(l); sum += l; }
            const mean = sum / y.length; let bits = '';
            for (const l of y) bits += l > mean ? '1' : '0';
            let hex = ''; for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
            s.hash = hex;
          } catch (e) { s.readError = String(e); }
        }
      }
      g.buckets[name].push(s);
    };
    g.timers.push(setInterval(sample, 250));
  }
})()
`;

const PRODUCT = { product: '[data-testid="video-player"]' };

export async function startVideoSampler(page: Page, targets: Record<string, string> = PRODUCT): Promise<void> {
  await page.evaluate(START(targets));
}

/** Returns and clears the samples collected so far for one target. */
export async function takeVideoSamples(page: Page, name = 'product'): Promise<VideoSample[]> {
  return page.evaluate(`(() => { const b = globalThis.__videoSampler.buckets; const s = b[${JSON.stringify(name)}] ?? []; b[${JSON.stringify(name)}] = []; return s; })()`);
}

export function hamming(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

export interface VideoSummary {
  samples: number;
  framesPresented: number;
  distinctHashes: number;
  /** Fraction of consecutive sample pairs whose hash changed. */
  changeRate: number;
  /** Longest run, in ms, where neither presented frames nor the hash changed. */
  longestStillMs: number;
  labels: Record<string, number>;
  readErrors: number;
}

export function summarise(samples: VideoSample[]): VideoSummary {
  const withVideo = samples.filter((s) => s.presented !== null);
  let changes = 0;
  let still = 0;
  let longest = 0;
  for (let i = 1; i < withVideo.length; i++) {
    const a = withVideo[i - 1];
    const b = withVideo[i];
    const hashChanged = a.hash !== b.hash;
    if (hashChanged) changes++;
    if (!hashChanged && a.presented === b.presented) {
      still += b.t - a.t;
      longest = Math.max(longest, still);
    } else still = 0;
  }
  const labels: Record<string, number> = {};
  for (const s of samples) labels[s.label ?? 'none'] = (labels[s.label ?? 'none'] ?? 0) + 1;
  const presented = withVideo.map((s) => s.presented!);
  return {
    samples: samples.length,
    framesPresented: presented.length ? Math.max(...presented) - Math.min(...presented) : 0,
    distinctHashes: new Set(withVideo.map((s) => s.hash)).size,
    changeRate: withVideo.length > 1 ? +(changes / (withVideo.length - 1)).toFixed(2) : 0,
    longestStillMs: longest,
    labels,
    readErrors: samples.filter((s) => s.readError).length,
  };
}

export type VideoVerdict = 'live' | 'slow' | 'frozen' | 'inconclusive';

export interface ClassifyOptions {
  /** The sampler's intended interval. */
  nominalIntervalMs: number;
  /** No new frame presented for at least this long = frozen. */
  frozenAfterMs: number;
  /** Below this frame rate (but above zero) = slow. */
  slowBelowFps: number;
  minSamples: number;
}

export const DEFAULT_CLASSIFY: ClassifyOptions = { nominalIntervalMs: 250, frozenAfterMs: 2000, slowBelowFps: 10, minSamples: 8 };

export interface Classification {
  verdict: VideoVerdict;
  reason: string;
  samples: number;
  medianIntervalMs: number | null;
  maxIntervalMs: number | null;
  fps: number | null;
  /** Times the presented-frame counter restarted inside the window (stream replaced). */
  counterResets: number;
  longestNoNewFrameMs: number;
  /** Frames keep arriving but the picture does not change (static scene or a frozen encoder). Reported, not a verdict. */
  longestSameContentMs: number;
}

/**
 * Judges a window of samples. The sampler runs inside the page, so a starved page under-samples; that case must be
 * `inconclusive`, never `frozen`. Freeze is judged on the presented-frame counter (compositor-side, cumulative, so it
 * stays correct across sampling gaps) and only when sampling was fine-grained enough to resolve `frozenAfterMs`.
 */
export function classify(samples: VideoSample[], o: ClassifyOptions = DEFAULT_CLASSIFY): Classification {
  const v = samples.filter((s) => s.presented !== null);
  const intervals = v.slice(1).map((s, i) => s.t - v[i].t).sort((a, b) => a - b);
  const median = intervals.length ? intervals[Math.floor(intervals.length / 2)] : null;
  const max = intervals.length ? intervals[intervals.length - 1] : null;
  const base = { samples: v.length, medianIntervalMs: median, maxIntervalMs: max };

  let noNew = 0;
  let longestNoNew = 0;
  let sameContent = 0;
  let longestSame = 0;
  for (let i = 1; i < v.length; i++) {
    const dt = v[i].t - v[i - 1].t;
    noNew = v[i].presented === v[i - 1].presented ? noNew + dt : 0;
    sameContent = v[i].presented !== v[i - 1].presented && v[i].hash === v[i - 1].hash ? sameContent + dt : 0;
    longestNoNew = Math.max(longestNoNew, noNew);
    longestSame = Math.max(longestSame, sameContent);
  }
  // The presented-frame counter restarts when the player gets a new stream (e.g. after a re-encode or reconnect),
  // so frames are summed per step; a drop means a reset, and the new value is the frames since that reset.
  let frames = 0;
  let counterResets = 0;
  for (let i = 1; i < v.length; i++) {
    const d = v[i].presented! - v[i - 1].presented!;
    if (d >= 0) frames += d;
    else {
      counterResets++;
      frames += v[i].presented!;
    }
  }
  const span = v.length > 1 ? (v[v.length - 1].t - v[0].t) / 1000 : 0;
  const fps = span > 0 ? frames / span : null;
  const measured = { ...base, fps: fps === null ? null : +fps.toFixed(1), counterResets, longestNoNewFrameMs: longestNoNew, longestSameContentMs: longestSame };

  if (v.length < o.minSamples) return { verdict: 'inconclusive', reason: `only ${v.length} samples (need ${o.minSamples})`, ...measured };
  if (median! > 2 * o.nominalIntervalMs) {
    return { verdict: 'inconclusive', reason: `sampler starved: median interval ${median} ms > 2 × ${o.nominalIntervalMs} ms`, ...measured };
  }
  if (max! > o.frozenAfterMs / 2) {
    return { verdict: 'inconclusive', reason: `sampling gap ${max} ms too coarse to resolve a ${o.frozenAfterMs} ms freeze`, ...measured };
  }
  if (longestNoNew >= o.frozenAfterMs) return { verdict: 'frozen', reason: `no new frame for ${longestNoNew} ms`, ...measured };
  if (fps !== null && fps < o.slowBelowFps) return { verdict: 'slow', reason: `${fps.toFixed(1)} fps < ${o.slowBelowFps}`, ...measured };
  return { verdict: 'live', reason: `${fps?.toFixed(1)} fps, no gap ≥ ${o.frozenAfterMs} ms`, ...measured };
}

/**
 * Per sample: the label's state, and the truth (time since a new frame, fps over the previous 2 s), plus whether the
 * truth is resolvable at that sample: only when the sampler ran finely around it (previous gap <= 500 ms and at least
 * 6 samples covering the 2 s window). A starved sampler cannot say what the truth was, so it cannot call a label false.
 */
export function annotate(samples: VideoSample[]) {
  let lastChange = samples[0]?.t ?? 0;
  return samples.map((s, i) => {
    if (i > 0 && s.presented !== samples[i - 1].presented) lastChange = s.t;
    const prevGap = i > 0 ? s.t - samples[i - 1].t : Infinity;
    let frames = 0;
    let first = i;
    for (let k = i; k > 0 && s.t - samples[k - 1].t <= 2000; k--) {
      const d = (samples[k].presented ?? 0) - (samples[k - 1].presented ?? 0);
      frames += d >= 0 ? d : samples[k].presented ?? 0;
      first = k - 1;
    }
    const span = s.t - samples[first].t;
    const covered = i - first + 1 >= 6 && span >= 1500;
    return {
      t: s.t,
      label: (s.label ?? '').split(' ')[0],
      noNewFrameMs: s.t - lastChange,
      fps: covered ? +(frames / (span / 1000)).toFixed(1) : null,
      resolvable: prevGap <= 500 && covered,
    };
  });
}

export function falseLive(a: ReturnType<typeof annotate>, noFrameMs = 2000, minFps = 7) {
  return a.filter((x) => x.resolvable && x.label === 'live' && (x.noNewFrameMs > noFrameMs || (x.fps !== null && x.fps < minFps)));
}
