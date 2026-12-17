import { create } from 'zustand';
import type { VideoHealth } from '../freshness/freshness';

interface VideoHealthState {
  byDrone: Record<string, VideoHealth>;
  report: (droneId: string, health: VideoHealth) => void;
}

/** What the video player actually presented, per drone; read by the video tile and the drone card. */
export const useVideoHealth = create<VideoHealthState>((set) => ({
  byDrone: {},
  report: (droneId, health) => set((s) => ({ byDrone: { ...s.byDrone, [droneId]: health } })),
}));
