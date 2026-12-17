import { create } from 'zustand';

/** While active, clicks on the map add [longitude, latitude] points to the annotation being drawn. */
interface DrawState {
  active: boolean;
  points: Array<[number, number]>;
  setActive: (active: boolean) => void;
  add: (p: [number, number]) => void;
  setPoints: (p: Array<[number, number]>) => void;
  clear: () => void;
}

export const useDrawStore = create<DrawState>((set) => ({
  active: false,
  points: [],
  setActive: (active) => set({ active }),
  add: (p) => set((s) => ({ points: [...s.points, p] })),
  setPoints: (points) => set({ points }),
  clear: () => set({ points: [], active: false }),
}));
