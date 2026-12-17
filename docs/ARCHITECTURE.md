# Architecture (Phase 0 proposal)

Status: **proposed, not implemented.** Everything under "Proposed" is a plan for review. "Existing" describes code verified on 2026-11-27.

## 1. Existing starter kit (verified)

```
Browser (React 18 + Vite + Cesium + Zustand)
   │ socket.io "/"  (auth {org-id}, Subscribe/Unsubscribe, topic == event name, retained replay)
   │ HTTP /api/*    (health, devices, control proxy)
   │ WHEP (WebRTC) → MediaMTX :8889/{droneId}/whep
   ▼
Backend :4000 (Express 4 + socket.io 4.8)
   ├─ socket/server.ts   fan-out, RetainedStore (last value per topic, alerts not retained)
   ├─ control/router.ts  /api/control/* → simulator HTTP :4100 (proxy)
   ├─ control/faults.ts  socket-kick/refuse/delay/drop, sim-offline, video-freeze/stutter/degrade/flicker
   └─ control/video.ts   MediaMTX path add/delete per drone, clip = sample-{n mod 4}
   ▲ socket.io "/sim" (shared secret)
Simulator (Node, seeded RNG, 500 ms tick)
   World → N dock+drone pairs; drone state machine standby→taking_off→in_flight→landing(return-to-dock)
```

Facts that shape the design (each checked in code or by running it):

| Fact | Where | Consequence |
|---|---|---|
| Only `global_position.timestamp` and heartbeat timestamps carry a source time. battery/attitude/flight_status/dock carry none. | `protocol/src/index.ts`, `simulator/src/drone.ts` | Freshness of position can use source time; other fields need a backend-stamped receive time. |
| `socket-delay` adds `ms + rand*0.5*ms` **per message**, so messages are reordered. | `backend/src/socket/server.ts:34` | Client must reject out-of-order samples by source timestamp. Starter faults genuinely exercise ordering. |
| Retained replay sends the last value on subscribe, however old (observed 405 ms; unbounded after `sim-offline`). | `server.ts:47` | A late joiner can get an old value instantly; it must not render as Live. |
| `/api/control/state` proxies the simulator's own snapshot (lat/lon/height/status/battery). | `router.ts`, `world.ts:snapshot()` | Independent ground truth for the test oracle that does not pass through product code. |
| `POST /api/control/sim {action:"stop"}` freezes the world. | `world.ts` | Deterministic, exact position comparisons are possible in a paused window. |
| Video label `live` = WebRTC `ontrack` fired; stall detection only reconnects after 4 s. | `VideoTile.tsx`, `whep.ts` | Current UI can show `live` on a frozen frame for up to 4 s; product needs frame-progress freshness. |
| Cesium renders to a WebGL canvas; no DOM element per drone. | `CesiumMap.tsx` | Map correctness cannot be read from the DOM; needs a scene probe (see §4). |
| No auth, no DB, nothing persists. | AGENTS.md | Incident persistence and access control are new, deliberate additions. |

## 2. Proposed system

Extend the existing backend and frontend. **No new service, no new language.**

```
Browser
  ├─ "/"          existing telemetry namespace (unchanged)
  ├─ "/incident"  NEW namespace, auth {incidentId, sessionToken}
  └─ /api/incidents/*  NEW REST (create, join, leave, end, history, snapshot)
Backend
  ├─ existing modules (unchanged except a receive-time stamp, §5)
  └─ incidents/  NEW
       store.ts        SQLite (better-sqlite3): incidents, participants, events
       service.ts      commands → validate → append event → project → broadcast
       projection.ts   pure reducer: events → IncidentState (also used by tests)
       access.ts       join secrets, session tokens (hashed), scope checks
       socket.ts       /incident namespace, rooms, resume-from-seq, presence
       sim-bridge.ts   records simulator alerts / flight-status changes as incident events
       bugs.ts         injected-bug flags (read-only at runtime, never exposed by API)
qa/  NEW package — the independent testing system (see TESTING_STRATEGY.md)
```

### 2.1 Data model — event-sourced incident log

One append-only table is the source of truth for history, late join and review:

```
incidents(id PK, status[active|ended], join_secret_hash, created_at, ended_at)      -- access + status the triggers read
participants(id PK, incident_id, join_key, UNIQUE(incident_id, join_key))            -- identity rows; profile lives in events
sessions(token_hash PK, participant_id, incident_id, created_at, revoked_at)         -- one participant may hold several sessions
events(incident_id, seq, type, actor_id, ts, client_id NULL, visibility JSON NULL, payload JSON,
       PRIMARY KEY(incident_id, seq), UNIQUE(incident_id, client_id))
```

