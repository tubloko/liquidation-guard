"use client";
// The two Jupiter Perps actions of one position, as tabs under the sheet title: add collateral, or reduce the size.
import { Segmented } from "@/components/ui/primitives";

export type JupiterAction = "add" | "reduce";

export default function JupiterActionTabs({ value, onChange, disabled }: { value: JupiterAction; onChange: (a: JupiterAction) => void; disabled?: boolean }) {
  return (
    <div className="mt-3 px-4 sm:px-5">
      <Segmented
        mode="tabs"
        label="Action"
        value={value}
        disabled={disabled}
        onChange={(v) => v !== value && onChange(v)}
        options={[
          { value: "add", label: "Add collateral" },
          { value: "reduce", label: "Reduce" },
        ]}
      />
    </div>
  );
}
