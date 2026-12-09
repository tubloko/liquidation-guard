"use client";
// Role preset switch (Perps trader / Borrower / Everything). Changing it re-deals the board (M9).
import { PRESET_IDS, PRESETS, type PresetId } from "@/lib/layout/presets";
import { Segmented } from "@/components/ui/primitives";

export default function PresetSwitch({ preset, onChange }: { preset: PresetId; onChange: (p: PresetId) => void }) {
  return (
    <Segmented
      mode="pressed"
      label="Role preset"
      data-testid="preset-switch"
      value={preset}
      options={PRESET_IDS.map((p) => ({ value: p, label: PRESETS[p].label, title: PRESETS[p].hint, data: { "data-preset": p } }))}
      onChange={(p) => p !== preset && onChange(p)}
    />
  );
}
