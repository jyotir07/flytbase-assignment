# QA report — M4–M6 handoff

This document covers what the independent QA system checks, how to run it, what it found, and how well it detects injected defects that it is not told about. Every number below comes from evidence in `evidence/`. Nothing is estimated.

## 1. How to run it

```
# stack (operator key hash only in the environment, never in the repo)
OPERATOR_KEYS=<id:org:sha256> node scripts/run-stack.mjs

# one complete QA run = three phases against the same product
QA_OPERATOR_KEY=<key> npm run qa -w qa -- --suite full  --seed N   # all multi-user scenarios
QA_OPERATOR_KEY=<key> npm run qa -w qa -- --suite video --seed N   # S04 (needs the video server)
QA_OPERATOR_KEY=<key> npm run qa -w qa -- --suite phone --seed N   # S12 phone + accessibility
QA_OPERATOR_KEY=<key> npm run qa -w qa -- --suite soak --minutes 20

# blind trials (operator side; the QA system never sees the plan)
QA_OPERATOR_KEY=<key> OPERATOR_KEYS=<entry> node scripts/blind-trial.mjs --healthy 2 --seed 2911
node scripts/check-qa-isolation.mjs        # fails if qa/ mentions the injection mechanism or any bug id
```

**Two-minute demo (smoke suite: S01, S02, S05, S09 and the map monitor).**
- Healthy: `evidence/qa/runs/2026-11-29T22-52-01-149Z`, **HEALTHY, 26/26 pass**.
- `double-join` in `frontend/public/injected.js` plus `INJECT_BUGS=dm-leak`: `evidence/qa/runs/2026-11-29T22-47-33-969Z`, **FAILING**.
  - `join.each-person-once-*` (Ravi twice; the record has 4 people for 3 joins);
  - `privacy.direct-never-reaches-others` (Ravi's socket received Meera's direct message).

That bugged run also showed a smoke-only false failure: the S09 attribution check ran with no mark revised. The check is now emitted only after a revision, and the smoke monitor finishes after S05 so it collects its 20 samples.

Each run writes `evidence/qa/runs/<time>/` containing `summary.json`, `results.json` (every check, its requirement, expected, observed, and a log) and `index.html`, plus screenshots and violation logs.

## 2. Verdicts

