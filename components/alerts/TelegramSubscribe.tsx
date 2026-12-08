"use client";
// S1 Telegram alerts (optional). Rendered only when NEXT_PUBLIC_TELEGRAM_BOT is set at build time: the deep link
// t.me/<bot>?start=<wallet>_<threshold bps> subscribes the chat that presses Start. No account, no signature.
import { useState } from "react";
import { startPayload } from "@/lib/alerts/telegram";
import { External } from "@/components/ui/icons";
import { WarnLine } from "@/components/ui/InfoPopover";

const BOT = process.env.NEXT_PUBLIC_TELEGRAM_BOT;

export default function TelegramSubscribe({ address, bare = false }: { address: string; /** Inside a board card: no card chrome of its own. */ bare?: boolean }) {
  const [pct, setPct] = useState(10);
  if (!BOT) return null;
  const href = `https://t.me/${encodeURIComponent(BOT)}?start=${startPayload(address, pct)}`;
  return (
    <section aria-label="Telegram alerts" className={bare ? "flex flex-col gap-2 border-t border-line pt-3 text-[13px]" : "card flex flex-col gap-2 p-4 text-[13px]"}>
      <div className="alert-row">
        <span className="font-medium">Telegram</span>
        <span className="ml-auto text-muted" aria-hidden>
          below
        </span>
        <span className="relative">
          <input
            type="number"
            inputMode="numeric"
            aria-label="Telegram alert threshold: distance to liquidation in percent"
            min={1}
            max={50}
            step={1}
            className="field num !min-h-9 w-[4.6rem] pr-7 text-[13px]"
            value={pct}
            onChange={(e) => setPct(Math.min(50, Math.max(1, Math.round(Number(e.target.value) || 10))))}
          />
          <span className="num pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">%</span>
        </span>
        <a className="btn btn-sm btn-primary" href={href} target="_blank" rel="noreferrer" aria-label="Subscribe in Telegram">
          Subscribe <External size={13} />
        </a>
      </div>
      <WarnLine>Checked every 5–15 min. An early warning, not a guarantee.</WarnLine>
    </section>
  );
}
