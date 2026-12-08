"use client";
// S1 Telegram alerts (optional). Rendered only when NEXT_PUBLIC_TELEGRAM_BOT is set at build time: the deep link
// t.me/<bot>?start=<wallet>_<threshold bps> subscribes the chat that presses Start. No account, no signature.
import { useState } from "react";
import { startPayload } from "@/lib/alerts/telegram";
import { Bell, External } from "@/components/ui/icons";

const BOT = process.env.NEXT_PUBLIC_TELEGRAM_BOT;

export default function TelegramSubscribe({ address, bare = false }: { address: string; /** Inside a board card: no card chrome of its own. */ bare?: boolean }) {
  const [pct, setPct] = useState(10);
  if (!BOT) return null;
  const href = `https://t.me/${encodeURIComponent(BOT)}?start=${startPayload(address, pct)}`;
  return (
    <section aria-label="Telegram alerts" className={bare ? "flex flex-col gap-3 border-t border-line pt-3 text-sm" : "card flex flex-col gap-3 p-4 text-sm"}>
      <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
        <Bell size={16} className="text-accent" /> Alert in Telegram
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <span>Message me below</span>
        <span className="relative">
          <input
            type="number"
            inputMode="numeric"
            aria-label="Telegram alert threshold in percent"
            min={1}
            max={50}
            step={1}
            className="field num !min-h-9 w-[4.6rem] pr-7 text-sm"
            value={pct}
            onChange={(e) => setPct(Math.min(50, Math.max(1, Math.round(Number(e.target.value) || 10))))}
          />
          <span className="num pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">%</span>
        </span>
        <span>to liquidation</span>
        <a className="btn btn-primary ml-auto" href={href} target="_blank" rel="noreferrer">
          Subscribe in Telegram <External size={13} />
        </a>
      </div>
      <p className="text-xs leading-relaxed text-faint">Checked every 5–15 min by a scheduled job: an early warning, not a guarantee. /stop in the chat unsubscribes.</p>
    </section>
  );
}
