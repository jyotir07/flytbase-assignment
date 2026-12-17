import { describe, expect, it } from 'vitest';
import { applyIncidentEvent, emptyIncidentView, eventVisibleTo } from '../src/index';
import type { IncidentEvent } from '../src/index';

let seq = 0;
const ev = (e: Omit<IncidentEvent, 'incidentId' | 'seq' | 'ts'> & { ts?: number }): IncidentEvent =>
  ({ incidentId: 'i', seq: ++seq, ts: e.ts ?? seq * 10, ...e }) as IncidentEvent;
const msg = (from: string, audience: 'all' | 'direct' | 'group', recipients: string[], id = 'm1') =>
  ev({ type: 'message.posted', actorId: from, payload: { messageId: id, text: 'pull back', audience, recipients, priority: 'urgent', ackRequired: true } });

describe('messages and receipts', () => {
  it('tracks delivery and acknowledgement separately; acknowledging implies delivered', () => {
    const v = [
      msg('a', 'all', []),
      ev({ type: 'message.receipt', actorId: 'b', payload: { messageId: 'm1', messageFrom: 'a', kind: 'delivered' }, ts: 100 }),
      ev({ type: 'message.receipt', actorId: 'c', payload: { messageId: 'm1', messageFrom: 'a', kind: 'acknowledged' }, ts: 200 }),
      ev({ type: 'message.receipt', actorId: 'b', payload: { messageId: 'm1', messageFrom: 'a', kind: 'delivered' }, ts: 300 }),
    ].reduce(applyIncidentEvent, emptyIncidentView('i'));
    expect(v.messages[0].delivered).toEqual({ b: 100, c: 200 });
    expect(v.messages[0].acknowledged).toEqual({ c: 200 });
  });

  it('shows a direct or group message only to its sender and recipients, and receipts only to sender and author', () => {
    const dm = msg('a', 'direct', ['b']);
    const group = msg('a', 'group', ['b', 'c'], 'm2');
    const all = msg('a', 'all', [], 'm3');
    const rcpt = ev({ type: 'message.receipt', actorId: 'b', payload: { messageId: 'm2', messageFrom: 'a', kind: 'acknowledged' } });
    expect(['a', 'b', 'c'].map((p) => eventVisibleTo(dm, p))).toEqual([true, true, false]);
    expect(['a', 'b', 'c', 'd'].map((p) => eventVisibleTo(group, p))).toEqual([true, true, true, false]);
    expect(['a', 'z'].map((p) => eventVisibleTo(all, p))).toEqual([true, true]);
    expect(['a', 'b', 'c'].map((p) => eventVisibleTo(rcpt, p))).toEqual([true, true, false]);
  });
});

describe('annotations', () => {
  it('keeps superseded versions with their authors and marks retirement', () => {
    const coords: Array<[number, number]> = [[73.69, 18.56], [73.7, 18.56], [73.7, 18.57]];
    const v = [
      ev({ type: 'annotation.created', actorId: 'a', payload: { annotationId: 'n1', shape: 'polygon', coordinates: coords, label: 'No-go', category: 'no_go' } }),
      ev({ type: 'annotation.revised', actorId: 'b', payload: { annotationId: 'n1', shape: 'polygon', coordinates: [...coords, [73.69, 18.57]], label: 'No-go (wider)', category: 'no_go', version: 2 } }),
      ev({ type: 'annotation.retired', actorId: 'a', payload: { annotationId: 'n1' } }),
    ].reduce(applyIncidentEvent, emptyIncidentView('i'));
    const a = v.annotations[0];
    expect(a.current).toMatchObject({ version: 2, by: 'b', label: 'No-go (wider)' });
    expect(a.superseded).toEqual([expect.objectContaining({ version: 1, by: 'a', label: 'No-go' })]);
    expect(a.createdBy).toBe('a');
    expect(a.retired).toMatchObject({ by: 'a' });
  });
});
