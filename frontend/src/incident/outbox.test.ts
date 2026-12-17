import { describe, expect, it, vi } from 'vitest';
import { Outbox, type SendResult } from './outbox';

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

const item = (key: string) => ({ key, path: '/messages', body: { clientId: key }, label: key });

describe('Outbox', () => {
  it('keeps writes while offline, in order, and sends each once the network is back', async () => {
    const storage = memoryStorage();
    let online = false;
    const sent: string[] = [];
    const send = vi.fn(async (_p: string, b: unknown): Promise<SendResult> => {
      if (!online) return { ok: false, status: null, error: 'network' };
      sent.push((b as { clientId: string }).clientId);
      return { ok: true };
    });
    const box = new Outbox({ storageKey: 'k', send, storage });
    box.enqueue(item('a'));
    box.enqueue(item('b'));
    await box.flush();
    expect(box.pending().map((i) => i.key)).toEqual(['a', 'b']);
    online = true;
    await box.flush();
    expect(sent).toEqual(['a', 'b']);
    expect(box.pending()).toEqual([]);
    expect(storage.m.has('k')).toBe(false);
  });

  it('survives a reload: a new outbox picks up what the previous page had not sent', async () => {
    const storage = memoryStorage();
    const offline = async (): Promise<SendResult> => ({ ok: false, status: null, error: 'network' });
    new Outbox({ storageKey: 'k', send: offline, storage }).enqueue(item('x'));
    const sent: unknown[] = [];
    const reloaded = new Outbox({ storageKey: 'k', send: async (_p, b) => (sent.push(b), { ok: true }), storage });
    await reloaded.flush();
    expect(sent).toEqual([{ clientId: 'x' }]);
  });

  it('drops a write the server refuses for good and reports it, then carries on', async () => {
    const rejected = vi.fn();
    const box = new Outbox({
      storageKey: 'k',
      storage: memoryStorage(),
      send: async (_p, b) => ((b as { clientId: string }).clientId === 'bad' ? { ok: false, status: 400, error: 'text is required' } : { ok: true }),
      onRejected: rejected,
    });
    box.enqueue(item('bad'));
    box.enqueue(item('good'));
    await box.flush();
    expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ key: 'bad' }), 'text is required');
    expect(box.pending()).toEqual([]);
  });

  it('stops for good once the incident has ended', async () => {
    const closed = vi.fn();
    const send = vi.fn(async (): Promise<SendResult> => ({ ok: false, status: 409, error: 'incident has ended' }));
    const box = new Outbox({ storageKey: 'k', storage: memoryStorage(), send, onClosed: closed });
    box.enqueue(item('a'));
    box.enqueue(item('b'));
    await box.flush();
    expect(closed).toHaveBeenCalledWith(409);
    box.enqueue(item('c'));
    expect(box.pending()).toEqual([]);
  });

  it('does not queue the same key twice', () => {
    const box = new Outbox({ storageKey: 'k', storage: memoryStorage(), send: async () => ({ ok: false, status: null, error: 'net' }) });
    box.enqueue(item('a'));
    box.enqueue(item('a'));
    expect(box.pending()).toHaveLength(1);
  });
});