Title, location, names, roles and connection state are not columns: they come from replaying `events`. The tables hold only what access checks and storage-level triggers need.

- `seq` is a per-incident monotonic integer assigned inside a transaction. It is the sync cursor.
- `client_id` (UUID from the client) makes every user write idempotent: a retried send returns the existing event instead of creating a duplicate.
- Event types:
  - `incident.created|updated` (title, status, **location changes** — FR-2.4) `|owner_transferred` (shift change, §6.7) `|ended`
  - `participant.joined|left|connection` (online/offline) `|location`
  - `message.posted` — `audience: all | direct | group` with explicit recipient ids, `priority: normal | urgent`, `ackRequired`, optional `refs` (annotation/drone/participant/location) for FR-4.4
  - `message.receipt` — `delivered | acknowledged`, per recipient
  - `request.posted|resolved` — addressed to the `drone_operator` role, with a location (§6.5)
  - `observation.posted` — text, optional photo, location, optional drone context (drone id + its position at that moment)
  - `annotation.created|revised|retired` — `point | line | polygon`, label, category (hazard, no-go, staging, search-sector), optional assignee. A revision supersedes the previous version, which stays in history and is shown as no longer applying (§6.2 "the area changes").
  - `drone.event` — flight-status change, alert (incl. low battery), video on/off, drone added/removed, from the simulator bridge
- Every event row also stores `prev_hash` and `hash = sha256(prev_hash ‖ seq ‖ ts ‖ type ‖ payload)`. This hash chain gives tamper evidence for the "disputed order" moment (§6.8, §8.5). A SQLite trigger rejects inserts for an ended incident, so read-only is enforced below the API too (FR-5.3).
- Roles are chosen at join and scoped to the incident: `owner` (creator; transferable), `drone_operator`, `field`, `remote`. They are labels for routing and display, not permissions, except that only the owner can end, transfer or move the incident.
- Photos: resized client-side (≤ 1280 px, JPEG ~200 KB), stored under `data/uploads/{incidentId}/`, served only to holders of a token for that incident.
- Current state = `projection.reduce(events)`. The same pure reducer runs on the server and in the client (applying live events). The test oracle's expected-state model is **written independently** and must not import it (TESTING_STRATEGY §3), otherwise a reducer bug would be invisible to the tests.

Participant location updates are high-rate. They are stored as events but throttled to 1 per 5 s per participant server-side; the timeline groups them.

### 2.2 Access and lifecycle

- **Create** → server returns `incidentId` and a 128-bit random `joinSecret` (shown once; only its SHA-256 is stored). Join link: `/i/{incidentId}/join#k={joinSecret}`. The secret is in the URL fragment so it never reaches server logs or `Referer`.
- **Join** (display name, organization, role, `joinKey`):
  - The server verifies the secret for *that* incident and issues a `sessionToken`. The token is random and only its hash is stored.
  - The token is kept in the browser's `localStorage` keyed by incident, so a reload resumes the same participant.
  - `joinKey` is a UUID generated once per join form. A repeated submit with the same key, such as a double-click or a network retry, returns the **same participant** with an additional session, never a second participant. The Join button is also disabled while the request is in flight; the server dedupe is what makes the guarantee hold.
- Every REST call and the `/incident` socket handshake resolve `token → session → incident_id` and compare it with the requested incident. Unknown or revoked token → 401. Token for another incident → 403.
- **Leave** → `participant.left`. All of that participant's sessions are revoked and their sockets disconnected.
- **End** → see §2.2.1. Afterwards the join secret is rejected, live sockets are closed and refused, and existing sessions keep read-only access to the record (GET state/events only; writes → 409).

#### 2.2.1 Ending an incident: exact order

better-sqlite3 is synchronous and Node is single-threaded. Steps 1–6 therefore run without any other request interleaving; the transaction makes them atomic on disk.

1. `BEGIN IMMEDIATE` — takes the write lock.
2. Read the incident. If it is not `active` → rollback, 409. If the caller's participant is not the current owner → rollback, 403.
3. `INSERT` event `incident.ended` with `seq = max+1`. This is allowed because the incident row is still `active`.
4. `UPDATE incidents SET status='ended', ended_at=<ts of that event>`.
5. `COMMIT`. From here, triggers reject any further insert for this incident.
6. Update the in-memory projection with the committed event.
7. Fan out `incident.ended` to every live socket of the incident, then disconnect them server-side with reason `ended`. The client treats this as terminal and does not reconnect.
8. Later presence changes (sockets closing) are **not** appended: the `incident.ended` event is the record that every live session stopped. The disconnect handler checks status before appending, and the trigger is the backstop.

