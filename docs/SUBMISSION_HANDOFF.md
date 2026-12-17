# Submission handoff

Submit **two items** through the assignment portal (the link is in the email). Both are required, and nothing else is sent. Evaluators read the design doc and watch the video. They do not review the code.

| # | Item | File / link | Status |
|---|---|---|---|
| 1 | Design document: PDF, **2 pages at most** | `docs/DESIGN.pdf` (source: `docs/DESIGN.md`) | Ready: 2 pages, results through blind-trial round 3 (16 Dec) |
| 2 | Video walkthrough: **10 min at most**, a link anyone can open, your own voice | Unlisted YouTube / Loom / Drive: `<link>` | Not recorded |

Portal fields to fill in: the design doc (PDF upload or public link) and the video link.

---

## 1. Design document: what it covers

The brief asks for eight topics. Each one maps to a section of `docs/DESIGN.md`:

| Brief asks for | Section in DESIGN | What it says |
|---|---|---|
| How the build was structured and the agents directed | *How the build was structured and the agents directed* | Requirements before code. 8 milestones (M0–M7), each with a gate that is "shown, not claimed" and saves evidence. 6 owner reviews changed the design (D17, D18, D22, D23). G0 checked the risky probes against the untouched starter (map 9/9, video 9/9). The agent's guardrails: never weaken an assertion, report inconclusive instead of guessing, log every decision. |
| Product architecture and main simplifications | *Part A* | Append-only, hash-chained SQLite event log, with triggers that refuse edits. `{prev, event}` frames for exactly-once delivery, idempotent writes and an offline outbox. One visibility function decides who sees what. Five freshness states judged from source time. Hashed operator keys; ending an incident revokes telemetry. Simplifications: name-only join, a single SQLite node, simulated participant positions; a list of features not built. |
| Testing system architecture and how it decides what is correct | *Part B* | `qa/` imports nothing from the product. The simulator is the truth. Expectations come from an ExpectedModel of the harness's own actions. Privacy is checked on the wire. The Cesium probe measures the map in metres, and the video sampler counts frames and hashes the picture. 3 monitors run during every scenario. Five verdicts. Every fault has a "took effect" check. |
| Levels and categories covered | *Coverage by level* table | Levels 1–3 mapped to scenarios S01–S15 plus soak; more than 70 check ids, each naming the requirement it protects. |
| Bugs injected | *Injected bugs and blind trials* | 12 bugs across levels 1–3, each with its own switch. Results of 3 sealed blind-trial rounds, reported honestly (round 3: 8/9 caught by the intended check, and the healthy trial was healthy). |
| Keeping cost and flakiness down | *Cost and flakiness* | No LLM calls in a run. Every wait is a poll with a deadline. "Cannot tell" is never "fail". The run is split into three phases for the 8 GB host. A crash-capturing stack runner. |
| Tools and models | *Tools and models* | Claude Code (Claude Opus) for the build; ChatGPT only to discuss the requirements. Playwright, CDP, Vitest, TypeScript, socket.io, Cesium, better-sqlite3, MediaMTX. |
| Next two weeks | *Limitations, and the next two weeks* | Now: video phase blocked (Docker), 8 GB host starvation, no per-actor WebSocket throttling, Node 24 crash. Next: 16 GB CI with a measured flake rate, a WebSocket proxy, seeded exploration, an LLM scenario author, axe-core, the open product items. |

Supporting docs. These are named in the PDF but not submitted: `DECISIONS.md` (D1–D36), `TESTING_STRATEGY.md`, `QA_REPORT.md`.

**If the video phase (S04) runs before you submit:** update the "Video: S04 (blocked)" cell, the round results and the first limitation. Then re-export with `scripts/design_html.py` + `scripts/print_pdf.mjs` and check the PDF is still 2 pages.

---

## 2. Video: what it covers

The brief's rules: 10 minutes at most; **about 1 minute of demo** (switch on one or two bugs and show the testing system catching them); the rest in your own voice on architecture, how you orchestrated the agents, and what you built for testing.

| Time | Section | On screen |
|---|---|---|
| 0:00–0:45 | What I built (Parts A and B, one-line thesis) | Cockpit with map, drones, people, messages |
| 0:45–2:30 | How I directed the agent; 2 judgement stories (D31 lag, D34 phone Send button) | `IMPLEMENTATION_PLAN.md`, `DECISIONS.md` |
| 2:30–4:00 | Product architecture | `DESIGN.pdf` page 1, review page showing "record verified" |
| 4:00–6:30 | Testing system and the hard areas (map, video, live data, multi-user) | `qa/` folder, a report `index.html` |
| 6:30–7:45 | **Demo:** `double-join` + `dm-leak` caught, verdict FAILING | Two terminals and the report |
| 7:45–9:00 | Blind trials, told honestly | `QA_REPORT.md` §6 |
| 9:00–9:30 | Limitations and the next two weeks | Last section of `DESIGN.pdf` |

The full script, demo runbook, numbers and phrases to avoid are in `docs/VIDEO_NOTES.md`.

---

## 3. Before you submit

- [ ] Record the video, upload it **unlisted**, and open the link in a private window to confirm anyone can view it.
- [ ] No operator key, `.env` or `opkey.env` appears on screen in the video.
- [ ] `docs/DESIGN.pdf` is 2 pages and its numbers match what you say in the video.
- [ ] Optional: run the video phase (S04) if Docker works, then update the doc as described above.
- [ ] Decide what's in git: merge `m3/prog` into `main` (or name the branch), and confirm no secrets are committed.
- [ ] Submit both items on the portal before the deadline.
