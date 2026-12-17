import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (...args: unknown[]) => void;

const fake = {
  connected: false,
  active: true,
  listeners: new Map<string, Listener[]>(),
  emit: vi.fn(),
  timeout: () => fake,
  disconnect: vi.fn(),
  connect: vi.fn(),
  removeAllListeners: vi.fn(),
  on(event: string, cb: Listener) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), cb]);
    return this;
  },
  fire(event: string, ...args: unknown[]) {
    for (const cb of this.listeners.get(event) ?? []) cb(...args);
  },
};
vi.mock('socket.io-client', () => ({ io: () => fake }));

import type { IncidentEvent } from '@cockpit/protocol';
import { connectIncident } from './incident-socket';

const ev = (seq: number): IncidentEvent => ({
  incidentId: 'i',
  seq,
  ts: seq,
  type: 'participant.connection',
  actorId: 'p',
  payload: { participantId: 'p', state: 'online' },
});

function setup() {
  let last = 0;
  const applied: number[] = [];
  const onTerminal = vi.fn();
  connectIncident({
    url: 'http://x',
    incidentId: 'i',
    token: 't',
    lastSeq: () => last,
    onEvent: (e) => {
      applied.push(e.seq);
      last = e.seq;
    },
    onStatus: () => undefined,
    onTerminal,
  });
  return { applied, onTerminal, setLast: (n: number) => (last = n) };
}

describe('connectIncident', () => {
  beforeEach(() => {
    fake.listeners.clear();
    fake.emit.mockClear();
    fake.disconnect.mockClear();
  });

  it('resumes from the last applied seq on every connect', () => {
    const t = setup();
    fake.fire('connect');
    expect(fake.emit).toHaveBeenLastCalledWith('incident:resume', { since: 0 });
    t.setLast(7);
    fake.fire('connect');
    expect(fake.emit).toHaveBeenLastCalledWith('incident:resume', { since: 7 });
  });

  it('applies frames whose prev matches, even when seq has holes (events not visible to us)', () => {
    const t = setup();
    fake.fire('connect');
    fake.fire('incident:frame', { prev: 0, event: ev(1) });
    fake.fire('incident:frame', { prev: 1, event: ev(4) });
    expect(t.applied).toEqual([1, 4]);
    expect(fake.emit).toHaveBeenCalledTimes(1);
  });

  it('on a broken chain, skips the frame and resumes once until the chain is repaired', () => {
    const t = setup();
    fake.fire('connect');
    fake.fire('incident:frame', { prev: 0, event: ev(1) });
    fake.fire('incident:frame', { prev: 2, event: ev(3) }); // missed seq 2
    fake.fire('incident:frame', { prev: 3, event: ev(4) });
    expect(t.applied).toEqual([1]);
    expect(fake.emit).toHaveBeenCalledTimes(2);
    expect(fake.emit).toHaveBeenLastCalledWith('incident:resume', { since: 1 });
    fake.fire('incident:frame', { prev: 1, event: ev(2) });
    fake.fire('incident:frame', { prev: 2, event: ev(3) });
    expect(t.applied).toEqual([1, 2, 3]);
  });

  it('treats ended / unauthorized handshake rejections as terminal and stops', () => {
    const t = setup();
    fake.fire('connect_error', new Error('ended'));
    expect(t.onTerminal).toHaveBeenCalledWith('ended');
    expect(fake.disconnect).toHaveBeenCalled();
  });
});
