"use client";
// Alerts, the UI only: the all-wallets in-tab alert (always here) and, when one wallet is selected, that wallet's
// own alert and Telegram link. Checking runs in the cockpit (components/alerts/AlertRunner.tsx) for every scope,
// whether or not this card is on the board. Every wallet's alert and Telegram link are also in "Wallet groups".
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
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
    <Card {...frame("alerts", slot)} venue={HAS_BOT ? "in-tab · Telegram" : "in-tab"} state="idle">
      <InTabAlerts bare address={ALL_SCOPE} title={n > 1 ? `All ${n} wallets` : "Alert in this tab"} scope={n > 1 ? `any position in any of the ${n} watched wallets` : "any position"} />
      {sel && n > 1 && (
        <div className="border-t border-line pt-3">
          <InTabAlerts bare address={sel.address} title={`Only ${walletName(sel)}`} scope={`any position of ${walletName(sel)}`} />
        </div>
      )}
      {sel ? <TelegramSubscribe bare address={sel.address} /> : HAS_BOT ? <p className="border-t border-line pt-3 text-xs text-muted">Telegram alerts are per wallet: use the bell next to a wallet in “Wallet groups”.</p> : null}
    </Card>
  );
}
