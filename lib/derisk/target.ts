// The de-risk line's target choice and its shapes (./lines.ts computes the lines; components/cockpit/DeRiskLine.tsx shows
// them). Kept apart from the math so the page loads without it.
import { DEFAULT_LINE, type AlertProtocol } from "../alerts/defaultLine";
import type { DeRiskOption } from "@kroklabs/core/risk-core/derisk";

/** "line": each protocol's alert line (the Safe boundary of the alert tiers, lib/alerts/tiers.ts DEFAULT_LINE). */
export type TargetChoice = "line" | "0.2" | "0.3";
export const TARGET_CHOICES: readonly TargetChoice[] = ["line", "0.2", "0.3"];
export const isTargetChoice = (v: unknown): v is TargetChoice => typeof v === "string" && (TARGET_CHOICES as readonly string[]).includes(v);
export const targetOf = (c: TargetChoice, p: AlertProtocol): number => (c === "line" ? DEFAULT_LINE[p] : Number(c));

/** The device's choice (localStorage, per device). Storage may be blocked: the default then. */
export const TARGET_KEY = "kl:derisk-target";
export function loadTarget(store: Pick<Storage, "getItem"> | null): TargetChoice {
  try {
    const v = store?.getItem(TARGET_KEY);
    return isTargetChoice(v) ? v : "line";
  } catch {
    return "line";
  }
}
export function saveTarget(store: Pick<Storage, "setItem"> | null, c: TargetChoice): void {
  try {
    store?.setItem(TARGET_KEY, c);
  } catch {}
}

/** How an option opens its sheet: the action and the value its amount field takes. */
export type Prefill =
  | { to: "jupiter"; action: "add"; text: string }
  | { to: "jupiter"; action: "reduce"; pct: string }
  | { to: "hyperliquid"; action: "add" | "reduce"; value: number }
  | { to: "lending"; kind: "repay" | "deposit"; reserve: string; text: string };

export interface LineOption extends DeRiskOption {
  /** Collateral / debt token of a token amount ("SOL", "USDC"). */
  symbol?: string;
  /** Reduce: the share of the size closed, 0..1. */
  share?: number;
  /** null: numbers only (no sheet for this venue or action here). */
  open: Prefill | null;
}

export interface DeRiskLine {
  protocol: AlertProtocol;
  target: number;
  /** What the target and `after` measure: the distance to liquidation, or a lending row's health buffer. */
  metric: "distance" | "buffer";
  /** The liquidation price after is a SOL price (lending rows). */
  sol: boolean;
  options: LineOption[];
  /** The protocol's own protection (stop-loss style orders), linked out. */
  protect: { label: string; href: string } | null;
}
