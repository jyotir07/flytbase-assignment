import { DEVICES_TOPIC, parseTopic } from '@cockpit/protocol';
import type { AlertPayload, DeviceInfo, FlightStatusPayload, PublishMessage } from '@cockpit/protocol';
import type { IncidentService } from './service.js';

/**
 * Turns the simulator's stream into record-worthy drone activity (FR-5.2): flight-status changes, alerts, and drones
 * added or removed. Telemetry samples themselves are not recorded; only changes a reviewer would ask about.
 */
export class DroneBridge {
  private status = new Map<string, string>();
  private devices: Set<string> | null = null;

  constructor(private service: IncidentService) {}

  observe(msg: PublishMessage): void {
    if (msg.topic === DEVICES_TOPIC) return this.onDevices(msg.payload);
    const t = parseTopic(msg.topic);
    if (!t) return;
    if (t.attribute === 'flight_status') {
      const next = (msg.payload as FlightStatusPayload)?.flight_status;
      const prev = this.status.get(t.deviceId);
      this.status.set(t.deviceId, next);
      // The first status seen is the starting state, not a change.
      if (prev !== undefined && next && prev !== next) this.service.recordDroneEvent({ droneId: t.deviceId, kind: 'flight_status', status: next });
    } else if (t.attribute === 'alerts') {
      const a = msg.payload as AlertPayload;
      if (a?.code) this.service.recordDroneEvent({ droneId: t.deviceId, kind: 'alert', level: a.level, code: a.code, message: a.message });
    }
  }

  private onDevices(payload: unknown): void {
    if (!Array.isArray(payload)) return;
    const drones = new Set((payload as DeviceInfo[]).filter((d) => d.type === 'drone').map((d) => d.id));
    if (this.devices) {
      for (const id of drones) if (!this.devices.has(id)) this.service.recordDroneEvent({ droneId: id, kind: 'added' });
      for (const id of this.devices) if (!drones.has(id)) this.service.recordDroneEvent({ droneId: id, kind: 'removed' });
    }
    this.devices = drones;
  }
}
