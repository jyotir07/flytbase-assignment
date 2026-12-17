# FlytBase assignment: submission checklist and plan

Dec 16, 2026 · @Jyotiraditya Singh

## Where things stand

The product, the QA system and a 2-page design doc exist; the video does not, and the video category of testing has never run. Evaluators read only the design doc and watch the video, so those two items decide the score.

| Area | State | Evidence |
| --- | --- | --- |
| Product (PRD §7.1 to §7.5, §8) | Built in M1 to M3 | `evidence/m1`, `m2`, `m3` gate runs |
| QA system (`qa/`) | S01 to S15, monitors, five verdicts, HTML reports | `evidence/qa/runs/` |
| Injected bugs | 12 switchable bugs, isolation check | `docs/QA_REPORT.md` |
| Blind trials | Round 3 (16 Dec): 10 of 14 trials ran; 8 of 9 bugs caught by the intended check, healthy trial clean, 1 undecided, 2 false failures under memory pressure | `evidence/blind-trials/2026-12-16T14-23-36-622Z/` |
| Healthy runs | Full, phone and smoke all HEALTHY (16 Dec) | `evidence/qa/runs/2026-12-16T*` |
| Video testing (S04, `frozen-video-live`) | Never run: Docker engine still returns HTTP 500 | QA\_REPORT §7 |
| Design doc | `docs/DESIGN.pdf`, 2 pages, re-exported 16 Dec with round 3 | Still says video is blocked |
| Video walkthrough | Not recorded; notes only (`docs/VIDEO_NOTES.md`, uncommitted) | — |
| Git | All work on `m3/prog`; `main` is still at M1 | — |

Open question: the brief gives a 2-day window, and the work dates from 27 to 30 Nov 2026. Confirm the actual submission deadline before choosing how much of the plan below to do.

## Must do before submitting

Six items. Without the first two, the submission is incomplete; the next four protect claims evaluators will check in the doc and the video.

- [ ] **Record the video walkthrough (10 minutes or less), in your own voice, at a link anyone can open.**
    Unlisted YouTube, Loom or Google Drive. About 1 minute of live demo (one or two bugs switched on and caught), the rest on architecture, how you directed agents and the testing approach. Script in the video plan below.
- [x] **Have the design doc as a PDF or a public link, 2 pages or less, matching the final results.**
    Done for current results on 16 Dec: round 3 is in `docs/DESIGN.md`, and the PDF is re-exported (2 pages, same look). If the video phase runs later, update the video lines and re-export with `scripts/design_html.py` + `scripts/print_pdf.mjs` (commands at the top of `design_html.py`), or ask Claude to.
- [ ] **Get Docker running and run the video phase once (S04).**
    "Video and media" is a Level 2 category the brief names as a hard area, and the doc currently says it is blocked. One healthy video run plus one run under the control panel's `video-freeze` fault is enough to claim it.
- [x] **Get one clean healthy run of the full suite.**
    Done 16 Dec: full HEALTHY (66 pass, 2 not-implemented), phone HEALTHY (6/6), smoke HEALTHY (26/26). Video phase still blocked. See the progress log.
- [x] **Rehearse the demo bugs live.**
    Automated rehearsal done 16 Dec: `double-join` + `dm-leak` → FAILING in about 2 min, caught by the intended checks. You still need one timed run-through yourself while recording.
- [ ] **Decide what evaluators will see in git, then merge.**
    `main` is at M1. Merge `m3/prog` into `main` (or name the branch in the submission), and commit `docs/VIDEO_NOTES.md` or leave it out on purpose. Check that no operator key or `.env` is committed.

## Brownie points (optional)

Ranked by how much each moves the evaluation criteria (testing strategy, bug choice, judgement, communication) per hour spent. Effort figures are my estimates.

| # | Item | Why it scores | Effort |
| --- | --- | --- | --- |
| 1 | Run the `frozen-video-live` blind trial | Shows the frame-progress video check catching a frozen picture labelled "live", the brief's exact example | 1 h, after Docker works |
| 2 | ~~Re-run blind trials on a quiet machine~~ Mostly done 16 Dec (round 3, 10 of 14). Still open: T11–T14 | Turns "4 of 8 decided by starvation" into a clean detection matrix; re-tests the vacuous-pass and null-read fixes | 2 to 3 h |
| 3 | Show one environment fault from the control panel caught live in the video | The brief counts dropped telemetry, socket disconnects and frozen video as scenarios | Included in the video, 0 extra |
| 4 | A one-page summary of the detection matrix in the HTML report or README | Evaluators skim; one table of bug, level, intended check, result and link reads well on camera | 1 h |
| 5 | 5 healthy runs in a row, flake rate recorded | Backs the "no false alarms" claim with a number instead of a promise | 2 h (unattended) |
| 6 | A small agent skill or prompt file for the harness (for example `.claude/skills/run-qa`) | The brief lists "skills you gave your agents" under testing strategy | 1 h |
| 7 | Commit an agent log (`docs/AGENT_LOG.md`, already planned in IMPLEMENTATION\_PLAN) | Direct evidence for "how you directed the agents" | 1 h from git history and DECISIONS |
| 8 | A short LLM judge for one hard check (for example a screenshot of the drone card judged against the expected drone) | Shows judging by meaning, which the brief stresses; currently listed as not built | 3 to 4 h, skip if short on time |

