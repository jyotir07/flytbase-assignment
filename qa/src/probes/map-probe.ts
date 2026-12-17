/**
 * Map scene probe: reads what the Cesium viewer is drawing, without any product change.
 *
 * How: the browser loads Cesium as a module. We intercept that module's response and append a small patch
 * that records any Viewer whose `entities` are read (the app reads them on every telemetry sync). From then
 * on `readScene()` returns each entity's current position and screen projection.
 *
 * It reports the scene graph Cesium renders from. It does NOT prove pixels were drawn (see docs/G0_FINDINGS.md).
 */
import type { BrowserContext, Page } from 'playwright';

export interface SceneEntity {
  id: string;
  show: boolean;
  lon: number | null;
  lat: number | null;
  /** Ellipsoid height of the rendered position, metres. */
  height: number | null;
  /** Canvas pixel position, or null when behind the globe / not projectable. */
  screen: { x: number; y: number } | null;
  inView: boolean;
  kinds: string[];
  billboardImage: string | null;
  modelUri: string | null;
  labelText: string | null;
  /** Polygon vertices as drawn (e.g. a drone's view cone), or null. */
  polygon: Array<{ lon: number; lat: number; height: number }> | null;
  /** Polyline vertices as drawn, or null. */
  polyline: Array<{ lon: number; lat: number; height: number }> | null;
}

export interface SceneReading {
  viewers: number;
  canvas: { width: number; height: number } | null;
  entities: SceneEntity[];
  readMs: number;
}

const CESIUM_MODULE = /\/node_modules\/\.vite\/deps\/cesium\.js(\?|$)|\/cesium\/Cesium\.js(\?|$)/;

/**
 * Patch appended to the Cesium module. `__VIEWER__` is the module's own binding for Viewer. ES module exports are
 * live bindings, so replacing it with a constructor proxy means the app's `new Cesium.Viewer(...)` registers itself.
 * (Viewer.prototype.entities is non-configurable, so a getter hook is not possible: measured in G0.)
 */
const PATCH = `
;(() => {
  try {
    const Target = __VIEWER__;
    __VIEWER__ = new Proxy(Target, {
      construct(t, args, newTarget) {
        const viewer = Reflect.construct(t, args, newTarget === __VIEWER__ ? t : newTarget);
        (globalThis.__mapProbeViewers ??= new Set()).add(viewer);
        return viewer;
      },
    });
    globalThis.__mapProbeInstalled = true;
  } catch (e) { globalThis.__mapProbeError = String(e); }
})();
`;

export interface ProbeInstall {
  /** Set when the module was seen and patched; records how. */
  patched: { url: string; binding: string } | null;
  error: string | null;
}

/** Must be called before the page loads the map. */
export async function installMapProbe(context: BrowserContext): Promise<ProbeInstall> {
  const status: ProbeInstall = { patched: null, error: null };
  // tsx/esbuild wraps named functions in `__name(...)`; functions serialised into page.evaluate need it to exist.
  await context.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' });
  await context.route(CESIUM_MODULE, async (route) => {
    const res = await route.fetch();
    let body = await res.text();
    // ESM prebundle: `export { ..., Viewer_default as Viewer, ... }`. Global build (production): `Cesium.Viewer`.
    const esm = /([A-Za-z0-9_$]+) as Viewer[,\s}]/.exec(body);
    const binding = esm ? esm[1] : /Cesium\.js/.test(route.request().url()) ? 'globalThis.Cesium.Viewer' : null;
    if (!binding) {
      status.error = 'could not find the Viewer binding in the Cesium module';
      return route.fulfill({ response: res, body });
    }
    // Global build (production, untested in G0): the patch runs after the bundle has assigned window.Cesium.
    body += PATCH.replaceAll('__VIEWER__', binding);
    status.patched = { url: route.request().url().replace(/^https?:\/\/[^/]+/, ''), binding };
    return route.fulfill({ response: res, body, headers: { ...res.headers(), 'content-length': String(Buffer.byteLength(body)) } });
  });
  return status;
}

export async function readScene(page: Page): Promise<SceneReading> {
  return page.evaluate(() => {
    const t0 = performance.now();
    type Any = any;
    const g = globalThis as Any;
    const viewers: Any[] = g.__mapProbeViewers ? [...g.__mapProbeViewers].filter((v: Any) => !v.isDestroyed()) : [];
    const v = viewers[0];
    if (!v) return { viewers: 0, canvas: null, entities: [], readMs: performance.now() - t0 };
    const time = v.clock.currentTime;
    const ellipsoid = v.scene.globe.ellipsoid;
    const canvas = v.scene.canvas as HTMLCanvasElement;
    const val = (p: Any) => (p && typeof p.getValue === 'function' ? p.getValue(time) : (p ?? null));
    const entities = v.entities.values.map((e: Any) => {
      const cart = e.position ? e.position.getValue(time) : undefined;
      const carto = cart ? ellipsoid.cartesianToCartographic(cart) : undefined;
      const win = cart ? v.scene.cartesianToCanvasCoordinates(cart) : undefined;
      const screen = win ? { x: win.x, y: win.y } : null;
      const kinds = ['billboard', 'model', 'label', 'polyline', 'polygon', 'point'].filter((k) => e[k]);
      const img = e.billboard ? val(e.billboard.image) : null;
      return {
        id: String(e.id),
        show: e.isShowing ?? e.show,
        lon: carto ? (carto.longitude * 180) / Math.PI : null,
        lat: carto ? (carto.latitude * 180) / Math.PI : null,
        height: carto ? carto.height : null,
        screen,
        inView: !!screen && screen.x >= 0 && screen.y >= 0 && screen.x <= canvas.clientWidth && screen.y <= canvas.clientHeight,
        kinds,
        billboardImage: typeof img === 'string' ? new URL(img, document.baseURI).href : img ? '[non-url image]' : null,
        modelUri: (() => {
          const u = e.model ? val(e.model.uri) : null;
          const raw = typeof u === 'string' ? u : u?.url;
          return raw ? new URL(raw, document.baseURI).href : null;
        })(),
        labelText: e.label ? String(val(e.label.text) ?? '') : null,
        polyline: e.polyline
          ? (val(e.polyline.positions) ?? []).map((c: Any) => {
              const g = ellipsoid.cartesianToCartographic(c);
              return { lon: (g.longitude * 180) / Math.PI, lat: (g.latitude * 180) / Math.PI, height: g.height };
            })
          : null,
        polygon: e.polygon
          ? (val(e.polygon.hierarchy)?.positions ?? []).map((c: Any) => {
              const g = ellipsoid.cartesianToCartographic(c);
              return { lon: (g.longitude * 180) / Math.PI, lat: (g.latitude * 180) / Math.PI, height: g.height };
            })
          : null,
      };
    });
    return { viewers: viewers.length, canvas: { width: canvas.clientWidth, height: canvas.clientHeight }, entities, readMs: performance.now() - t0 };
  });
}

/** Initial bearing from a to b, degrees 0..360. */
export function bearingDeg(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const y = Math.sin((b.lon - a.lon) * rad) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lon - a.lon) * rad);
  return ((Math.atan2(y, x) / rad) + 360) % 360;
}

/** Smallest difference between two headings, degrees 0..180. */
export function headingDiff(a: number, b: number): number {
  const d = Math.abs(((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
}

/** Great-circle distance in metres (spherical; adequate for the < 1 km distances compared here). */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6_371_008.8;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
