"use client";
// Alerts: the in-tab alert for the wallets on screen and, for one selected wallet, the Telegram subscription.
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import InTabAlerts from "@/components/alerts/InTabAlerts";
import TelegramSubscribe from "@/components/alerts/TelegramSubscribe";

const HAS_BOT = !!process.env.NEXT_PUBLIC_TELEGRAM_BOT;

export default function AlertsCard(slot: CardSlot) {
  const b = useBoard();
  return (
    <Card {...frame("alerts", slot)} venue={HAS_BOT ? "in-tab · Telegram" : "in-tab"} state="idle">
      <InTabAlerts bare address={b.only ?? "all"} items={b.alertItems} scope={b.alertScope} />
      {b.only ? <TelegramSubscribe bare address={b.only} /> : HAS_BOT ? <p className="border-t border-line pt-3 text-xs text-muted">Telegram alerts are set per wallet: pick one in “Wallet groups”.</p> : null}
    </Card>
  );
}
