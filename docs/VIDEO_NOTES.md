# Video notes: raw material for the walkthrough script

The brief's rules for the video: **at most 10 minutes**, a link anyone can open (unlisted YouTube, Loom or Drive), **your own voice** (no generated voice-over), and **about 1 minute of demo**: switch on one or two bugs and show the testing system catching them. Spend the rest explaining your architecture, how you used and orchestrated agents, and what you built for testing.

What they score: how you directed the agents · how well you understand what was built · your testing strategy on the hard areas (map, video, live data, multi-user) · the bugs you chose · your judgement · clear communication. **They do not read the code**, so say the important things out loud.

---

## 1. Suggested timing (about 9:30)

| Time | Section | Show on screen |
|---|---|---|
| 0:00–0:45 | What I built, in one breath | The app: map, people, drones, messages |
| 0:45–2:30 | How I directed the agent | `docs/IMPLEMENTATION_PLAN.md` milestones table, `docs/DECISIONS.md` headings |
| 2:30–4:00 | Product architecture | `docs/DESIGN.pdf` page 1, or the review page with "record verified" |
| 4:00–6:30 | The testing system and the hard areas | `qa/` folder, a report `index.html` |
| 6:30–7:45 | **Demo**: two bugs caught | Two terminals and the report |
| 7:45–9:00 | Blind trials: results told honestly | `docs/QA_REPORT.md` §6 |
| 9:00–9:30 | Limitations and the next two weeks | `docs/DESIGN.pdf` last section |

---

## 2. Opening (0:00–0:45)

- **Part A** is Live Incident Response, a "Google Meet for incidents" where the call is a live map. An operator opens an incident and shares a link. Anyone joins in seconds without an account, on a laptop or phone. Everyone sees the same drones, telemetry, video and people, each with an honest freshness label. They can message everyone, one person or a group, and draw marks on the map. When the owner ends the incident, live access stops and a read-only, tamper-evident record remains.
- **Part B** is a testing system that uses the product the way people do: several browsers, real clicks, network faults. It is **not told which bug is on**. It should say "healthy" when nothing is wrong, and every verdict comes with evidence.
- One-line thesis: *"The hard part is not driving the browser, it's knowing what correct means, so my test system keeps its own model of what must be true and measures the screen against the real world, not against the product's own state."*

---

## 3. How I directed the agent (0:45–2:30): the judgement part

**Structure before code.**
- Before any code, I reconciled the PRD with the brief and had the agent write an architecture, a testing strategy, a requirements-traceability table and an implementation plan.
- The plan has 8 milestones (M0–M7). Each one has an **exit gate that must be shown, not claimed**: evidence goes into `evidence/` and is never overwritten.
- Because the brief says they read the doc and watch the video rather than reviewing code, I protected the harness milestones (M4–M6) over product breadth.

**One milestone at a time, then I reviewed.** The agent got one milestone with acceptance criteria and stopped for my review. There were six owner reviews, and they changed the design:
- **Review 1:** replaced "gap detection with a global sequence" with a **per-connection chained cursor** (D17). Fixed the ending order, so the final "ended" event is written inside the same transaction before the status flips (D18).
- **Review 2:** M1 evidence showed that **ending an incident left drone telemetry flowing** to participants, because the page read telemetry from the starter's unauthenticated socket. Telemetry now goes through the authenticated incident socket and is revoked at the end (D22).
- **Review 3:** operator authentication. Keys are stored only as hashes on the server, never sent to the browser (D23). Evidence is per run and never overwritten (D24).
- **Reviews 4–6:** ownership and management rules (D26), M2 and M3 choices, and the QA milestone rules.

**Validate risky ideas before depending on them.** Gate G0 had to prove two things against the *untouched* starter before M2 relied on them: that I can read drone positions out of the Cesium map (9/9) and that I can tell frozen video from live (9/9).
- G0 also measured that the starter calls a frozen video "live" for up to 5.9 s and calls a 3 fps stream "live". That's why my product measures video freshness from presented frames.

**Rules I gave the agent:**
- never commit without asking; no secrets in the client or in logs;
- **never weaken an assertion to get green**;
- if the environment can't decide, say "inconclusive"; never guess;
- log every decision with its reason (`docs/DECISIONS.md`, D1–D36).

