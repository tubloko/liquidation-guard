"use client";
// Liquidation history of one wallet (opt-in card: Everything preset, "More cards", or a shared /w/<wallet>?card=liquidations
// link). Computed in this browser when the card is on the board (lib/liqHistory/wallet.ts, loaded on demand); the
// server never stores the address. Summary first, then one row per liquidation with its source.
import { useEffect, useMemo, useState } from "react";
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import { walletName } from "@/components/watchlist/WalletChip";
import { Copy, Check, External, Reset } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Pill, Select, Tile } from "@/components/ui/primitives";
import { useCopy } from "@/components/ui/hooks";
import { isEvmAddress } from "@/lib/address";
import { fmtPct, fmtUsd } from "@/lib/format";
import { summarize, VENUE_NAME, type LiqCoverage, type LiqEvent, type LiqSource } from "@/lib/liqHistory/types";

const DAYS = 90;
const ROWS = 8;
const CACHE_MS = 10 * 60_000;
type Result = { events: LiqEvent[]; coverage: LiqCoverage[] };
const cache = new Map<string, { at: number; r: Result }>();

const SOURCE_SHORT: Record<LiqSource, string> = { event: "chain event", log: "chain log", indexer: "indexer", api: "venue API" };

/** Loads the reader on demand (decoders, PDAs, the GMTrade and Hyperliquid clients stay out of the board's bundle). */
async function readHistory(address: string, onProgress: (d: number, t: number) => void): Promise<Result> {
  const [{ solanaHistory, hyperliquidHistory }, { rpc }, { rpcLendingIo }, { httpHlIo }, { GMTRADE_INDEXER }] = await Promise.all([
    import("@/lib/liqHistory/wallet"),
    import("@/lib/rpc/client"),
    import("@/lib/lending/io"),
    import("@/lib/hyperliquid/api"),
    import("@/lib/liqHistory/gmtrade"),
  ]);
  const hl = httpHlIo();
  const io = {
    rpc: <T,>(method: string, params: unknown[]) => rpc<T>(method, params, { retries: 3 }),
    lending: rpcLendingIo(),
    async gmtrade(body: string) {
      const r = await fetch(GMTRADE_INDEXER, { method: "POST", headers: { "content-type": "application/json" }, body, credentials: "omit" });
      if (!r.ok) throw new Error(`GMTrade indexer HTTP ${r.status}`);
      return r.json();
    },
    hl: (body: Record<string, unknown>) => hl.info(body as Parameters<typeof hl.info>[0]),
    nowSec: () => Math.floor(Date.now() / 1000),
  };
  return isEvmAddress(address) ? hyperliquidHistory(address, io, onProgress) : solanaHistory(address, io, onProgress);
}

function explorer(e: LiqEvent): string | null {
  if (!e.tx) return null;
  return e.venue === "hyperliquid" ? `https://app.hyperliquid.xyz/explorer/tx/${e.tx}` : `https://solscan.io/tx/${e.tx}`;
}

const dateOf = (t: number) => new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

