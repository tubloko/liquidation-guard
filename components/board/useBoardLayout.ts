"use client";
// Binds the stored layout to a board element: the preset switch runs the change as a re-deal (view transition or
// FLIP, lib/ui/redeal.ts) and announces it; focusCard scrolls a card into view.
import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useLayout } from "@/lib/hooks/useLayout";
import { PRESETS, type CardId, type PresetId } from "@/lib/layout/presets";
import { redeal, REDEAL_TECHNIQUE, type RedealTechnique } from "@/lib/ui/redeal";
import { isReducedMotion } from "@/lib/ui/motion";

export function useBoardLayout(technique: RedealTechnique = REDEAL_TECHNIQUE) {
  const { preset, layout, hydrated, setPreset } = useLayout();
  const ref = useRef<HTMLDivElement | null>(null);
  const [said, setSaid] = useState("");
  const change = useCallback(
    (p: PresetId) => {
      void redeal(ref.current, () => flushSync(() => setPreset(p)), technique);
      setSaid(`${PRESETS[p].label} board: ${PRESETS[p].order.length} cards`);
    },
    [setPreset, technique],
  );
  const focusCard = useCallback((id: CardId) => {
    ref.current?.querySelector(`[data-card="${id}"]`)?.scrollIntoView({ behavior: isReducedMotion() ? "auto" : "smooth", block: "center" });
  }, []);
  return { preset, layout, hydrated, ref, change, focusCard, said };
}
