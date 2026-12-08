"use client";
// React binding of the board layout store: one value per tab, synced across tabs (createLocalStore).
import { useCallback, useEffect, useMemo, useState } from "react";
import { createLocalStore, useLocalStore } from "./localStore";
import { EMPTY_LAYOUT, LAYOUT_KEY, parseLayout, resolveLayout, serializeLayout, withPreset, type LayoutState } from "@/lib/layout/store";
import type { BoardLayout, PresetId } from "@/lib/layout/presets";

const base = createLocalStore<LayoutState>(LAYOUT_KEY, parseLayout, EMPTY_LAYOUT);
// createLocalStore writes JSON.stringify(value); the stored shape has no derived fields, so writes go through here.
export const layoutStore = {
  ...base,
  set: (fn: (v: LayoutState) => LayoutState) => {
    const prev = base.get();
    const next = fn(prev);
    if (next === prev) return;
    base.set(() => next);
    try {
      localStorage.setItem(LAYOUT_KEY, serializeLayout(next));
    } catch {}
  },
};

export function useLayout(): { preset: PresetId; layout: BoardLayout; chosen: boolean; /** False on the server and until the stored layout was read: the default board must not be dealt first. */ hydrated: boolean; setPreset: (p: PresetId) => void } {
  const s = useLocalStore(layoutStore, EMPTY_LAYOUT);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => resolveLayout(s), [s]);
  return { preset: s.preset, layout, chosen: s.chosen, hydrated, setPreset: useCallback((p: PresetId) => layoutStore.set((v) => withPreset(v, p)), []) };
}
