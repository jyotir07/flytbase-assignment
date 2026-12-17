# Testing strategy — the independent agentic testing system

Status: **proposed, not implemented.**

## 1. Goal and stance

The testing system (`qa/`) is a separate product whose job is to answer one question: *does what each user sees match what is true?* It tests the running stack through browsers and public interfaces only. It is never told which injected bug is on, and runs the same scenarios every time.

Pass/fail rules:
- Healthy stack → healthy report, with zero failures across repeated runs (flakiness measured, target 0/10).
- Each failure names the violated **product rule**, the expected value and its source, the observed value and where it was seen, and the evidence — not "selector not found".

## 2. Trust boundaries

```
 ORACLES (trusted)                         SYSTEM UNDER TEST
 ───────────────────                       ────────────────────────────
 Simulator snapshot  /api/control/state ─┐  incidents/* backend module
 Raw telemetry tap (own socket.io client)│  /incident socket namespace
 Harness action log (what we did, when)  │  frontend (React, Cesium, video)
 MediaMTX stream (frames we decode)      │  bug flags (unknown to harness)
 Wall clock                              │
                                         └─► Expected-state model ──compare──► Observed (browser)
```

- Ground truth for drones comes from the simulator snapshot and a raw telemetry tap, which bypass the incident module and the frontend where bugs live.
- Ground truth for incident state comes from **what the harness's actors did**: if actor A posted message M with client id X at t, then every other active participant must eventually see exactly one M, attributed to A, in order. The harness keeps its own expected model; it does not read the product's projection to decide what is expected.
- Starter-kit faults (`socket-delay`, `socket-drop`, `socket-kick`, `video-freeze`, …) are **environment conditions** the harness applies itself as part of scenarios. They are not product bugs and knowing about them is legitimate.
- The oracle reads the simulator through the control API with an **operator session** (D23). The key comes from `QA_OPERATOR_KEY` in the environment, never from source.

## 3. Architecture

```
qa/
  src/
    oracle/      sim-observer.ts (polls state, raw socket tap, records truth timeline)
                 expected-model.ts (independent reducer over harness actions; never imports product code)
    actors/      actor.ts (one BrowserContext = one responder: name, org, geolocation, viewport)
                 views/*.ts (read-only "what the user sees": DOM, map probe, video sampler)
    monitors/    continuous invariants sampled every 500 ms during a scenario
    scenarios/   declarative journeys (steps + invariants + faults)
    explore/     seeded model-based random walks over the action space
    judge/       optional LLM semantic review (advisory only)
    evidence/    recorder: screenshots, DOM snippets, probe dumps, truth samples, event timeline, Playwright trace
    report/      JSON + static HTML report; classification; repro command
  run.ts         `npm run qa` / `npm run qa -- --suite smoke|full|soak --seed 7`
```

### 3.1 Actors and views
Each actor is an isolated `BrowserContext` (own storage, so own session token) with its own geolocation (Playwright `setGeolocation`) and viewport. Views expose what that user can perceive: text in the drone card, freshness badge state and age, participant list, message list with delivery states, timeline entries, map probe entities, video frame samples. Views never call product APIs.

### 3.2 Monitors (continuous invariants)
Run in the background for every scenario so bugs that appear "over time" are caught without bespoke steps:

| Monitor | Rule |
|---|---|
| DronePosition | For each drone visible to each actor: rendered map position and card position within `speed × (age + 0.5 s) + 2 m` of the truth trajectory at the displayed source time. Exact (≤ 0.5 m) while the simulator is paused. |
| DroneIdentity | The card, map label and video for the selected drone all refer to the same drone id; card telemetry matches that drone's truth, not another's. |
| Freshness | Badge state equals the state recomputed by the harness from the observed source timestamp and known transport state, using the thresholds in ARCHITECTURE §3. Never `live` when age > T_live. |
| Monotonicity | Displayed source timestamps never go backwards for a drone. |
| VideoProgress | If a badge says video Live, sampled frames must be changing (hash differs within 1.5 s). |
| Convergence | Within 2 s of a committed action, all connected actors show the same participants / messages / annotations as the expected model; no duplicates; no extras. |
| Isolation | No actor ever sees content created in another incident. |

### 3.3 Scenarios (deterministic journeys)
Each scenario has an id, a seed, steps, optional faults, and the monitors it enables. Examples:

Each scenario names the PRD requirements and §6 moments it checks; the report groups results by requirement id.