Skip new product features (photos, time scrubber, data saver). Evaluators do not review code, and these are already recorded as simplifications.

## Plan to finish the leftover work

About 8 to 10 hours for the must-dos, in this order: environment, then the video test phase, then trials, then documents, then recording last, so the video shows final numbers. Times are estimates.

1. **Prepare the machine (30 min).** Reboot, close other apps (the 8 GB host starved pages in round 2), start Docker Desktop with WSL2, and free at least 15 GB of disk. Run `docker compose up --build -d`, then `curl localhost:4000/api/health` until it shows `simulator: connected` and `video: up`.
2. **Baseline checks (20 min).** `npm run typecheck && npm test`, then `node scripts/check-qa-isolation.mjs`. Fix anything red before going further.
3. **Video phase (1 to 2 h).** Run `npm run qa -w qa -- --suite video` with no bug on: expect S04 to pass. Then apply `video-freeze` from the control panel and confirm the frozen check fires. Then run with `frozen-video-live` switched on and confirm it fails S04. If WebRTC fails in headless Chromium, record it as an environment limit, not a pass.
4. **Clean healthy run (1 h).** Run all three phases (full, video, phone) with no bugs. A healthy verdict here is the evidence for "no false alarms".
5. **Finish the blind trials (2 to 3 h, unattended).** Re-run `scripts/blind-trial.mjs` with seed 2911 so the plan matches rounds 1 and 2, now including `frozen-video-live`. If memory still runs out, run trials in smaller batches rather than accepting starved verdicts.
6. **Update the documents (1 to 1.5 h).** Put the new numbers into `docs/QA_REPORT.md` §6 and §7, and into the results and coverage table of `docs/DESIGN.md` (remove "blocked" where it no longer applies). The "Tools and models" section is already filled in. Re-export `docs/DESIGN.pdf` and check it is still 2 pages.
7. **Git (15 min).** Commit the evidence and doc updates on `m3/prog`, merge to `main`, push, and check the repo on GitHub as a stranger would see it.
8. **Rehearse and record the video (2 h).** Rehearse once with a timer, then record. Script in the next section.
9. **Submit.** Upload the video as unlisted, test the link in a private browser window, and submit the PDF and the link on the portal.

If time is short: steps 1 to 4, 6, 8 and 9 are the minimum. Step 5 can become "rounds 1 and 2 as recorded", stated honestly in the doc.

## Video walkthrough plan

A 9:30 run, based on the timing already in `docs/VIDEO_NOTES.md` §1, leaving 30 seconds of slack under the 10-minute cap. Talk about decisions and reasons; the screen only supports what you say.

| Time | Segment | On screen | Point to land |
| --- | --- | --- | --- |
| 0:00–0:45 | What I built | Cockpit with two browser windows joined to one incident | A live map shared by everyone, plus a QA system that is never told what is broken |
| 0:45–2:30 | How I directed the agents | IMPLEMENTATION\_PLAN milestones table, DECISIONS headings | Milestones with "shown, not claimed" gates, the G0 validation gate, and review changes (D17, D22, D23) |
| 2:30–4:00 | Product architecture | DESIGN.pdf page 1, review page showing "record verified" | Append-only hash-chained log, exactly-once delivery, freshness from source time |
| 4:00–6:30 | Testing system and hard areas | `qa/` folder, a report `index.html` | ExpectedModel independent of the product; map checked in metres with a probe; video by frame progress; privacy checked on the wire; five verdicts |
| 6:30–7:45 | Demo | Two terminals and the report | `double-join` and `dm-leak` switched on, both caught with evidence |
| 7:45–9:00 | Blind trials, told honestly | QA\_REPORT §6, or the new matrix | Round 1 misses and why, the fixes, and what the final round shows |
| 9:00–9:30 | Limits and next two weeks | DESIGN.pdf last section | LLM scenario author, per-actor network degradation, bigger host |

