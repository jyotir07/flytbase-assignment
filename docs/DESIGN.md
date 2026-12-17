# Live Incident Response and its independent QA system

**Part A** is a real-time incident workspace built on the cockpit starter. **Part B** is a testing system that uses the running product the way people do. It is not told which defect is active, it should report healthy when nothing is wrong, and every verdict comes with evidence. Details: `docs/DECISIONS.md` (D1–D37), `docs/TESTING_STRATEGY.md`, `docs/QA_REPORT.md`.

## How the build was structured and the agents directed

- **My harness.** Claude Code (Claude Opus) runs in a persistent terminal on my machine, linked to a GPT agent by a local web bridge. I talk to GPT, which orchestrates (no code): it sends prompts to the terminal, watches progress and reads results. I supervise live, and it messages me on Slack when something needs me or the work is done, so I can follow it away from the desk.
- **Requirements first.** I reconciled the PRD with the brief before writing any code. I wrote an architecture, a testing strategy, a requirements-traceability table and an implementation plan with eight milestones (M0–M7), each with an exit gate that must be *shown, not claimed*: evidence written to `evidence/`, never overwritten.
- **One milestone at a time, reviewed.** The agent got one milestone with explicit acceptance criteria and stopped for my review at the end. Six owner reviews changed the design: the chained-cursor delivery (D17), the ending order (D18), operator authentication (D23), and incident-scoped telemetry revocation (D22: M1 evidence showed that ending an incident left telemetry flowing).
- **Validate risky ideas before depending on them.** Gate G0 proved the map probe (9/9) and video-frame sampling (9/9) against the untouched starter before M2 relied on them.
- **Guardrails for the agent:** never commit, no secrets in the client or in logs, do not weaken an assertion to get green, report inconclusive instead of guessing, and log every decision. When a check failed, the rule was to find out whether the product or the rig was wrong. Both happened: four product defects were fixed (D30, D34), and the rig was fixed for a shared-browser network lag (D31) and for the harness defects the blind trials exposed (D36).

## Part A — product architecture and simplifications

- **The record is the system.** Every change is an event in an append-only SQLite log (D2). Triggers (D18) refuse UPDATE, DELETE and any write after `incident.ended`. Each event hashes the previous one, so the review page proves the record is intact (D16). Writes are idempotent by client id, and the client's persistent outbox delivers offline writes exactly once.
- **Exactly-once delivery by construction.** Each socket frame carries `{prev, event}`. A client applies a frame only if `prev` matches the last event it holds; otherwise it resumes from its cursor (D17). Visibility is one pure function, shared by live fan-out, resume and history, so private messages never reach other sockets.
- **Honest freshness.** Five states (live, delayed, stale, disconnected, unavailable), judged from source time. Older samples never replace newer ones. Video is "live" only while frames are actually presented, so a frozen picture is never labelled live (D25).
- **Access.** Operator keys are stored only as hashes on the server (D23). Only an operator opens an incident; joining needs only the link (D26). A participant token opens one incident, and ending revokes telemetry (D22).
- **Simplifications:** name-only join with a link secret; a single SQLite node; simulated participant positions. Not built: photo observations, drone-team requests, clock-offset correction, data saver, the review time-scrubber.

## Part B — QA architecture and how it decides what is correct

- **Independent.** `qa/` imports nothing from the product. It uses only browser pages, the public API and the simulator's control API, which plays the real world: it is the truth for where drones are. Expectations come from an **ExpectedModel** of the harness's own actions ("I sent Meera a direct message, so Ravi must never receive it"), never from product state. `scripts/check-qa-isolation.mjs` fails if `qa/` mentions the injection mechanism or a bug id.
- **Actors.** Browser actors have separate sessions, and each one's received WebSocket frames are tapped, so privacy is checked on the wire as well as on screen. A network-faulted actor gets its own browser process: we measured that one context going offline delayed its siblings by about 1.5 s (D31). Eight API actors add load.
- **Probes, not pixels.** A Cesium probe reads entity positions and polygon vertices, so map checks are in metres (within speed × lag + 3 m). A video sampler counts presented frames and hashes the picture to judge the stream live, slow, frozen or inconclusive.
- **Monitors run during every scenario:** drones are drawn where the simulator says; the drone card shows the selected drone's own data; position time never goes backwards. Scenarios S01–S15 follow the PRD moments. More than 70 check ids, each naming the requirement it protects.
- **Five verdicts:** pass, fail, inconclusive (the environment could not decide, for example a page starved as measured by its own frame round-trip, or a fault that did not take effect), blocked (a dependency is down) and not-implemented. Only pass counts as passing. Each fault the harness injects has a "took effect" check, and errors from a service the harness itself faulted are excused only inside that fault's window (D32).

**Coverage by level**

