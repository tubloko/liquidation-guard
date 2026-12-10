"use client";
// The cockpit's de-risk lines (./lines.ts) for every row on screen, and the device's target choice (localStorage, read
// after mount; blocked storage keeps the default). Recomputed when the reads, the marks, the 15 s clock or the target
// change; nothing is fetched here. The math module is loaded after the page, once there are positions to plan on.
import { useCallback, useEffect, useMemo, useState } from "react";
import { loadTarget, saveTarget, type DeRiskLine, type TargetChoice } from "./target";
import type { LineInputs } from "./lines";

type Lines = typeof import("./lines");
const NONE = new Map<string, DeRiskLine>();

const storage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export interface DeRisk {
  /** By row id (perps: CockpitRow.id; lending: LendingRow.rowId). */
  lines: Map<string, DeRiskLine>;
  choice: TargetChoice;
  setChoice: (c: TargetChoice) => void;
}

export function useDeRisk(a: Omit<LineInputs, "nowSec"> & { clock: number }): DeRisk {
  const [choice, setChoiceState] = useState<TargetChoice>("line");
  useEffect(() => setChoiceState(loadTarget(storage())), []);
  const setChoice = useCallback((c: TargetChoice) => {
    setChoiceState(c);
    saveTarget(storage(), c);
  }, []);
  const { rows, lending, multi, hl, marks, canAdd, canActLending, clock } = a;
  const [mod, setMod] = useState<Lines | null>(null);
  const any = rows.length > 0 || lending.length > 0;
  useEffect(() => {
    if (!any || mod) return;
    let live = true;
    import("./lines").then((m) => live && setMod(m), () => {});
    return () => {
      live = false;
    };
  }, [any, mod]);
  const lines = useMemo(
    () => (mod ? mod.allLines({ rows, lending, multi, hl, marks, canAdd, canActLending, nowSec: Math.floor(clock / 1000) }, choice) : NONE),
    [mod, rows, lending, multi, hl, marks, canAdd, canActLending, clock, choice],
  );
  return { lines, choice, setChoice };
}
