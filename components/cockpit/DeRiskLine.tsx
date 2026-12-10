"use client";
// De-risk line under a position that is closer to liquidation than the target (lib/derisk/lines.ts): per action its
// venue offers, the amount, the fee and the liquidation price after. An option opens the position's own action sheet
// with that amount filled in, through the same opener as the row's own button; the user reviews and signs there. Venues
// without a sheet here get the numbers only. The target (each protocol's alert line, 20 %, 30 %) is one choice per device.
import type { DeRiskLine as Line, LineOption, Prefill, TargetChoice } from "@/lib/derisk/target";
import { TARGET_CHOICES } from "@/lib/derisk/target";
import { DEFAULT_LINE } from "@/lib/alerts/defaultLine";
import { fmtPct, fmtPrice, fmtUsd } from "@/lib/format";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/primitives";
import InfoPopover from "@/components/ui/InfoPopover";
import { External } from "@/components/ui/icons";

export interface DeRiskProps {
  lines: Map<string, Line>;
  choice: TargetChoice;
  onChoice: (c: TargetChoice) => void;
  /** Stores the option's amount for the sheet the row's opener is about to open (`id`: the row id). */
  prefill: (id: string, p: Prefill) => void;
}

/** The host's sheet openers (the same callbacks as the row's own buttons); an option without one shows numbers only. */
export type Openers = Partial<Record<"add" | "reduce" | "lend", (id: string) => void>>;
const openerOf = (p: Prefill, o: Openers) => (p.to === "lending" ? o.lend : p.action === "add" ? o.add : o.reduce);

const STABLE = new Set(["USDC", "USDT", "PYUSD", "USDS", "USDG", "FDUSD"]);
const tokens = (n: number) => (n >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : n.toLocaleString("en-US", { maximumSignificantDigits: 4 }));

function words(o: LineOption, l: Line): { what: string; then: string } {
  const after = l.metric === "buffer" ? `buffer ${fmtPct(o.after)}` : o.liqAfter === null ? "no liq. price" : `liq. ${l.sol ? "SOL " : ""}${fmtPrice(o.liqAfter)}`;
  const fee = o.feeUsd !== null ? `fee ${fmtUsd(o.feeUsd)} · ` : "";
  if (o.kind === "reduce") return { what: `Reduce ${fmtPct(o.share ?? null, 0)}`, then: `${fee}${after}` };
  const usd = o.symbol && !STABLE.has(o.symbol.toUpperCase()) ? `${fmtUsd(o.usd, { compact: true })} · ` : "";
  if (o.kind === "repay") return { what: `Repay ${tokens(o.amount)} ${o.symbol}`, then: `${usd}${after}` };
  if (o.symbol) return { what: `Add ${tokens(o.amount)} ${o.symbol}`, then: `${usd}${after}` };
  return { what: `${l.protocol === "hyperliquid" ? "Add margin" : "Add"} ${fmtUsd(o.usd, { compact: true })}`, then: after };
}

export default function DeRiskLine({ id, line, derisk, open }: { id: string; line: Line; derisk: DeRiskProps; open: Openers }) {
  const { choice, onChoice } = derisk;
  const auto = DEFAULT_LINE[line.protocol];
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]" data-testid="derisk-line" data-position-line={id}>
      <span className="text-muted">Back to</span>
      <Segmented
        mode="pressed"
        label={line.metric === "buffer" ? "Target health buffer" : "Target distance"}
        value={choice}
        onChange={onChoice}
        itemClassName="num"
        options={TARGET_CHOICES.map((c) => ({ value: c, label: fmtPct(c === "line" ? auto : Number(c), 0), title: c === "line" ? "The alert line of this protocol" : undefined }))}
      />
      {line.options.map((o) => {
        const w = words(o, line);
        const body = (
          <>
            <b className="font-semibold">{w.what}</b>
            <span className="num text-muted">{w.then}</span>
          </>
        );
        const opener = o.open ? openerOf(o.open, open) : undefined;
        return opener ? (
          <Button key={o.kind} size="xs" className="gap-1.5" onClick={() => (derisk.prefill(id, o.open!), opener(id))} data-option={o.kind} title="Opens the sheet with this amount">
            {body}
          </Button>
        ) : (
          <span key={o.kind} className="inline-flex min-h-7 items-center gap-1.5 px-2" data-option={o.kind}>
            {body}
          </span>
        );
      })}
      {line.protect && (
        <ButtonLink variant="ghost" size="xs" href={line.protect.href} target="_blank" rel="noreferrer" title={`${line.protect.label} (new tab)`}>
          {line.protect.label} <External size={12} />
        </ButtonLink>
      )}
      <InfoPopover label="these amounts">
        Each amount on its own reaches the target at current prices. The sheet re-reads the position before you sign.
      </InfoPopover>
    </div>
  );
}
