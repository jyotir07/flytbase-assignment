# Requirements traceability

Sources (authoritative):
- `docs/Assignment - Product Requirements (flytbase).docx` — the PRD. IDs below (FR-x.y, §x.y) are the PRD's own.
- `docs/FlytBase Software Assignment (2).pdf` — the assignment. Referenced as `ASG`.

Status: `planned` / `partial` / `done` / `simplified` / `out-of-scope`. Nothing is `done` until a run log exists in `evidence/`. Priority: **M**ust / **S**hould / **C**ould.

Scenario ids (S-xx) are defined in TESTING_STRATEGY.md §3.3.

## 0. Status update, 2026-11-28 (after M2)

This supersedes the `Status` column below for these rows. Evidence paths are run folders under `evidence/`.

| ID | Status | Evidence |
|---|---|---|
| FR-1.1–1.6 | done (+ D26: only operators open incidents) | `m1/runs/*`, `m2/runs/*` (create.*), backend tests |
| FR-2.1 | done (status + running time) | `m2` elapsed.* |
| FR-2.2 | done (positions shared, throttled; freshness per participant) | `m2` location.* (0 m from the position given to each browser) |
| FR-2.3 | done (drone at true position; view cone along true heading, ±3°) | `m2` cone.*, drone.*; G0 map probe |
| FR-2.4 | done (incident marker; owner relocation reaches others) | `m2` incident.* |
| FR-3.1 | done (starter interface) | — |
| FR-3.2 | done (card: identity, state, telemetry, position, video, warnings, per-source freshness) | `m2` card.*, battery.*; `m2-video` |
| FR-3.3 | done (advertised attributes, profiles, generic rendering, Unavailable for unreported) | `m2` schema.* |
| NFR-8.1a–c | done for drone position, telemetry, video and participant location; one threshold table | `m2` delay.*, `m2-video` (never false-live; frozen leaves live within 1.0 s; 3 fps shown Delayed) |
| NFR-8.3b | done for the incident link and telemetry (M1, D22) | `m1`, `m2-telemetry-revocation` |
| NFR-8.4a–c | done (incident scope, operator auth D23, creation D26) | `m2-operator-auth`, backend tests |
| §6.6 battery low | done | `m2` battery.* |
| §6.7 shift change | done (hand-over) | `m2` transfer.* |
| §6.1 searcher stops moving | partial: location stays live while present; "stationary" flag not yet built | D27 |
| FR-4.1 | done for text + location + drone context; photos not built (tracked) | `m3` observation.*; backend tests |
| FR-4.2 | done: broadcast, direct, group; urgent; delivery vs acknowledgement per recipient | `m3` urgent.*, direct.* (never on the other participant's wire), group.* |
| FR-4.3 | done: point, line, area; revisions supersede; removal recorded | `m3` annotation.* (identical vertices for every viewer) |
| FR-4.4 | done: author, time, location / geometry, drone, and message → annotation references | `m3`, backend tests |
| FR-5.1 | done: late joiner gets the full visible history in order | `m3` latejoin.* |
| FR-5.2 | done: timeline with people, messages, marks, observations, incident and drone (simulator) events | `m3` latejoin.timeline-covers-*, backend simulator-record test |
| FR-5.3 / NFR-8.5a–b | done: read-only after end at API and storage level; ordered, timestamped, hash-chained, verified in the review view | `m3` review.*; backend hash-chain tamper tests |
| NFR-8.3b | done for writes too: persistent outbox, exactly-once on recovery | `m3` offline.* |
| §6.4 all five moments | done | `m3` |
| §6.5 asking the drone team | partial: a direct or group message to the operator works; a dedicated "request" type is not built | D28 |
| Tracked, not built | §6.1 stationary flag; clock-offset correction; §8.3c data-saver mode; map-click relocation; photo observations; §6.8 time-scrubber | D27, D28 |

## 1. Functional requirements (PRD §7)

| ID | Requirement (PRD wording, abridged) | Pri | Feature / location | Acceptance criterion | Scenario | Evidence | Status |
|---|---|---|---|---|---|---|---|
| FR-1.1 | Incident owner can start an incident | M | `incidents/service.ts`, `CreateIncidentPage` | Incident persisted `active` with title + location; creator is owner | S01 | report, event log | planned |
| FR-1.2 | Secure way to bring others in, passable through any channel | M | `access.ts`; join link `/i/{id}/join#k=…`; copy + QR | 128-bit secret; link works from any channel; only for its incident | S01, S10 | report | planned |
| FR-1.3 | Get in without account or install | M | Join page: name, organization, role | Join in ≤ 3 fields; reload resumes same participant; double-submit joins once | S01 | report, timing | planned |
| FR-1.4 | Everyone sees who is part, who joined, left, connected, disconnected | M | Participant panel + presence events | Transitions visible to all ≤ 2 s; history records each | S01, S07 | report | planned |
| FR-1.5 | Owner can end the incident; live access stops | M | `incident.ended`; sockets dropped | Live sockets closed; writes 409; join link rejected | S09 | report | planned |
| FR-1.6 | Access covers one incident only | M | Token→incident scope on REST + socket | Cross-incident token refused; no other operator data exposed | S10 | report | planned |
| FR-2.1 | Status of the incident and how long it has run | M | Header: status + elapsed timer | Elapsed matches server start time ±1 s for all viewers | S01 | report | planned |
| FR-2.2 | Where each participant is, as it changes | M | Browser geolocation → `participant.location`, map markers | Rendered position = reported position for all viewers; freshness shown | S02 | probe dump | planned |
| FR-2.3 | Where each drone is **and what it is seeing** | M | Existing drone entities + camera heading cone from `attitude.yaw`; video | Drone at truth position; cone heading = truth heading ±5° | S02, S04 | probe vs truth | planned |
| FR-2.4 | Where the incident itself is, **and how that changes** | M | Incident marker; owner can move it (`incident.updated`) | All viewers see new location ≤ 2 s; history has old + new | S01 | probe, history | planned |
| FR-3.1 | Drones connected from the simulator through a common interface | M | Existing starter socket protocol (`flytbase/{id}/telemetry/{attr}`) | All simulator drones appear; added/removed drones appear/disappear | S02 | report | planned |
| FR-3.2 | For any drone: state, telemetry, position, live view, warnings, and **how current each is**, together | M | Drone detail card (extends `TelemetryPanel`) + per-source freshness badges | Card, map, video same drone; each source shows its own §8.1 state | S03, S04 | report | planned |
| FR-3.3 | Telemetry fields not fixed; handle whatever a drone reports | M | Generic field renderer; simulator variant drones that add/omit fields | Unknown attribute & fields render; missing known field → `Unavailable`, no crash | S03 | screenshot, report | planned |
| FR-4.1 | Share what they are seeing on site with everyone | M | Observations: text + optional photo (camera/file) + location | All viewers see observation with author/time/place; photo loads | S05 | report | planned (photo = S) |
| FR-4.2 | Communicate with everyone or particular people | M | Broadcast, direct, group (multi-recipient); delivery + acknowledgement | Recipients-only visibility; states sent→delivered→acknowledged per recipient | S05, S07 | report | planned |
| FR-4.3 | Point out a specific place, area or thing | M | Map annotations: point, line, polygon; "thing" = reference to a drone/participant/annotation | Same geometry for all viewers; edits converge; superseded versions marked | S06 | probe | planned |
| FR-4.4 | Shared items stay connected to their context | M | Every item carries author, org, role, time, location/geometry, referenced entities | Item understandable in review without its author | S08 | history diff | planned |
| FR-5.1 | Late joiner can understand what has happened | M | Snapshot + timeline + "since you joined"/catch-up summary | Late joiner sees same state as everyone and full ordered timeline | S08 | report | planned |
| FR-5.2 | Reviewer sees start/end, who took part and when, participant & drone activity, location & connection changes, everything shared, simulator events | M | Review page from event log; filters by type/person | Every category present and complete vs harness expected model | S09 | history diff | planned |
| FR-5.3 | Closed history is read-only | M | API rejects writes after end; DB trigger blocks inserts for ended incidents | Writes rejected at API and storage layers | S09 | report | planned |

## 2. Non-functional requirements (PRD §8)

| ID | Requirement | Pri | Implementation | Acceptance | Scenario | Status |
|---|---|---|---|---|---|---|
| NFR-8.1a | Every piece of live info is in exactly one of Live / Delayed / Stale / Disconnected / Unavailable, visible to all | M | Freshness module, badge on every live source (drone position, telemetry, video, participant location, connection) | Badge present on every live value; state matches harness recomputation | S11, Freshness monitor | planned |
| NFR-8.1b | Old or disconnected info never looks live | M | Non-live states change styling + show age | No Live badge or live styling when age > T_live or transport down | S04, S11 | planned |
| NFR-8.1c | Thresholds defined and consistent | M | Single threshold table (ARCHITECTURE §3) shared by UI and docs | Same thresholds applied everywhere | S11 | planned |
| NFR-8.2a | Modern browsers on phones, tablets, laptops, desktops | M | Responsive layout | Works at 390, 768, 1440 px widths | S12 | planned |
| NFR-8.2b | Nothing to install | M | Web only | — | S01 | planned |
| NFR-8.2c | Genuinely usable on a phone | S | Phone layout: map-first, bottom sheet for drone/comms, large touch targets, urgent banner | Core journeys completed at phone viewport | S12 | planned |
| NFR-8.3a | Useful on slow/unstable networks | M | Small payloads, throttled location, outbox | Journeys complete under emulated slow 3G | S13 | planned |
| NFR-8.3b | Recovers automatically when connection returns | M | Resume-from-seq, outbox flush, WHEP retry | No lost or duplicated items after offline | S07 | planned |
| NFR-8.3c | When bandwidth is short, most important info goes last | S | Data-saver mode (auto when slow): drop video first, then attitude/secondary telemetry, then lower position rate; messages and alerts never dropped | Under throttling, messages still arrive while video is paused | S13 | planned |
| NFR-8.4a | Access hard to guess and limited to that incident | M | 128-bit secrets, hashed tokens | Brute-force infeasible; scope enforced | S10 | planned |
| NFR-8.4b | Ending cuts off live access | M | FR-1.5 | — | S09 | planned |
| NFR-8.4c | Participant sees only what belongs to that incident (incl. DMs not addressed to them) | M | Room scoping, recipient filtering in history API | No cross-incident or non-recipient content in any view or API | S05, S10 | planned |
| NFR-8.5a | Events recorded in order with timestamps | M | Per-incident `seq` + server `ts` | `seq` gapless and ordered; ts non-decreasing | S08 | planned |
| NFR-8.5b | Closed record cannot be edited | M | FR-5.3; plus hash chain over events for tamper evidence | Verification of chain passes; edits rejected | S09 | planned (hash chain = S) |

## 3. Moments that matter (PRD §6) → features and scenarios

| Moment | Covered by | Scenario | Status |
|---|---|---|---|
| 6.1 Pilot can't see the crews | FR-2.2 participant map + role/org labels | S02 | planned |
| 6.1 Commander counting heads | Participant list filter by org/role, map | S02 | planned |
| 6.1 Searcher stops moving | Stationary detection (location fresh but unmoved ≥ N min) distinct from silent (location stale) | S14 | planned (S) |
| 6.1 Where is the drone looking? | Camera heading cone (FR-2.3) | S04 | planned |
| 6.2 "Which tank?" | Point annotation with label, referenced in messages | S06 | planned |
| 6.2 "Nobody past this line" | Line annotation | S06 | planned |
| 6.2 The area changes | Polygon edit → new version; old shown superseded | S06 | planned |
| 6.2 Where to set up | Point annotation category "staging" | S06 | planned |
| 6.2 "Search here next" | Polygon with assignee (participant/group) | S06 | planned (S) |
| 6.3 Firefighter sees venting cylinder | Observation with location, priority | S05 | planned |
| 6.3 Drone spots a person | Observation pinned at a map location, optionally captured from drone context (drone id + its position + video frame grab) | S05 | planned (frame grab = C) |
| 6.3 Site staff know the building | Observation / annotation note | S05 | planned |
| 6.3 A view from inside | Photo observation | S05 | planned (S) |
| 6.3 The water is rising | Photo observation | S05 | planned (S) |
| 6.4 One to everyone + know it was received | Broadcast with "acknowledge required"; per-recipient ack list | S05 | planned |
| 6.4 One to one | Direct message | S05 | planned |
| 6.4 One to a group | Multi-recipient message (pick people or by org/role) | S05 | planned |
| 6.4 Hands full, eyes busy | Urgent messages: full-width banner, one-tap acknowledge, short | S05, S12 | planned |
| 6.4 Did it land? | Delivery state per recipient incl. "not yet delivered" while offline | S07 | planned |
| 6.5 "Look behind building C?" | Request addressed to role `drone operator`, with location | S05 | planned (S) |
| 6.5 "Stay on us" | Same request type, kind `track` | — | simplified (request only; no drone control, PRD §4.2 non-goal) |
| 6.5 Two drones, one question | Requests go to the drone-operator role, not a specific drone | S05 | planned (S) |
| 6.6 "Is that still true?" | Viewer connection badge; all live values → Disconnected when viewer is offline | S07, S11 | planned |
| 6.6 The frozen picture | Frame-progress video freshness | S04 | planned |
| 6.6 Battery low | Drone warning: low battery / auto-landing, "view ending soon" | S03 | planned |
| 6.6 A participant goes silent | Participant location freshness → Stale, then Disconnected | S14 | planned |
| 6.7 Bringing in the gas company | FR-1.2/1.3 join link | S01 | planned |
| 6.7 Hazmat lead arrives | FR-5.1 late join | S08 | planned |
| 6.7 Shift change | Ownership handover to another participant | S09 | planned (S) |
| 6.7 Someone leaves | FR-1.4 | S01 | planned |
| 6.7 It's over | FR-1.5, NFR-8.4b | S09 | planned |
| 6.8 One week later | Review: filter + search over events | S09 | planned |
| 6.8 Disputed order | Ordered, timestamped, hash-chained record | S09 | planned |
| 6.8 Learning from it | Review time-scrubber: state at time T (projection replay) | — | planned (C) |

## 4. Success measures (PRD §10)

| Measure | How we measure it | Status |
|---|---|---|
| Time from access to live incident on phone on mobile network | Harness: phone viewport + CDP slow-3G throttling; time from opening join link to first Live drone position | planned |
| Share who get in without help | Not measurable without real users; proxy: join completes in ≤ 3 inputs, axe clean | simplified |
| Each §6 moment handled in-product | Table above | planned |
| Correct freshness under simulated network loss | S11, S13 + Freshness monitor | planned |
| Late joiner can explain situation | S08 (machine-checked completeness); optional LLM judge on catch-up view | planned |
| Reviewer can reconstruct timeline | S09 history diff vs expected model | planned |

## 5. Testing system (ASG Part 2)

| ID | Requirement (ASG) | Implementation | Acceptance | Status |
|---|---|---|---|---|
| T1 | Tests the running product from the user's point of view with reproducible evidence | `qa/` actors + views + evidence | Each failure has repro command + artifacts | planned |
| T2 | Source analysis and unit tests alone do not count | Browser + live stack | — | planned |
| T3 | Checks based on requirements; §6 moments and §8.1 states as scenarios | Scenarios cite FR/§ ids | Every rule maps to a requirement id | planned |
| T4 | Not told which bug is active; reports whatever is wrong | Isolation check; blind trials | Harness takes no bug input | planned |
| T5 | No bug on → healthy | Repeated baseline runs | 0 failures in 10 runs | planned |
| T6 | Realistic bugs, switchable, spanning levels | `bugs.ts` flags (IMPLEMENTATION_PLAN) | ≥ 8 bugs across L1–L3 | planned |
| T7 | Use starter environment faults; they count as scenarios when their effect is detected | S04, S07, S11 | Harness reports the product's freshness reaction | planned |
| T8 | All three levels covered; hard areas (map, video, live data, multi-user) are the focus | TESTING_STRATEGY §7 | Coverage table backed by runs | planned |
| T9 | Economical operation | Deterministic checks first; LLM only advisory/exploratory and cached | Cost per run reported | planned |

## 6. Submission (ASG "What to submit")

| Item | Constraint | Status |
|---|---|---|
| Design document | ≤ 2 pages; covers agent direction, product architecture + simplifications, testing architecture + oracle, levels/categories, bugs, cost & flakiness, tools/models, next two weeks | planned |
| Video | ≤ 10 min; ~1 min live bug demo; own voice; architecture, agent orchestration, testing methods | planned (owner records) |

## 7. Simplifications (to go in the design document)

| Item | Simplification | Consequence |
|---|---|---|
| Identity | Name + organization + role join, no authentication (ASG explicitly allows) | A link holder can claim any name; mitigated by link secrecy and audit record |
| Drone ownership | All simulator drones visible to every incident | No per-incident drone selection |
| Telemetry namespace | Starter `/` socket stays unauthenticated | Telemetry readable on localhost; incident data still protected (FR-1.6 applies to incident data) |
| Participant live view (6.3 "view from inside") | Photos, not live participant video | No streaming from phones |
| Drone "what it is seeing" | Heading cone from yaw; no gimbal/FOV data in simulator | Approximate footprint |
| Drone requests (6.5) | Messages to the operator role; no drone control (PRD §4.2 non-goal) | Operator acts in Cockpit |
| Thermal | Not available (ASG) | — |
| Clock | Single host clock | Freshness skewed across machines; skew warning shown |