#### 2.2.2 Storage-level immutability (SQLite triggers)

| Trigger | Effect |
|---|---|
| `events_no_update` BEFORE UPDATE ON events | `RAISE(ABORT, 'events are append-only')` |
| `events_no_delete` BEFORE DELETE ON events | `RAISE(ABORT, 'events are append-only')` |
| `events_closed` BEFORE INSERT ON events WHEN incident status = 'ended' | `RAISE(ABORT, 'incident ended')` |
| `incidents_no_reopen` BEFORE UPDATE ON incidents WHEN OLD.status = 'ended' | `RAISE(ABORT, 'incident ended')` |
| `incidents_no_delete` BEFORE DELETE ON incidents | `RAISE(ABORT, ...)` |

This protects the record against bugs in our own code. It does not protect it from someone holding the database file; that is what the hash chain (M3) is for.

No permanent accounts, by design. Simplification: there is one organization's drone fleet (the simulator's), visible to every incident; incidents do not own drones. Recorded in DECISIONS.md.

**Telemetry access (D22):**
- Incident participants receive drone telemetry only through the authenticated `/incident` namespace. Each `Subscribe` re-checks the session, and only this org's telemetry topics are accepted.
- Ending an incident disconnects all its sockets, telemetry ones included, and refuses new handshakes. Leaving does the same for one participant.
- The operator namespace `/` is now authenticated (D23), see below.

**Operator access (D23):**
- **Credential and session:** operator keys exist server-side only as SHA-256 hashes (`OPERATOR_KEYS`). `POST /api/operator/session` exchanges a key for an 8 h in-memory session token.
- **Socket `/`:** requires that session. The organization is taken from the session, and every subscribe is authorized server-side to that org's topics.
- **REST:** `/api/control/*` and `/api/devices` require the session.
- **Revocation:** revoking a session disconnects its sockets; expiry is swept every 15 s.
- **Browser:** the cockpit page `/` and the control panel sign in with the key and keep only the session token, in `sessionStorage`.
- **Separation:** the simulator's `/sim` publishing and incident sessions are separate credentials and are unchanged.
- **Unauthenticated by design:** the WHEP video server is still open (starter design; listed in D23 limitations).

### 2.3 Real-time sync and recovery

**The problem with a global cursor.** `seq` is per incident. A participant who may not see a direct message will be missing that `seq`. If clients treated `seq != lastSeq + 1` as data loss they would resync forever. If they ignored gaps they could not detect real loss. Sending them a "redacted" placeholder would leak that a private message was sent, and when.

**Resolution: a per-connection chained cursor.**
- The server does not broadcast to a socket.io room. It loops over the incident's live sockets and sends each one only the events that participant may see (`canSee(event, participantId)`).
- Each frame is `{ prev, event }`, where `prev` is the `seq` of the last event *this socket* was sent (0 if none). The server keeps `lastSentSeq` per socket, in memory only.
- The client applies a frame only if `frame.prev === lastSeq`. Otherwise it has missed something meant for it, and it sends `resume { since: lastSeq }`.
- `resume { since }` handling:
  1. The server reads the visible events with `seq > since` from SQLite.
  2. It sends them with a correct `prev` chain.
  3. It sets `lastSentSeq` and adds the socket to the live fan-out set.
  
  All three steps run in one synchronous block, so no event can be committed between the replay and the socket going live.
- Result: gap detection is exact for each recipient, and nobody learns about events they cannot see. Visibility lives in one place, `canSee`, used by both live fan-out and history reads. In M1 every event is visible to every participant; direct and group messages arrive in M3 with an explicit recipient list stored in `events.visibility`.
- A socket is not in the fan-out set until it has resumed. Late join = connect + `resume { since: 0 }`. The REST snapshot exists for review and for the test oracle.
- Client writes are queued while disconnected (outbox with `client_id`) and flushed on reconnect; the server dedupes. Arrives in M3 with messages.
- **Presence (M1):**
  - A participant is `online` while at least one socket of theirs is connected.
  - When their last socket closes, the server waits a 3 s grace so a reload does not flap, then appends `participant.connection {state:'offline'}`.
  - `left` is separate: an explicit act, recorded as `participant.left`.
  - The earlier `away` state is dropped. It added a state without a user need in §6.

