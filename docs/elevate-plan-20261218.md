# Elevate Plan: Live Incident Response (FlytBase cockpit + QA system)

> Platform: web. The frontend is React 18, Vite and Cesium (`frontend/package.json`); the backend is Express, socket.io and better-sqlite3 (`backend/package.json`).
> Surveyed: 2026-12-18
> Coverage: partial. Covered: the backend incidents and operator modules, the frontend incident and pages code, `CesiumMap.tsx`, `styles.css`, `index.html`, `nginx.conf` and `protocol`. Not scanned in depth: `simulator/`, `qa/`, `backend/src/control/`, `VideoTile`/`whep.ts`.
> Attractiveness anchor: inferred, a mission-critical operations console (dark, dense, calm).

Produced with the `elevate` skill. This is a plan only: no project code was changed. It has 23 items rather than 35, because several areas ran short once each candidate was checked against the code, and padding was not allowed.

## Performance (3 of 5; the rest of the hot paths checked out)

### 1. Every map polygon is rebuilt once a second
- **Location:** `frontend/src/incident/useIncidentWorkspace.ts:163`, `frontend/src/components/CesiumMap.tsx:214`
- **Proof:**
  ```ts
  useEffect(() => {
    setOverlays(view ? incidentOverlays(view, session?.participantId ?? '', now, link === 'connected', draft) : []);
  }, [view, now, link, session, setOverlays, draft]);
  ```
  ```ts
    entity.polygon = new Cesium.PolygonGraphics({
      hierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(flat)),
  ```
- **Verified:** `grep -n "setInterval\|setNow\|1000" frontend/src/incident/useIncidentWorkspace.ts` → `74:  const now = useNow(1000);` and `141:    const beat = setInterval(() => void send(), 1000);`
- **Do:** In `syncShape`, skip rebuilding when the item's coordinates and category haven't changed (keep a per-entity key such as `JSON.stringify(coords)+category`). Only participant freshness depends on `now`, so the recompute can stay, but annotations would no longer re-tessellate on every tick.
- **Why:** At present every line and area is re-tessellated (cut into the triangles the GPU draws) each second, so the map gets slower the more marks an incident has. That matters most on field laptops and phones.
- **Effort:** S · **Impact:** M

### 2. `GET /state` replays the whole log on every call
- **Location:** `backend/src/incidents/service.ts:367`
- **Proof:**
  ```ts
  viewFor(incidentId: string, participantId: string): IncidentView {
    this.view(incidentId);
    return this.store
      .eventsSince(incidentId, 0)
      .filter((e) => canSee(e, participantId))
      .reduce(applyIncidentEvent, emptyIncidentView(incidentId));
  }
  ```
- **Verified:** `grep -n "viewFor\|visibleView" backend/src/incidents/service.ts` → `367:  viewFor(incidentId: string, participantId: string): IncidentView {`
- **Do:** Cache each participant's view the way `views` is cached, and update it in `publish` for events that participant can see. Alternatively, derive it from the shared view when the incident has no private messages.
- **Why:** Drone events are written into every active incident's log, so the replay grows over time. Each page load and end-of-incident reload costs time proportional to the full log.
- **Effort:** M · **Impact:** S

### 3. In-memory maps on the server only ever grow
- **Location:** `backend/src/incidents/service.ts:93`, `backend/src/incidents/socket.ts:37`
- **Proof:**
  ```ts
  private views = new Map<string, IncidentView>();
  private lastLocationAt = new Map<string, number>();
  ```
  ```ts
  socket.on('disconnect', () => {
    conns(session.incidentId).delete(conn);
  ```
- **Verified:**
  - `grep -n "views.delete\|views.clear" backend/src/incidents/service.ts` → `# (no matches)`
  - `grep -rn "views.delete\|byIncident.delete\|lastLocationAt.delete" backend/src` → `# (no matches)`
