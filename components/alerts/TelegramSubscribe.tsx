"use client";
// S1 Telegram alerts (optional). Rendered only when NEXT_PUBLIC_TELEGRAM_BOT is set at build time: the deep link
// t.me/<bot>?start=<wallet>_<threshold bps> subscribes the chat that presses Start. No account, no signature.
import { useState } from "react";
import { startPayload } from "@/lib/alerts/telegram";

const BOT = process.env.NEXT_PUBLIC_TELEGRAM_BOT;

export default function TelegramSubscribe({ address }: { address: string }) {
  const [pct, setPct] = useState(10);
  if (!BOT) return null;
  const href = `https://t.me/${encodeURIComponent(BOT)}?start=${startPayload(address, pct)}`;
  return (
    <section aria-label="Telegram alerts" className="flex flex-wrap items-center gap-2 rounded border border-[var(--border)] p-3 text-sm">
      <span className="font-medium">Telegram alert below</span>
      <input
        type="number"
        aria-label="Telegram alert threshold in percent"
        min={1}
        max={50}
        step={1}
        className="num w-16 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
        value={pct}
        onChange={(e) => setPct(Math.min(50, Math.max(1, Math.round(Number(e.target.value) || 10))))}
      />
      <span>%</span>
      <a className="rounded bg-[var(--accent)] px-2 py-1 font-medium text-white" href={href} target="_blank" rel="noreferrer">
        Subscribe in Telegram
      </a>
      <span className="w-full text-xs text-[var(--muted)]">Checked every 5–15 min by a scheduled job: an early warning, not a guarantee. /stop in the chat unsubscribes.</span>
    </section>
  );
}
