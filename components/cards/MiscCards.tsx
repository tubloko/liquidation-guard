"use client";
// Small cards: Pro alerts waitlist, the add-collateral entry point, and "How this is computed".
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import ProAlertsWaitlist from "@/components/waitlist/ProAlertsWaitlist";
import { Check, Code, External, Eye, Layers, Lock, Plus } from "@/components/ui/icons";
import { riskLevel } from "@/components/ui/risk";
import { walletName } from "@/components/watchlist/WalletChip";
import { fmtPct } from "@/lib/format";
import { addLabel } from "./ClosestCard";

export function ProAlertsCard(slot: CardSlot) {
  const b = useBoard();
  return (
    <Card
      {...frame("pro", slot)}
      state={b.waitlistEnabled ? "idle" : "planned"}
      message={{ title: "Sign-ups are not open on this deployment", text: "Pro alerts: a message when SOL comes close to a large liquidation cluster, and when a big one fires. The free map stays free." }}
    >
      <ProAlertsWaitlist bare enabled page="/cockpit" />
    </Card>
  );
}

export function CollateralCard(slot: CardSlot) {
  const b = useBoard();
  // Every Jupiter position that can take collateral, riskiest first (rows are sorted closest first): the way to the
  // add-collateral action from boards that have no positions table (Borrower).
  const targets = b.rows.filter((r) => r.venue === "jupiter" && b.canAdd(r));
  const jupiter = b.rows.filter((r) => r.venue === "jupiter").length;
  return (
    <Card {...frame("collateral", slot)} state={b.loadingFirst ? "loading" : "idle"}>
      <p className="text-[13px] text-muted">Push the liquidation price away. Checked instruction by instruction, simulated and shown in plain words before your wallet opens.</p>
      {targets.length === 0 ? (
        <p className="text-[12.5px] text-muted" data-testid="collateral-none">
          {jupiter ? "None of the open Jupiter Perps positions can take collateral here now (needs on-chain data, a mark price and SOL / USDC / USDT collateral)." : "No open Jupiter Perps position to add to."}
        </p>
      ) : (
        <ul className="flex max-h-[260px] flex-col gap-1.5 overflow-y-auto" aria-label="Positions that can take collateral">
          {targets.map((r) => {
            const l = addLabel(r.wallet?.access, b.connected);
            return (
              <li key={r.id} className="wl" data-level={riskLevel(r.state, r.distance)}>
                <span className="min-w-0 truncate text-[13px] font-medium">
                  {r.market} {r.side}
                  {!b.only && r.wallet ? <span className="font-normal text-muted"> · {walletName(r.wallet)}</span> : null}
                </span>
                <span className="num lvl-text ml-auto text-[13px] font-semibold">{fmtPct(r.distance)}</span>
                <button className={`btn btn-sm ${l.preview ? "" : "btn-primary"}`} onClick={() => b.addCollateral(r.id)} title={l.text} aria-label={`${l.text}: ${r.market} ${r.side}`}>
                  {l.preview ? <Eye size={13} /> : <Plus size={13} />}
                  {l.preview ? "Preview" : "Add"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

const FACTS = [
  { Icon: Lock, text: "Read-only, no keys" },
  { Icon: Layers, text: "Decoded from chain accounts" },
  { Icon: Check, text: "189 liquidation prices checked against Jupiter: all within $0.005" },
  { Icon: Code, text: "Open source" },
];

export function TrustCard(slot: CardSlot) {
  return (
    <Card {...frame("trust", slot)} state="idle">
      <ul className="flex flex-col gap-1.5 text-[12.5px] text-muted">
        {FACTS.map(({ Icon, text }) => (
          <li key={text} className="flex items-start gap-1.5">
            <Icon size={14} className="mt-0.5 shrink-0 text-safe" /> {text}
          </li>
        ))}
      </ul>
      <a className="btn btn-sm btn-ghost self-start" href="https://github.com/tubloko/liquidation-guard#how-each-number-is-computed" target="_blank" rel="noreferrer">
        Method table <External size={12} />
      </a>
    </Card>
  );
}