**Stories that show judgement.** Pick two.
1. **The map lag that wasn't the product (D31).** The map check failed with drones up to 30 m off during the offline scenario. Instead of loosening the check, we probed. The backend delivered on time to a plain Node client (p95 ≤ 13 ms), but the owner's browser got the same frames ~1.4 s late, and only while *another* context in the same Chromium was offline. Browser contexts sharing one Chromium are not independent devices. Fix: each actor gets its own browser process. Lag dropped to p95 58 ms and map error to 0 m, and **the strict 1 s budget was restored** (a looser 2 s had been approved on the assumption that the lag was real).
2. **The test found real product bugs.**
   - The browser-errors check caught a 400 from the telemetry socket reconnecting after the incident ended (fixed, D30).
   - The phone scenario at 390 px found three layout bugs (D34): banners overlapping the panel, a header forcing the page to 549 px on a 390 px screen, and **a checkbox chip covering the Send button, so a phone user couldn't send a message**.
   - The overflow check itself was too weak (it compared against `innerWidth`, which grows with an over-wide page), so I tightened it first.
3. **Chromium can't slow WebSockets (D35).** The network throttle slows HTTP but not WebSocket frames. I measured it rather than pretending, so S13 checks only what it can prove, and "label honest on one user's weak live link" is reported **not-implemented** rather than passed.
4. **The blind trials tested my test system** (section 7 below).

---

## 4. Product architecture (2:30–4:00)

- **The record is the system.**
  - Every change is an event in an **append-only SQLite log**, with a sequence number per incident.
  - Database triggers refuse UPDATE, DELETE and any write after "ended".
  - **Each event hashes the previous one**, so the review page can prove the record wasn't altered ("record verified").
- **Exactly-once delivery by construction.**
  - Each socket frame carries `{prev, event}`. The client applies it only if `prev` equals the last event it holds; otherwise it asks to resume from its cursor. So a missed or duplicated event is *detectable*, never silent.
  - Writes carry a client id, so a retry or double-click lands once.
  - The client keeps an **outbox**: what you send while offline is delivered once when you reconnect.
- **Privacy in one place.** One pure function decides who can see an event, and live fan-out, reconnect catch-up and history all use it. A direct message never reaches anyone else's socket.
- **Honest freshness.** Five states: live, delayed, stale, disconnected, unavailable. They are judged from **when the data was true at the source**, not when it arrived. That is what makes a delayed socket visible.

  | Source | Live up to | Stale after |
  |---|---|---|
  | Drone position | 2 s | 6 s |
  | Telemetry | 3 s | 8 s |
  | Video | 1.5 s since last new frame (and under 10 fps is "delayed") | 4 s |
  | Participant location | 15 s | 60 s |

  An older sample never replaces a newer one.
- **Access.**
  - Only an authenticated operator opens an incident; joining needs only the link.
  - A participant's token opens exactly one incident.
  - End, move and hand-over are owner-only.
  - Ending revokes everyone's live telemetry.
- **Simplifications:**
  - name-only join with a link secret;
  - single SQLite node;
  - simulated participant positions.
  - Not built: photo observations, drone-team requests, clock-offset correction, data saver, review time-scrubber, and the "stationary participant" flag.

---

## 5. The testing system and the hard areas (4:00–6:30): the most important section

**Independence.**
- `qa/` imports **nothing** from the product. It uses only browser pages, the public API, and the simulator's control API.
- The simulator plays **the real world**: it is the truth for where drones are.
- Expectations come from an **ExpectedModel** of the test's own actions, for example: *"I sent Meera a direct message, so Ravi must never receive it, and a late joiner must see every broadcast in order and nothing private."* The product's state is never the oracle.
- An isolation script fails if anything in `qa/` mentions the bug-injection mechanism or a bug id.

**Actors.**
- Several browser users (Asha the owner, Ravi, Meera, a late joiner "Hazmat Lead") with separate sessions.
- **Each browser's received WebSocket frames are tapped**, so privacy is checked *on the wire*, not just on screen.
- Eight lightweight API users add load.

**Hard area 1: map.**
- Pixels and screenshots can't tell you a drone is in the right place.
- A **map probe** reads the Cesium scene's entity positions and polygon vertices from the test side.
- A monitor compares every drone to the simulator's position, **in metres**: allowed error = speed × lag + 3 m. When the world is paused, the error must be ≤ 0.5 m.
- Marks are checked by their vertices, "in the same place for everyone".

**Hard area 2: video.**
- The label can say live while the picture is frozen.
- A **video sampler** reads the presented-frame counter (`requestVideoFrameCallback`) and a perceptual hash of the picture, then classifies the stream as live, slow, frozen or inconclusive.
- If the sampler itself was starved, it reports inconclusive, **never frozen**.
- *Honest note:* the video phase is **blocked** right now, because Docker's engine was down on my machine. The assertions are listed as blocked, unchanged, never counted as passed.