| ID | Journey | PRD |
|---|---|---|
| S01 create-join-leave | Owner creates incident at a location; 3 responders from 2 orgs join via link (one double-clicks Join, one reloads — each must appear once); owner moves the incident location; one leaves | FR-1.1–1.4, FR-2.1, FR-2.4; §6.7 gas company, someone leaves |
| S02 shared-picture | Actors at distinct mocked geolocations; take off 2 drones via control API; every actor sees every participant and drone at the true position; pause sim → exact check | FR-2.2, FR-2.3, FR-3.1; §6.1 |
| S03 drone-detail + dynamic schema | Select each drone: card, map label, video agree on identity; add a drone with a variant telemetry profile (extra attribute, extra field, a missing field) → rendered / `Unavailable`, no crash; drain battery at high sim speed → low-battery warning on the right drone | FR-3.2, FR-3.3; §6.6 battery |
| S04 video + "what it is seeing" | Switch drones: WHEP path = drone id, frame fingerprints differ between drones and match across actors on the same drone; heading cone = truth yaw; `video-freeze` → badge leaves Live within T_live + 1 s; `video-stutter` → Delayed or better, never frozen-as-Live | FR-2.3, FR-3.2, §8.1; §6.6 frozen picture, §6.1 where is the drone looking |
| S05 communicate & share | Broadcast with ack required; direct; group; urgent message (banner + one-tap ack); request to drone-operator role; text + photo observation pinned on map. Visibility only to recipients; per-recipient delivered/acknowledged states correct | FR-4.1, FR-4.2, FR-4.4; §6.3, §6.4, §6.5 |
| S06 pointing | Point, line, polygon with labels; revise the no-go polygon → everyone sees the new boundary and the old one marked as no longer applying; geometry identical for all actors (probe) | FR-4.3; §6.2 |
| S07 network recovery | Actor offline 10 s (`setOffline`) while others post and annotate; it posts while offline. On return: everything exactly once, its queued writes arrive once, its own "Disconnected" state was shown while offline, and senders saw "not yet delivered" until it returned. Plus `socket-kick`, `socket-refuse` | NFR-8.3b; §6.4 did it land, §6.6 is that still true |
| S08 late join | 60 s of mixed activity; new actor joins; sees the same current state as everyone plus the complete ordered timeline | FR-5.1, FR-4.4, NFR-8.5a; §6.7 hazmat lead |
| S09 handover, end, review | Ownership transferred (shift change); new owner ends the incident; live sockets dropped, join link rejected, writes rejected at API; review page complete vs expected model (every FR-5.2 category), read-only, hash chain verifies | FR-1.5, FR-5.2, FR-5.3, NFR-8.4b, NFR-8.5b; §6.7, §6.8 |
| S10 access control | Token from incident A against B (REST, socket, photo URL) → refused; tampered/absent token refused; non-recipient cannot fetch a DM through history API; HTML/script in message renders as text | FR-1.6, NFR-8.4 |
| S11 telemetry faults | `socket-delay 3000` → position Delayed/Stale, never Live, displayed timestamps monotonic; `socket-drop 60` → gapped streams not Live; `sim-offline` → Disconnected | §8.1 all states |
| S12 devices & accessibility | 390×844, 768×1024, 1440×900: core journeys completable, no horizontal scroll, touch targets ≥ 44 px on phone; axe-core: zero serious/critical | NFR-8.2 |
| S13 weak network | Phone viewport + CDP throttling (slow 3G): time from opening join link to first Live drone position (PRD §10 measure); under heavy throttling video is shed before messages; messages still delivered | NFR-8.3a, NFR-8.3c, §10 |
| S14 silent vs stationary | One actor stops sending location (geolocation blocked) → others see Stale then Disconnected; another keeps sending the same coordinates → "stationary" flag while location stays Live (shortened threshold) | §6.1 searcher stops moving, §6.6 participant goes silent |

### 3.4 Exploration
`explore/` runs a seeded random walk over the action space (join, leave, reload, post, DM, annotate, edit, delete, select drone, go offline/online, takeoff/land, apply a starter fault) across 3–4 actors, with all monitors on. Same seed → same action sequence, so any failure has a one-line repro (`npm run qa -- --explore --seed 1234 --steps 200`). On failure the walk is shrunk (drop steps, re-run) to a minimal sequence where time allows.

### 3.5 Agentic layer: generate with an LLM, run deterministically

The assignment asks for intelligent exploration *and* economical operation. Running an LLM agent across the app on every change is the expensive path. Here the LLM writes tests rather than executing them:

1. **Scenario author agent (offline, occasional).**
   - Input: the PRD's §6 moments plus the harness's typed action vocabulary (`join`, `post`, `annotate`, `goOffline`, `applyFault`, …) and its catalogue of monitors.
   - Output: candidate scenarios in the same declarative format as S01–S14.
   - Each candidate is run deterministically. A candidate that runs green on a healthy stack is promoted into the suite. One that fails on a healthy stack is triaged by a human: it is either a real product bug or a bad scenario.
   - This follows the "just-in-time test generation" idea from the assignment's reading list.
2. **Mutation-guided check.** The bug catalogue doubles as a mutation set. Blind trials show which bugs the suite misses, and those gaps are fed back to the author agent as "write a scenario that would notice X going wrong for a user". The agent is given the user-visible symptom, never the flag name.
3. **Semantic judge (advisory).**
   - Input: a screenshot plus factual context ("drone-2 position is 9 s old").
   - Question: does the presentation honour the product rule (stale visibly distinct, urgent message impossible to miss, catch-up view sufficient for a newcomer)?
   - Output is stored as an advisory annotation and never changes pass/fail. Results are cached by screenshot hash.