### 2.4 Message delivery vs human acknowledgement

These are two different facts and are never inferred from each other.

| Term | Meaning | Who/what produces it | When |
|---|---|---|---|
| `sending` | In the sender's local outbox, not yet committed | sender client | before server ack |
| `sent` | Committed to the incident record (has a `seq`) | server | on commit |
| `delivered` | The message reached that recipient's device and was added to their view | recipient's client, **automatically**, as a `message.receipt {kind:'delivered'}` | when the frame is applied |
| `acknowledged` | That recipient, a human, pressed **Acknowledge** | recipient, **explicit action only** | on tap |

Rules:
- `delivered` says nothing about a person having seen it. We do not track "read": it cannot be measured honestly.
- `acknowledged` is never set automatically: not on delivery, scroll, focus or reply. A message with `ackRequired` shows each recipient as *not delivered*, *delivered, not acknowledged* or *acknowledged*, with times.
- The sender's view shows two separate counts, e.g. `Delivered 4/5 · Acknowledged 2/5`. The PRD's "did it land?" (§6.4) is answered by delivery; "know it has been received" for an order is answered by acknowledgement.
- Both are events, so they survive reconnects and appear in the closed record.

### 2.5 Drone picture (FR-2.3, FR-3.2, FR-3.3)

- **What it is seeing:** the map draws a heading cone from each drone along `attitude.yaw`. The simulator has no gimbal/FOV, so this is approximate and documented.
- **Dynamic telemetry:** today the frontend subscribes to a fixed `DRONE_ATTRIBUTES` list. Proposed change:
  - `DeviceInfo` gains an optional `attributes: string[]`.
  - The simulator gets a per-drone "telemetry profile": default drones send today's set; variant drones add attributes (e.g. `payload`, `signal`) and extra fields, or omit some.
  - The frontend subscribes to whatever a device advertises (falling back to the default list).
  - Known attributes get purpose-built rows; anything else is rendered generically as key → value, flattened, with units guessed only from the name suffix.
  - A known field that a device does not report shows as `Unavailable`, not `—`.
  - The control API's `POST /control/drones` accepts an optional `profile`, so a scenario can add a drone with a different schema at runtime.
- **Warnings:** simulator alerts are shown on the drone card and recorded. LOW_BATTERY / CRITICAL_BATTERY also show "view ending soon" on that drone's video (§6.6).

### 2.6 Weak networks (§8.3)

- **Data-saver mode:** switched on automatically when the client measures slow delivery (socket ping RTT > 1.5 s or repeated WHEP failures), or manually. Under pressure the client sheds in this order:
  1. Video — paused, and marked Unavailable "paused to save data".
  2. `attitude` and dock weather subscriptions.
  3. Map position — throttled to 1 Hz client-side.
  4. Messages, alerts, acknowledgements and presence are never shed.
- **Payloads stay small:** events are compact JSON, and history is paged.

## 3. Freshness model

Five states, computed client-side every 500 ms per **data source**: drone position, drone telemetry, drone video, participant location, and the incident channel itself.

| State | Rule (first match wins) |
|---|---|
| **Unavailable** | Source never produced data in this session, or is explicitly off (video `enabled:false`, participant shared no location). |
| **Disconnected** | Transport for that source is down: telemetry socket not `connected`, `/incident` socket not connected, simulator health `disconnected`, or WHEP peer not connected. Last value shown greyed with "last seen". |
| **Live** | age ≤ T_live |
| **Delayed** | T_live < age ≤ T_stale |
| **Stale** | age > T_stale |

`age = now − sourceTime`, where `sourceTime` is the payload timestamp if present, else the backend receive stamp (§5). Using the source time is what makes `socket-delay` visible; receive time alone would show delayed data as Live.

| Source | Expected rate | T_live | T_stale | Age measured from |
|---|---|---|---|---|
| Drone position | 2 Hz | 2 s | 6 s | `global_position.timestamp` |
| Drone telemetry (battery, status, attitude) | 1–2 Hz | 3 s | 8 s | backend `_rx` stamp |
| Video | 25–30 fps | 1.5 s since last new frame | 4 s | `requestVideoFrameCallback` presented-frame time |
| Participant location | 1 per 5 s | 15 s | 60 s | server commit ts |