| Verdict | Meaning |
|---|---|
| pass | Checked, and the requirement held. |
| fail | Checked, and the requirement was violated, with evidence. |
| inconclusive | Could not be decided: the host starved the page (measured by frame round-trip), the precondition did not happen (for example, the fault did not take effect), or no reading was possible. Never counted as passed. |
| blocked | A dependency is unavailable (video server down). The assertion is listed with its expectation unchanged. Never counted as passed. |
| not-implemented | The feature or the test capability does not exist yet (stationary flag; one actor's degraded live link). |

A run is **healthy** only if every check that should run ran and held, and the run completed. The trial verdict combines the three phases, most severe first: failing > no-report > inconclusive > blocked > healthy.

## 3. What is covered

S01–S15, the soak suite and three continuous monitors: more than 70 distinct check ids, each naming the PRD requirement it protects. The full list, with each verdict, is in any `results.json`. Summary by area:
- **Lifecycle and access:** join exactly once despite a double-click, reload keeps one identity, owner-only controls, operator-only creation, other-incident and after-end refusals.
- **Shared picture:** participants, incident and drones at their true positions, measured in metres with a Cesium probe; heading cone; drone card shows its own drone's data; unknown or unreported telemetry handled.
- **Freshness:** never live when 3.5 s behind or with the simulator offline; never goes back in time; a silent participant stops looking live.
- **Communication:** urgent, direct, group; delivered vs acknowledged; privacy on the wire; message text is never markup.
- **Marks and history:** one action makes one mark, in the same place for everyone; revisions credited to whoever made them; verified read-only record; late joiner sees everything shared and nothing private, in order.
- **Recovery and reliability:** offline and queued messages arrive exactly once; server kick; refused reconnects (with checks that each fault really took effect); weak network; eight people posting at once; soak.
- **Phone and accessibility:** no overflow at 390 px, core actions usable, controls named, touch targets of at least 24 px.
- **Video:** live, frozen never labelled live, and recovery. **Blocked**: the Docker engine is unavailable on the development host.

## 4. What the QA system found in the product (all fixed and verified)

| Found by | Defect | Fix |
|---|---|---|
| browser-errors check (S09) | The telemetry socket reconnected after the incident ended, producing a 400 | D30 |
| S12 phone | Banner row missing on phones; banners overlapped the panel | D34 |
| S12 phone (after a stricter assertion) | Header forced the page to 549 px on a 390 px screen | D34 |
| S12 phone | A checkbox chip covered the Send button: a phone user could not send | D34 |

## 5. What the blind trials found in the QA system itself

Round 1 did not count as a clean measurement. It exposed harness defects: a fault that did nothing, "could not read" scored as fail, a race at the moment the world pauses, tab-dependent reads, partial reports that read as healthy, and two injections that never reached a user. All are described in D36 and were fixed before round 2. Both rounds are kept.

## 6. Blind trial results

Both rounds use the same sealed plan (seed 2911): 11 single-bug trials and 2 healthy trials in the same shuffled order. Each trial runs the unchanged QA system against a freshly started stack. `frozen-video-live` is excluded from both rounds because it needs the video phase, which is blocked.

### Round 1: harness v1 (`evidence/blind-trials/2026-11-29T18-02-18-303Z-round1-harness-v1/matrix.md`)

- Detected: **9/11**. Detected by the intended check: **6/11**.
- Healthy trials healthy: **0/2**. Both were false positives:
  - T02: S14 scored "could not read" as fail;
  - T10: a map race at the moment the world pauses.
- The intended check fired for cross-incident-token, freshness-receive-time, dm-leak, stale-map-position, history-attribution and telemetry-misattribution.
- **Not detected by the intended check:**
  - end-keeps-telemetry: S09 starved;
  - double-join and double-mark: the injections never reached a user, found and fixed with `scripts/validate-injection.ts`;
  - resume-ignores-cursor: the fault did nothing, because the kick missed `/incident`;
  - out-of-order-accepted: the QA process crashed with `0xC0000409`.
- Several "detections" came only from the S14 false failure, so the 9/11 overstates the harness. The fair figure for round 1 is 6/11.

### Round 2: corrected harness, partial (`evidence/blind-trials/2026-11-29T20-08-52-264Z/matrix-partial.md`)

Claude Code stopped the runner for low system memory after T09, so T10–T13 did not run: healthy, out-of-order-accepted, double-mark and telemetry-misattribution. The nine completed trials were scored with the runner's unchanged rules.

| Trial | Injected | Caught by the intended check? | Comment |
|---|---|---|---|
| T01 | end-keeps-telemetry | not decided | S09 starved; the end check never ran. Trial inconclusive. |
| T02 | none (healthy) | — | **No false failure**; inconclusive because S09 and S14 starved (round 1: false positive) |
| T03 | cross-incident-token | **yes** | access.other-incident-refused and access.other-incident-write-refused |
| T04 | double-join | **yes** (fixed injection) | All three join.each-person-once checks; knock-on failures are real consequences of the duplicate |
| T05 | freshness-receive-time | **yes** | freshness.never-live-when-3.5s-behind and simulator-offline |
| T06 | dm-leak | **no** | S05 starved before sending the direct message. The late-join privacy checks then **passed vacuously**, with nothing private to leak (see below) |
| T07 | stale-map-position | not decided | Run starved and killed at 30 min; the map checks never ran; its one failure is a null read |
| T08 | history-attribution | not decided | Starved; S06 never ran. Its five failures are starvation side effects, not detections |
| T09 | resume-ignores-cursor | **yes** (fixed fault) | recovery.after-refused-reconnects-arrives-once |

**Fair reading of round 2.**
- **Where the intended scenario actually ran, it caught the bug: 4/4** (T03, T04, T05, T09). Two of those were missed in round 1, so the double-join and fault fixes are confirmed.
- **Four of eight bug trials were decided by host starvation, not by the product:** T01, T06, T07 and T08. On paper the runner scores 7/8 detected, but three of those "detections" are starvation failures. I do not count them.
- **The one healthy trial gave no false failure**, but it was not a clean healthy pass either (inconclusive).

**Harness defects this round exposed, now fixed (unit-tested and type-checked, not yet re-trialled):**
1. **Vacuous pass.** `latejoin.sees-nothing-private` and `latejoin.private-never-on-wire` pass when no private message was ever sent. They are now inconclusive unless the ExpectedModel holds at least one private message.
2. **Null read scored as fail.** `silent.location-live-while-reporting` and `recovery.delivery-completes` still score a null reading as fail. This is the defect already fixed in round 1 for `silent.location-stops-looking-live`. Both checks now report an unreadable value as inconclusive.

**Reproducibility.** The same sealed plan (seed 2911) gave the same verdict, through the same intended checks, for both trials whose scenarios completed in both rounds: T03 and T05. Every other difference traces either to the round-1 fixes (T04, T09) or to starvation (T01, T06, T07, T08).

### Round 3: same harness, 16 Dec, partial (`evidence/blind-trials/2026-12-16T14-23-36-622Z/matrix-partial.md`)

The plan uses seed 2911 and now includes `frozen-video-live`, so it has 14 trials and a different order from rounds 1 and 2. Claude Code stopped the runner for low system memory during T11. T11–T14 never ran: one healthy trial, `frozen-video-live`, `telemetry-misattribution` and `freshness-receive-time`. The code was the committed `m3/prog` head, with no uncommitted changes to the product, `qa/` or `scripts/`. The 10 completed trials were scored with the runner's unchanged rules (the scoring code copied as is, limited to the completed trials).

| Trial | Injected | Caught by the intended check? | Comment |
|---|---|---|---|
| T01 | history-attribution | **yes** | mark.change-credited-to-who-made-it and review.changes-credited-to-who-made-them |
| T02 | none (healthy) | — | **Healthy in every runnable phase** (full and phone healthy; video blocked) |
| T03 | cross-incident-token | **yes** | Both access checks |
| T04 | end-keeps-telemetry | not decided | S09 starved again (a 120 s click timeout), so the end check never ran. The runner scores the trial "detected", but its failures are a false failure (below) and a socket 400 during S09. I do not count it |
| T05 | double-join | **yes** | All three join checks; the reload and delivery failures are consequences of the duplicate |
| T06 | out-of-order-accepted | **yes** | telemetry.position-time-never-goes-back (crashed the QA process in round 1, did not run in round 2) |
| T07 | double-mark | **yes** | mark.one-action-one-mark (did not run in round 2) |
| T08 | stale-map-position | **yes** | Both map checks (starved in round 2) |
| T09 | resume-ignores-cursor | **yes** | Two recovery checks |
| T10 | dm-leak | **yes** | All three privacy checks; plus one map false failure (below) |

**Fair reading.**
- **Intended check fired: 8 of 9 bug trials**, spanning Level 1 (double-join), Level 2 (stale map, out-of-order) and Level 3 (the rest). The ninth, T04, is undecided, not detected.
- **Healthy: 1 of 1 completed healthy trials was healthy** where it could run. No false positive.
- **The round-2 vacuous-pass fix is confirmed.** In T10, `latejoin.sees-nothing-private` and `latejoin.private-never-on-wire` fail as they should, because a private message now exists to leak.
- **Two false failures under memory pressure.**
  - T04: `silent.location-stops-looking-live` read "live" in S14, before the incident ended, so the injected bug cannot have caused it.
  - T10: `map.drones-where-the-simulator-says` had 1 violation in 92 samples, 15 m against an allowed 14.3 m, with 3 samples skipped as starved.
  - Neither appeared in the healthy trial or in the healthy runs below. Both are open harness flakiness: a starvation-aware margin for the map monitor and a starvation check for S14 are the next fixes.
- **`end-keeps-telemetry` has never been decided in three rounds.** S09 runs last and starves on this host, so this is the clearest case for a bigger runner.

**Healthy runs on the same day (no bugs; stack in Node mode, video server down):**
- full: `evidence/qa/runs/2026-12-16T14-11-02-469Z`, HEALTHY, 66 pass and 2 not-implemented;
- phone: `evidence/qa/runs/2026-12-16T14-20-16-136Z`, HEALTHY, 6/6;
- smoke: `evidence/qa/runs/2026-12-16T14-08-57-250Z`, HEALTHY, 26/26.

Demo rehearsal (`double-join` + `dm-leak`, smoke, seed 7): `evidence/qa/runs/2026-12-16T14-21-06-807Z`, FAILING, 6 fail and 20 pass. The join and privacy checks fired as intended.

## 7. Limitations (honest)

- **Host capacity.** The development host has 8 GB of RAM, with other applications holding about 4–5 GB. Late in a run, pages starve (frame round-trips of 10 s, 200–500 MB free). The harness then reports *inconclusive (environment)* rather than failing. On this host that hides S09 (end and review), and with it the `end-keeps-telemetry` bug.
- **Video phase blocked.** S04 and the end-to-end check of the fault exemption have not run. `frozen-video-live` is not trialled.
- **One actor's weak live link** is not implemented (D35). It is covered for everyone by S11.
- **Runtime.** Trials ran on Node 24. A QA process died once with `0xC0000409` (round 1, T12), the known Node 24 fail-fast crash (D29). The project targets Node 20, where the backend suite passed 3/3 this round.
- **Reporting gap.** A scenario that aborts writes its report only when a later scenario succeeds. The trial runner kills a QA phase after 30 minutes. A phase killed while starved can therefore leave an incomplete report. That report is marked `complete:false` and scored inconclusive, never healthy.
- **Not built:** seeded exploration, an axe-core audit, the LLM scenario author, and a 10× consecutive-green streak.
