import { create } from 'zustand';
import type { Freshness } from '../freshness/freshness';

/** Incident-level things drawn on the shared map, next to the drones. */
export interface OverlayItem {
  id: string;
  kind: 'participant' | 'incident' | 'annotation' | 'observation' | 'draft';
  latitude: number;
  longitude: number;
  label: string;
  /** Freshness of this item's position; non-live is drawn differently (PRD §8.1). */
  freshness?: Freshness;
  self?: boolean;
  /** Lines and areas: [longitude, latitude] vertices (latitude/longitude above are the first vertex). */
  shape?: 'point' | 'line' | 'polygon';
  coordinates?: Array<[number, number]>;
  category?: string;
}

interface OverlayState {
  items: OverlayItem[];
  setItems: (items: OverlayItem[]) => void;
}

export const useOverlayStore = create<OverlayState>((set) => ({
  items: [],
  setItems: (items) => set({ items }),
}));
