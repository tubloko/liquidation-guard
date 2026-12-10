"use client";
// "Latest liquidations" strip on /map/<symbol>: the newest liquidations across venues from the collector's feed
// (lib/liqHistory/feed.ts), this market's first, plus the 24 h count, size and penalties. Who-agnostic: the feed holds
// no wallet, account or transaction. Hidden while the feed file does not exist yet (before the collector writes it).
import { useEffect, useMemo, useState } from "react";
import { usePolling } from "@/lib/hooks/usePolling";
import { DATA_BASE_URL } from "@/lib/data/fetchMap";
import { coverage, FEED_FILE, FEED_VENUES, parseFeed, totals, touches, type FeedEvent, type LiqFeed } from "@/lib/liqHistory/feed";
import { VENUE_NAME } from "@/lib/liqHistory/types";
import { fmtAge, fmtPct, fmtUsd } from "@/lib/format";
import { Surface } from "@/components/ui/Surface";
import InfoPopover from "@/components/ui/InfoPopover";
import { Alert, Flame } from "@/components/ui/icons";
import { Badge, Pill, Segmented } from "@/components/ui/primitives";
import { FEED_ANCHOR } from "@/lib/pulse/links";

const SHOWN = 8;
const STALE_MS = 60 * 60_000;

const MISSING = "no feed yet";
async function fetchFeed(signal: AbortSignal): Promise<LiqFeed> {
  const r = await fetch(`${DATA_BASE_URL}/${FEED_FILE}`, { signal, cache: "no-store" });
  if (r.status === 404) throw new Error(MISSING);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const f = parseFeed(await r.json());
  if (!f) throw new Error("unreadable feed");
  return f;
}

function Item({ e, now }: { e: FeedEvent; now: number }) {
  return (
    <li className="flex min-w-[190px] shrink-0 flex-col gap-0.5 py-1" data-testid="liqfeed-item">
      <span className="flex items-center gap-1.5 text-[13px] font-medium">
        {e.market}
        {e.side && <Pill side={e.side}>{e.side}</Pill>}
      </span>
      <span className="num text-[13px]">
        {fmtUsd(e.sizeUsd, { compact: true })}
        {e.penaltyUsd !== null && <span className="text-muted"> · penalty {fmtUsd(e.penaltyUsd, { compact: true })}</span>}
      </span>
      <span className="num font-mono text-[11px] text-muted">
        {VENUE_NAME[e.venue]} · {fmtAge(Math.max(0, now - e.time * 1000))} ago
        {e.move !== undefined && e.move !== null && ` · ${fmtPct(e.move, 1)} from entry`}
      </span>
    </li>
  );
}

export default function LiqFeedStrip({ symbol }: { symbol: string }) {
  const p = usePolling("liqfeed", fetchFeed, 120_000);
  const [scope, setScope] = useState<"market" | "all">("market");
  const now = Date.now();
  const feed = p.data ?? null;
  const view = useMemo(() => {
    if (!feed) return null;
    const mine = (e: FeedEvent) => touches(e, symbol);
    const filter = scope === "market" ? mine : undefined;
    const sinceSec = Math.floor(now / 1000) - 86400;
    const low = FEED_VENUES.filter((v) => {
      const c = coverage(feed.venues[v], sinceSec);
      return c !== null && c < 0.98;
    });
    return { events: feed.events.filter((e) => !filter || filter(e)).slice(0, SHOWN), day: totals(feed.events, sinceSec, filter), low };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, scope, symbol, Math.floor(now / 60_000)]);

  // The pulse panel links here (/map/<M>#latest-liquidations); the strip arrives after the page, so scroll once it does.
  const ready = !!feed;
  useEffect(() => {
    if (ready && window.location.hash === `#${FEED_ANCHOR}`) document.getElementById(FEED_ANCHOR)?.scrollIntoView({ block: "start" });
  }, [ready]);

  if ((!feed && p.error === MISSING) || (!feed && !p.error)) return null;
  if (!feed)
    return (
      <p className="flex items-center gap-2 text-[13px]" role="status" data-testid="liqfeed-error">
        <Alert size={14} className="text-watch" /> Could not read the latest liquidations. Retrying.
      </p>
    );
  const age = now - Date.parse(feed.generatedAt);
  return (
    <Surface as="section" id={FEED_ANCHOR} aria-labelledby="liqfeed-title" data-testid="liqfeed" className="scroll-mt-20">
      <div className="wcard-b gap-2 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Flame size={14} className="text-danger" />
            <h2 id="liqfeed-title" className="text-[15px] font-semibold">
              Latest liquidations
            </h2>
            <InfoPopover label="the latest liquidations" anchor="liq-feed">
              Read from Solana every ~10 min: Jupiter Perps, marginfi and Jupiter Lend events and Kamino program logs; GMTrade from its indexer. No wallets.
            </InfoPopover>
            {age > STALE_MS && (
              <Badge level="watch">
                <Alert size={12} /> {fmtAge(age)} old
              </Badge>
            )}
          </div>
          <Segmented
            mode="pressed"
            label="Liquidations shown"
            value={scope}
            options={[
              { value: "market", label: symbol },
              { value: "all", label: "All" },
            ]}
            onChange={setScope}
          />
        </div>
        <p className="num text-[13px]" data-testid="liqfeed-day">
          <span className="font-semibold">{view!.day.count.toLocaleString("en-US")}</span> in 24 h · {fmtUsd(view!.day.sizeUsd, { compact: true })} size ·{" "}
          {fmtUsd(view!.day.penaltyUsd, { compact: true })} penalties
        </p>
        {view!.low.length > 0 && (
          <p className="flex items-center gap-1.5 text-[13px]">
            <Alert size={13} className="shrink-0 text-watch" /> Partly read: {view!.low.map((v) => VENUE_NAME[v]).join(", ")}. Counts may be low.
          </p>
        )}
        {view!.events.length ? (
          <ol className="-mx-1 flex gap-4 overflow-x-auto px-1 pb-1" aria-label="Latest liquidations">
            {view!.events.map((e) => (
              <Item key={e.id} e={e} now={now} />
            ))}
          </ol>
        ) : (
          <p className="text-[13px] text-muted">None in the last 7 days.</p>
        )}
      </div>
    </Surface>
  );
}
