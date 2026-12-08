"use client";
// Small cards: Pro alerts waitlist, the add-collateral entry point, and "How this is computed".
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import ProAlertsWaitlist from "@/components/waitlist/ProAlertsWaitlist";
import { Check, Code, External, Eye, Layers, Lock, Plus } from "@/components/ui/icons";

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
  // The riskiest Jupiter position that can take collateral (rows are sorted closest first).
  const target = b.rows.find((r) => r.venue === "jupiter" && b.canAdd(r));
  const watch = !target?.wallet || target.wallet.access === "watch";
  return (
    <Card {...frame("collateral", slot)} state="idle">
      <p className="text-[13px] text-muted">Push the liquidation price away. Checked instruction by instruction, simulated and shown in plain words before your wallet opens.</p>
      <button className="btn btn-sm self-start" disabled={!target} onClick={() => target && b.addCollateral(target.id)} title={target ? `${target.market} ${target.side}` : "Needs an open Jupiter Perps position with on-chain data and SOL / USDC / USDT collateral"}>
        {watch ? <Eye size={13} /> : <Plus size={13} />}
        {target ? `${watch ? "Preview" : "Add"} · ${target.market} ${target.side}` : "No position to add to"}
      </button>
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