- **Do:** On `incident.ended` in `publish`, delete that incident's `views` entry and its participants' `lastLocationAt` entries. In the socket disconnect handler, drop the `byIncident` entry once its set is empty.
- **Why:** A long-running backend keeps every incident it has ever served in memory. That slowly leaks memory, and the stale entries also make heap snapshots harder to read.
- **Effort:** S · **Impact:** S

## Functionality (4 of 5)

The design doc already lists all four as deliberately deferred. They are here because they are the largest missing pieces.

### 1. Photo observations
- **Location:** `protocol/src/index.ts:316`
- **Proof:**
  ```ts
  export interface ObservationPayload {
    observationId: string;
    text: string;
    location: LatLon | null;
  ```
- **Verified:** `grep -rn "photo\|attachment" protocol/src/index.ts` → `# (no matches)`
- **Do:** Add an optional `photo: { hash, mime, bytes }` field to `ObservationPayload`. Store the blob in a content-addressed table, keyed by the same hash so the record stays verifiable. Upload it through the outbox.
- **Why:** In the field, "what I see" is usually a photo. Text-only observations are the biggest gap against the PRD.
- **Effort:** M · **Impact:** L

### 2. A time scrubber on the review page
- **Location:** `frontend/src/incident/TimelinePanel.tsx:19`
- **Proof:**
  ```tsx
  export function TimelinePanel() {
    const w = useWorkspace();
    const [group, setGroup] = useState<TimelineGroup | 'all'>('all');
    const entries = describeEvents(w.events, w.view).filter((e) => group === 'all' || e.group === group);
  ```
- **Verified:** `grep -rn "scrub\|atSeq\|replayTo" frontend/src` → `# (no matches)`
- **Do:** Add a range input over `seq`. Reduce `w.events.slice(0, k)` with `applyIncidentEvent` and send the result to `incidentOverlays`. The shared reducer makes this almost free.
- **Why:** After an incident, reviewers want to see what the map looked like at a given moment. The event-sourced design already supports this, but nothing exposes it.
- **Effort:** M · **Impact:** M

### 3. A stationary-participant flag
- **Location:** `frontend/src/incident/useIncidentWorkspace.ts:121`
- **Proof:**
  ```ts
  // The browser only reports when the position changes, and the first fix can arrive before the incident
  // connection is up. So keep the latest fix and re-send it on a steady beat: a participant standing still is
  // still present and current (PRD §6.1 "stationary" is not §6.6 "silent").
  ```
- **Verified:** `grep -rn "stationary" protocol/src backend/src frontend/src` → `frontend/src/incident/useIncidentWorkspace.ts:123:    // still present and current (PRD §6.1 "stationary" is not §6.6 "silent").`
- **Do:** Derive "stationary" in the reducer when consecutive `participant.location` events stay within their accuracy radius for N minutes, and show it in `ParticipantList`.
- **Why:** At the moment the concept exists only as a comment. Commanders want to tell "holding position" apart from "moving".
- **Effort:** S · **Impact:** M

### 4. A data-saver mode
- **Location:** `frontend/src/incident/useIncidentWorkspace.ts:141`
- **Proof:**
  ```ts
  const beat = setInterval(() => void send(), 1000);
  ```
- **Verified:** `grep -rn "saveData\|dataSaver" frontend/src` → `# (no matches)`
- **Do:** Read `navigator.connection?.saveData` and add a user toggle. When it's on, lower the location rate and turn off video.
- **Why:** Responders on metered or poor cellular links pay for full-rate telemetry.
- **Effort:** M · **Impact:** M

## Stability (3 of 5)

### 1. No error boundary, so a map or WebGL failure blanks the whole incident page
- **Location:** `frontend/src/pages/CockpitPage.tsx:82`
- **Proof:**
  ```tsx
        <Suspense fallback={<div className="map-loading">Loading map…</div>}>
          <CesiumMap />
        </Suspense>
        <VideoTile />
      </main>
  ```
