"use client";
// Binds the stored layout to a board element: the preset switch runs the change as a re-deal (view transition or
// FLIP, lib/ui/redeal.ts) and announces it; focusCard scrolls a card into view. On phones the preset defaults start
// with fewer cards (lib/layout/presets.ts PHONE_CARDS); the rest are revealed from the "More cards" list.
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useLayout } from "@/lib/hooks/useLayout";
import { phoneSplit, PRESETS, type CardId, type PresetId } from "@/lib/layout/presets";
import { redeal, REDEAL_TECHNIQUE, type RedealTechnique } from "@/lib/ui/redeal";
import { isReducedMotion } from "@/lib/ui/motion";

export const PHONE_QUERY = "(max-width: 640px)";
const subscribePhone = (fn: () => void) => {
  const mq = window.matchMedia?.(PHONE_QUERY);
  mq?.addEventListener?.("change", fn);
  return () => mq?.removeEventListener?.("change", fn);
};
const NONE: CardId[] = [];

export function useBoardLayout(technique: RedealTechnique = REDEAL_TECHNIQUE) {
  const { preset, layout, custom, hydrated, setPreset } = useLayout();
  const ref = useRef<HTMLDivElement | null>(null);
  const [said, setSaid] = useState("");
  const phone = useSyncExternalStore(subscribePhone, () => !!window.matchMedia?.(PHONE_QUERY).matches, () => false);
  // Cards revealed from the list, per preset, for this visit.
  const [revealed, setRevealed] = useState<{ preset: PresetId; ids: Set<CardId> }>({ preset, ids: new Set() });
  const ids = revealed.preset === preset ? revealed.ids : undefined;
  const { visible, more } = useMemo(() => (phone && !custom ? phoneSplit(layout, preset, ids) : { visible: layout, more: NONE }), [phone, custom, layout, preset, ids]);

  const change = useCallback(
    (p: PresetId) => {
      void redeal(ref.current, () => flushSync(() => setPreset(p)), technique);
      setSaid(`${PRESETS[p].label} board: ${PRESETS[p].order.length} cards`);
    },
    [setPreset, technique],
  );
  /** Show cards from the "More cards" list (all of them without an argument). */
  const reveal = useCallback(
    (id?: CardId) => {
      void redeal(ref.current, () => flushSync(() => setRevealed((r) => ({ preset, ids: new Set([...(r.preset === preset ? r.ids : []), ...(id ? [id] : layout.order)]) }))), technique);
    },
    [preset, layout.order, technique],
  );
  const scrollTo = (id: CardId) => ref.current?.querySelector(`[data-card="${id}"]`)?.scrollIntoView({ behavior: isReducedMotion() ? "auto" : "smooth", block: "center" });
  const focusCard = useCallback(
    (id: CardId) => {
      // A card that is still in the list is put on the board first.
      if (more.includes(id)) {
        flushSync(() => setRevealed((r) => ({ preset, ids: new Set([...(r.preset === preset ? r.ids : []), id]) })));
      }
      scrollTo(id);
    },
    [more, preset],
  );
  return { preset, layout, visible, more, reveal, hydrated, ref, change, focusCard, said };
}
