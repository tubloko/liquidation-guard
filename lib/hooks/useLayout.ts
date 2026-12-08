"use client";
// React binding of the board layout store: one value per tab, synced across tabs (createLocalStore).
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { createLocalStore, useLocalStore } from "./localStore";
import { EMPTY_LAYOUT, LAYOUT_KEY, parseLayout, resolveLayout, serializeLayout, withPreset, type LayoutState } from "@/lib/layout/store";
import type { BoardLayout, PresetId } from "@/lib/layout/presets";

const noop = () => () => {};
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

export function useLayout(): { preset: PresetId; layout: BoardLayout; /** The user arranged this preset (customise): shown as arranged, also on phones. */ custom: boolean; chosen: boolean; /** False on the server and until the stored layout was read: the default board must not be dealt first. */ hydrated: boolean; setPreset: (p: PresetId) => void } {
  const s = useLocalStore(layoutStore, EMPTY_LAYOUT);
  // False while server HTML is being hydrated (the stored layout is not applied yet), true from the first render of
  // a client-side navigation: the board is then there at once, so the map card can morph between routes.
  const hydrated = useSyncExternalStore(noop, () => true, () => false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => resolveLayout(s), [s]);
  return { preset: s.preset, layout, custom: !!s.layouts[s.preset], chosen: s.chosen, hydrated, setPreset: useCallback((p: PresetId) => layoutStore.set((v) => withPreset(v, p)), []) };
}
