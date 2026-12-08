"use client";
// Wallets: one line per wallet (name · positions · size · closest distance); the read age and which venue is loading
// or failed appear only when something is wrong (visible text, not a tooltip); pick a wallet to scope the board to
// it. Per-wallet controls live here: switch to sign, retry, and the bell that opens that
// wallet's own alert settings and Telegram link without selecting the wallet. The full manager (add, rename, group,
// remove) stays on /wallets.
import { TLink } from "@/components/ui/RouteTransition";
import { useEffect, useRef } from "react";
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import InTabAlerts from "@/components/alerts/InTabAlerts";
import TelegramSubscribe from "@/components/alerts/TelegramSubscribe";
import { AccessBadge, WalletDot, walletName } from "@/components/watchlist/WalletChip";
import { Alert, Bell, Eye, Gear, Reset, Spinner } from "@/components/ui/icons";
import { fmtAge, fmtPct, fmtUsd } from "@/lib/format";
import type { WalletSummary } from "@/lib/watchlist/types";

const level = (c: number | null | undefined, unknown?: number) => {
  const known = c === null || c === undefined ? undefined : c <= 0 ? "liquidated" : c < 0.05 ? "danger" : c < 0.1 ? "watch" : "safe";
  // Fail closed: a wallet with any unknown row is never shown as safe.
  return unknown && (!known || known === "safe") ? "unknown" : known;
};

/** Which venue failed, in words ("Jupiter failed", "Phoenix failed", "both venues failed"), from the loader's error text. */
export function failedVenue(s: Pick<WalletSummary, "load" | "error">): string | null {
  if (s.load !== "error" && s.load !== "stale") return null;
  const j = !!s.error?.includes("Jupiter:"), p = !!s.error?.includes("Phoenix:");
  return j && p ? "both venues failed" : j ? "Jupiter failed" : p ? "Phoenix failed" : "a read failed";
}

export default function WalletsCard(slot: CardSlot) {
  const b = useBoard();
  const n = b.addresses.length;
  const open = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (b.alertsFor) open.current?.scrollIntoView({ block: "nearest" });
  }, [b.alertsFor]);
  return (
    <Card {...frame("wallets", slot)} age={<span className="num">{n}</span>} state="idle">
      <ul className="flex max-h-[420px] flex-col gap-1.5 overflow-y-auto" aria-label="Wallets">
        {b.addresses.map((a) => {
          const tag = b.tags[a], s = b.summaries[a], ctl = b.walletControls?.(a);
          if (!tag) return null;
          const busy = !s || ((s.load === "loading" || s.load === "queued") && s.positions === undefined);
          const failed = s ? failedVenue(s) : null;
          const alerts = b.alertsFor === a;
          // "Read … ago" only when the read is old (over a minute) or a venue failed.
          const old = s?.updatedAt ? Date.now() - s.updatedAt > 60_000 : false;
          return (
            <li key={a} ref={alerts ? open : undefined} className="wl" aria-current={b.only === a} data-level={level(s?.closest, s?.unknown)} data-load={s?.load} data-wallet-row>
              <button className="flex min-w-0 items-center gap-2 rounded-md text-left" onClick={() => b.select(a)} title={`Show only ${walletName(tag)}`}>
                <WalletDot color={tag.color} />
                <span className={`min-w-0 truncate text-[13px] font-medium ${tag.label ? "" : "num"}`}>{walletName(tag)}</span>
              </button>
              {tag.access === "watch" ? (
                <span className="text-muted" title="Watch-only: read-only until its owner connects" data-access="watch">
                  <Eye size={13} />
                  <span className="sr-only">Watch-only</span>
                </span>
              ) : (
                <AccessBadge access={tag.access} via={tag.via} />
              )}
              {busy ? (
                <span className="ml-auto flex items-center gap-1.5 text-[13px] text-muted" role="status">
                  <Spinner size={12} /> Loading…
                </span>
              ) : s.load === "error" ? null : (
                <span className="num ml-auto flex items-center gap-1.5 text-[13px]" data-wallet-stats>
                  <span className="sr-only">Positions </span>
                  {s.positions ?? 0}
                  <span aria-hidden>·</span>
                  <span className="sr-only">size </span>
                  {fmtUsd(s.sizeUsd ?? 0, { compact: true })}
                  <span aria-hidden>·</span>
                  <span className="sr-only">closest </span>
                  <span className="lvl-text font-semibold">{fmtPct(s.closest ?? null)}</span>
                  <span className="sr-only">
                    {" "}burn per hour {s.burnPerHourUsd === null || s.burnPerHourUsd === undefined ? "unknown" : fmtUsd(s.burnPerHourUsd, { sign: true })}
                  </span>
                </span>
              )}
              <span className={`flex items-center gap-1.5 ${!busy && s.load === "error" ? "ml-auto" : ""}`}>
                {ctl?.action}
                <button className="btn btn-sm btn-icon !w-[30px]" aria-expanded={alerts} aria-label={`Alerts for ${walletName(tag)}`} title="Alerts for this wallet" onClick={() => b.openAlerts(alerts ? null : a)}>
                  <Bell size={14} />
                </button>
              </span>
              {busy ? null : s.load === "error" ? (
                <span className="flex w-full flex-wrap items-center gap-2 text-[13px] text-danger" role="alert">
                  <Alert size={13} /> Not read: {failed}. <span className="text-muted">{s.error}</span>
                  <button className="btn btn-sm ml-auto" onClick={() => b.retry(a)}>
                    <Reset size={12} /> Retry
                  </button>
                </span>
              ) : (
                (s.pending || failed || old) && (
                  <span className="flex w-full flex-wrap items-center gap-2 text-[13px]" data-level="watch" role="status">
                    {s.pending && (
                      <span className="flex items-center gap-1.5 text-muted">
                        <Spinner size={12} /> {s.pending} still loading
                      </span>
                    )}
                    {failed && (
                      <span className="lvl-text flex items-center gap-1.5 font-medium">
                        <Alert size={13} /> {failed.charAt(0).toUpperCase() + failed.slice(1)}: its positions may be missing or old
                      </span>
                    )}
                    {(failed || old) && s.updatedAt ? <span className="num text-muted">Read {fmtAge(Date.now() - s.updatedAt)} ago</span> : null}
                    {failed && (
                      <button className="btn btn-sm ml-auto" onClick={() => b.retry(a)}>
                        <Reset size={12} /> Retry
                      </button>
                    )}
                  </span>
                )
              )}
              {ctl?.notice && <div className="w-full">{ctl.notice}</div>}
              {alerts && (
                <div id={`alerts-${a}`} className="flex w-full flex-col gap-3 border-t border-line pt-3">
                  <InTabAlerts bare address={a} title={walletName(tag)} />
                  <TelegramSubscribe bare address={a} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        {b.only && n > 1 && (
          <button className="btn btn-sm" onClick={() => b.select("all")}>
            All
          </button>
        )}
        <TLink href="/wallets" className="btn btn-sm btn-ghost">
          <Gear size={13} /> Manage
        </TLink>
      </div>
    </Card>
  );
}
