"use client";
// Action buttons under an answer (propose_action, lib/ask/tools.ts). A click brings up the position on the board with
// the banner an alert link shows: the row highlighted and its sheet behind a button (on the wallet's own page through
// lib/ask/bus.ts openAskAction, elsewhere by going to /w/<wallet>?pos=…&act=…&src=ask). Nothing opens by itself; the
// sheet re-reads the chain, simulates, and the user signs there. Look: a gradient-edged secondary button (ask.css,
// data-ask="action"); the safety line under it stays plain text.
import { Button } from "@/components/ui/Button";
import { Sparkle } from "@/components/ui/icons";
import { openAskAction } from "@/lib/ask/bus";
import type { AskAction } from "@/lib/ask/shared";

const LABEL = (a: AskAction) => (a.act === "repay" ? "Repay or add" : a.venue === "Hyperliquid" ? "Add margin" : "Add collateral");

export default function AskActions({ actions, wallet, onWalletPage }: { actions: AskAction[]; wallet: string | null; onWalletPage: boolean }) {
  if (!actions.length || !wallet) return null;
  return (
    <div className="flex flex-col gap-2" data-ask="actions">
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => (
          <Button
            key={`${a.id}:${a.act}`}
            size="sm"
            data-ask="action"
            onClick={() => {
              if (onWalletPage) openAskAction({ rowId: `${wallet}|${a.id}`, act: a.act });
              else window.location.assign(`/w/${wallet}?${new URLSearchParams({ pos: a.id, act: a.act, src: "ask" }).toString()}`);
            }}
          >
            <Sparkle size={13} />
            <span>
              {LABEL(a)} · {a.label}
            </span>
          </Button>
        ))}
      </div>
      <p className="text-[13px] text-muted">Shows the position and its sheet. You review and sign there.</p>
    </div>
  );
}
