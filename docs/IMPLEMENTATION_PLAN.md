# Implementation plan

Status: **proposed**, reconciled with the PRD and assignment on 2026-11-27. The window is two days, ~30 working hours.

The assignment says evaluators read the design doc and watch the video, and **do not review code**. They score:
- how the agents were directed
- understanding of what was built
- the testing strategy on the hard areas
- the choice of bugs
- judgement
- communication

So the plan protects the harness (M4–M6) and the write-up (M7) over product breadth.

## Milestones

| # | Milestone | Contents | Exit gate (shown, not claimed) |
|---|---|---|---|
| M0 | Phase 0 | Recon, docs, PRD reconcile | Owner review ✔ pending |
| M1 | Smallest incident lifecycle (~4 h) | SQLite store with append-only triggers; create, join (idempotent `joinKey`), leave, end (ARCH §2.2.1 order), read-only after end; tokens with incident scope; `/incident` namespace with per-connection chained cursor (D17); presence online/offline; pages: create → join → incident view (participants + reused cockpit) | **Two independent browser contexts**: owner creates, second joins via link with a double-click → exactly one participant in both views and in the API; each sees the other online; reload doesn't duplicate; leave and end visible in both; join link and writes refused after end; cross-incident token refused. Screenshots + JSON in `evidence/m1/`. Existing 36 tests pass, new tests pass |
| G0 ✔ | Validation gate (~1 h, start of M2). **Done 2026-11-28:** map probe 9/9, video 9/9 (docs/G0_FINDINGS.md). Also done before M2 features: incident telemetry revocation (D22), operator authentication (D23) | Map probe and video-frame sampling run against the **untouched starter** cockpit, injected from the test side; measure correctness (probe position vs `/api/control/state`, frozen vs live frame hashes under `video-freeze`) and cost (CPU, frame time with 1–3 contexts) | Evidence that both work, or a recorded fallback decision. Nothing in M2 depends on them before this |
| M2 ✔ | Live picture + drones (~5 h). **Done 2026-11-28**: browser gate 27/27, video gate 10/10, D26/D27; regressions M1 28/28, operator 16/16, revocation 7/7, persistence 10/10 | Ownership transfer, movable incident location, elapsed time (moved from M1); participant geolocation + markers; drone card with per-source freshness; `_rx` stamp; out-of-order guard; heading cone; frame-progress video freshness; advertised attributes + simulator profiles + generic renderer; low-battery warning; map probe (as validated in G0) | `socket-delay` → Delayed; `video-freeze` leaves Live; variant drone renders; probe returns positions |
| M3 ✔ | Communicate + history (~5 h). **Done 2026-11-28**: browser gate 38/38 (evidence/m3); regressions M1 28/28, M2 27/27, operator 16/16, revocation 7/7, persistence 10/10; D28 | Hash chain (moved from M1); broadcast/direct/group with `canSee` visibility, urgent + ack-required, delivery receipts vs human acknowledgement (D19), observations (text + location; photo if time), point/line/polygon with revisions, drone-team requests, outbox, timeline, late-join catch-up, review page (filters, chain check) | Offline actor recovers exactly once (unit + manual check) |
| M4 ✔ | Harness core (~5 h). **Done 2026-11-29**: `qa/run.ts`, Run/report (pass, fail, inconclusive, blocked, not-implemented), ExpectedModel, Oracle, BrowserActor/ApiActor, 3 monitors, S01–S11, S14; healthy full phase (D30–D32) | `qa/` workspace, actors/views, oracle + independent expected model, monitors, S01–S06, evidence + HTML report | Healthy run green; report generated |
| M5 ◐ | Harness reliability (~4 h). **Done 2026-11-29**: S07b refused reconnects, S12 phone + a11y audit (found 3 defects, D34), S13 weak network (D35), S15 eight concurrent participants, soak suite. **Cut:** 10× green streak (time), seeded exploration, axe-core (replaced by a dependency-free name/target audit), per-actor WebSocket degradation proxy | S07–S14, seeded exploration, axe, throttling, soak | Healthy run green 10× in a row; flake rate recorded |
| M6 ✔ | Bugs + blind trials (~3 h). **Done 2026-11-29**: 12 switchable bugs (5 backend, 7 frontend), isolation check, sealed blind-trial runner, matrix in docs/QA_REPORT.md. **Cut:** LLM scenario author. **Blocked:** `frozen-video-live` trial and S04 (Docker engine down, D33) | `bugs.ts`, ≥ 8 bugs, isolation check, blind-trial script, detection matrix; LLM scenario author if budget allows | Matrix with real results; false-positive count |
| M7 | Submission (~3 h) | 2-page design doc, demo script ≤ 10 min, evidence dir, coverage report, limitations | Page count checked; links verified |

