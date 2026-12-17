import { beforeEach, describe, expect, it } from 'vitest';
import { useTelemetryStore } from './telemetry.store';

const gp = (lat: number, lon: number) => ({
  position: { latitude: lat, longitude: lon, height: 10, elevation: 600, gps_satellites: 12 },
  speed: { horizontal: 5, vertical: 0 },
  home_position: { latitude: lat, longitude: lon, distance: 0 },
  timestamp: 1,
});

describe('telemetry store', () => {
  beforeEach(() => useTelemetryStore.getState().reset());

  it('selects the first drone when devices arrive', () => {
    useTelemetryStore.getState().setDevices([
      { id: 'dock-1', type: 'dock', name: 'Dock 1' },
      { id: 'drone-1', type: 'drone', name: 'Drone 1', dockId: 'dock-1' },
    ]);
    expect(useTelemetryStore.getState().selectedDeviceId).toBe('drone-1');
  });

  it('re-selects the first remaining drone and prunes data when a device is removed', () => {
    const s = useTelemetryStore.getState();
    s.setDevices([
      { id: 'drone-1', type: 'drone', name: 'Drone 1' },
      { id: 'drone-2', type: 'drone', name: 'Drone 2' },
    ]);
    s.select('drone-2');
    s.applyPayload('drone-2', 'battery', { percent: 40 });
    s.setDevices([{ id: 'drone-1', type: 'drone', name: 'Drone 1' }]);
    const after = useTelemetryStore.getState();
    expect(after.selectedDeviceId).toBe('drone-1');
    expect(after.data['drone-2']).toBeUndefined();
  });

  it('applies payloads per device and attribute', () => {
    useTelemetryStore.getState().applyPayload('drone-1', 'battery', { percent: 88 });
    expect(useTelemetryStore.getState().data['drone-1']?.battery).toEqual({ percent: 88 });
  });

  it('appends global_position to the track and caps it at 2000 points', () => {
    const s = useTelemetryStore.getState();
    for (let i = 0; i < 2010; i++) s.applyPayload('drone-1', 'global_position', gp(18 + i * 0.0001, 73));
    const track = useTelemetryStore.getState().track['drone-1'];
    expect(track).toHaveLength(2000);
    expect(track[track.length - 1][1]).toBeCloseTo(18 + 2009 * 0.0001);
  });

  it('routes the alerts attribute into the alert list, capped at 20', () => {
    const s = useTelemetryStore.getState();
    for (let i = 0; i < 25; i++) {
      s.applyPayload('drone-1', 'alerts', { level: 'warning', code: `c${i}`, message: `m${i}`, timestamp: i });
    }
    const alerts = useTelemetryStore.getState().alerts;
    expect(alerts).toHaveLength(20);
    expect(alerts[0].code).toBe('c5');
    expect(alerts[0].deviceId).toBe('drone-1');
    useTelemetryStore.getState().dismissAlert(alerts[0].id);
    expect(useTelemetryStore.getState().alerts).toHaveLength(19);
  });
});

describe('out-of-order guard', () => {
  const pos = (lat: number, timestamp: number) => ({
    position: { latitude: lat, longitude: 0, height: 0, elevation: 0, gps_satellites: 10 },
    speed: { horizontal: 0, vertical: 0 },
    home_position: { latitude: 0, longitude: 0, distance: 0 },
    timestamp,
  });

  it('drops a position older than the one held, counts it, and keeps the track monotonic', () => {
    const s = useTelemetryStore.getState();
    s.reset();
    s.applyPayload('drone-9', 'global_position', pos(1, 2000));
    s.applyPayload('drone-9', 'global_position', pos(0.5, 1000));
    s.applyPayload('drone-9', 'global_position', pos(2, 3000));
    const st = useTelemetryStore.getState();
    expect(st.data['drone-9'].global_position?.position.latitude).toBe(2);
    expect(st.outOfOrderDropped['drone-9']).toBe(1);
    expect(st.track['drone-9'].map((p) => p[1])).toEqual([1, 2]);
  });

  it('orders timestamp-less attributes by the backend receive stamp, and accepts an equal-time replay', () => {
    const s = useTelemetryStore.getState();
    s.reset();
    s.applyPayload('drone-9', 'battery', { percent: 50, voltage: 0, temperature: 0, remaining_flight_time: 0, _rx: 2000 });
    s.applyPayload('drone-9', 'battery', { percent: 60, voltage: 0, temperature: 0, remaining_flight_time: 0, _rx: 1000 });
    expect(useTelemetryStore.getState().data['drone-9'].battery?.percent).toBe(50);
    s.applyPayload('drone-9', 'battery', { percent: 50, voltage: 0, temperature: 0, remaining_flight_time: 0, _rx: 2000 });
    expect(useTelemetryStore.getState().outOfOrderDropped['drone-9']).toBe(1);
  });

  it('keeps attributes it has no dedicated UI for', () => {
    const s = useTelemetryStore.getState();
    s.reset();
    s.applyPayload('drone-9', 'payload' as never, { camera_mode: 'thermal', _rx: 1 });
    expect(useTelemetryStore.getState().data['drone-9'].payload).toEqual({ camera_mode: 'thermal', _rx: 1 });
  });
});
