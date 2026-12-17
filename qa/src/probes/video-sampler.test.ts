import { describe, expect, it } from 'vitest';
import { classify, type VideoSample } from './video-sampler';

/** Synthetic stream: one sample per `interval` ms, `fps` presented frames per second, optional frozen span. */
function stream(opts: { ms: number; interval: number; fps: number; frozen?: [number, number]; staticPicture?: boolean }): VideoSample[] {
  const out: VideoSample[] = [];
  let presented = 0;
  let last = 0;
  for (let t = 0; t <= opts.ms; t += opts.interval) {
    const frozen = opts.frozen && t >= opts.frozen[0] && t < opts.frozen[1];
    if (!frozen) presented += ((t - last) / 1000) * opts.fps;
    last = t;
    const p = Math.floor(presented);
    out.push({ t, presented: p, mediaTime: null, hash: opts.staticPicture ? 'aa' : `h${p}`, readError: null, label: 'live', srcKind: 'mediastream' });
  }
  return out;
}

describe('classify', () => {
  it('live: ~24 fps sampled every 250 ms', () => {
    expect(classify(stream({ ms: 8000, interval: 250, fps: 24 })).verdict).toBe('live');
  });

  it('frozen: no new frame for 5 s with fine sampling', () => {
    const c = classify(stream({ ms: 10_000, interval: 250, fps: 24, frozen: [2000, 7000] }));
    expect(c.verdict).toBe('frozen');
    expect(c.longestNoNewFrameMs).toBeGreaterThanOrEqual(4750);
  });

  it('slow: 3 fps is not frozen', () => {
    const c = classify(stream({ ms: 8000, interval: 250, fps: 3 }));
    expect(c.verdict).toBe('slow');
  });

  it('inconclusive, never frozen, when the sampler is starved', () => {
    // A starved page samples every 1.5 s; even a stream that froze cannot be called frozen from this.
    const starvedLive = classify(stream({ ms: 15_000, interval: 1500, fps: 24 }));
    const starvedFrozen = classify(stream({ ms: 15_000, interval: 1500, fps: 24, frozen: [3000, 9000] }));
    expect(starvedLive.verdict).toBe('inconclusive');
    expect(starvedFrozen.verdict).toBe('inconclusive');
  });

  it('inconclusive when a single sampling gap is too coarse to resolve a freeze', () => {
    const s = stream({ ms: 8000, interval: 250, fps: 24 });
    const gappy = s.filter((x) => x.t < 3000 || x.t > 4500);
    expect(classify(gappy).verdict).toBe('inconclusive');
  });

  it('inconclusive with too few samples', () => {
    expect(classify(stream({ ms: 1000, interval: 250, fps: 24 })).verdict).toBe('inconclusive');
  });

  it('reports a static picture separately without calling it frozen', () => {
    const c = classify(stream({ ms: 8000, interval: 250, fps: 24, staticPicture: true }));
    expect(c.verdict).toBe('live');
    expect(c.longestSameContentMs).toBeGreaterThan(7000);
  });

  it('counts frames across a counter reset (stream replaced) instead of producing a negative rate', () => {
    // Regression: the first stutter run reported -43.8 fps because the counter restarted mid-window.
    const before = stream({ ms: 4000, interval: 250, fps: 24 });
    const after = stream({ ms: 4000, interval: 250, fps: 3 }).map((x) => ({ ...x, t: x.t + 4250 }));
    const c = classify([...before, ...after]);
    expect(c.counterResets).toBe(1);
    expect(c.fps).toBeGreaterThan(0);
  });

  it('a stream restarted at 3 fps is slow, with a positive frame rate', () => {
    const s = stream({ ms: 8000, interval: 250, fps: 3 }).map((x) => ({ ...x, presented: x.presented! + 500 }));
    s[10] = { ...s[10], presented: 1 }; // restart mid-window
    for (let i = 11; i < s.length; i++) s[i] = { ...s[i], presented: 1 + Math.floor(((s[i].t - s[10].t) / 1000) * 3) };
    const c = classify(s);
    expect(c.fps).toBeGreaterThan(0);
    expect(c.verdict).toBe('slow');
  });
});