If time runs short, I cut from the Could list, then the Should list, never M4–M6. Each cut is recorded here.

**Recorded cuts (M5–M6):** 10× consecutive green runs; seeded exploration; axe-core; per-actor WebSocket degradation proxy; LLM scenario author (TESTING_STRATEGY §3.5). **Deferred, not cut:** the video phase (S04 and the D32 end-to-end check) and the `frozen-video-live` trial, pending a working Docker engine. **Product items still open:** stationary-participant flag, clock-offset correction, data-saver mode, map-click relocation, photo observations, drone-team request type, review time-scrubber.

## Bugs (assessed against the code and the PRD moments)

All bugs:
- sit behind `bugs.isOn(id)`
- are reversible
- are things a real user could hit
- do not break the page

| ID | What goes wrong for the user | Moment | Where | Level | Expected detector |
|---|---|---|---|---|---|
| `double-join` | Join button not disabled and no server dedupe; a double-click adds the person twice (ASG example) | §6.7 | Join page + service | 1 | Convergence: duplicate participant |
| `success-too-early` | Message shows "sent" before the server commits; dropped while offline, but the sender believes it landed | §6.4 did it land | client outbox | 1/3 | S07: sender shows sent, recipient never receives |
| `stale-map-position` | Map drone marker updates only every 5th sample; card is right, map lags | §6.1 | `CesiumMap.tsx` | 2 | DronePosition (exact check while paused) |
| `frozen-video-live` | Video freshness from WebRTC connection state, not frame progress | §6.6 frozen picture | video freshness | 2 | VideoProgress during `video-freeze` |
| `video-switch-label-only` | Switching drones changes the title, but the player keeps the previous stream (ASG example) | — | `VideoTile` | 2 | Fingerprint vs expected drone; WHEP path |
| `telemetry-misattribution` | Card shows battery/status of the neighbouring drone | §6.6 battery | drone card | 2 | DroneIdentity |
| `out-of-order-accepted` | Older sample replaces newer under jitter; drone jumps back | — | telemetry store | 2 | Monotonicity under `socket-delay` |
| `freshness-receive-time` | Age from arrival time, so delayed data looks Live | §6.6 is that still true | freshness module | 2 | Freshness monitor under `socket-delay` |
| `dup-annotation-on-retry` | Outbox retry ignores client id; marker appears twice after reconnect (ASG example) | §6.2 | event store | 3 | Convergence after S07 |
| `revision-not-superseding` | Revised no-go area shown alongside the old one, both as current | §6.2 area changes | projection | 3 | S06 |
| `dm-leak` | Group/direct message also delivered to the whole room | §6.4 one-to-one | `incidents/socket.ts` | 3 | S05 visibility |
| `resume-ignores-cursor` | After reconnect, missed events never arrive | §6.4 did it land | `incidents/socket.ts` | 3 | Convergence after S07 |
| `history-attribution` | Closed record attributes annotation revisions to the original author (ASG example: "attributed to the wrong person") | §6.8 | history projection | 3 | S09 history diff |
| `end-keeps-sockets` | Ending marks the incident closed but leaves live sockets subscribed | §6.7 it's over | end handler | 3 | S09 |
| `cross-incident-token` | Token valid for any incident | FR-1.6 | `access.ts` | 3 | S10 |

Target: 10 implemented, each with a recorded blind detection. A bug the harness misses is reported as a gap, not removed.

## Prioritised backlog

