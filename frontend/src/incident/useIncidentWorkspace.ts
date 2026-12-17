import { useEffect, useMemo, useRef, useState } from 'react';
import { INCIDENT_NAMESPACE, emptyIncidentView, isRecipient } from '@cockpit/protocol';
import type { IncidentEvent, IncidentView, MessageView } from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import { config } from '../config';
import { useNow } from '../hooks/useNow';
import { useDrawStore } from '../map/draw.store';
import { useOverlayStore, type OverlayItem } from '../map/overlay.store';
import { connectIncident, type IncidentConnection } from './incident-socket';
import { useIncidentStore } from './incident.store';
import { participantLocationFreshness } from './ParticipantList';
import { clearSession, loadSession } from './session';
import { useOutbox, type GeoStatus, type Workspace } from './workspace';

/** Client-side pacing; the server enforces the same interval. */
const LOCATION_SEND_MS = 5000;

export type IncidentWorkspaceState =
  | { status: 'no-session' }
  | { status: 'left' }
  | { status: 'active'; workspace: Workspace; telemetry: { namespace: string; auth: Record<string, unknown> }; now: number };

/** The shared map shows the incident and every present participant, coloured by how current their position is. */
export function incidentOverlays(view: IncidentView, selfId: string, now: number, linkUp: boolean, draft: Array<[number, number]>): OverlayItem[] {
  if (!view.createdAt) return [];
  return [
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
        self: p.id === selfId,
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
  ];
}

/** Delivery receipts are automatic: reaching this device is what "delivered" means (D19). */
export function dueReceipts(view: IncidentView, selfId: string): MessageView[] {
  if (view.status !== 'active') return [];
  return view.messages.filter((m) => isRecipient(m, selfId) && !m.delivered[selfId]);
}

export function useIncidentWorkspace(incidentId: string): IncidentWorkspaceState {
  const [session] = useState(() => loadSession(incidentId));
  const view = useIncidentStore((s) => s.view);
  const events = useIncidentStore((s) => s.events);
  const link = useIncidentStore((s) => s.link);
  const terminal = useIncidentStore((s) => s.terminal);
  const connection = useRef<IncidentConnection | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const now = useNow(1000);
  // Telemetry goes through the incident's authenticated namespace, so ending or leaving revokes it.
  // Without a session no page is rendered, so the empty token is never used to connect.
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
  const [geo, setGeo] = useState<GeoStatus>('waiting');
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

  useEffect(() => {
    if (!view || !session || !outbox) return;
    for (const m of dueReceipts(view, session.participantId)) {
      outbox.enqueue({ key: `rcpt:${m.messageId}:delivered`, path: '/receipts', body: { messageId: m.messageId, kind: 'delivered' }, label: 'Delivery receipt' });
    }
  }, [view, session, outbox]);

  const setOverlays = useOverlayStore((s) => s.setItems);
  const draft = useDrawStore((s) => s.points);
  useEffect(() => {
    setOverlays(view ? incidentOverlays(view, session?.participantId ?? '', now, link === 'connected', draft) : []);
  }, [view, now, link, session, setOverlays, draft]);
  useEffect(() => () => setOverlays([]), [setOverlays]);

  if (!session || terminal === 'unauthorized' || terminal === 'forbidden') return { status: 'no-session' };
  if (terminal === 'left') return { status: 'left' };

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

  // Before the first event arrives the view is empty, which renders exactly like "no view yet".
  const current = view ?? emptyIncidentView(incidentId);
  return {
    status: 'active',
    now,
    telemetry,
    workspace: {
      incidentId,
      selfId: session.participantId,
      token: session.token,
      view: current,
      events,
      ended: current.status === 'ended' || terminal === 'ended',
      link,
      geo,
      joinSecret: session.joinSecret,
      actionError,
      pending,
      rejected,
      submit: (path, body, label, key) => outbox?.enqueue({ key, path, body, label }),
      name: (id) => current.participants.find((p) => p.id === id)?.name ?? 'someone',
      leave: () => act('leave'),
      end: () => act('end'),
    },
  };
}
