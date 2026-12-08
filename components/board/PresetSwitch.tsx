"use client";
// Role preset switch (Perps trader / Borrower / Everything). Changing it re-deals the board (M9).
import { PRESET_IDS, PRESETS, type PresetId } from "@/lib/layout/presets";

export default function PresetSwitch({ preset, onChange }: { preset: PresetId; onChange: (p: PresetId) => void }) {
  return (
    <div className="seg" role="group" aria-label="Role preset" data-testid="preset-switch">
      {PRESET_IDS.map((p) => (
        <button key={p} aria-pressed={p === preset} onClick={() => p !== preset && onChange(p)} title={PRESETS[p].hint} data-preset={p}>
          {PRESETS[p].label}
        </button>
      ))}
    </div>
  );
}
