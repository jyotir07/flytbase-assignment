import { describe, expect, it } from 'vitest';
import { extraTelemetry, flatten } from './fields';

describe('generic telemetry', () => {
  it('flattens nested values and hides transport metadata', () => {
    expect(flatten({ a: 1.234, b: { c: true, d: ['x', 'y'] }, _rx: 5 }, 'p')).toEqual([
      ['p.a', '1.23'],
      ['p.b.c', 'yes'],
      ['p.b.d', 'x, y'],
    ]);
  });

  it('shows unknown attributes whole and only the unknown fields of known attributes', () => {
    const rows = extraTelemetry({
      battery: { percent: 50, voltage: 1, temperature: 30, remaining_flight_time: 10, cycle_count: 212, _rx: 1 },
      payload: { camera_mode: 'thermal', zoom: 2 },
      attitude: { roll: 0, pitch: 0, yaw: 0 },
    });
    expect(rows).toEqual([
      ['battery.cycle_count', '212'],
      ['payload.camera_mode', 'thermal'],
      ['payload.zoom', '2'],
    ]);
  });

  it('copes with odd payloads without throwing', () => {
    expect(extraTelemetry({ weird: null, list: [1, 2], text: 'x' as unknown })).toEqual([
      ['list', '1, 2'],
      ['text', 'x'],
      ['weird', '—'],
    ]);
  });
});
