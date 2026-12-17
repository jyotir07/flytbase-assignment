/** Fields the cockpit renders with dedicated rows; anything else a drone reports is shown generically (FR-3.3). */
export const KNOWN_FIELDS: Record<string, string[]> = {
  heartbeat: ['connected', 'system_time', 'device_heartbeat_timestamp'],
  global_position: ['position', 'speed', 'home_position', 'timestamp'],
  attitude: ['roll', 'pitch', 'yaw'],
  battery: ['percent', 'voltage', 'temperature', 'remaining_flight_time'],
  flight_status: ['flight_status', 'mode', 'in_air', 'armed'],
  video: ['enabled', 'url'],
  alerts: ['level', 'code', 'message', 'timestamp'],
};

/** Transport metadata, not telemetry. */
const INTERNAL = new Set(['_rx']);

function fmtValue(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(2);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (Array.isArray(v)) return v.map(fmtValue).join(', ');
  return String(v);
}

/** Flattens nested values into `a.b.c → value` rows, at most `depth` levels deep. */
export function flatten(value: unknown, prefix: string, depth = 3): Array<[string, string]> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || depth === 0) return [[prefix, fmtValue(value)]];
  return Object.entries(value as Record<string, unknown>)
    .filter(([k]) => !INTERNAL.has(k))
    .flatMap(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k, depth - 1));
}

/** Everything in a device's data that has no dedicated row: unknown attributes whole, unknown fields of known ones. */
export function extraTelemetry(data: Record<string, unknown> | undefined): Array<[string, string]> {
  if (!data) return [];
  const rows: Array<[string, string]> = [];
  for (const [attribute, payload] of Object.entries(data)) {
    const known = KNOWN_FIELDS[attribute];
    if (attribute === 'dock') continue;
    if (!known) {
      rows.push(...flatten(payload, attribute));
      continue;
    }
    if (payload && typeof payload === 'object') {
      for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
        if (!known.includes(k) && !INTERNAL.has(k)) rows.push(...flatten(v, `${attribute}.${k}`));
      }
    }
  }
  return rows.sort(([a], [b]) => a.localeCompare(b));
}
