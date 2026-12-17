import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyIncidentEvent, emptyIncidentView } from '@cockpit/protocol';
import type { IncidentEvent, IncidentTerminalReason } from '@cockpit/protocol';

const reportLocation = vi.fn(async () => ({ ok: true, accepted: true }));
let onTerminal: (reason: IncidentTerminalReason) => void = () => undefined;
vi.mock('./incident-socket', () => ({
  connectIncident: vi.fn((o: { onTerminal: typeof onTerminal }) => {
    onTerminal = o.onTerminal;
    return { close: vi.fn(), reportLocation };
  }),
}));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  apiFetch: vi.fn(() => new Promise(() => undefined)),
}));

import { apiFetch } from '../api/client';
import { connectIncident } from './incident-socket';
import { useIncidentStore } from './incident.store';
import { loadSession, saveSession } from './session';
import { dueReceipts, incidentOverlays, useIncidentWorkspace } from './useIncidentWorkspace';

let seq = 0;
const ev = (type: string, actorId: string | null, payload: object, ts = 1000) =>
  ({ incidentId: 'i', seq: ++seq, ts, type, actorId, payload }) as IncidentEvent;
const view = (events: IncidentEvent[]) => events.reduce(applyIncidentEvent, emptyIncidentView('i'));
const joined = (id: string) => ev('participant.joined', id, { participantId: id, name: id, organization: 'org', role: id === 'me' ? 'owner' : 'field' });
const created = () => ev('incident.created', 'me', { title: 'Fire', location: { latitude: 1, longitude: 2 } });
const broadcast = (id: string, from: string) =>
  ev('message.posted', from, { messageId: id, text: 'hi', audience: 'all', recipients: [], priority: 'normal', ackRequired: false });

beforeEach(() => {
  seq = 0;
});

describe('incidentOverlays', () => {
  it('draws nothing before the incident exists', () => {
    expect(incidentOverlays(emptyIncidentView('i'), 'me', 0, true, [])).toEqual([]);
  });

  it('draws the incident, present participants by freshness, live marks, and the draft', () => {
    const v = view([
      created(),
      joined('me'),
      joined('a'),
      joined('gone'),
      ev('participant.connection', 'a', { participantId: 'a', state: 'online' }),
      ev('participant.location', 'a', { participantId: 'a', latitude: 3, longitude: 4, accuracy: null }, 5000),
      ev('participant.location', 'gone', { participantId: 'gone', latitude: 5, longitude: 6, accuracy: null }, 5000),
      ev('participant.left', 'gone', { participantId: 'gone' }),
      ev('annotation.created', 'me', { annotationId: 'x', shape: 'point', coordinates: [[7, 8]], label: 'Tank', category: 'hazard' }),
      ev('annotation.created', 'me', { annotationId: 'y', shape: 'point', coordinates: [[9, 9]], label: 'Old', category: 'note' }),
      ev('annotation.retired', 'me', { annotationId: 'y' }),
    ]);
    const items = incidentOverlays(v, 'me', 6000, true, [
      [1, 1],
      [2, 2],
    ]);
    expect(items.map((i) => i.id)).toEqual(['incident', 'p:a', 'a:x', 'draft']);
    expect(items.find((i) => i.id === 'p:a')).toMatchObject({ latitude: 3, longitude: 4, freshness: 'live', self: false });
    expect(items.find((i) => i.id === 'draft')).toMatchObject({ shape: 'line', latitude: 1, longitude: 1 });
    expect(incidentOverlays(v, 'me', 6000, false, []).find((i) => i.id === 'p:a')?.freshness).toBe('disconnected');
  });
});

describe('dueReceipts', () => {
  it('lists messages that reached this participant and are not yet confirmed as delivered', () => {
    const events = [
      created(),
      joined('me'),
      joined('a'),
      joined('b'),
      broadcast('from-a', 'a'),
      broadcast('mine', 'me'),
      ev('message.posted', 'a', { messageId: 'to-b', text: 'psst', audience: 'direct', recipients: ['b'], priority: 'normal', ackRequired: false }),
    ];
    expect(dueReceipts(view(events), 'me').map((m) => m.messageId)).toEqual(['from-a']);
    const delivered = [...events, ev('message.receipt', 'me', { messageId: 'from-a', messageFrom: 'a', kind: 'delivered' })];
    expect(dueReceipts(view(delivered), 'me')).toEqual([]);
    expect(dueReceipts(view([...events, ev('incident.ended', 'me', {})]), 'me')).toEqual([]);
  });
});

describe('useIncidentWorkspace', () => {
  let watch: (pos: GeolocationPosition) => void = () => undefined;
  const clearWatch = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    reportLocation.mockClear();
    clearWatch.mockClear();
    vi.mocked(apiFetch).mockClear();
    vi.mocked(connectIncident).mockClear();
    useIncidentStore.setState({ view: null, events: [], link: 'connecting', terminal: null });
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        watchPosition: vi.fn((ok: typeof watch) => {
          watch = ok;
          return 1;
        }),
        clearWatch,
      },
    });
    saveSession('i', { participantId: 'me', token: 't' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const fix = { coords: { latitude: 1, longitude: 2, accuracy: 5 } } as GeolocationPosition;
  const apply = (...events: IncidentEvent[]) => act(() => events.forEach((e) => useIncidentStore.getState().apply(e)));

  it('without a stored session, reports no-session and never connects', () => {
    localStorage.clear();
    const { result } = renderHook(() => useIncidentWorkspace('i'));
    expect(result.current.status).toBe('no-session');
    expect(connectIncident).not.toHaveBeenCalled();
  });

  it('re-sends the latest position at most every 5 s, and stops once the incident has ended', async () => {
    const { result } = renderHook(() => useIncidentWorkspace('i'));
    await act(async () => watch(fix));
    expect(reportLocation).toHaveBeenCalledTimes(1);
    expect(result.current.status === 'active' && result.current.workspace.geo).toBe('sharing');

    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(reportLocation).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(reportLocation).toHaveBeenCalledTimes(2);

    act(() => onTerminal('ended'));
    expect(clearWatch).toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(reportLocation).toHaveBeenCalledTimes(2);
  });

  it('queues a delivery receipt once for each message received, never for its own', async () => {
    const { result } = renderHook(() => useIncidentWorkspace('i'));
    apply(created(), joined('me'), joined('a'), broadcast('from-a', 'a'), broadcast('mine', 'me'));
    apply(ev('participant.connection', 'a', { participantId: 'a', state: 'online' }));
    await act(() => vi.advanceTimersByTimeAsync(5000));

    const pending = result.current.status === 'active' ? result.current.workspace.pending.map((p) => p.key) : [];
    expect(pending).toEqual(['rcpt:from-a:delivered']);
    const receipts = vi.mocked(apiFetch).mock.calls.filter(([path]) => path.endsWith('/receipts'));
    expect(receipts).toHaveLength(1);
    expect(receipts[0][1]).toMatchObject({ method: 'POST', token: 't', body: { messageId: 'from-a', kind: 'delivered' } });
  });

  it('leaving clears the session and reports left', async () => {
    const { result } = renderHook(() => useIncidentWorkspace('i'));
    expect(result.current.status).toBe('active');
    vi.mocked(apiFetch).mockResolvedValueOnce({ ok: true });
    await act(async () => {
      if (result.current.status === 'active') await result.current.workspace.leave();
    });
    expect(result.current.status).toBe('left');
    expect(loadSession('i')).toBeNull();
  });
});
