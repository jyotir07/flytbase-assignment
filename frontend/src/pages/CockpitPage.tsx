import { Suspense, lazy, useEffect, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { DEVICES_TOPIC } from '@cockpit/protocol';
import type { DeviceInfo } from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import { config } from '../config';
import { useDeviceSubscriptions } from '../hooks/useDeviceSubscriptions';
import { socketClient } from '../socket/socket-client';
import { useTelemetryStore } from '../store/telemetry.store';
import { AlertToasts } from '../components/AlertToasts';
import { DeviceList } from '../components/DeviceList';
import { SocketBadge } from '../components/SocketBadge';
import { TelemetryPanel } from '../components/TelemetryPanel';
import { VideoTile } from '../components/VideoTile';
import { TESTIDS } from '../testids';

const CesiumMap = lazy(() => import('../components/CesiumMap').then((m) => ({ default: m.CesiumMap })));

export interface CockpitPageProps {
  /** Replaces the brand text in the header. */
  brand?: ReactNode;
  /** Extra controls on the right of the header. */
  headerExtra?: ReactNode;
  /** Panel rendered above the device list. */
  asideTop?: ReactNode;
  /** Full-width notice under the header. */
  banner?: ReactNode;
  /** Telemetry connection: the operator namespace with an operator session, or `/incident` with an incident session. */
  telemetry: { namespace: string; auth: Record<string, unknown> };
  /** Operator session for the REST device-list fallback; incident pages rely on the retained `devices` topic instead. */
  devicesToken?: string;
}

export function CockpitPage({ brand, headerExtra, asideTop, banner, telemetry, devicesToken }: CockpitPageProps) {
  const devices = useTelemetryStore((s) => s.devices);
  const setDevices = useTelemetryStore((s) => s.setDevices);

  useEffect(() => {
    socketClient.connect(`${config.apiUrl}${telemetry.namespace}`, config.orgId, telemetry.auth);
    const unsubscribe = socketClient.subscribe(DEVICES_TOPIC, (payload) => {
      if (Array.isArray(payload)) setDevices(payload as DeviceInfo[]);
    });
    if (devicesToken) {
      apiFetch<{ devices: DeviceInfo[] }>('/api/devices', { token: devicesToken })
        .then((res) => {
          if (useTelemetryStore.getState().devices.length === 0) setDevices(res.devices);
        })
        .catch(() => undefined);
    }
    return () => {
      unsubscribe();
      socketClient.disconnect();
    };
  }, [setDevices, telemetry, devicesToken]);

  useDeviceSubscriptions(devices, config.orgId);

  return (
    <div className="cockpit">
      <header className="cockpit-top">
        <div className="brand">{brand ?? 'FlytBase Cockpit'}</div>
        <div className="top-right">
          {headerExtra}
          <SocketBadge />
          {!brand && (
            <Link className="dashboard-link" to="/incidents/new" data-testid={TESTIDS.startIncidentLink}>
              Start an incident →
            </Link>
          )}
          <a className="dashboard-link" href={`${config.apiUrl}/dashboard`} target="_blank" rel="noreferrer">
            Control panel →
          </a>
        </div>
      </header>
      <div className="cockpit-banner">{banner}</div>
      <aside className="cockpit-left">
        {asideTop}
        <DeviceList />
        <TelemetryPanel />
      </aside>
      <main className="cockpit-map">
        <Suspense fallback={<div className="map-loading">Loading map…</div>}>
          <CesiumMap />
        </Suspense>
        <VideoTile />
      </main>
      <AlertToasts />
    </div>
  );
}