- **Verified:** `grep -rn "ErrorBoundary\|componentDidCatch\|getDerivedStateFromError" frontend/src` → `# (no matches)`
- **Do:** Wrap `<CesiumMap />` and `<VideoTile />` in a small error-boundary class that shows "Map unavailable" with a retry button.
- **Why:** On a device without WebGL, or if Cesium throws, React unmounts everything. Messages and urgent acknowledgements then disappear along with the map.
- **Effort:** S · **Impact:** L

### 2. `refs.location: null` gets past a non-null assertion
- **Location:** `backend/src/incidents/service.ts:387`
- **Proof:**
  ```ts
  if (r.location !== undefined) out.location = optionalLocation(r.location, 'refs.location')!;
  ```
- **Verified:** `grep -n "function optionalLocation" -A8 backend/src/incidents/service.ts` → `67:  if (v === undefined || v === null) return null;` (excerpt from the full output)
- **Do:** Check `r.location != null` instead, or reject `null` with a 400.
- **Why:** A client can store `refs: { location: null }` in the permanent log. That breaks the declared `LatLon` type for every reader, and the log can't be corrected later.
- **Effort:** S · **Impact:** S

### 3. `apiFetch` returns `undefined` typed as `T` when a success response isn't JSON
- **Location:** `frontend/src/api/client.ts:28`
- **Proof:**
  ```ts
  let json: (T & { error?: string }) | undefined;
  try {
    json = (await res.json()) as T & { error?: string };
  } catch {
    json = undefined;
  }
  if (!res.ok) throw new ApiError(res.status, json?.error ?? `request failed (${res.status})`);
  return json as T;
  ```
- **Verified:** `grep -n "AbortSignal\|AbortController\|timeout" frontend/src/api/client.ts` → `# (no matches)`. The quote above is the whole function body, so a non-JSON success response visibly has no guard.
- **Do:** When `res.ok` is true and `json === undefined`, throw an `ApiError` so callers fail visibly.
- **Why:** A proxy error page or captive portal returning 200 with HTML becomes a confusing crash much later, instead of an error at the call.
- **Effort:** S · **Impact:** S

## Reliability (2 of 5; idempotency, the outbox ordering and the transactions were already solid)

