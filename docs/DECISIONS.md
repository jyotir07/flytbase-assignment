# Decisions

Format: decision, why, alternatives rejected. Status `proposed` until the engineering owner approves Phase 0.

## D1. Extend the existing TypeScript backend; no new service — proposed
**Why:** telemetry fan-out, retained values, faults and the control API already live in the Express/socket.io backend. Incident events must interleave with drone events (simulator bridge, freshness), and shared types belong in `protocol/`. One process, one socket server, one container.
**Rejected:** Python/FastAPI service (owner's default stack) — a second language, second socket server, cross-service type duplication and an extra container on an 8 GB machine, for no capability gain. Next.js — replaces a working Vite frontend.

## D2. SQLite (better-sqlite3) as an append-only event store — proposed
**Why:** history, late join, review and audit are all "read the event log". SQLite gives transactional per-incident `seq` assignment and a `UNIQUE(incident_id, client_id)` constraint for idempotent writes, with zero infrastructure. Prebuilt binaries exist for `node:20-alpine` (musl) and Windows. File on a Docker volume.
**Rejected:** PostgreSQL (extra container, RAM, disk — 5.5 GB free); Redis (no durable ordered log without extra work); in-memory only (fails "post-incident review" across restarts); JSONL files (viable fallback if the native module fails to install — kept behind the same `EventStore` interface).
**Verify first in Phase 1:** module installs in both Node mode and the alpine image.
**Result (2026-11-27):**
- Node mode: better-sqlite3 12.11.1 installs from a prebuilt binary on Windows with Node 24 (SQLite 3.53.2).
- `node:20-alpine` image: **not yet verified** (Docker stopped).

## D3. Event sourcing with a pure projection — proposed
**Why:** makes state transitions explicit, gives the timeline for free, and makes reconnect recovery a cursor problem (`resume since seq`) rather than ad-hoc state diffing.
**Cost:** projection must be fast to rebuild; incidents are small (thousands of events), so a full replay on server start is fine. No snapshots table until measured to be needed.

## D4. Join secret in URL fragment, hashed tokens, incident-scoped checks — proposed
**Why:** no accounts is a requirement. A fragment is not sent to the server on navigation and does not leak via `Referer`. Hashing at rest means a DB leak does not grant access. Every check compares the token's incident to the requested incident.
**Rejected:** JWTs — need key management and cannot be revoked on "end incident" without a denylist; we need server-side state anyway.

## D5. Separate `/incident` socket namespace; telemetry namespace unchanged — proposed
**Why:** telemetry stays org-scoped and untouched (starter tests keep passing). Incident traffic gets its own auth middleware and rooms.
**Simplification:** telemetry namespace remains unauthenticated (starter design). Drones are shared by all incidents.

## D6. Freshness from source time, with a backend receive stamp — proposed
**Why:** receive-time freshness would mark delayed data Live under `socket-delay`. See ARCHITECTURE §3 and §5.
**Rejected:** adding `timestamp` to every simulator payload (wider protocol change).

## D7. Keep Cesium; add a read-only scene probe for map testing — proposed
**Why:** Cesium is working starter infrastructure (2D/3D toggle and height references were just committed). The probe reads entity positions from the scene graph Cesium renders, not from the store.
**Rejected:** switching to Leaflet for DOM-addressable markers — easier to test but replaces working infrastructure; pixel-only map assertions — tile imagery changes and software WebGL make them flaky.

## D8. Testing system as a separate `qa/` workspace using Playwright as a library — proposed
**Why:** Playwright gives isolated browser contexts (one per simulated responder), per-context geolocation, network emulation (offline), screenshots and traces. Using it as a library under our own scenario engine lets us run continuous invariant monitors, model-based exploration and our own evidence format — not a pile of spec files.
**Rejected:** Cypress (single tab, weak multi-context); Selenium (heavier, no first-class contexts); computer-use/LLM agents driving the UI for every step (non-deterministic, slow, costly; used only as an optional judge, D9).

## D9. LLM is optional and never decides exact facts — proposed
**Why:** coordinates, counts, sequence numbers and timestamps are checked deterministically. An LLM (Claude API, key from env, off by default) is used for: (a) semantic UI review of screenshots against product rules ("is stale data visually distinguishable?"), (b) summarising a failure's evidence into a readable explanation. Its verdicts are labelled advisory in the report and never flip pass/fail on their own.

**Amended after reading the assignment (D14):** the LLM's main job is writing scenarios offline that are then run deterministically, not judging runs.

## D10. Bug injection via server-side flag file, invisible to the harness — proposed
**Why:** bugs live in product code paths behind `bugs.isOn('<id>')`. Flags come from `BUGS` env / `.bugs.json`, read by the backend; the frontend receives its flags inside the server-rendered `config.js`. No HTTP endpoint lists them. The harness has no import path to `bugs.ts`, never reads `config.js`, and a CI check greps `qa/` for bug identifiers. A separate operator script runs blind trials and scores detection.
**Limitation:** a determined reader could see frontend flags in `config.js`; the guarantee is structural separation plus an audit check, not cryptographic secrecy.

## D11. Develop in Node mode; Docker for final verification — proposed
**Why:** 8 GB RAM and 5.5 GB free disk. Node mode needs only the `video` container. Full compose run is part of the definition of done.

## D12. Build inside the starter app, not a separate app — proposed
**Why:** ASG allows either. Inside the app we reuse the map, video tile, socket client and store directly. The cockpit page becomes the incident view's live picture; the operator-only cockpit route stays available.

## D13. Dynamic telemetry via advertised attributes and simulator profiles — proposed
**Why:** FR-3.3 and §9 say the product cannot assume a schema, and ASG suggests changing simulator fields to prove it. Devices advertise their attributes. The UI renders unknown attributes and fields generically, and missing ones as `Unavailable`. A drone's profile is chosen when it is added, so a test can create a schema variant at runtime.
**Rejected:** wildcard subscriptions — the starter's socket protocol subscribes by exact topic, and changing that touches the fan-out core.

## D14. Agentic layer writes deterministic tests; it does not drive every run — proposed
**Why:** ASG scores "intelligent exploration and economical operation". An LLM that converts §6 moments into scenarios, which are then promoted and replayed without a model, gives exploration at near-zero recurring cost and reproducible failures. Bugs are used as a mutation set to find coverage gaps.
**Rejected:** a browser-driving agent (Playwright MCP / Stagehand style) on every run — slow, costly, non-reproducible. It stays useful for ad-hoc exploration and could be added as a could-have.

## D15. Photos for "share what you see"; no participant live video — proposed
**Why:** FR-4.1 and §6.3 "see it for themselves" need visual sharing from the ground. A resized photo works on a weak network; WebRTC publishing from phones would add a media path and TURN concerns we cannot test on one laptop.

## D17. Per-connection chained cursor instead of global-seq gap detection — accepted (owner review 1)
**Problem:** a global per-incident `seq` has holes for participants who may not see direct or group messages.
**Decision:** each frame carries `prev`, the seq of the last event sent to *that socket*. The client checks `prev === lastSeq` and resumes on a mismatch. Visibility is a single `canSee` used by live fan-out and history reads. See ARCHITECTURE §2.3.
**Rejected:**
- Redacted placeholder events — they leak that a private message was sent, and when.
- Per-participant persisted sequence counters — extra writes per event per participant, for no benefit over the in-memory per-socket chain, since resume reads from the log anyway.
- Ignoring gaps — loses the ability to detect real message loss, which is exactly the "did it land?" moment.

## D18. Ending order and append-only enforcement in storage — accepted (owner review 1)
**Decision:** `incident.ended` is inserted *before* the status flip, inside one `BEGIN IMMEDIATE` transaction. Triggers then forbid inserts for ended incidents, any UPDATE or DELETE on `events`, reopening an incident, and deleting an incident. Fan-out and socket disconnects happen after commit. Presence changes caused by those disconnects are deliberately not recorded. Exact steps in ARCHITECTURE §2.2.1–2.2.2.
**Why insert-then-flip:** the trigger keys off status. Flipping first would make the final event impossible to write, and doing it outside the transaction would open a window where other writes could land after "ended".

## D19. Delivery and acknowledgement are separate facts; no "read" state — accepted (owner review 1)
**Decision:**
- `delivered` = the recipient's client applied the message to their view, receipted automatically.
- `acknowledged` = the human tapped Acknowledge; never inferred.

"Read" is dropped because it cannot be measured honestly. ARCHITECTURE §2.4.

## D20. Map probe and frame sampling are unvalidated until gate G0 — accepted (owner review 1)
**Decision:** before any product change or harness scenario depends on them, both are tried against the untouched starter. They are injected from the test side, and their correctness and cost are measured. The fallback, if needed, is decided with evidence.

## D21. M1 reduced to the smallest lifecycle — accepted (owner review 1)
**Decision:** M1 = create, join (idempotent), presence, leave, end, read-only after end, cross-incident refusal, resume cursor. Moved out of M1:
- ownership transfer, incident relocation and elapsed timer → M2
- hash chain → M3

The incident view reuses the existing cockpit (map, telemetry, video) unchanged.

## D22. Incident telemetry goes through the authenticated incident namespace — accepted (owner review 2)
**Problem (found in M1 evidence):** the incident page read telemetry from the starter's unauthenticated `/` namespace, so ending an incident did not stop live drone data reaching participants.
**Decision:**
- **One publish path.** `socket/server.ts` `publish()` fans each simulator message out to the topic rooms of both `/` (operator cockpit) and `/incident`. Starter faults (drop, delay) therefore affect incident users exactly as they affect the operator.
- **Subscriptions in `/incident`:**
  - The socket was authenticated at handshake by `{incidentId, token}`.
  - Each `Subscribe` **re-checks** the session (revoked → disconnect `unauthorized`) and that the incident is active (→ disconnect `ended`).
  - Only `devices` and this org's `flytbase/{device}/telemetry/{attr}` topics are accepted; anything else is ignored.
- **Revocation:**
  - Ending an incident disconnects every socket of that incident. Leaving disconnects every socket of that participant. Disconnecting drops all their topic rooms.
  - New handshakes with an ended or revoked session are refused.
  - The client treats `ended`/`left`/`unauthorized`/`forbidden` as final and does not retry.
- **Frontend:** the incident page passes its session to the cockpit's telemetry client. The operator page `/` is unchanged.

**Tests:**
- 3 backend tests:
  - telemetry before end, none after (proven with a control receiver that sees the post-end messages)
  - leave stops one participant only
  - foreign-org topics ignored
- 1 frontend test: terminal rejection stops retries.
- Browser check `qa/demo/telemetry-revocation.ts`: network-level WebSocket frames, zero telemetry after each page shows "live access has stopped".
- Mutation check: disabling the end-revocation makes the backend test fail.

**Residual risk (resolved by D23):** the operator namespace `/` was left unauthenticated here; D23 closes it.

## D23. Operator authentication: hashed keys, short-lived sessions, server-side authorization — accepted (owner review 3)
**Problem:** the starter's operator namespace `/`, `/api/control/*` and `/api/devices` were open. Anyone who could reach the backend could read telemetry, fly drones and inject faults.

**Design (smallest secure option; no user management, no identity provider, no new infrastructure):**
- **Credential.**
  - Operator keys are random 256-bit strings (`opk_…`), generated by `npm run operator-key -w backend`.
  - Only their SHA-256 is configured server-side, in `OPERATOR_KEYS=id:org:sha256[:expiry];…`. The generator prints the plaintext once.
  - Malformed entries fail startup.
  - This is a separate credential from incident sessions: neither is accepted in place of the other.
- **Session.**
  - `POST /api/operator/session {key}` exchanges the key for a random 256-bit session token.
  - The token is held in memory as a hash, lives 8 h (`OPERATOR_SESSION_TTL_MS`), and never outlives its key's expiry.
  - `DELETE /api/operator/session` revokes it.
  - Restarting the backend signs every operator out; that is deliberate, so no operator token is written to disk.
- **Socket `/`.**
  - The handshake requires a valid session. The organization comes from the session; a client-sent `org-id` is ignored.
  - Every `Subscribe` re-verifies the session (invalid → disconnect) and authorizes the topic server-side: only `{sessionOrg}/…/telemetry/…`, and `devices` only when the session's org is this backend's org.
  - Socket commands re-verify the session too.
  - Revocation disconnects that session's sockets immediately; a 15 s sweep disconnects expired ones.
- **REST.**
  - `/api/control/*` (state, sim, command, drones, video, fault) and `/api/devices` require a session (401 otherwise).
  - `/api/health` stays public: the Docker healthcheck uses it, and it reveals only up/down status.
- **Simulator.** Unchanged (`/sim` with its shared secret). Publishing and the retained store do not depend on any client being connected.
- **Incidents.** Unchanged (D22). The incident page no longer calls `/api/devices`; it uses the retained `devices` topic on `/incident`.
- **Browser.**
  - The cockpit page and the control panel each show a sign-in form.
  - The key is sent once and never stored. The session token is kept in `sessionStorage`, so it ends with the tab.
  - An `unauthorized` rejection returns the user to sign-in.
- **Fail closed.** With no `OPERATOR_KEYS`, operator access is disabled and the backend logs how to create a key.

**Threat model.**

| Threat | Mitigation |
|---|---|
| Network client reads telemetry or controls drones without credentials | Handshake and REST require an operator session |
| Client claims another org (`org-id`) or subscribes to another org's topics | Org from session only; topic authorization on every subscribe |
| Incident participant (outsider) uses their incident token on operator APIs | Separate credential stores; incident tokens are rejected (tested) |
| Stolen session token | 8 h lifetime, revocable, tab-scoped storage; the key itself is never stored in the browser |
| Key leaked from config | Only hashes in config; remove the entry and restart to revoke a key and all its sessions; expiry per key |
| Brute-forcing a key or token | 256-bit random values: infeasible; constant-time hash comparison |
| Secrets in logs | Request logging prints method and path only; startup logs key ids and orgs, never key material (verified: 0 occurrences of `opk_` in the dev log) |
| Simulator starves when no operator is connected | Publishing path does not depend on clients (tested) |

**Limitations:**
- No TLS in local mode, so tokens cross the network in clear on a non-localhost deployment; this needs HTTPS.
- No rate limiting on `POST /api/operator/session` (key entropy makes guessing infeasible, but it could be used to burn CPU).
- No per-operator roles: any operator key can use every control endpoint.
- Keys are revoked by editing config and restarting.
- `sessionStorage` is readable by any script on the page origin, so an XSS bug would expose the session (not the key).
- The video server (WHEP :8889) is still unauthenticated (starter design). Anyone who can reach it can watch the streams; that is out of scope here and should be noted in the design doc.

**Tests:**
- 11 backend tests (`backend/tests/operator.test.ts`):
  - unauthenticated / spoofed org / invalid token / incident token rejected on the socket
  - invalid / expired key cannot open a session
  - 8 control and device endpoints × 3 bad credentials → 401
  - authorized operator passes and receives telemetry and the device list
  - another org's operator gets neither
  - revoked and expired sessions are disconnected and refused
  - simulator publishing continues with no operator connected, and the retained value is replayed to a later operator
  - key parsing
- 3 mutants caught: no handshake auth (4 tests fail), no topic authorization (1), unguarded control API (3).
- Browser check `qa/demo/operator-auth.ts`: 16/16.
- Existing tests: two backend tests that asserted the old open behaviour now authenticate in their setup. Their assertions are unchanged (same 400/400/502, same fan-out and retained replay).

## D24. Evidence is written per run, never overwritten — accepted (owner review 3)
Each harness script writes to `evidence/<name>/runs/<ISO timestamp>/`. A re-run or a crash cannot destroy earlier or approved evidence; this had happened once, and the files were restored from git. Scripts write their results file on failure too.

## D25. Video verdicts: live / slow / frozen / inconclusive, with a sampling-quality guard — accepted (owner review 3)
`classify()` in `qa/src/probes/video-sampler.ts` judges a window of samples.
- **inconclusive:** fewer than 8 samples, median sampling interval > 2 × 250 ms, or any gap > 1 s (half the freeze threshold). This rule is checked **first**, so a starved sampler can never produce `frozen`.
- **frozen:** no new frame presented for ≥ 2 s. Judged on the compositor-side presented-frame counter, which is cumulative and stays correct across sampling gaps.
- **slow:** < 10 fps. Frames are summed per step because the counter restarts when the stream is replaced; a naive last − first produced negative rates.
- **live:** otherwise.
- A static picture (frames arriving, hash unchanged) is reported separately and is not a verdict.

Identity is decided against **reference fingerprints** from a bare reference viewer that pulls each drone's stream straight from the video server. Validation scripts assert only on measurement windows whose sampling is conclusive and that contain no stream restart, and they record every attempt.

## D26. Only an authenticated operator opens an incident; joining needs only the link; management is owner-scoped — accepted (owner review 4)
**Decision:**
- **Opening an incident:**
  - `POST /api/incidents` requires an operator session (D23).
  - `incident.created` records which operator credential (key id) opened it.
  - The create page tells a signed-out browser to sign in as an operator, or to use its invitation link.
- **Joining:** stays frictionless. Name, organization, role and the link's secret; no operator credential involved.
- **Owner-only management:** end, move the incident location (`POST /:id/location`), and hand over ownership (`POST /:id/transfer`, only to a participant who is still present). All are checked server-side with one rule.
- **Owner cannot leave:** an owner cannot leave an active incident without handing over or ending it. Otherwise nobody could end it.
- **Credentials stay separate:** incident participant tokens are rejected everywhere operator-only (tested).

**Tests:**
- creation refused with no / bad / participant token
- the operator key id is recorded
- an external join needs no operator credential
- participant tokens rejected on operator routes
- relocate and transfer are owner-only and validated
- management moves with ownership
- the owner-leave rule
- everything refused after end
- in the browser, the responder's browser is told to sign in as an operator, and the API without an operator returns 401

## D27. M2 implementation choices — accepted (owner review 4)
- **Freshness** (`frontend/src/freshness/freshness.ts`, one function, ARCHITECTURE §3 thresholds), per source:
  - **Position:** aged by `global_position.timestamp`.
  - **Telemetry:** aged by the newest of the battery / flight status / attitude receive stamps and the device heartbeat time.
  - **Video:** frame progress plus rate; under 10 fps is *Delayed*, because G0 measured the starter calling a 3 fps stream "live".
  - **Participant location:** *Disconnected* when that participant is offline or the viewer's own link is down.

  A non-live value is styled differently and always shows its age.
- **`_rx` receive stamp:**
  - Added to every object payload before the delay fault. It is an additive field.
  - Five existing exact-payload assertions (two in the starter's `api.test.ts`, three of mine) now spell out `_rx: expect.any(Number)`. They stay exact rather than becoming partial matches.
- **Out-of-order guard:** per device and attribute, an older sample never replaces a newer one (counted in `outOfOrderDropped`). Browser-verified under `socket-delay` jitter: displayed timestamps never went backwards.
- **Location sharing:** the client keeps the latest fix and re-sends it on a 5 s beat; the server enforces the same interval.
  - Found by the M2 gate: the browser reports only on change, and the first fix arrived before the socket was up, so a stationary participant never appeared.
  - The beat also keeps a stationary-but-present participant *Live*, which separates PRD §6.1 "stationary" from §6.6 "silent".
- **Map overlays:** participants and the incident are drawn from an overlay store that the starter map subscribes to. The view cone is an 80 m, ±30° wedge along `attitude.yaw` (no gimbal in the simulator).
- **Dynamic telemetry:**
  - Devices advertise attributes.
  - Simulator profiles are `standard`, `extended` (adds `payload` and `battery.cycle_count`) and `minimal` (no `attitude`).
  - Unknown attributes and fields are rendered generically; unreported known rows say *Unavailable*.
- **Not done in M2** (moved, with reason):
  - Stationary-participant flag (PRD §6.1). Should-have; M3/M5. Its prerequisite, the location beat, is done.
  - Clock-offset correction. A single host clock is assumed (ARCHITECTURE §3).
  - Data-saver mode (§8.3c). Should-have.
  - Map-click relocation. The owner uses coordinate inputs.

## D28. M3 communication and history — accepted (owner review 5)
- **One write path.** Every contribution (message, receipt, observation, annotation create/revise/retire) is an event appended through `IncidentService.write`. In one transaction:
  1. If the `clientId` is already recorded, return the original (`duplicate: true`, nothing written). A retry is not re-judged against state that changed since.
  2. Otherwise validate, check the author is still present, and append.
- **Receipt ids:** derived by hashing (message, participant, kind). A repeated receipt is a no-op. A truncated concatenation was rejected in review: it could have merged two people's receipts.
- **Visibility:** one pure function `eventVisibleTo`. Direct and group messages go to sender and recipients; receipts go to the message's sender and the receipt's author. It is used for live fan-out, resume, `/events` and `/state`, which is rebuilt from that participant's visible events. The per-connection cursor (D17) keeps every participant's stream gap-free.
- **Delivery vs acknowledgement (D19):**
  - The client sends `delivered` automatically when a message reaches its view; `acknowledged` only on a button press.
  - Acknowledging implies delivered in the reducer.
  - The sender sees `Delivered n/m` and `Acknowledged n/m` separately, plus "waiting for …".
  - Urgent messages raise a banner with one-tap acknowledge (§6.4).
- **Annotations:** `revised` creates version n+1; the previous version stays in `superseded` with its author ("no longer applies", §6.2). `retired` hides it from the map but keeps it in the record. Anyone present may revise or remove (the commander is often not the author); every version records who changed it.
- **Outbox:** client writes are persisted to `localStorage` before sending and keep their `clientId` across retries and reloads. They are sent in order; a network failure keeps the item; 4xx drops and reports it; 409/401 closes the outbox. Flushes happen on reconnect, every 3 s, and on `online`. Review found a concurrency bug (a concurrent `flush()` returned before the work was done); fixed and tested.
- **Simulator in the record (FR-5.2):** the backend observes every simulator message before network faults and appends `drone.event` to active incidents on flight-status changes, alerts, and drones added or removed. Raw telemetry samples are not recorded.
- **Integrity (D16):** each event row stores `prev_hash` and `hash = sha256(prev_hash, canonical row)`. `GET /:id/verify` recomputes the chain. The review view shows "Closed record intact: N events" or the first broken event. Tests show an edited or deleted row (with the triggers dropped, i.e. tampering with the database file) is detected.
- **Not done in M3** (tracked, not dropped):
  - photo attachments for observations (§6.3 "see for themselves"; should-have)
  - "stay on us" drone requests to the operator role (§6.5; should-have)
  - review time-scrubber (§6.8 "learning from it"; could-have)
  - The four from D27 remain open: stationary-participant flag, clock-offset correction, data-saver mode, map-click relocation.

## D29. Pin better-sqlite3 to 12.9.0 — accepted pending owner review (verified fix for a broken Docker build)
**Problem (verified):** better-sqlite3 12.11.1 publishes no prebuilt binary for Node 20. The `node:20-alpine` backend image fell back to compiling it and failed (no Python or compiler), so the documented `docker compose up --build` could not start the backend.
**Decision:** pin exactly `12.9.0`, the newest release with prebuilds for Node 20 (Linux musl and Windows) and Node 24.
**Verified:** the image builds; the container serves health and sign-in and writes to SQLite on its volume; 63/63 backend tests pass locally on Node 24.
**Rejected:**
- adding python3/make/g++ to the image (larger image, slower and more fragile builds)
- moving the base image to Node 22 (changes the project's target runtime: owner's call)

**Note:** this is independent of the Node 24 local crash (evidence/stability), which reproduced with both versions.

## D30. The telemetry socket honours `incident:terminal` — accepted (owner, healthy-baseline round)
**Problem (verified, 2/2 full runs):** when an incident ended, the cockpit's telemetry socket treated the server's disconnect as a routine kick, reconnected 1 s later only to be refused (`ended`), and tore that session down mid-upgrade; an in-flight poll then got `400 Session ID unknown` (qa/g0/socket-close-probe.ts).
**Decision:** `SocketClient` treats `incident:terminal` as final, like the incident socket already did. Plain server kicks (no terminal message) still reconnect (S07 socket-kick passes).
**Verified:** regression test (fails before, passes after); probe shows no reconnect after end; two full runs with no browser errors.

## D31. One browser process per QA actor — accepted
**Problem (verified):** map positions lagged up to 30 m during S07. A probe showed the backend delivering on time to a plain Node client (p95 ≤ 13 ms) while the owner's browser received the same frames ~1.4 s late, only while *another* context in the same Chromium was offline. Contexts sharing one browser are not independent devices.
**Decision:** each `BrowserActor` gets its own browser process. With that, lag while a responder is offline is p95 58 ms, map error 0 m.
**Consequence:** the map monitor keeps its original 1 s latency budget. A 2 s budget (the documented convergence goal) was approved on the premise that the lag might be genuine; the evidence showed it was the rig, so the stricter budget was restored.
**Cost:** ~100–150 MB per extra browser process.

## D32. Errors from a service the harness itself faulted are noted, not failed — accepted (owner)
**Problem:** the starter's `video-freeze` fault deletes the stream path, so the player's retry correctly gets `404 no stream`.
**Decision:** an error is excused only if it falls inside the window of a fault the harness injected (plus 5 s recovery) **and** comes from that service (video faults → media server; socket faults → `/socket.io/`). Excused errors are listed in the check's note. Anything else, including the end-of-incident 400 in D30, still fails.

## D33. A complete QA run is three phases: full, video, phone — accepted (owner: defer video while Docker is down)
**Why:** on the 8 GB development host, three desktop browsers plus Docker's VM, or plus a phone context, starve the pages (rAF stalls up to 10 s), which produces false timeouts and knock-on failures (measured: S12 starved Asha and Hazmat Lead; S14 and a socket 400 followed).
**Decision:** `full` (all multi-user scenarios, Ravi in his own browser process, D31), `video` (S04, one desktop browser), `phone` (S12, one desktop browser plus the phone). A trial's verdict combines them, most severe first: failing > no-report > inconclusive > blocked > healthy.
**Video while Docker is down:** every S04 assertion is reported `blocked` with its expectation unchanged, so the phase can never count as passed. `frozen-video-live` is not trialled while blocked (its only detection path), and is listed as blocked in the matrix.

## D34. Phone-layout defects found by S12 and fixed — accepted
The phone scenario (390×844, touch) found three real defects, each verified fixed by the probe `qa/g0/phone-probe.ts` and a healthy phone phase:
1. The incident banner row added in M1 existed only in the desktop grid; on phones the banners were auto-placed over the side panel.
2. The header did not wrap, so the page was 549 px wide on a 390 px screen (tabs and the connection badge off-screen).
3. The composer row did not wrap: a checkbox chip covered the Send button, so a phone user could not send a message.
**Fix:** phone-only CSS (`styles.css`, max-width 800 px). Desktop layout unchanged.
**Also tightened:** the overflow check now compares against the device width; `innerWidth` grows with an over-wide page and had hidden defect 2.

## D35. Weak network: what the rig can and cannot emulate — accepted
Chromium's network emulation slows HTTP but **not WebSocket frames** (measured every S13 run: live-data age unchanged under a 1.5 s latency throttle). So S13 checks what it can prove (Ravi's requests are slowed ≥ 1.5 s, and messages still arrive exactly once both ways) and reports "position label honest on a weak live link" as `not-implemented`: it needs a per-actor WebSocket proxy. The same honesty property is covered for everyone by S11 (server-side `socket-delay`).

## D36. What blind-trial round 1 exposed, and the fixes before round 2 — accepted
Round 1 (`evidence/blind-trials/…-round1-harness-v1`, seed 2911, 11 bugs + 2 healthy) scored 6/11 by the intended check, with 2/2 healthy runs failing. Each miss and false positive was traced to its cause before anything changed:
- **A fault that did nothing.** The starter's `socket-kick` and `socket-refuse` acted only on the operator namespace, so participants' incident sockets were never cut; S07 and S07b "recovery" checks passed without their condition, and `resume-ignores-cursor` could not be seen. Fix: both faults now cover the incident namespace (operator test tooling), and S07 and S07b assert that the fault took effect (new connection seen on the network; offline ≥ 5 s), otherwise inconclusive.
- **"Could not read" scored as fail.** S14's badge reads timed out on a slow page (3 readings in 25 s), and `null` was compared as a value. A probe (`qa/g0/s14-probe.ts`) showed the product behaving correctly (live → delayed at 15 s). Fix: fail only on a real reading that is still live; no reading at all is inconclusive.
- **A race at the moment the world pauses.** The map monitor demanded ≤ 3 m the instant the simulator stopped, while the last update (one 0.5 s tick, 5 m) was in flight. Fix: the moving allowance holds for 3 s after the pause; the settled paused-world check still demands ≤ 0.5 m.
- **Tab-dependent reads.** S15 and S07b read message rows without opening the Messages tab (rows exist only there). Fix: open the tab first.
- **Injections that never reached a user.** `double-join` was still stopped by an in-flight ref guard (one of three join guards); `double-mark` was neutralised because the editor re-mounts after the first submit. Fix: `double-join` bypasses the ref guard; `double-mark` was redefined as a duplicate re-send under a new id. Both verified with `scripts/validate-injection.ts` (2 participants, 2 POSTs → 2 marks).
- **Environment, not misses.** T01's end check could not run (pages unresponsive, 496 MB free; reported inconclusive). T12's QA process died with `0xC0000409`, the Node 24 fail-fast crash seen in D29's investigation, now also outside the backend.
- **Partial reports.** A killed QA run left a partial "healthy" summary. Reports are now `complete: false` until the run finishes and are never healthy while incomplete; every scenario has a 6-minute deadline, and every monitor sample a 5-second one.
Round 2 reran the same sealed plan with the corrected harness and injections; both rounds are kept.

## D16. Hash-chained event log and storage-level write block after end — proposed
**Why:** §8.5 "closed record cannot be edited" and §6.8 "disputed order". A chain lets the review page show that the record is intact. Enforcing the block in a trigger means an API bug cannot write to a closed record. Cheap to build: one column and one trigger.

## D37. One incident link for events and telemetry — proposed (deferred until after submission)
**Problem:** each incident tab opens two sockets to `/incident`: the event stream (`frontend/src/incident/incident-socket.ts`) and telemetry through the cockpit's shared `frontend/src/socket/socket-client.ts` (D22). Each has its own retry and end-of-access handling, so "this incident's access has ended" lives in two places. D30 was a bug in exactly that split: the telemetry socket reconnected after the incident ended.
**Proposal:** one incident link carries both. `CockpitPage` reads telemetry from a source the page provides, with two implementations: the incident link on the incident page and the existing operator client on `/`. That leaves one connection per tab and one retry and end-of-access path, and `socket-client.ts` no longer needs to know about incident terminal reasons.
**Why it is deferred:** it changes behaviour, not just structure.
- Five frontend parts read the shared telemetry client and would move to the provided source: `CockpitPage`, `useDeviceSubscriptions`, the drone card's freshness (`useSocketStatus` in `TelemetryPanel`), `SocketBadge`, and the operator page's "session ended" sign-out.
- Presence changes. Today either socket keeps a participant online; with one, a dropped connection means offline. The M3 offline-recovery checks and the socket-kick scenario (S07) exercise exactly this.
- It sits on the reconnect path where two blind-trial bugs live (`end-keeps-telemetry`, `resume-ignores-cursor`).
- It supersedes D22's "the incident page passes its session to the cockpit's telemetry client".
**Open choices:** what "connected" means for the drone card and badge on the incident page (proposed: the incident link's status); whether presence counts only the one link (proposed: yes).
**Cost:** about 1–2 hours, plus re-running the M1, M2, M3, operator-auth and telemetry-revocation checks (about 25 minutes).