**Hard area 3: live data.** Three monitors run *during every scenario*, not just at checkpoints:
- drones are drawn where the simulator says;
- the drone card shows the **selected** drone's own status and battery;
- position time never goes backwards.

Freshness is tested with real faults from the starter's control API: socket delay (must not be "live" when 3.5 s behind), simulator offline, drops.

**Hard area 4: multi-user and recovery.**
- Exactly-once checks after going offline, after the server kicks everyone, and after reconnects are refused.
- Eight people posting at once.
- A late joiner.
- A participant going silent must stop looking live.
- **Every injected fault has a "did it take effect" check**: if the kick didn't actually cut the socket, the recovery check is inconclusive, not a free pass.
- Errors caused by the fault itself are excused only inside that fault's time window and only from the faulted service (D32).

**Five verdicts:**
- pass;
- fail;
- **inconclusive**: the environment couldn't decide, for example a page starved, measured by its own frame round-trip;
- **blocked**: a dependency is down;
- **not-implemented**.

Only "pass" counts as passing. A run is healthy only if everything that should run ran and held.

**Coverage across the three levels:**
- **Level 1:** join exactly once (S01), end and review (S09), phone 390 px, overflow and covered controls (S12).
- **Level 2:** API and unknown telemetry fields (S03, S10); map (S02 plus the monitor); telemetry monitors; delay (S11); video (S04, blocked).
- **Level 3:**
  - messages and privacy (S05), marks and revisions (S06), late join (S08), eight people (S15);
  - offline and kick (S07), refused reconnects (S07b), weak network (S13);
  - soak with memory and backend restart;
  - access control (S10), audit hash chain and attribution (S09);
  - accessibility names and 24 px touch targets (S12).
- More than 70 check ids in all, each naming the PRD requirement it protects.

**Cost and flakiness.**
- **No LLM calls during ordinary runs.** A run costs only local CPU and is deterministic. An LLM is better used *offline* to author new scenarios, promoted only if they pass on a healthy stack; that's in the two-week plan.
- Every wait is a poll with a deadline: 6 minutes per scenario, 5 seconds per monitor sample. Thresholds come from the PRD.
- "Can't tell" is never "fail".
- On an 8 GB laptop, a run is split into three phases (full, video, phone) so browsers don't starve each other.
- A crash-capturing stack runner records any unexpected process exit.

**Evidence per run** (`evidence/qa/runs/<time>/`):
- `summary.json`;
- `results.json`, with every check's requirement, expected, observed and log;
- an `index.html` report;
- screenshots and violation logs;
- a repro command.

---

## 6. The demo (6:30–7:45): runbook

