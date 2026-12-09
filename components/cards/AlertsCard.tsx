"use client";
// Alerts, the UI only: the all-wallets in-tab alert (always here) and, when one wallet is selected, that wallet's
// own alert and Telegram link. Checking runs in the cockpit (components/alerts/AlertRunner.tsx) for every scope,
// whether or not this card is on the board. Every wallet's alert and Telegram link are also in "Wallets".
import Card from "@/components/card/Card";
import { CARD_META, frame, type CardSlot } from "@/components/card/meta";
import AlertLines from "@/components/alerts/AlertLines";
import { useBoard } from "@/components/board/context";
import InTabAlerts from "@/components/alerts/InTabAlerts";
import TelegramSubscribe from "@/components/alerts/TelegramSubscribe";
import { walletName } from "@/components/watchlist/WalletChip";
import { ALL_SCOPE } from "@/lib/alerts/engine";

const HAS_BOT = !!process.env.NEXT_PUBLIC_TELEGRAM_BOT;

export default function AlertsCard(slot: CardSlot) {
  const b = useBoard();
  const n = b.addresses.length;
  const sel = b.only ? b.tags[b.only] : null;
  return (
    <Card {...frame("alerts", slot)} provenance={<AlertLines lead={CARD_META.alerts.provenance} />} state="idle">
      <InTabAlerts bare address={ALL_SCOPE} title={n > 1 ? "All wallets" : "Tab alerts"} caveat={!(sel && n > 1)} />
      {sel && n > 1 && <InTabAlerts bare address={sel.address} title={walletName(sel)} />}
      {sel ? <TelegramSubscribe bare address={sel.address} /> : HAS_BOT ? <p className="pt-1 text-[13px] text-muted">Telegram: per wallet, via the bell in Wallets.</p> : null}
    </Card>
  );
}
