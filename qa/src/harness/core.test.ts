import { describe, expect, it } from 'vitest';
import { withDeadline } from './core';

describe('withDeadline', () => {
  it('passes a timely result through', async () => {
    await expect(withDeadline(Promise.resolve(7), 1000, 'x')).resolves.toBe(7);
  });

  it('rejects a call that never settles, naming it', async () => {
    await expect(withDeadline(new Promise(() => undefined), 20, 'monitor sample')).rejects.toThrow('monitor sample: no result within 20 ms');
  });

  it('keeps the original error', async () => {
    await expect(withDeadline(Promise.reject(new Error('boom')), 1000, 'x')).rejects.toThrow('boom');
  });
});