Bugs to show: **`double-join`** (the brief's own example, frontend) and **`dm-leak`** (privacy, backend). Rehearsed result: caught in about 2 minutes.

**Before recording:**
- Make a fresh operator key (the old temp key file is gone): `npm run operator-key -w backend -- --org flytbase --id demo --expires <tomorrow>`. Put it in a file outside the repo as two lines, `OPERATOR_KEYS=<entry>` and `QA_OPERATOR_KEY=<key>`, and use that file as `opkey.env` below. Never show its contents on screen.
- Close Brave, Kiro and other heavy apps. The host has 8 GB, and starvation makes results inconclusive.

```bash
# 1. Switch the frontend bug on: edit frontend/public/injected.js to
#    window.__injected = ["double-join"];

# Terminal 1: start the stack with the backend bug on
set -a; . /path/to/opkey.env; set +a; unset QA_OPERATOR_KEY
INJECT_BUGS=dm-leak node scripts/run-stack.mjs

# Terminal 2: run the QA smoke suite (S01, S02, S05, S09 + map monitor)
set -a; . /path/to/opkey.env; set +a; unset OPERATOR_KEYS
npm run qa -w qa -- --suite smoke --seed 7
```

**What it printed in rehearsal** (point at these):
```
FAIL join.each-person-once-owner-view     expected [1,1,1], observed [1,2,1]   ← Ravi appears twice
FAIL join.each-person-once-record         expected 3, observed 4               ← the server record has 4 people for 3 joins
FAIL privacy.direct-never-reaches-others  expected false, observed true        ← Ravi's socket received Meera's direct message
verdict FAILING
```
Then open the printed `index.html`, which groups checks by scenario and requirement and shows expected, observed, screenshots and the log.

**Say:** *"The QA process was not told which bug is on. Its environment has the switches stripped out, and a script checks the QA code never mentions them. It found the bugs because what the user would see contradicts its model."*

**Afterwards:**
1. Create a file named `STOP` in the newest `evidence/stack-runs/<time>/` folder (it stops all services; Ctrl+C is unreliable on Windows).
2. Set `injected.js` back to `window.__injected = [];`.

**Optional: show healthy.** Start the stack without `INJECT_BUGS` and with `injected.js` empty, then run the same command. Rehearsed result: **HEALTHY, 26/26 pass**.

**If you're short on time**, show the existing evidence: bugged run `evidence/qa/runs/2026-11-29T22-47-33-969Z/index.html` and healthy run `evidence/qa/runs/2026-11-29T22-52-01-149Z/index.html`.

---

## 7. The bugs and the blind trials (7:45–9:00)

**Twelve bugs, each switchable on its own.** Backend bugs use the `INJECT_BUGS` env; frontend bugs use `public/injected.js`.

| Level | Bug (what a user would hit) | Check meant to catch it |
|---|---|---|
| 1 | A double-click on Join adds the same person twice | join.each-person-once (3 views) |
| 2 | The map moves a drone only every fifth update, so it lags where the drone really is | map monitor in metres, paused-world exact check |
| 2 | Frozen video keeps its "live" label | video.frozen-picture-never-live (**blocked**) |
| 2 | The drone card shows the *next* drone's status and battery | card monitor |
| 2 | A delayed older position replaces a newer one, so the drone jumps back | position time never goes back |
| 2 | Freshness measured from arrival, so delayed data looks live | never live when 3.5 s behind |
| 3 | One "place mark" action puts the mark on everyone's map twice | one action, one mark |
| 3 | Direct and group messages reach everyone | privacy on the wire, late-join privacy |
| 3 | After a dropped connection, what you missed never arrives | recovery exactly once (3 checks) |
| 3 | A change to a mark is credited to its creator, not to who changed it | attribution in marks and review |
| 3 | Ending the incident leaves drone data flowing | live data stops for everyone |
| 3 | A participant's session also opens other incidents | other incident refused (read and write) |

**How the blind trials work.** `scripts/blind-trial.mjs`:
1. seals a shuffled plan (seed 2911) of single-bug trials plus healthy trials;
2. restarts the stack with the sealed switches for each trial;
3. runs the unchanged QA system with the switches stripped from its environment;
4. only afterwards unseals and scores: detected, **detected by the check meant for that bug**, and false positives.

**Round 1: the trials tested my test system.**
- 6/11 caught by the intended check, and **both healthy runs failed** (false positives).
- I traced each miss and false positive before changing anything:
  - **A fault that did nothing:** the starter's kick and refuse faults didn't touch participants' incident sockets, so "recovery" checks passed without their condition. Fix: the faults cover the incident sockets, and every fault now has a "took effect" check.
  - **"Could not read" scored as fail.** The page was slow, and a null was compared as a value. Fix: no reading means inconclusive.
  - **A race at the moment the world pauses.**
  - **Two injections that never reached a user.** The double-join was still stopped by a second guard. I validated both injections with a script before round 2.
  - **A partial report that read as healthy.** Fix: reports are "incomplete" until the run finishes, and incomplete is never healthy.
- The headline was 9/11 "detected", but 3 of those came only from the false failure. I report **6/11** as the fair figure.

**Round 2: same sealed plan, corrected harness.**
- Claude Code's runner stopped it after 9 of 13 trials because the laptop ran out of memory.
- **Every trial whose scenario actually ran caught its bug with the intended check: 4/4** (cross-incident token, double join, freshness from arrival, resume ignoring the cursor). Two of those were round-1 misses, so the fixes are confirmed.
- **The healthy trial had no false failure.** It was inconclusive, not a clean pass.
- **4 bug trials were decided by memory starvation, not by the product.** I count them as undecided, not detected, even though the runner's raw score says 7/8.
- Round 2 also exposed a **vacuous pass**: a late-join privacy check passed because nothing private had been sent yet. It is now inconclusive in that case.

**Round 3 (16 Dec): same harness, video bug added to the plan.**
- Stopped again for low memory, this time after 10 of 14 trials.
- **8 of 9 bugs caught by the intended check, across all three levels:** history attribution, cross-incident token, double join, out-of-order position, double mark, stale map, resume ignoring the cursor and DM leak. Two of those had never been decided before: out-of-order (the QA process crashed in round 1) and double mark (the injection never reached a user in round 1). Neither ran in round 2.
- **The healthy trial was healthy** in every phase that could run. No false positive.
- **The vacuous-pass fix is confirmed:** with a DM now sent, `dm-leak` fails all three privacy checks.
- **Still honest gaps:**
  - "ending leaves telemetry flowing" is undecided in all three rounds, because S09 starves;
  - two false failures appeared under memory pressure (a silent participant read live; one map sample 0.7 m outside its bound). I count them as harness flakiness, not detections.

**The point to make:** *"I treat my test system as a product with its own bugs. Blind trials are how I measure it. In round 2 I reported 4/4 decided plus 4 undecided rather than a flattering 7/8. In round 3, I count 8/9 rather than the runner's 9/9."*

---

## 8. Limitations and the next two weeks (9:00–9:30)

**Now:**
- **The video phase is blocked**, because Docker's engine was down. S04 and the frozen-video trial have not run.
- **8 GB host:** late scenarios starve, so some trials are inconclusive.
- **One user's weak live link** cannot be emulated in Chromium.
- **Runtime:** trials ran on Node 24, which has a known native crash; the project targets Node 20.

**Next two weeks:**
1. Run trials on a 16 GB CI runner with video; require 10 green runs in a row and measure the flake rate.
2. Add a WebSocket degradation proxy for each actor.
3. Add **seeded exploration**: random interleavings of user actions checked against the same model and monitors. This catches "two features that each work but fail together".
4. Add an **LLM scenario author**, mutation-guided from the bug catalogue. It writes deterministic tests that are kept only if green on a healthy stack, so models add coverage without adding per-run cost or flakiness.
5. Add an axe-core accessibility audit.
6. Build the open product items (stationary flag, photos, drone-team requests, time-scrubber).

---

## 9. Numbers cheat sheet

**Milestone gates:**
- G0: map probe 9/9 and video 9/9.
- M1 28/28; M2 browser gate 27/27 and video gate 10/10; M3 38/38.
- Operator auth 16/16; telemetry revocation 7/7; persistence 10/10.

**Final unit tests:** all green, and the type check is clean.

| Suite | Passed |
|---|---|
| Backend | 63 |
| Simulator and protocol | 14 + 8 |
| Frontend | 37 |
| QA | 18 |

**QA system:**
- 15 scenarios plus soak; 3 continuous monitors; more than 70 check ids; 5 verdicts.
- 12 bugs: 5 backend, 7 frontend.

**Product defects the QA found and fixed:** 4 (one end-of-incident 400, three phone layout).

**Measurements:**
- Shared-browser lag: ~1.4 s, down to p95 58 ms with one browser process per actor.
- Map tolerance: speed × lag + 3 m while moving, ≤ 0.5 m when the world is paused.

**Blind trials:**
- Round 1: 6/11 by intended check, 2/2 false positives, which led to fixes.
- Round 2 (partial): 4/4 where decided, 0 false failures, 4 undecided because of starvation.
- Round 3 (partial, 10/14): 8/9 by intended check, healthy trial healthy, 1 undecided (ending), 2 false failures under memory pressure.
- Healthy runs, 16 Dec: full 66 pass (+2 not built), phone 6/6, smoke 26/26.

**Smoke demo:**
- bugged run → FAILING, catching both bugs, in about 2 minutes;
- healthy run → HEALTHY, 26/26.

**Tools:**
- **Claude Code (Claude Opus):** planning, building, harness, analysis.
- **ChatGPT:** only to discuss the assignment up front.
- **Stack:** Playwright as a library (Chromium), CDP, Vitest, TypeScript, socket.io, Cesium, better-sqlite3, MediaMTX.

---

## 10. Phrases to use, and claims to avoid

**Use:**
- "shown, not claimed";
- "the simulator is the real world";
- "the test keeps its own model";
- "checked on the wire";
- "in metres, not pixels";
- "inconclusive is not a pass";
- "I fixed the rig, not the assertion".

**Avoid:**
- "100% detection";
- "the video works", since it was not run in the final rounds;
- "all tests pass" without saying which: unit tests are all green, but the blind-trial results are mixed and you should say so.

**If you mention agents:** this was one main agent, Claude Code, directed milestone by milestone with reviews. The plan *proposed* parallel subagents with disjoint file ownership. Only claim you used them if you actually did.
