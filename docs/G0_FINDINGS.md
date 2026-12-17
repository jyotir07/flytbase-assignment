# G0: validating the map probe and video sampler

**Date:** 2026-11-28.

**Target:** the untouched starter, i.e. a git worktree of commit `16db625` with its own backend, simulator and frontend running. `@cockpit/*` resolves to that worktree's own sources, and `/api/incidents` returns 404 there. MediaMTX ran in Docker.

**Evidence:**
- `evidence/g0/map-probe/results.json` and screenshots
- `evidence/g0/video-sampler/console-transcript.md`

**Code:**
- `qa/src/probes/map-probe.ts`
- `qa/src/probes/video-sampler.ts`
- `qa/g0/*-validation.ts`

## 1. Map scene probe — **validated** (9/9)

**How it attaches, with no product change.** The test intercepts the Cesium module response and appends a patch that wraps the module's `Viewer` export in a constructor `Proxy`. ES module exports are live bindings, so the app's `new Cesium.Viewer()` registers itself.

Two approaches were tried and **measured as not working**:

| Attempt | Why it failed |
|---|---|
| Wrap a global `window.Cesium.Viewer` (my Phase 0 assumption) | In dev mode Cesium is a Vite-prebundled ES module and no global exists. The hook captured 0 viewers. |
| Hook the `Viewer.prototype.entities` getter | The property is non-configurable: `TypeError: Cannot redefine property: entities`. |

