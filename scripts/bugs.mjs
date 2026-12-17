/**
 * Operator-side catalogue of injectable bugs (M6). The product reads only the active ids (backend: INJECT_BUGS env;
 * frontend: frontend/public/injected.js). The QA system never sees this file (scripts/check-qa-isolation.mjs).
 *
 * `expect` lists the QA checks that should fail when the bug is on: used only to score blind trials afterwards.
 * `needsVideo`: only the video phase can reveal it; while that phase is blocked, the trial scores as blocked.
 */
export const BUGS = [
  { id: 'double-join', side: 'frontend', level: 1, user: 'A double-click on Join adds the same person twice', expect: ['join.each-person-once-owner-view', 'join.each-person-once-responder-view', 'join.each-person-once-record'] },
  { id: 'stale-map-position', side: 'frontend', level: 2, user: 'The map moves a drone only on every fifth position update: it lags behind where the drone is', expect: ['map.drones-where-the-simulator-says', 'picture.drones-exact-when-world-paused'] },
  { id: 'frozen-video-live', side: 'frontend', level: 2, needsVideo: true, user: 'A frozen video keeps its "live" label while the connection stays up', expect: ['video.frozen-picture-never-live'] },
  { id: 'telemetry-misattribution', side: 'frontend', level: 2, user: "The drone card shows the next drone's status and battery", expect: ['card.shows-the-selected-drones-own-data'] },
  { id: 'out-of-order-accepted', side: 'frontend', level: 2, user: 'A delayed older position replaces a newer one: the drone jumps back', expect: ['telemetry.position-time-never-goes-back'] },
  { id: 'freshness-receive-time', side: 'frontend', level: 2, user: 'Freshness is measured from arrival, so delayed data looks live', expect: ['freshness.never-live-when-3.5s-behind'] },
  { id: 'double-mark', side: 'frontend', level: 3, user: 'Placing a mark re-sends it under a new id: one action puts the same mark on everyone\'s map twice', expect: ['mark.one-action-one-mark'] },
  { id: 'dm-leak', side: 'backend', level: 3, user: 'Direct and group messages are delivered to everyone in the incident', expect: ['privacy.direct-never-reaches-others', 'latejoin.sees-nothing-private', 'latejoin.private-never-on-wire'] },
  { id: 'resume-ignores-cursor', side: 'backend', level: 3, user: 'After a dropped connection, whatever was missed never arrives', expect: ['recovery.missed-and-queued-arrive-exactly-once', 'recovery.after-server-disconnect-everyone-catches-up-once', 'recovery.after-refused-reconnects-arrives-once'] },
  { id: 'history-attribution', side: 'backend', level: 3, user: 'A change to a mark is credited to whoever created it, not who changed it', expect: ['mark.change-credited-to-who-made-it', 'review.changes-credited-to-who-made-them'] },
  { id: 'end-keeps-telemetry', side: 'backend', level: 3, user: 'Ending the incident leaves live drone data flowing to participants', expect: ['end.live-data-stops-for-everyone'] },
  { id: 'cross-incident-token', side: 'backend', level: 3, user: "A participant's session also opens other incidents", expect: ['access.other-incident-refused', 'access.other-incident-write-refused'] },
];

export const BUG_IDS = BUGS.map((b) => b.id);