### 1. One hung request blocks the outbox indefinitely
- **Location:** `frontend/src/incident/outbox.ts:96`, `frontend/src/api/client.ts:23`
- **Proof:**
  ```ts
    while (this.items.length) {
      const item = this.items[0];
      item.attempts++;
      const r = await this.o.send(item.path, item.body);
  ```
  ```ts
  const res = await fetch(`${config.apiUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  ```
- **Verified:** `grep -n "AbortSignal\|AbortController\|timeout" frontend/src/api/client.ts` → `# (no matches)`
- **Do:** Add `signal: AbortSignal.timeout(10_000)` to the `fetch` call in `apiFetch`, and treat an abort as a network failure (`status: null`) so `drain` keeps the item and returns.
- **Why:** The outbox sends one item at a time, in order. On a half-dead cellular link a single stalled request (a fetch has no timeout of its own) holds every later message, mark and receipt behind it, while the user sees "waiting to send". This breaks the "writes are never lost" promise in the field, which is exactly where it matters.
- **Effort:** S · **Impact:** L

### 2. After a server restart, participants stay "online" until they reconnect
- **Location:** `backend/src/incidents/socket.ts:132`
- **Proof:**
  ```ts
    service.setConnection(session.incidentId, session.participantId, 'online');

    socket.on('disconnect', () => {
      conns(session.incidentId).delete(conn);
      if (closed || socket.data.terminal || participantConnected(session.incidentId, session.participantId)) return;
  ```
- **Verified:** `grep -rn "markAllOffline\|reconcile" backend/src --include=*.ts` → `# (no matches)`
- **Do:** At startup, for each active incident (`activeIncidentIds()`), arm the existing offline grace timer for every participant recorded as online. Anyone who reconnects within the grace period cancels it.
- **Why:** On shutdown `closed = true` suppresses the offline writes. A crash or restart therefore leaves the record saying people were online when they weren't, and presence is something a commander relies on.
- **Effort:** M · **Impact:** M

## Security (4 of 5)

### 1. Incident session tokens never expire
- **Location:** `backend/src/incidents/store.ts:57`
- **Proof:**
  ```sql
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    participant_id TEXT NOT NULL REFERENCES participants(id),
    incident_id TEXT NOT NULL REFERENCES incidents(id),
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
  );
  ```
- **Verified:** `grep -n "expires" backend/src/incidents/store.ts backend/src/incidents/service.ts` → `# (no matches)`. For comparison, operator sessions do expire: `backend/src/operator/auth.ts:75:    const expiresAt = Math.min(this.now() + this.ttlMs, k.expiresAt ?? Infinity);`
- **Do:** Add `expires_at`, set from `created_at` plus a TTL such as 7 days after the incident ends, and check it in `authenticate`.
- **Why:** The token is kept in `localStorage`, so a lost or shared device keeps read access to the record forever.
- **Effort:** M · **Impact:** M

### 2. A leaked join link can flood the permanent record
- **Location:** `backend/src/incidents/service.ts:162`
- **Proof:**
  ```ts
      const id = existing ?? randomUUID();
      if (!existing) this.store.insertParticipant(id, incidentId, joinKey);
      this.store.insertSession(sha256(sessionToken), id, incidentId, ts);
  ```
- **Verified:** `grep -rn "MAX_PARTICIPANTS\|participants.length\|too many" backend/src/incidents` → `# (no matches)`
- **Do:** Cap participants per incident (say 200) inside the transaction, and add a per-IP rate limit on `POST /:id/join`.
- **Why:** Each join with a new `joinKey` appends a `participant.joined` event, and the log can't be cleaned up afterwards. A link posted somewhere public can fill the participant list with junk.
- **Effort:** S · **Impact:** M

### 3. The production nginx server sends no security headers
- **Location:** `frontend/nginx.conf:20`
- **Proof:**
  ```nginx
    location / {
      try_files $uri /index.html;
      add_header Cache-Control "no-cache";
    }
  }
  ```
- **Verified:** `grep -rn "helmet\|Content-Security-Policy\|frame-ancestors" backend/src frontend/index.html frontend/nginx.conf` → `# (no matches)`
- **Do:** Add `Content-Security-Policy` (allowing the Cesium workers and tile hosts), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and `frame-ancestors 'none'`.
- **Why:** Session tokens live in `localStorage`, so any injected script can read them. A CSP is the main defence against that.
- **Effort:** S · **Impact:** M

### 4. CORS defaults to `*`
- **Location:** `backend/src/config.ts:16`
- **Proof:**
  ```ts
  corsOrigin: (env.CORS_ORIGIN ?? '*').split(','),
  ```
- **Verified:** `grep -n "corsOrigin\|CORS" backend/src/config.ts backend/src/index.ts .env.example` → `backend/src/config.ts:16:  corsOrigin: (env.CORS_ORIGIN ?? '*').split(','),` / `backend/src/index.ts:10:  corsOrigin: config.corsOrigin,` / `.env.example:8:CORS_ORIGIN=*  # browser origins allowed to call the backend`
- **Do:** Default to the frontend origin, and fail at startup in production if `CORS_ORIGIN` is unset.
- **Why:** Bearer tokens limit the damage (no cookies are involved), but an open default is an easy finding in a review.
- **Effort:** S · **Impact:** S

## Usability (5 of 5)

### 1. Rejected writes are shown only on the Messages tab
- **Location:** `frontend/src/incident/MessagesPanel.tsx:89`
- **Proof:**
  ```tsx
        {w.rejected && (
          <p className="form-error" role="alert">
            {w.rejected}
          </p>
        )}
  ```
- **Verified:** `grep -rn "w.rejected\|rejected}" frontend/src --include=*.tsx` → `frontend/src/incident/MessagesPanel.tsx:89:      {w.rejected && (` / `frontend/src/incident/MessagesPanel.tsx:91:          {w.rejected}`
- **Do:** Move the rejection notice into `asideTop` in `IncidentPage.tsx`, next to the "waiting to send" line, so it shows on every tab.
- **Why:** If an observation or map mark is rejected while the user is on Notes, they never find out it wasn't saved.
- **Effort:** S · **Impact:** M

### 2. Urgent messages make no sound and don't vibrate
- **Location:** `frontend/src/incident/MessagesPanel.tsx:158`
- **Proof:**
  ```tsx
  export function UrgentBanner() {
    const w = useWorkspace();
    const open = w.view.messages.filter((m) => m.priority === 'urgent' && isRecipient(m, w.selfId) && !m.acknowledged[w.selfId]);
    if (w.ended || open.length === 0) return null;
  ```
- **Verified:** `grep -rn "Notification\|navigator.vibrate\|new Audio\|document.title" frontend/src --include=*.ts --include=*.tsx` → `# (no matches)`
- **Do:** When a new urgent `messageId` appears, call `navigator.vibrate([200,100,200])`, play a short tone, and prefix `document.title` with "URGENT", once per message.
- **Why:** The PRD scenario is "hands full, eyes busy". A visual banner alone doesn't reach someone who isn't looking at the screen.
- **Effort:** S · **Impact:** L

### 3. No visible keyboard focus
- **Location:** `frontend/src/styles.css`
- **Proof:**
  ```css
  .banner-urgent { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; background: var(--error-container); color: var(--text-1); font-size: 16px; padding: 12px 16px; }
  .banner-urgent .btn { min-height: 44px; font-size: 16px; }
  ```
- **Verified:** `grep -n 'focus-visible\|:focus' frontend/src/styles.css` → `# (no matches)`
- **Do:** Add a global `:focus-visible { outline: 2px solid var(--primary-…); outline-offset: 2px; }`.
- **Why:** Operators at a console use the keyboard, and on the dark theme the browser's default focus ring is hard to see.
- **Effort:** S · **Impact:** M

### 4. The tab bar is only half an ARIA tab list
- **Location:** `frontend/src/pages/IncidentPage.tsx:106`
- **Proof:**
  ```tsx
        <div className="tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} data-testid={`tab-${t.id}`} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
  ```
- **Verified:** `grep -rn "aria-controls\|tabpanel\|ArrowRight\|onKeyDown" frontend/src/pages/IncidentPage.tsx` → `# (no matches)`
- **Do:** Add `aria-controls` pointing at a `role="tabpanel"` wrapper, and handle the left and right arrow keys.
- **Why:** Screen readers announce these as tabs but can't reach the panels the way the role promises.
- **Effort:** S · **Impact:** S

### 5. New messages aren't announced to screen readers
- **Location:** `frontend/src/incident/MessagesPanel.tsx:94`
- **Proof:**
  ```tsx
        <ul className="feed" data-testid={TESTIDS.messageList}>
          {w.view.messages.map((m) => (
            <MessageRow key={m.messageId} m={m} />
  ```
- **Verified:** `grep -rn "aria-live" frontend/src` → `# (no matches)`
- **Do:** Add `aria-live="polite"` to the feed.
- **Why:** Non-urgent messages arrive with no announcement at all.
- **Effort:** S · **Impact:** S

## Attractiveness / Sexiness (3 of 5)

### 1. The interface has no motion at all
- **Location:** `frontend/src/styles.css:229`
- **Proof:**
  ```css
  .banner-urgent { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; background: var(--error-container); color: var(--text-1); font-size: 16px; padding: 12px 16px; }
  ```
- **Verified:** `grep -n 'prefers-reduced-motion\|transition\|@keyframes\|animation' frontend/src/styles.css` → `# (no matches)`
- **Do:** Add a 150 ms fade-in for new feed rows and toasts, a one-off pulse on the urgent banner, and colour transitions on tabs and buttons, all inside `@media (prefers-reduced-motion: no-preference)`.
- **Why:** Panels that change instantly feel like a prototype. Small, calm motion makes the console feel finished.
- **Effort:** S · **Impact:** M

### 2. Every page has the same tab title and a placeholder icon
- **Location:** `frontend/index.html:6`
- **Proof:**
  ```html
      <title>FlytBase Cockpit</title>
      <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 32 32%27%3E%3Ccircle cx=%2716%27 cy=%2716%27 r=%2714%27 fill=%27%2392A7DE%27/%3E%3C/svg%3E" />
  ```
- **Verified:** `grep -rn "Notification\|navigator.vibrate\|new Audio\|document.title" frontend/src --include=*.ts --include=*.tsx` → `# (no matches)`
- **Do:** Set `document.title` to `"<incident title> · Incident"` on the incident page (ending in "· Ended" once it's over), and replace the plain circle with a proper drone or incident mark.
- **Why:** A commander with five tabs open can't tell which one is the incident.
- **Effort:** S · **Impact:** S

### 3. The map loads with plain text
- **Location:** `frontend/src/pages/CockpitPage.tsx:82`
- **Proof:**
  ```tsx
        <Suspense fallback={<div className="map-loading">Loading map…</div>}>
  ```
- **Verified:** `grep -n "skeleton\|spinner\|Loading" -i frontend/src/pages/IncidentPage.tsx frontend/src/pages/CockpitPage.tsx` → `frontend/src/pages/CockpitPage.tsx:82:        <Suspense fallback={<div className="map-loading">Loading map…</div>}>`
- **Do:** Show a dark globe-shaped skeleton with a subtle shimmer, matching the colours of the Cesium sky.
- **Why:** The heaviest part of the app takes the longest to appear, and right now it starts with a bare line of text.
- **Effort:** S · **Impact:** S

---

## First move

**One hung request blocks the outbox indefinitely** (Reliability)

The persistent outbox delivers every write (messages, receipts, observations, map marks) in order, one at a time, and `fetch` has no timeout of its own. On the poor cellular links this product is built for, one request that stalls (the request goes out but no response ever comes back) holds up everything queued behind it, with no error. The user just sees "waiting to send". The fix is one line in `apiFetch` plus mapping an abort to "network failure", which `drain` already handles. The ordering and idempotency logic stays as it is, because a retried write is deduplicated by `clientId`. It protects the product's main promise (writes arrive exactly once) for little effort, and a QA scenario that throttles to a "black hole" could cover it.

## Dropped during verification

- **Lazy-load Cesium:** already done. `CockpitPage.tsx:17: const CesiumMap = lazy(() => import('../components/CesiumMap')…)`
- **Add an index on events (incident_id, seq):** already the primary key. `store.ts:73: PRIMARY KEY (incident_id, seq),`
- **The join secret leaks through the URL query or Referer:** it doesn't. It travels in the fragment, `JoinIncidentPage.tsx:19: new URLSearchParams(hash.replace(/^#/, '')).get('k')`.
- **Set an SQLite busy_timeout:** not needed with a single writing process, and WAL is already on (`store.ts:100: this.db.pragma('journal_mode = WAL');`).
- **Graceful shutdown is missing:** already in place. `app.ts:140-144` closes the hub, incident sockets, io, the HTTP server and the store.
- **Rate-limit operator login:** brute force isn't practical. Session tokens are `randomBytes(32)` (`operator/auth.ts:74`) and keys are stored hashed.
- **Form controls lack labels:** already in place. There's an `aria-label` on every select, textarea and input in `MessagesPanel` and `NotesPanel`.
- **Outbox loses data when storage is full:** `persist` is wrapped in a try/catch (`outbox.ts:52-58`), so the in-memory queue continues.

## Deferred

- **Merge each tab's two `/incident` sockets:** already recorded as D37 in `docs/DECISIONS.md`, and deferred until after submission on purpose.
- **Drone events are written into every active incident's log** (`service.ts:354`): this is a requirement (FR-5.2), not a defect, though it is what makes Performance item 2 grow.
