import { afterEach, describe, expect, it, vi } from 'vitest';
import { Oracle } from './actors';

describe('Oracle.excuses (D32: only errors from the service the harness itself faulted)', () => {
  afterEach(() => vi.useRealTimers());

  const setup = async (kind: string, seconds?: number) => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const o = new Oracle('http://api', { authorization: 'Bearer x' });
    vi.spyOn(o, 'control').mockResolvedValue({});
    await o.fault(kind, seconds === undefined ? {} : { seconds });
    return o;
  };
  const err = (t: number, url: string) => ({ t, url, text: url });

  it('excuses a media-server error inside a video fault window', async () => {
    const o = await setup('video-freeze', 8);
    expect(o.excuses(err(1_004_000, 'http://localhost:8889/drone-1/whep'))).toBe(true);
  });

  it('does not excuse other services during a video fault', async () => {
    const o = await setup('video-freeze', 8);
    expect(o.excuses(err(1_004_000, 'http://localhost:4000/socket.io/'))).toBe(false);
    expect(o.excuses(err(1_004_000, 'http://localhost:4000/api/incidents/x/messages'))).toBe(false);
    expect(o.excuses(err(1_004_000, ''))).toBe(false);
  });

  it('does not excuse media errors outside the window (fault + 5 s grace)', async () => {
    const o = await setup('video-freeze', 8);
    expect(o.excuses(err(999_000, 'http://localhost:8889/drone-1/whep'))).toBe(false);
    expect(o.excuses(err(1_013_001, 'http://localhost:8889/drone-1/whep'))).toBe(false);
  });

  it('a socket fault excuses only socket.io requests', async () => {
    const o = await setup('socket-kick');
    expect(o.excuses(err(1_002_000, 'http://localhost:4000/socket.io/'))).toBe(true);
    expect(o.excuses(err(1_002_000, 'http://localhost:8889/drone-1/whep'))).toBe(false);
  });

  it('clearing faults ends the window early', async () => {
    const o = await setup('video-freeze', 60);
    vi.setSystemTime(1_010_000);
    await o.clearFaults();
    expect(o.excuses(err(1_014_000, 'http://localhost:8889/drone-1/whep'))).toBe(true);
    expect(o.excuses(err(1_016_000, 'http://localhost:8889/drone-1/whep'))).toBe(false);
  });

  it('faults that touch neither service excuse nothing', async () => {
    const o = await setup('sim-offline', 10);
    expect(o.excuses(err(1_002_000, 'http://localhost:4000/socket.io/'))).toBe(false);
  });
});
