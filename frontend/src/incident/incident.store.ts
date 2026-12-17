import { create } from 'zustand';
import { applyIncidentEvent, emptyIncidentView } from '@cockpit/protocol';
import type { IncidentEvent, IncidentTerminalReason, IncidentView } from '@cockpit/protocol';
import type { IncidentLinkStatus } from './incident-socket';

export interface IncidentStoreState {
  view: IncidentView | null;
  /** Every event this participant has received, in order: the timeline and the review are built from it. */
  events: IncidentEvent[];
  link: IncidentLinkStatus;
  terminal: IncidentTerminalReason | null;
  open: (incidentId: string) => void;
  apply: (e: IncidentEvent) => void;
  /** Replace with a server snapshot and its events (the read-only record after the live link closes). */
  replace: (view: IncidentView, events?: IncidentEvent[]) => void;
  setLink: (s: IncidentLinkStatus) => void;
  setTerminal: (r: IncidentTerminalReason) => void;
}

export const useIncidentStore = create<IncidentStoreState>((set) => ({
  view: null,
  events: [],
  link: 'connecting',
  terminal: null,

  open(incidentId) {
    set({ view: emptyIncidentView(incidentId), events: [], link: 'connecting', terminal: null });
  },

  apply(e) {
    // Ordering is enforced by the frame chain in incident-socket; this only drops replays of what we already have.
    set((s) => (s.view && e.seq > s.view.seq ? { view: applyIncidentEvent(s.view, e), events: [...s.events, e] } : s));
  },

  replace(view, events) {
    set(events ? { view, events } : { view });
  },

  setLink(link) {
    set({ link });
  },

  setTerminal(terminal) {
    set({ terminal });
  },
}));
