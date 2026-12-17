import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { INCIDENT_NAMESPACE } from '@cockpit/protocol';
import type { IncidentEvent, IncidentView } from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import { config } from '../config';
import { connectIncident, type IncidentConnection } from '../incident/incident-socket';
import { useOverlayStore } from '../map/overlay.store';
import { useIncidentStore } from '../incident/incident.store';
import { OwnerPanel } from '../incident/OwnerPanel';
import { MessagesPanel, UrgentBanner } from '../incident/MessagesPanel';
import { NotesPanel } from '../incident/NotesPanel';
import { TimelinePanel } from '../incident/TimelinePanel';
import { WorkspaceContext, isRecipient, useOutbox, type Workspace } from '../incident/workspace';
import { useDrawStore } from '../map/draw.store';
import { ParticipantList, participantLocationFreshness } from '../incident/ParticipantList';
import { formatDuration, useNow } from '../hooks/useNow';
import { clearSession, joinLink, loadSession } from '../incident/session';
import { TESTIDS } from '../testids';
import { CockpitPage } from './CockpitPage';

/** Client-side pacing; the server enforces the same interval. */
const LOCATION_SEND_MS = 5000;

export function IncidentPage() {
  const { incidentId = '' } = useParams();
  const [session] = useState(() => loadSession(incidentId));
  const view = useIncidentStore((s) => s.view);
  const events = useIncidentStore((s) => s.events);
  const [tab, setTab] = useState<'people' | 'messages' | 'notes' | 'timeline'>('people');
  const link = useIncidentStore((s) => s.link);
  const terminal = useIncidentStore((s) => s.terminal);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const connection = useRef<IncidentConnection | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const now = useNow(1000);
  // Telemetry goes through the incident's authenticated namespace, so ending or leaving revokes it.
  // Without a session the page returns early below, so the empty token is never used to connect.
  const telemetry = useMemo(
    () => ({ namespace: INCIDENT_NAMESPACE, auth: { incidentId, token: session?.token ?? '' } }),
    [incidentId, session],
  );

  useEffect(() => {
    if (!session) return;
    const store = useIncidentStore.getState();
    store.open(incidentId);
    const conn = connectIncident({
      url: config.apiUrl,
      incidentId,
      token: session.token,
      lastSeq: () => useIncidentStore.getState().view?.seq ?? 0,
      onEvent: (e) => useIncidentStore.getState().apply(e),
      onStatus: (s) => useIncidentStore.getState().setLink(s),
      onTerminal: (reason) => {
        useIncidentStore.getState().setTerminal(reason);
        if (reason === 'ended') {
          // The live link is closed; the record stays readable with the same session.
          Promise.all([
            apiFetch<IncidentView>(`/api/incidents/${incidentId}/state`, { token: session.token }),
            apiFetch<{ events: IncidentEvent[] }>(`/api/incidents/${incidentId}/events`, { token: session.token }),
          ])
            .then(([v, r]) => useIncidentStore.getState().replace(v, r.events))
            .catch(() => undefined);
        } else {
          clearSession(incidentId);
        }
      },
    });
    connection.current = conn;
    return () => {
      connection.current = null;
      conn.close();
    };
  }, [incidentId, session]);

  // Share this participant's position (FR-2.2). The browser asks permission; refusing it is a valid choice.
  const [geo, setGeo] = useState<'waiting' | 'sharing' | 'denied' | 'unsupported'>('waiting');
  const endedNow = view?.status === 'ended' || terminal !== null;
  useEffect(() => {
    if (!session || endedNow) return;
    if (!('geolocation' in navigator)) return setGeo('unsupported');
    // The browser only reports when the position changes, and the first fix can arrive before the incident
    // connection is up. So keep the latest fix and re-send it on a steady beat: a participant standing still is
    // still present and current (PRD §6.1 "stationary" is not §6.6 "silent").
    let latest: GeolocationPosition | null = null;
    let lastAccepted = 0;
    const send = async () => {
      if (!latest || Date.now() - lastAccepted < LOCATION_SEND_MS) return;
      const { latitude, longitude, accuracy } = latest.coords;
      const ack = await connection.current?.reportLocation({ latitude, longitude, accuracy });
      if (ack?.ok && ack.accepted) lastAccepted = Date.now();
    };
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        latest = pos;
        setGeo('sharing');
        void send();
      },
      (err) => setGeo(err.code === err.PERMISSION_DENIED ? 'denied' : 'unsupported'),
      { enableHighAccuracy: true, maximumAge: 5000 },
    );
    const beat = setInterval(() => void send(), 1000);
    return () => {
      navigator.geolocation.clearWatch(id);
      clearInterval(beat);
    };
  }, [session, endedNow]);

  // Writes go through a persistent outbox: an interruption or a reload does not lose them (PRD §8.3).
  const { outbox, pending, rejected } = useOutbox(incidentId, session?.token);
  useEffect(() => {
    if (link === 'connected') void outbox?.flush();
  }, [link, outbox]);

  // Delivery receipts are automatic: reaching this device is what "delivered" means (D19).
  useEffect(() => {
    if (!view || !session || !outbox || view.status !== 'active') return;
    for (const m of view.messages) {
      if (isRecipient(m, session.participantId) && !m.delivered[session.participantId]) {
        outbox.enqueue({ key: `rcpt:${m.messageId}:delivered`, path: '/receipts', body: { messageId: m.messageId, kind: 'delivered' }, label: 'Delivery receipt' });
      }
    }
  }, [view, session, outbox]);

  // The shared map shows the incident and every present participant, coloured by how current their position is.
  const setOverlays = useOverlayStore((s) => s.setItems);
  const draft = useDrawStore((s) => s.points);
  useEffect(() => {
    if (!view || !view.createdAt) return setOverlays([]);
    const linkUp = link === 'connected';
    setOverlays([
      { id: 'incident', kind: 'incident', latitude: view.location.latitude, longitude: view.location.longitude, label: `Incident: ${view.title}` },
      ...view.participants
        .filter((p) => p.location && p.leftAt === null)
        .map((p) => ({
          id: `p:${p.id}`,
          kind: 'participant' as const,
          latitude: p.location!.latitude,
          longitude: p.location!.longitude,
          label: `${p.name} · ${p.organization}`,
          freshness: participantLocationFreshness(p, now, linkUp && view.status === 'active').state,
          self: p.id === session?.participantId,
        })),
      ...view.annotations
        .filter((a) => !a.retired)
        .map((a) => ({
          id: `a:${a.id}`,
          kind: 'annotation' as const,
          shape: a.shape,
          coordinates: a.current.coordinates,
          latitude: a.current.coordinates[0][1],
          longitude: a.current.coordinates[0][0],
          label: `${a.current.label} (v${a.current.version})`,
          category: a.current.category,
        })),
      ...view.observations
        .filter((o) => o.location)
        .map((o) => ({ id: `o:${o.observationId}`, kind: 'observation' as const, latitude: o.location!.latitude, longitude: o.location!.longitude, label: o.text.slice(0, 40) })),
      ...(draft.length
        ? [{ id: 'draft', kind: 'draft' as const, shape: draft.length === 1 ? ('point' as const) : draft.length === 2 ? ('line' as const) : ('polygon' as const), coordinates: draft, latitude: draft[0][1], longitude: draft[0][0], label: 'new mark' }]
        : []),
    ]);
  }, [view, now, link, session, setOverlays, draft]);
  useEffect(() => () => setOverlays([]), [setOverlays]);

  if (!session || terminal === 'unauthorized' || terminal === 'forbidden') {
    return (
      <div className="form-page">
        <div className="form-card" data-testid={TESTIDS.noSession}>
          <h1>You are not in this incident</h1>
          <p className="muted">Ask someone in the incident for a join link.</p>
          <Link to="/">Back to cockpit</Link>
        </div>
      </div>
    );
  }

  if (terminal === 'left') {
    return (
      <div className="form-page">
        <div className="form-card" data-testid={TESTIDS.leftNotice}>
          <h1>You left the incident</h1>
          <p className="muted">Others can see that you are no longer there. To come back, use the join link again.</p>
          <Link to="/">Back to cockpit</Link>
        </div>
      </div>
    );
  }

  const ended = view?.status === 'ended' || terminal === 'ended';
  const isOwner = view?.ownerId === session.participantId;

  const act = async (path: 'leave' | 'end') => {
    setActionError(null);
    try {
      await apiFetch(`/api/incidents/${incidentId}/${path}`, { method: 'POST', token: session.token });
      if (path === 'leave') {
        clearSession(incidentId);
        useIncidentStore.getState().setTerminal('left');
      }
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const brand = (
    <span className="incident-brand">
      <span className="title" data-testid={TESTIDS.incidentTitle}>
        {view?.title || 'Incident'}
      </span>
      <span className={`pill pill-${ended ? 'ended' : 'active'}`} data-testid={TESTIDS.incidentStatus}>
        {ended ? 'ended' : 'active'}
      </span>
      {view?.createdAt ? (
        <span className="muted" data-testid={TESTIDS.incidentElapsed} data-started-at={view.createdAt} data-ended-at={view.endedAt ?? ''}>
          {ended ? 'ran' : 'running'} {formatDuration((view.endedAt ?? now) - view.createdAt)}
        </span>
      ) : null}
    </span>
  );

  const headerExtra = (
    <>
      <span className={`badge badge-${link}`} data-testid={TESTIDS.incidentLink} title="Incident connection">
        incident {ended ? 'closed' : link}
      </span>
      {!ended && (
        <button className="btn btn-small" onClick={() => act('leave')} data-testid={TESTIDS.leaveButton}>
          Leave
        </button>
      )}
      {!ended && isOwner && (
        <button
          className={`btn btn-small ${confirmEnd ? 'btn-danger' : ''}`}
          onClick={() => (confirmEnd ? act('end') : setConfirmEnd(true))}
          data-testid={TESTIDS.endButton}
        >
          {confirmEnd ? 'Confirm end' : 'End incident'}
        </button>
      )}
    </>
  );

  const banner = ended ? (
    <div className="banner banner-ended" data-testid={TESTIDS.endedBanner}>
      Incident ended{view?.endedAt ? ` at ${new Date(view.endedAt).toLocaleTimeString()}` : ''}. This is a read-only record; live access has stopped.
    </div>
  ) : actionError ? (
    <div className="banner banner-ended" role="alert">
      {actionError}
    </div>
  ) : null;

  const workspace: Workspace | null =
    view && session
      ? {
          incidentId,
          selfId: session.participantId,
          token: session.token,
          view,
          events,
          ended,
          pending,
          rejected,
          submit: (path, body, label, key) => outbox?.enqueue({ key, path, body, label }),
          name: (id) => view.participants.find((p) => p.id === id)?.name ?? 'someone',
        }
      : null;
  const tabs = [
    { id: 'people' as const, label: 'People' },
    { id: 'messages' as const, label: `Messages${view?.messages.length ? ` (${view.messages.length})` : ''}` },
    { id: 'notes' as const, label: 'Notes & marks' },
    { id: 'timeline' as const, label: ended ? 'Record' : 'Timeline' },
  ];

  const asideTop = (
    <>
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} data-testid={`tab-${t.id}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {pending.length > 0 && (
        <p className="muted" data-testid={TESTIDS.pendingWrites} data-count={pending.length}>
          {pending.length} waiting to send{link === 'connected' ? '…' : ' (offline: will send when the connection returns)'}
        </p>
      )}
      {tab === 'messages' && workspace && <MessagesPanel />}
      {tab === 'notes' && workspace && <NotesPanel />}
      {tab === 'timeline' && workspace && <TimelinePanel />}
      {tab === 'people' && (
      <>
      {!ended && session.joinSecret && (
        <section className="panel">
          <h2>Bring people in</h2>
          <div className="share-link">
            <input readOnly value={joinLink(incidentId, session.joinSecret)} data-testid={TESTIDS.joinLink} onFocus={(e) => e.target.select()} />
            <button
              className="btn btn-small"
              data-testid={TESTIDS.copyJoinLink}
              onClick={() => void navigator.clipboard?.writeText(joinLink(incidentId, session.joinSecret!)).catch(() => undefined)}
            >
              Copy
            </button>
          </div>
          <p className="muted">Send this link through any channel. It works only for this incident.</p>
        </section>
      )}
      {!ended && isOwner && view && <OwnerPanel view={view} selfId={session.participantId} token={session.token} />}
      {!ended && (
        <p className="muted" data-testid={TESTIDS.geoStatus} data-geo={geo}>
          {geo === 'sharing'
            ? 'Sharing your location with this incident'
            : geo === 'denied'
              ? 'Your location is not shared (permission refused)'
              : geo === 'unsupported'
                ? 'Your location is not available on this device'
                : 'Waiting for your location…'}
        </p>
      )}
      <ParticipantList
        participants={view?.participants ?? []}
        selfId={session.participantId}
        ownerId={view?.ownerId ?? null}
        ended={ended}
        now={now}
        linkConnected={link === 'connected'}
      />
      </>
      )}
    </>
  );

  const page = (
    <CockpitPage
      brand={brand}
      headerExtra={headerExtra}
      asideTop={asideTop}
      banner={
        <>
          {banner}
          {workspace && <UrgentBanner />}
        </>
      }
      telemetry={telemetry}
    />
  );
  return workspace ? <WorkspaceContext.Provider value={workspace}>{page}</WorkspaceContext.Provider> : page;
}