| Level | Categories → scenarios |
|---|---|
| 1 | Functional and end-to-end: S01 join, S09 end and review · Responsive and visual: S12 at 390 px, overflow and covered controls |
| 2 | API and data: S10, S03 unknown fields · Map: S02 and the position monitor · Telemetry: card and time-order monitors, S11 delay · Video: S04 (**blocked**, Docker engine down) |
| 3 | Multi-user: S05 messages, S06 marks, S08 late join, S15 eight people · Recovery: S07 offline and kick, S07b refused reconnects, S13 weak network · Performance and long-running: latency budget, soak (memory and backend restart) · Security: S10, wire privacy · Audit: S09 hash chain, attribution · Accessibility: S12 names and 24 px targets |

## Injected bugs and blind trials

Twelve bugs, each switchable alone: backend via `INJECT_BUGS`, frontend via `public/injected.js`, both stripped from QA's environment.

| Level | Bugs |
|---|---|
| 1 | A double-click joins twice |
| 2 | The map takes only every fifth position · frozen video stays "live" · the card shows the next drone's battery · an older position replaces a newer one · freshness is measured from arrival |
| 3 | One action places two marks · direct messages leak to everyone · resume ignores the cursor · a revision is credited to the creator · ending leaves telemetry flowing · a token opens other incidents |

`scripts/blind-trial.mjs` seals a shuffled plan of single-bug and healthy trials. Each trial restarts the stack with the sealed switches and runs the unchanged QA system. It then scores detection, detection *by the check meant for that bug*, and false positives.

**Results** (sealed plans, seed 2911; round 3 adds the video bug, so its order differs; `docs/QA_REPORT.md`):
- **Round 1:** 6/11 bugs caught by the intended check, with 2/2 healthy runs falsely failing. Each miss was traced to a cause: a fault that never reached participants' sockets, "could not read" scored as fail, a race at the moment the world pauses, and two injections that never reached a user. All were fixed (D36).
- **Round 2 (stopped after 9 of 13 trials for low memory):** every trial whose scenario ran caught its bug with the intended check (4/4: cross-incident token, double join, freshness from arrival, resume ignoring the cursor). The healthy trial had no false failure.
- **Round 3 (stopped after 10 of 14 trials for low memory):** 8 of 9 bugs caught by the intended check, across all three levels, and the healthy trial was healthy in every phase that could run. `dm-leak` now fails all three privacy checks, which confirms the round-2 vacuous-pass fix. Separately, healthy full, phone and smoke runs passed 66, 6 and 26 checks.
- **Not yet clean:** "ending leaves telemetry flowing" is still undecided after three rounds, because S09 starves on this host. Round 3 also had two false failures under memory pressure: a silent participant still read live, and one map sample 0.7 m outside its bound. I count them as harness flakiness, not detections.

## Cost and flakiness

- **No model calls in ordinary runs.** A run costs only local CPU. An LLM is reserved for authoring new scenarios offline, which would be promoted only if green on a healthy stack (D14, not built).
- **Every wait is a poll with a deadline.** Each scenario has a 6-minute cap and each monitor sample a 5-second cap. Thresholds come from the PRD (3.5 s behind = not live).
- **"Cannot tell" is never "fail".** It is reported inconclusive, with the measured reason. The host has 8 GB of RAM, so a run is three phases (full, video, phone) so that no browser starves another (D33).
- **A crash-capturing stack runner** records any unexpected process exit as evidence.

## Tools and models

- **Agent skills:** `using-superpowers` for the build; `deslop`, `thermo-nuclear-code-quality-review` and `improve-codebase-architecture` for a final pass (shared rules, a tested incident workspace); `elevate` for a 7-lens audit (`docs/elevate-plan-20261218.md`). Then 129/129 tests, M1–M3 green.
- **Product and harness:** Playwright as a library, CDP (heap, throttling), Vitest, TypeScript, socket.io, Cesium, better-sqlite3, MediaMTX.

## Limitations, and the next two weeks

- **Now:**
  - The video phase is blocked while Docker's engine is down; S04 and the frozen-video trial have not run.
  - On this 8 GB host, late scenarios starve, so some trials end inconclusive rather than with a clean verdict.
  - One actor's weak live link cannot be emulated by Chromium (D35).
  - Trials ran on Node 24, which has a known native crash; the project targets Node 20.
- **Next two weeks:**
  1. Run trials on a 16 GB CI runner, with video, 10× consecutive green runs and the flake rate measured.
  2. Add a WebSocket degradation proxy for each actor.
  3. Add seeded exploration: random interleavings of user actions checked against the same model and monitors.
  4. Add the LLM scenario author, mutation-guided from the bug catalogue.
  5. Add an axe-core audit.
  6. Build the open product items (a stationary-participant flag); merge each tab's two `/incident` sockets (D37).