**Demo timing.** The rehearsed smoke run takes about 2 minutes, longer than its 1:15 slot. Start the run before the segment, or speed up the waiting part and say that you did. Never cut away from the failing result itself.

**Recording setup.**

- Use OBS or Loom at 1080p. Use your own voice and a headset mic; the brief rejects generated voice-overs.
- Before recording, start the stack and open every tab and terminal. Make the browser and terminal font larger.
- Record each segment separately and stitch them; this saves re-recording everything after one mistake.
- Check that no operator key, `.env` value or personal email is on screen.
- Upload as unlisted and open the link in a private window before submitting.

**If the video phase now works,** replace the `dm-leak` demo with `frozen-video-live`, or show a `video-freeze` from the control panel caught live. Video is the hard area the brief singles out.

## Progress log

Work done without you, newest first. Every run used a throwaway operator key (expires 17 Dec) kept outside the repo, and the stack in Node mode (Node 24, video server down).

| Date | What | Result | Evidence |
| --- | --- | --- | --- |
| 16 Dec | Updated `docs/VIDEO_NOTES.md` §7 and §9 with round 3 and the healthy runs, so the video quotes current numbers | — | — |
| 16 Dec | Re-exported `docs/DESIGN.pdf` | 2 pages, same look (Chromium print, A4, Segoe UI). Builder scripts copied into `scripts/design_html.py` and `scripts/print_pdf.mjs`, tested from the repo (2 pages) | `docs/DESIGN.pdf` |
| 16 Dec | Wrote round 3 into `docs/DESIGN.md` (results) and `docs/QA_REPORT.md` (new round 3 section with a per-trial reading) | — | — |
| 16 Dec | Blind trials round 3, seed 2911, 14 trials sealed (adds `frozen-video-live`) | Stopped by Claude Code for low memory during T11. Scored the 10 completed trials with the runner's unchanged rules: runner says 9/9; fair reading 8/9 by the intended check (T04 `end-keeps-telemetry` undecided, S09 starved); healthy trial clean; 2 false failures under memory pressure (T04 silent participant, T10 one map sample 0.7 m over) | `evidence/blind-trials/2026-12-16T14-23-36-622Z/matrix-partial.md` |
| 16 Dec | Demo rehearsal: `double-join` + `dm-leak`, smoke suite, seed 7 | FAILING, 6 fail / 20 pass: duplicate participant in both views and the record (3 joins, 4 people); Ravi's socket received Meera's direct message. Bugs switched off afterwards | `evidence/qa/runs/2026-12-16T14-21-06-807Z/index.html` |
| 16 Dec | Healthy phone suite (S12) | HEALTHY, 6/6 | `evidence/qa/runs/2026-12-16T14-20-16-136Z/index.html` |
| 16 Dec | Healthy full suite, seed 1612 | HEALTHY, 66 pass + 2 not-implemented (stationary flag; one actor's weak link), about 5 min | `evidence/qa/runs/2026-12-16T14-11-02-469Z/index.html` |
| 16 Dec | Healthy smoke suite, seed 1612 | HEALTHY, 26/26 | `evidence/qa/runs/2026-12-16T14-08-57-250Z/index.html` |
| 16 Dec | Baseline checks | Typecheck passes (product + `qa`), 122 product unit tests and 18 QA tests pass, isolation check passes | terminal only |
| 16 Dec | Fixed the demo runbook in `docs/VIDEO_NOTES.md` §6 | The temp key file it pointed to was gone; it now says how to make a fresh key | — |
| 16 Dec | Docker check | Blocked: Docker Desktop processes run, but the engine answers HTTP 500. Needs a restart by you | — |

## Final pre-submit checklist

Tick these in the last 30 minutes, just before you press submit.

- [ ] Design PDF is 2 pages or less and covers all 8 topics the brief lists: build structure and agents, product architecture and simplifications, QA architecture and the oracle, levels and categories, bugs, cost and flakiness, tools and models, the next two weeks.
- [x] The "Tools and models" section of the design doc is filled in.
- [ ] Every number in the doc matches the video and `docs/QA_REPORT.md`.
- [ ] The video is 10:00 or shorter, in your own voice, with about 1 minute of demo.
- [ ] The video link opens in a private window while logged out.
- [ ] If the design doc is a link rather than a PDF, it also opens while logged out.
- [ ] `main` on GitHub has the final code, docs and evidence; no secrets or `.env` are committed.
- [ ] Both items are submitted on the assignment portal.