export function LiqHistoryCard(slot: CardSlot) {
  const b = useBoard();
  const [pick, setPick] = useState<string | null>(null);
  const address = b.only ?? (pick && b.addresses.includes(pick) ? pick : b.addresses[0] ?? null);
  const [state, setState] = useState<{ address: string; r?: Result; error?: string; progress?: [number, number] } | null>(null);
  const [all, setAll] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [copied, copy] = useCopy();

  useEffect(() => {
    if (!address) return;
    const hit = cache.get(address);
    if (hit && Date.now() - hit.at < CACHE_MS && nonce === 0) {
      setState({ address, r: hit.r });
      return;
    }
    let live = true;
    setState({ address, progress: [0, 1] });
    readHistory(address, (d, t) => live && setState((s) => (s && s.address === address && !s.r ? { ...s, progress: [d, t] } : s)))
      .then((r) => {
        cache.set(address, { at: Date.now(), r });
        if (live) setState({ address, r });
      })
      .catch((e) => live && setState({ address, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, [address, nonce]);

  const r = state?.address === address ? state.r : undefined;
  const sum = useMemo(() => (r ? summarize(r.events) : null), [r]);
  const partial = r?.coverage.filter((c) => !c.unavailable && (c.partial || c.error)) ?? [];
  const rows = r ? (all ? r.events : r.events.slice(0, ROWS)) : [];
  const share = () => address && copy(`${window.location.origin}/w/${address}?card=liquidations`);

  const header = b.addresses.length > 1 && !b.only && (
    <Select aria-label="Wallet" className="max-w-[220px]" value={address ?? ""} onChange={(e) => setPick(e.target.value)}>
      {b.addresses.map((a) => (
        <option key={a} value={a}>
          {walletName({ address: a, label: b.tags[a]?.label })}
        </option>
      ))}
    </Select>
  );

  if (!address) return <Card {...frame("liqhist", slot)} state="empty" message={{ text: "Add a wallet to see its liquidations." }} />;
  if (state?.error && state.address === address)
    return (
      <Card
        {...frame("liqhist", slot)}
        state="error"
        message={{ title: "Could not read the liquidation history", text: "Past liquidations may be missing." }}
        onRetry={() => setNonce((n) => n + 1)}
      />
    );
  if (!r) {
    const [d, t] = state?.progress ?? [0, 1];
    return (
      <Card {...frame("liqhist", slot)} state="idle">
        {header}
        <p className="text-[13px] text-muted" role="status">
          Checking transactions… {t > 1 ? `${Math.min(d, t)} of ${t}` : ""}
        </p>
      </Card>
    );
  }

  return (
    <Card
      {...frame("liqhist", slot)}
      state="live"
      age={<span className="num">{DAYS} d</span>}
      notice={
        partial.length ? (
          <span>
            {partial
              .map((c) =>
                c.error && c.checked === 0
                  ? `Could not read ${VENUE_NAME[c.venue]}. Its liquidations may be missing.`
                  : c.error
                    ? `${VENUE_NAME[c.venue]}: some transactions could not be read.`
                    : `${VENUE_NAME[c.venue]}: latest ${c.checked} of ${c.listed.toLocaleString("en-US")} transactions checked.`,
              )
              .join(" ")}
          </span>
        ) : undefined
      }
    >
      {header}
      <div className="grid grid-cols-2 gap-2">
        <Tile label="Liquidated" value={`${sum!.count}×`} />
        <Tile label="Penalties" value={fmtUsd(sum!.penaltyUsd)} sub={sum!.unpriced ? `${sum!.unpriced} not valued` : undefined} />
      </div>
      {r.events.length === 0 ? (
        <p className="text-[13px] text-muted" data-testid="liqhist-none">
          {partial.some((c) => c.error) ? "None found in the venues read." : `No liquidations in the last ${DAYS} days.`}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]" data-testid="liqhist-table">
            <thead>
              <tr className="text-left font-mono text-[11px] text-muted">
                <th className="py-1 pr-2 font-normal">Date (UTC)</th>
                <th className="py-1 pr-2 font-normal">Venue</th>
                <th className="py-1 pr-2 font-normal">Market</th>
                <th className="py-1 pr-2 text-right font-normal">Size</th>
                <th className="py-1 text-right font-normal">Penalty</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e, i) => {
                const url = explorer(e);
                return (
                  <tr key={`${e.tx ?? ""}:${e.market}:${i}`} className="align-top">
                    <td className="num py-1 pr-2 whitespace-nowrap">
                      {url ? (
                        <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline" title="Open the transaction">
                          {dateOf(e.time)} <External size={11} className="text-muted" />
                        </a>
                      ) : (
                        dateOf(e.time)
                      )}
                    </td>
                    <td className="py-1 pr-2">
                      <span className="block whitespace-nowrap">{VENUE_NAME[e.venue]}</span>
                      <span className="block font-mono text-[11px] text-muted" title={e.how}>
                        {SOURCE_SHORT[e.source]}
                      </span>
                    </td>
                    <td className="py-1 pr-2">
                      <span className="inline-flex flex-wrap items-center gap-1">
                        {e.market}
                        {e.side && <Pill side={e.side}>{e.side}</Pill>}
                        {e.kind === "backstop" && <span className="font-mono text-[11px] text-muted">backstop</span>}
                      </span>
                      {e.move !== undefined && e.move !== null && <span className="num block text-[11px] text-muted">{fmtPct(e.move, 2)} from entry</span>}
                    </td>
                    <td className="num py-1 pr-2 text-right">{fmtUsd(e.sizeUsd, { compact: true })}</td>
                    <td className="num py-1 text-right" title={e.how}>
                      {fmtUsd(e.penaltyUsd)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {r.events.length > ROWS && (
          <Button variant="ghost" size="sm" onClick={() => setAll((x) => !x)}>
            {all ? "Show fewer" : `Show all ${r.events.length}`}
          </Button>
        )}
        <Button size="sm" onClick={share} aria-label="Copy a link to this history">
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Share"}
        </Button>
        {r.coverage.some((c) => c.error) && (
          <Button variant="ghost" size="sm" onClick={() => setNonce((n) => n + 1)}>
            <Reset size={13} /> Retry
          </Button>
        )}
      </div>
    </Card>
  );
}
