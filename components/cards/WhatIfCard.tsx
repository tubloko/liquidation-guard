"use client";
// What-if slider (components/whatif/WhatIfPanel.tsx, unchanged logic) inside a card.
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import WhatIfPanel from "@/components/whatif/WhatIfPanel";

export default function WhatIfCard(slot: CardSlot) {
  const b = useBoard();
  const markets = [...new Set(b.whatIf.map((p) => p.underlying))];
  return (
    <Card
      {...frame("whatif", slot)}
      {...(markets.length ? { venue: markets.join(" · ") } : null)}
      state={b.loadingFirst ? "loading" : b.whatIf.length === 0 ? "empty" : "idle"}
      message={{ text: b.rows.length ? "No position here has a price to move against (no mark or no liquidation data)." : "Open a position and drag the price here to see where it is liquidated." }}
    >
      <WhatIfPanel bare positions={b.whatIf} maps={b.maps} marks={b.marks} tags={b.whatIfTags} />
    </Card>
  );
}