Movement is separate from freshness (§6.1 "searcher stops moving" vs §6.6 "participant goes silent"):
- **Silent:** location goes Stale, then Disconnected, as the table says.
- **Stationary:** location stays Live but has moved < 5 m in 10 min. This raises a "stationary" flag to the owner and remote participants. The threshold is configurable so tests can shorten it.

Rules that are tests in themselves: a value whose state is not Live is never styled as Live; Stale/Disconnected values always show their age; the newest source timestamp wins (older samples are discarded, not applied).

Clock assumption: simulator, backend and browser share one host clock (all local). The client also computes a server clock offset from the socket handshake and applies it; skew > 1 s is shown as a warning. Documented limitation for multi-machine use.

## 4. Testability seams (product-side, deliberately small)

- `data-testid` on every user-visible fact (extends `frontend/src/testids.ts`), plus `data-freshness`, `data-age-ms`, `data-source-ts` attributes on each freshness badge.
- **Map scene probe**: `window.__mapProbe()` returns, for each Cesium entity actually in the viewer, `{id, kind, lon, lat, height, show, screenX, screenY}` computed from the entity's *current rendered position* (`entity.position.getValue(now)` → `scene.cartesianToCanvasCoordinates`). It reads the scene graph Cesium draws from, not the Zustand store. Enabled only when `?probe=1` or config flag; read-only.
- Video tile exposes frame counter and last-frame time via data attributes; the harness also hashes frames itself (TESTING_STRATEGY §4.3).

These seams let the harness observe what is rendered. They do not let it read the expected answer from the product.

**Status after G0 (docs/G0_FINDINGS.md):**
- **Map probe: validated on the untouched starter** (0.000 m paused error, 40 m stale positions detected). It attaches test-side by wrapping the Cesium module's `Viewer` export. The global-`Cesium.Viewer` hook assumed here earlier does not work in dev mode, and the `entities`-getter hook is blocked because the property is non-configurable.
- **Video sampler: validated** (G0 part 2, 9/9 on clean windows):
  - identity across drones, against reference fingerprints from a direct WHEP viewer
  - slow vs frozen vs live
  - a starved sampler reports inconclusive, never frozen

  No product change was needed for either probe.

## 5. Small change to existing code

The backend's `publish()` adds `_rx: Date.now()` to object payloads **before** applying `socket-delay`. Additive field; existing consumers ignore it. Without it, freshness for timestamp-less attributes cannot see delay faults. Alternative considered: add `timestamp` to every simulator payload — rejected because it changes five payload types and the simulator tests for a field the backend can stamp in one place.

## 5a. Implementation status after M2 (2026-11-28)

| Area | Where |
|---|---|
| Operator-only incident creation; owner-scoped end, relocate and transfer; owner cannot leave (D26) | `backend/src/incidents/{service,router}.ts` |
| Participant location events, throttled; location beat in the client (D27) | `service.reportLocation`, `incidents/socket.ts`, `IncidentPage.tsx` |
| Freshness function, badges, out-of-order guard, `_rx` | `frontend/src/freshness/*`, `store/telemetry.store.ts`, `socket/server.ts` |
| Drone card (identity, state, per-source freshness, warnings, generic telemetry) | `components/TelemetryPanel.tsx`, `drone/fields.ts` |
| Video freshness from presented frames | `components/VideoTile.tsx`, `store/video-health.store.ts` |
| Map overlays (participants, incident), view cone | `map/overlay.store.ts`, `components/CesiumMap.tsx` |
| Advertised attributes, simulator profiles | `protocol`, `simulator/src/{drone,world,control-server}.ts` |
| M3: messages, receipts, observations, annotations, one write path, visibility | `protocol` (`eventVisibleTo`, reducer), `backend/src/incidents/service.ts` (`write`) |
| M3: hash chain and verify; simulator events in the record | `backend/src/incidents/store.ts`, `incidents/drone-bridge.ts` |
| M3: outbox, workspace tabs, urgent banner, notes and marks, timeline and record check | `frontend/src/incident/*` |
| Harness stack runner with crash capture | `scripts/run-stack.mjs` |

## 6. Deployment and resource budget

- Dev/test: Node mode (`npm run dev`) + only `video` in Docker. Lowest RAM and disk.
- Final verification: full `docker compose up --build`. SQLite file on a named volume so incidents survive restarts.
- Headless Chromium renders Cesium with software WebGL (SwiftShader) — CPU heavy. Harness defaults: `MAP_TERRAIN=flat`, at most 3 concurrent browser contexts with the map, Cesium `requestRenderMode`. Measured in Phase 3; see risks in IMPLEMENTATION_PLAN.md.
