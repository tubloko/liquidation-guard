"use client";
// S1 Telegram alerts (optional). Rendered only when NEXT_PUBLIC_TELEGRAM_BOT is set at build time: the deep link
// t.me/<bot>?start=<wallet>_<threshold bps> (or _a: each protocol's default line, lib/alerts/tiers.ts) subscribes the
// chat that presses Start. No account, no signature.
import { useState } from "react";
import { startPayload } from "@/lib/alerts/payload";
import { External } from "@/components/ui/icons";
import { WarnLine } from "@/components/ui/InfoPopover";
import { ButtonLink } from "@/components/ui/Button";
import { Field } from "@/components/ui/primitives";
import { Surface } from "@/components/ui/Surface";

const BOT = process.env.NEXT_PUBLIC_TELEGRAM_BOT;

export default function TelegramSubscribe({ address, bare = false }: { address: string; /** Inside a board card: no card chrome of its own. */ bare?: boolean }) {
  const [pct, setPct] = useState<number | null>(null);
  if (!BOT) return null;
  const href = `https://t.me/${encodeURIComponent(BOT)}?start=${startPayload(address, pct)}`;
  return (
    <Surface as="section" variant="panel" plain={bare} aria-label="Telegram alerts" className={bare ? "flex flex-col gap-2 pt-1 text-[13px]" : "flex flex-col gap-2 p-4 text-[13px]"}>
      <div className="alert-row">
        <span className="font-medium">Telegram</span>
        <span className="ml-auto text-muted" aria-hidden>
          below
        </span>
        <span className="relative">
          <Field
            type="number"
            inputMode="numeric"
            aria-label="Telegram alert line: distance to liquidation in percent, empty for each protocol's default"
            min={1}
            max={50}
            step={1}
            className={`num !min-h-9 w-[4.6rem] text-[13px] ${pct === null ? "" : "pr-7"}`}
            placeholder="Auto"
            value={pct ?? ""}
            onChange={(e) => setPct(e.target.value === "" ? null : Math.min(50, Math.max(1, Math.round(Number(e.target.value) || 10))))}
          />
          {pct !== null && <span className="num pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">%</span>}
        </span>
        <ButtonLink variant="primary" size="sm" href={href} target="_blank" rel="noreferrer" aria-label="Subscribe in Telegram">
          Subscribe <External size={13} />
        </ButtonLink>
      </div>
      <WarnLine>Checked every 5–15 min. An early warning, not a guarantee.</WarnLine>
    </Surface>
  );
}
