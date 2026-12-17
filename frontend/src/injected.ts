/**
 * Deliberately injectable defects for blind QA trials (M6). Off unless public/injected.js lists them (the trial runner
 * rewrites that file; the committed one lists none). The catalogue lives operator-side in scripts/bugs.mjs.
 */
export type FrontendBug =
  | 'double-join'
  | 'stale-map-position'
  | 'frozen-video-live'
  | 'telemetry-misattribution'
  | 'out-of-order-accepted'
  | 'freshness-receive-time'
  | 'double-mark';

declare global {
  interface Window {
    __injected?: string[];
  }
}

export const injected = (id: FrontendBug): boolean => typeof window !== 'undefined' && (window.__injected ?? []).includes(id);