**Must:**
- Product: FR-1.1–1.6, FR-2.1–2.4, FR-3.1–3.3, FR-4.2 (broadcast/direct/group + ack), FR-4.3 (point/line/polygon), FR-4.1 (text + location), FR-4.4, FR-5.1–5.3, NFR-8.1, 8.3b, 8.4, 8.5a, storage-level read-only.
- Harness: M4, S07–S11.
- Bugs and evaluation: ≥ 8 bugs, blind trials, healthy ×10.
- Submission: design doc.

**Should:**
- Product: photos; urgent banner; drone-team requests; annotation revisions with superseded display; ownership handover; stationary detection; data-saver mode; phone layout polish; hash-chain verification in UI.
- Harness: S12–S14; seeded exploration; LLM scenario author.

**Could:**
- Review time-scrubber (state at T)
- Drone frame grab into observations
- LLM semantic judge
- Failure shrinking
- Incident report export
- Agent skill for the harness
- Soak 30 min

**Out of scope** (PRD §4.2 / §11 or infeasible):
- Drone control from the product
- Accounts, organizations, permanent roles
- Native apps
- Real hardware
- Thermal
- Participant live video
- Multi-machine deployment and TURN
- Screen-reader testing
- Load beyond one laptop

## Agent orchestration plan

I am the integrator. A subagent only gets work with disjoint file ownership. I review every output, typecheck and test it before keeping it, and log it in `docs/AGENT_LOG.md` (task, boundary, acceptance criteria, what came back, what I changed and why).

| When | Agent | Owns | Acceptance |
|---|---|---|---|
| M1 | none — foundation sets the contracts (`protocol/` event types, socket events) | — | — |
| M2–M3 | Product agent (frontend panels) ‖ Realtime agent (server comms) | `frontend/src/incident/**` vs `backend/src/incidents/**`; contracts in `protocol/` written by me first | typecheck + unit tests; socket contract tests |
| M4 | QA agent scaffolds `qa/` from this strategy while I finish M3 | `qa/**` only; forbidden to import product code | Runs green against a healthy stack |
| M6 | Reviewer agent: adversarial review of harness independence and requirement coverage | read-only | Findings I triage |
| M6 | Scenario-author agent (D14) | writes `qa/scenarios/generated/**` | Promoted only if green on healthy stack |

## Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| **Disk: 5.5 GB free** | High | Docker + Playwright may fill C: | Node mode for dev; Chromium only; owner frees ≥ 15 GB before the full Docker check |
| Scope: PRD is broader than the brief | High | Thin product, thin harness | Must/Should/Could above; harness protected |
| Software WebGL Cesium in several headless contexts | High | Slow, flaky multi-user runs | Flat terrain, ≤ 3 map contexts, measured in M4 |
| WebRTC video in headless Chromium via Docker Desktop | Medium | Video tests fail for environmental reasons | Verify at start of M2; classify as environment error, not product failure |
| Map tiles need internet | Medium | Blank map | Probe checks entities, not tiles |
| better-sqlite3 install | Low | Persistence blocked | JSONL fallback behind the same interface |
| Timing-based false positives | Medium | Harness loses credibility | Poll-until-deadline; thresholds from docs; 10× healthy gate |
| Local Node 24 vs repo's Node 20 | Low | Drift | Docker images stay on 20 for final verification |
| Intermittent Vitest worker death ("Worker exited unexpectedly") | Low–Med | Spurious red backend run | Seen twice in ~22 backend runs: parallel workers only, ≤ ~1 GB free RAM, no assertion failures, never in 12 isolated or 4 serialized runs. Cause unproven (suspected V8 allocation failure under memory pressure). If it recurs, run the backend suite with a single fork and investigate before changing config |
| Backend exited silently once during an M2 gate run; test workers (a single backend-like process) die 10–25 % of backend-suite runs | **Med** | Lost live session for everyone | One occurrence (right after `POST /api/control/drones`, under heavy memory pressure, no stack trace). Not reproduced in 15 browser-free stress rounds or the next 5 browser gates. The backend now runs with exit-code and Node fatal-error report capture in harness runs; investigate on recurrence before M5 soak |
| Starter video labels | Certain (measured) | Frozen video shows "live" up to 5.9 s; 3 fps video shows "live" | M2 frame-progress freshness; S04 asserts both |