| Check | Result |
|---|---|
| Probe installs; sees exactly one live viewer and all 8 devices (+ derived track/height entities) | pass |
| World paused, 2 drones in flight: rendered vs simulator (horizontal) | **0.000 m** for all 4 drones |
| World paused: rendered height relative to own dock entity vs simulator height | **0.000 m** |
| Negative control: compare with a 4 s-old truth while flying at 10 m/s | flagged at **40 m** for both drones, so a wrong/stale position is detectable |
| World moving: rendered vs simulator, 20 samples | median 0 m, max 5 m (= one 0.5 s publish interval × 10 m/s) |
| Screen projection of every device lands inside the canvas | pass |
| Every billboard image and model URI the scene references resolves to a real asset (not the SPA's HTML fallback) | pass (2 SVG, 2 GLB) |
| Cost of one scene read | ~0.8 ms median (12 ms worst) |

### What the probe can establish
- Which entities the viewer holds, and the exact geographic position Cesium renders each one at, at the moment of reading.
- Horizontal position, compared exactly with the simulator while paused, or within `speed × publish interval` while moving.
- Drone height **relative to its dock**. That is how the starter draws height (`homeGround + height`), not as telemetry ASL.
- Whether the entity projects onto the visible canvas, and at which pixel.
- Whether the referenced icon/model URLs are real files. This would have caught the M1 relative-path bug: under `/i/:id` the icon URL returned `200 text/html`.
- Label text, and whether the entity is set to show.

### What it cannot establish
- **That pixels were actually drawn.** Things it cannot see:
  - a billboard whose image failed to decode
  - a model still loading
  - an entity hidden behind terrain or another entity
  - overlapping labels
  - the WebGL context being lost

  The asset-URL check and console/HTTP-error capture cover the common cases. Screenshot evidence is kept for human review. There is no automated pixel assertion, because imagery tiles change and software rendering makes that flaky.
- **Map styling and legibility:** colour, size, contrast. That is for the advisory visual review, not deterministic checks.
- **Anything in a production build without re-validation.** The patch also targets the global `Cesium.js` used in production builds, but that path was **not** tested in G0.
- **Independence from bundler internals.** The hook depends on Vite's prebundle format (`X as Viewer` in an export clause). A Vite or Cesium upgrade can break it. If the binding is not found, the probe reports *"could not find the Viewer binding"*; it never returns empty results silently.

## 2. Video sampler — part 1 (frames, freeze, recovery). Superseded in part by §5

**How it works, with no product change.** Inside the page it records two independent signals every 250 ms, together with the UI's own label at that moment:
- **Frames arriving:** `requestVideoFrameCallback` presented-frame count.
- **Content changing:** a 144-bit grayscale average-hash of the frame, drawn through a canvas.

WebRTC frames are readable: 0 canvas read errors.

**Run 1** (1100×700 viewports, 4 streams; free RAM was not yet exhausted):

| Check | Result |
|---|---|
| Live stream: frames arrive | 190 frames / 8 s (~24 fps) |
| Live stream: content changes | 96 % of consecutive samples differ; 25 distinct hashes |
| `video-freeze` fault (stream path removed for 10 s): detected | frames and hash both stopped; longest still run 8.2 s |
| **Starter label said "live" while frames had stopped** | **up to 5.9 s** |
| Recovery observed | frames resumed 10.2 s after the fault started |

The bold row is the PRD's "frozen video still looks live" problem, measured on the untouched starter. M2's frame-progress freshness must close that window.

**Run 2** (640×420 viewports, 2 streams; free RAM 5–63 MB) — **treated as inconclusive**:
- Same drone seen from two independent browser contexts at the same moment: hash distance median 0, max 1 bit of 144, over 21 pairs. This is the one usable new result.
- Different-drone separation (*"switching drones changes the label but not the video"*): **not validated**. The second context never received the drone-2 stream.
- Stutter (3 fps): **not validated**. The run did not reach it.
- Recovery: not seen within the window.
- The sampler itself was starved: only 3 distinct hashes in 8 s, because the 250 ms timer barely ran. That inflates "still" durations.

### What the sampler can establish
- Whether frames are reaching the user's video element, and at what rate.
- Whether the picture content is changing.
- What the UI claimed at the same moment. **The core oracle:** frames stopped for > T while the label says Live is a violation of PRD §8.1.
- Recovery time after a stream interruption.
- Two users watching the same drone see the same picture at the same moment (≤ 1 bit apart).

### What it cannot establish (or not yet)
- **That the right drone's video is shown.** It can show that *switching changes the picture* and that two viewers agree. It cannot tell which clip belongs to which drone without a reference fingerprint per clip. Planned: capture per-drone reference hashes from a known-good viewer at the start of a run. Not yet validated: run 2 could not get two streams up.
- **A static scene from a frozen one by the hash alone.** The frame count is the primary freeze signal and the hash is secondary. A truly static camera would keep presenting frames with an unchanged hash. That case doesn't occur with these clips, but it does with real cameras.
- **Picture quality:** resolution or blockiness (`video-degrade`).
- **Results when the machine is starved.** The sampler runs inside the page, so a starved page under-samples. Required harness rule: every video verdict carries its effective sampling interval. If the median interval exceeds 2× the nominal 250 ms, the verdict is **inconclusive**, never "frozen". Otherwise the harness would report false positives.

## 3. Environment findings that constrain M2–M4

- **One map context renders at 5.7–8 fps** in headless Chromium (software WebGL). Two map contexts made Playwright clicks take 10–23 s to become actionable (telemetry-revocation run). On this laptop the multi-user harness must:
  - keep map-rendering contexts to ~2
  - use small viewports for actors that don't need the map
  - never use fixed timeouts for UI actions
- **Docker's VM plus 4 ffmpeg streams plus 2 map contexts exhausts 8 GB.** Free RAM fell to single-digit MB, ffmpeg dropped below real time, and WebRTC sessions timed out. Video scenarios should run with only the streams they need.
- **The Cesium ion 401** (bundled default token rejected for World Terrain) happens on the untouched starter too. The starter falls back to flat terrain, so height-relative-to-dock is the correct height comparison.

## 5. Part 2 (2026-11-28, owner review 3): identity, stutter, classifier, starvation — **validated, 9/9**

**Run:** `evidence/g0/video-identity-stutter/runs/2026-11-28T12-24-16-800Z/` (index of all runs in that folder's README).

**Target and setup:**
- the untouched starter (pristine worktree, its own backend; `/api/incidents` → 404, open control API → 200)
- MediaMTX streams for drone-1 and drone-2 only
- one starter cockpit page at 640×420
- one bare **reference viewer**: a page with no map that plays each drone straight from the video server over WHEP, independent of the product

**Thresholds** (`classify()`, D25):
- sampling nominal 250 ms
- inconclusive if < 8 samples, median interval > 500 ms, or any gap > 1 s
- frozen if no new frame ≥ 2 s
- slow if < 10 fps

| Check | Result |
|---|---|
| Identity: product on drone-1 | matches drone-1 reference at median **0** bits; drone-2 reference **44** bits away (margin 44/144) |
| Identity: after switching the product to drone-2 | matches drone-2 at **2** bits; drone-1 **43** bits away (margin 41) |
| Stutter (starter re-encodes drone-2 at 3 fps) | product **slow, 2.7 fps**; reference **slow, 3.0 fps**; unaffected drone-1 **live, 23.6 fps** |
| **Starter label during the 3 fps stream** | **"live" in 32 of 32 samples.** Slow video looks live (PRD §8.1 calls this *Delayed*) |
| Freeze (drone-2 path removed 8 s) | product **frozen** (no new frame 5.8 s); reference **frozen** (5.3 s); drone-1 **live** |
| Starvation (reference page main thread saturated by 1.2 s blocking slices) | **inconclusive**: 4 samples, median interval 2,425 ms, never frozen |

**What the sampler can now establish, beyond §2:**
- **Which drone's video the user is seeing,** by comparison with per-drone reference fingerprints captured at the same moment. Different clips sit 40+ bits apart; the same stream sits 0–4 bits apart.
- **Slow vs frozen vs live**, from the presented-frame rate.
- **When it cannot judge.** A starved sampler, or a window with a sampling gap, is inconclusive.

**What it still cannot establish:**
- Identity when two drones show near-identical scenes. Untested, because these clips differ strongly.
- Picture quality (`video-degrade`).
- A product's video during a stream **restart**. That window measures the reconnect, not the stream. Such windows are detected (presented-frame counter reset) and excluded, not judged.

**Harness defects found and fixed in this part.** Each one is visible in the run index:
1. **Reference page origin.** A `setContent` page has origin `null`, which the video server's CORS rejects. An intercepted URL is denied loopback access by Chrome's Local Network Access rules. Fix: a real local HTTP server.
2. **Negative frame rate.** The classifier produced fps −43.8, because the presented-frame counter restarts with a new stream. That run's "slow" passes were **invalid**. Fix: per-step frame sums with reset counting, plus 2 regression unit tests.
3. **No starvation.** CDP CPU throttling did not slow page timers in headless Chromium. Fix: saturate the page's main thread directly, as the map rendering did in part 1 run 2.
4. **Contaminated windows.** A measurement window contained a stream restart; the classifier correctly called it frozen. Fix: measure up to 3 windows, assert only on a restart-free window with conclusive sampling, and record all attempts.

## 4. Decision

- **Map probe:** adopt the test-side hook as implemented. The probe is enough to build the DronePosition and DroneIdentity monitors on. Keep the fallback (a product-exposed viewer behind `?probe=1`) in reserve for the production-build path, which is untested.
- **Video sampler:** adopt it, with:
  - the `classify()` verdicts and inconclusive guard
  - reference-viewer fingerprints for identity

  All of it is validated in §5. S04 can rely on identity, slow and frozen verdicts, provided each verdict carries its sampling quality and inconclusive windows are reported as such.