4. **Agent skill.** A Claude Code skill (`.claude/skills/incident-qa/`) lets a coding agent run the harness, read a report and reproduce a failure by seed. This is how agents in this repo verify their own changes.

Cost control:
- Steps 1–3 run only when `ANTHROPIC_API_KEY` is set, and the per-run token budget is printed in the report.
- The regular suite makes no model calls.

## 4. Hard areas — how each is made deterministic

1. **Map correctness.** Truth from simulator snapshot; observed from the scene probe (entity positions Cesium is drawing, plus screen projection to check the entity is in view and not at (0,0)). Pause-the-world for exact checks; trajectory tolerance while moving.
2. **Live telemetry.** Raw socket tap records the true sample stream with timestamps; the UI's displayed sample (by source ts) must exist in that stream and belong to the right drone.
3. **Video** (validated in G0, D25).
   - **Sampling:** every 250 ms the sampler records the presented-frame counter (`requestVideoFrameCallback`) and a 16×9 grayscale average-hash of the user's `<video>`.
   - **Verdicts:** `classify()` returns live / slow (< 10 fps) / frozen (no new frame ≥ 2 s) / inconclusive. Inconclusive applies when the sampler itself was starved or too coarse; it is never reported as frozen.
   - **Identity:** the product's hashes are compared at the same instants with **reference fingerprints** from a bare viewer that pulls each drone's stream straight from the video server. The match must be the selected drone, with a margin of ≥ 10 bits.
4. **Multi-user sync.** Expected model from harness actions; convergence monitor with a bounded deadline instead of sleeps.
5. **Network recovery.** Playwright `context.setOffline(true)` (deterministic, per user) plus starter socket faults (server-side, all users).
6. **Persistence.** Restart the backend process mid-scenario (Node mode) and assert history and sessions survive.

Timing discipline: no fixed sleeps for correctness. Every wait is "poll until condition or deadline", and deadlines are derived from documented thresholds.

## 5. Evidence and report

Per failure: `scenarioId`, seed, wall-clock and sim time, actor id (name, org, context), rule violated, expected (+ oracle source), observed (+ where), screenshot of that actor, DOM excerpt / probe dump, truth samples around the moment, merged event timeline (harness actions, product events seen, faults applied), Playwright trace file, classification (`sync`, `geospatial`, `freshness`, `video`, `history`, `access`, `ux`, `a11y`, `perf`), and the repro command. Report = `qa/reports/<runId>/report.json` + `index.html`.

## 6. Bug-injection evaluation (operator side, outside `qa/`)

`scripts/blind-trial.ts` (not part of the harness): picks a bug set (or none) from a seed, writes the flag file, restarts the backend, runs `npm run qa`, then reveals the bug set and records whether the report flagged a failure in the expected classification. Produces a detection matrix (bug × scenario) and a false-positive count from healthy runs. `scripts/check-isolation.ts` fails if any file under `qa/` references a bug id or `bugs.ts`.

## 7. Coverage plan by level

| Level | Category | Plan | How |
|---|---|---|---|
| 1 UX | Visual UI | Implemented (planned) | Screenshots per step; advisory LLM review |
| 1 | Responsive UI | Implemented (planned) | S12 three viewports |
| 1 | Functional UI / E2E | Implemented (planned) | S01–S09 |
| 1 | Create / join / participants | Implemented (planned) | S01, S10 |
| 1 | Messaging & annotations | Implemented (planned) | S05, S06 |
| 2 Data | API & data integrity | Implemented (planned) | Expected model vs REST history; seq continuity |
| 2 | Map & geospatial | Implemented (planned) | DronePosition monitor, S02, S06 |
| 2 | Telemetry / dynamic schema | Implemented (planned) | S03 via simulator telemetry profiles; S11 ordering under jitter |
| 2 | Video switching & freshness | Implemented (planned) | S04, VideoProgress |
| 2 | Identity & position consistency | Implemented (planned) | DroneIdentity monitor |
| 3 Reliability | Multi-user sync | Implemented (planned) | Convergence monitor, explore |
| 3 | State & persistence | Implemented (planned) | Backend restart scenario |
| 3 | Network recovery | Implemented (planned) | S07, S11 |
| 3 | Performance | Partial | Action→visible latency p50/p95 across actors; time-to-live-picture on throttled phone (S13); no load test beyond ~6 actors (8 GB RAM) |
| 3 | Long-running | Partial | `--suite soak` 30 min; heap and DOM-node growth sampled |
| 3 | Usability | Partial | Advisory LLM review + heuristic checks (stale data visibly distinct, ages shown) |
| 3 | Accessibility | Partial | axe-core automated rules only; no screen-reader testing |
| 3 | Security & permissions | Implemented (planned) | S09, S10, XSS payload in messages |
| 3 | Audit & history | Implemented (planned) | S08, history-vs-expected-model diff |

"Implemented (planned)" becomes "Implemented" only when a run log exists in `evidence/`.
