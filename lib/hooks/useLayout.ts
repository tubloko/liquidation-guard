"use client";
// React binding of the board layout store: one value per tab, synced across tabs (createLocalStore).
import { useCallback } from "react";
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

export function useLayout(): { preset: PresetId; layout: BoardLayout; chosen: boolean; setPreset: (p: PresetId) => void } {
  const s = useLocalStore(layoutStore, EMPTY_LAYOUT);
  return { preset: s.preset, layout: resolveLayout(s), chosen: s.chosen, setPreset: useCallback((p: PresetId) => layoutStore.set((v) => withPreset(v, p)), []) };
}
