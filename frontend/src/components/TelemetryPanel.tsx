import { DRONE_ATTRIBUTES } from '@cockpit/protocol';
import { extraTelemetry } from '../drone/fields';
import { FreshnessBadge } from '../freshness/FreshnessBadge';
import { THRESHOLDS, freshnessOf, videoFreshness } from '../freshness/freshness';
import { useNow } from '../hooks/useNow';
import { useSocketStatus } from '../hooks/useSocketStatus';
import { sourceTime, useTelemetryStore } from '../store/telemetry.store';
import { useVideoHealth } from '../store/video-health.store';
import { TESTIDS } from '../testids';
import { VIEW_ENDING_BATTERY } from './VideoTile';
import { injected } from '../injected';

const WIND_DIRS = ['N/A', 'calm', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const CRITICAL_BATTERY = 5;
const TELEMETRY_ATTRS = ['battery', 'flight_status', 'attitude', 'heartbeat'];

function fmt(v: number | undefined, unit: string, digits = 1): string {
  return v === undefined || Number.isNaN(v) ? '—' : `${v.toFixed(digits)} ${unit}`;
}

function windLabel(dir: number | undefined): string {
  if (dir === undefined) return '';
  return WIND_DIRS[dir + 1] ?? '';
}

/** Everything about one drone together (FR-3.2): identity, state, position, telemetry, warnings, and how current each is. */
export function TelemetryPanel() {
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const devices = useTelemetryStore((s) => s.devices);
  const data = useTelemetryStore((s) => s.data);
  const alertLog = useTelemetryStore((s) => s.alertLog);
  const videoHealth = useVideoHealth((s) => s.byDrone);
  const socket = useSocketStatus();
  const now = useNow(500);

  const device = devices.find((d) => d.id === selected);
  const droneId = device?.type === 'drone' ? device.id : device?.droneId;
  const droneInfo = devices.find((d) => d.id === droneId);
  const dockId = device?.type === 'dock' ? device.id : device?.dockId;
  const drone = droneId ? data[droneId] : undefined;
  const drones = devices.filter((d) => d.type === 'drone');
  const neighbour = drones[(drones.findIndex((d) => d.id === droneId) + 1) % Math.max(1, drones.length)]?.id;
  const shown = injected('telemetry-misattribution') && neighbour ? data[neighbour] : drone;
  const dock = dockId ? data[dockId]?.dock : undefined;
  const pos = drone?.global_position;
  const wind = dock?.weather.wind;
  const status = shown?.flight_status?.flight_status ?? 'unknown';
  const advertised = new Set<string>(droneInfo?.attributes ?? DRONE_ATTRIBUTES);
  const connected = socket === 'connected';

  const positionTs = sourceTime('global_position', pos);
  const position = freshnessOf({ sourceTs: positionTs, now, connected, available: advertised.has('global_position'), thresholds: THRESHOLDS.position });
  const telemetryTs = TELEMETRY_ATTRS.map((a) => sourceTime(a, drone?.[a])).reduce<number | null>((m, t) => (t !== null && (m === null || t > m) ? t : m), null);
  const telemetry = freshnessOf({ sourceTs: telemetryTs, now, connected, thresholds: THRESHOLDS.telemetry });
  const video = videoFreshness({ enabled: drone?.video?.enabled === true, health: droneId ? videoHealth[droneId] : undefined, now });

  const value = (attribute: string, text: string) => (advertised.has(attribute) ? text : 'Unavailable');
  const rows: Array<{ label: string; value: string; testid: string; source: 'position' | 'telemetry' }> = [
    { label: 'Battery', value: value('battery', fmt(shown?.battery?.percent, '%', 0)), testid: TESTIDS.telemetryBattery, source: 'telemetry' },
    { label: 'Altitude RLT', value: value('global_position', fmt(pos?.position.height, 'm')), testid: TESTIDS.telemetryAltRlt, source: 'position' },
    { label: 'Altitude AGL', value: value('global_position', fmt(pos?.position.height, 'm')), testid: TESTIDS.telemetryAltAgl, source: 'position' },
    { label: 'Altitude ASL', value: value('global_position', fmt(pos?.position.elevation, 'm')), testid: TESTIDS.telemetryAltAsl, source: 'position' },
    { label: 'H-Speed', value: value('global_position', fmt(pos?.speed.horizontal, 'm/s')), testid: TESTIDS.telemetryHSpeed, source: 'position' },
    { label: 'V-Speed', value: value('global_position', fmt(pos?.speed.vertical, 'm/s')), testid: TESTIDS.telemetryVSpeed, source: 'position' },
    { label: 'Heading', value: value('attitude', fmt(drone?.attitude?.yaw, '°', 0)), testid: TESTIDS.telemetryHeading, source: 'telemetry' },
    {
      label: 'Wind',
      value: wind ? `${windLabel(wind.direction)} ${wind.speed.toFixed(1)} m/s` : '—',
      testid: TESTIDS.telemetryWind,
      source: 'telemetry',
    },
    { label: 'Dist. from home', value: value('global_position', fmt(pos?.home_position.distance, 'm', 0)), testid: TESTIDS.telemetryHomeDistance, source: 'position' },
  ];
  const fresh = { position, telemetry };

  const battery = drone?.battery?.percent;
  const inAir = drone?.flight_status?.in_air === true;
  const warnings: Array<{ level: 'warning' | 'error' | 'info'; text: string }> = [];
  if (inAir && battery !== undefined && battery <= CRITICAL_BATTERY) warnings.push({ level: 'error', text: `Critical battery ${Math.round(battery)}%: landing now` });
  else if (inAir && battery !== undefined && battery <= VIEW_ENDING_BATTERY) {
    warnings.push({ level: 'warning', text: `Low battery ${Math.round(battery)}%: will return soon, its view will end` });
  }
  for (const a of (droneId ? alertLog[droneId] ?? [] : []).slice(-3).reverse()) {
    warnings.push({ level: a.level, text: `${new Date(a.timestamp).toLocaleTimeString()} ${a.message}` });
  }
  const extras = extraTelemetry(drone);

  return (
    <section className="panel" data-testid={TESTIDS.droneCard} data-drone-id={droneId ?? ''}>
      <h2 className="panel-title">
        <span>
          Drone{droneInfo ? ` · ${droneInfo.name}` : ''}
          {droneId ? <span className="muted"> ({droneId})</span> : null}
        </span>
        <span data-testid={TESTIDS.statusFlight} className={`pill pill-${status}`}>
          {status}
        </span>
      </h2>
      <div className="fresh-row">
        <FreshnessBadge source="position" label="Position" result={position} sourceTs={positionTs} />
        <FreshnessBadge source="telemetry" label="Telemetry" result={telemetry} sourceTs={telemetryTs} />
        <FreshnessBadge source="video" label="Video" result={video} sourceTs={droneId ? videoHealth[droneId]?.lastFrameAt ?? null : null} />
      </div>
      {warnings.length > 0 && (
        <ul className="warnings" data-testid={TESTIDS.droneWarnings}>
          {warnings.map((w, i) => (
            <li key={i} className={`warning warning-${w.level}`}>
              {w.text}
            </li>
          ))}
        </ul>
      )}
      <dl className="telemetry">
        {rows.map((r) => (
          <div key={r.testid} className={`telemetry-row ${fresh[r.source].state === 'live' ? '' : 'value-not-live'}`}>
            <dt>{r.label}</dt>
            <dd data-testid={r.testid} data-freshness={fresh[r.source].state}>
              {r.value}
            </dd>
          </div>
        ))}
      </dl>
      {extras.length > 0 && (
        <details className="extra-telemetry" data-testid={TESTIDS.droneExtraTelemetry} open>
          <summary>Other telemetry</summary>
          <dl className="telemetry">
            {extras.map(([k, v]) => (
              <div key={k} className={`telemetry-row ${telemetry.state === 'live' ? '' : 'value-not-live'}`}>
                <dt>{k}</dt>
                <dd data-testid={`extra-${k}`}>{v}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}
