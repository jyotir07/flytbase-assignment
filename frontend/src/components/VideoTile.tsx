import { useEffect, useRef, useState } from 'react';
import { formatAge, videoFreshness } from '../freshness/freshness';
import { useNow } from '../hooks/useNow';
import { useTelemetryStore } from '../store/telemetry.store';
import { useVideoHealth } from '../store/video-health.store';
import { TESTIDS } from '../testids';
import { playWhep, type WhepState } from './whep';
import { injected } from '../injected';

const FPS_WINDOW_MS = 2000;
const REPORT_MS = 250;
/** Battery at or below this while flying: the drone will soon return and its view will end (PRD §6.6). */
export const VIEW_ENDING_BATTERY = 20;

export function VideoTile() {
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const devices = useTelemetryStore((s) => s.devices);
  const device = devices.find((d) => d.id === selected);
  const droneId = device?.type === 'drone' ? device.id : device?.droneId;
  const video = useTelemetryStore((s) => (droneId ? s.data[droneId]?.video : undefined));
  const battery = useTelemetryStore((s) => (droneId ? s.data[droneId]?.battery?.percent : undefined));
  const inAir = useTelemetryStore((s) => (droneId ? s.data[droneId]?.flight_status?.in_air : undefined));
  const health = useVideoHealth((s) => (droneId ? s.byDrone[droneId] : undefined));
  const report = useVideoHealth((s) => s.report);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<WhepState>('connecting');
  const now = useNow(500);

  const enabled = video?.enabled === true && !!video.url;

  useEffect(() => {
    const el = videoRef.current;
    if (!enabled || !el || !video?.url) return;
    return playWhep(video.url, el, setState);
  }, [enabled, video?.url]);

  // Track frames the element actually presents. The counter restarts with each new stream, so frames are summed
  // per callback rather than taken as last − first.
  const player = useRef<WhepState>('connecting');
  player.current = state;
  useEffect(() => {
    const el = videoRef.current;
    if (!enabled || !el || !droneId || !el.requestVideoFrameCallback) return;
    let lastPresented = -1;
    let lastFrameAt: number | null = null;
    let goodFps = 0;
    const recent: Array<[number, number]> = [];
    let handle = 0;
    const onFrame: VideoFrameRequestCallback = (_t, meta) => {
      const at = Date.now();
      const delta = lastPresented < 0 || meta.presentedFrames < lastPresented ? 1 : meta.presentedFrames - lastPresented;
      lastPresented = meta.presentedFrames;
      if (delta > 0) {
        lastFrameAt = at;
        recent.push([at, delta]);
      }
      handle = el.requestVideoFrameCallback(onFrame);
    };
    handle = el.requestVideoFrameCallback(onFrame);
    const timer = setInterval(() => {
      const cutoff = Date.now() - FPS_WINDOW_MS;
      while (recent.length && recent[0][0] < cutoff) recent.shift();
      const frames = recent.reduce((n, [, d]) => n + d, 0);
      const fps = lastFrameAt === null ? null : frames / (FPS_WINDOW_MS / 1000);
      if (fps) goodFps = Math.max(goodFps, fps);
      // Injected bug 'frozen-video-live': while the connection is up, assume frames are still arriving.
      if (injected('frozen-video-live') && player.current === 'playing' && lastFrameAt !== null) report(droneId, { lastFrameAt: Date.now(), fps: goodFps, player: player.current });
      else report(droneId, { lastFrameAt, fps, player: player.current });
    }, REPORT_MS);
    return () => {
      el.cancelVideoFrameCallback?.(handle);
      clearInterval(timer);
    };
  }, [enabled, video?.url, droneId, report]);

  const fresh = videoFreshness({ enabled, health, now });
  const viewEnding = inAir === true && battery !== undefined && battery <= VIEW_ENDING_BATTERY;

  return (
    <div className="video-tile">
      <div className="video-header">
        <span>FPV {device?.name ? `· ${device.name}` : ''}</span>
        <span
          className={`muted video-state fresh fresh-${fresh.state}`}
          data-testid={TESTIDS.videoState}
          data-freshness={fresh.state}
          data-age-ms={fresh.ageMs ?? ''}
          data-fps={health?.fps ?? ''}
          title="Video freshness: from frames actually shown, not from the connection"
        >
          {fresh.state}
          {fresh.state !== 'live' && fresh.ageMs !== null ? ` · last frame ${formatAge(fresh.ageMs)}` : ''}
        </span>
      </div>
      {viewEnding && (
        <div className="video-warning" role="alert" data-testid={TESTIDS.videoViewEnding}>
          Battery {Math.round(battery!)}%: this drone will return soon and its view will end
        </div>
      )}
      {enabled ? (
        <video
          data-testid={TESTIDS.videoPlayer}
          data-state={state}
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className={`video-player ${fresh.state === 'live' ? '' : 'video-not-live'}`}
        />
      ) : (
        <div className="video-placeholder" data-testid={TESTIDS.videoPlayer} data-state="off">
          Video unavailable
        </div>
      )}
    </div>
  );
}
