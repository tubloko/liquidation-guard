"use client";
// Wallet groups: every watched wallet with its label, colour, access, position count and closest distance; pick one
// to scope the board to it. Per-wallet controls (connect to act / switch to sign) live here. The full manager
// (add, rename, group, remove) stays on /wallets.
import Link from "next/link";
import Card from "@/components/card/Card";
import { frame, type CardSlot } from "@/components/card/meta";
import { useBoard } from "@/components/board/context";
import { AccessBadge, WalletDot, walletName } from "@/components/watchlist/WalletChip";
import { Alert, Gear, Reset, Spinner } from "@/components/ui/icons";
import { fmtPct } from "@/lib/format";

const level = (c: number | null | undefined, unknown?: number) => {
  const known = c === null || c === undefined ? undefined : c <= 0 ? "liquidated" : c < 0.05 ? "danger" : c < 0.1 ? "watch" : "safe";
  // Fail closed: a wallet with any unknown row is never shown as safe.
  return unknown && (!known || known === "safe") ? "unknown" : known;
};

export default function WalletsCard(slot: CardSlot) {
  const b = useBoard();
  const n = b.addresses.length;
  return (
    <Card {...frame("wallets", slot)} venue={`${n} wallet${n === 1 ? "" : "s"}`} state="idle">
      <ul className="flex max-h-[300px] flex-col gap-1.5 overflow-y-auto" aria-label="Watched wallets">
        {b.addresses.map((a) => {
          const tag = b.tags[a], s = b.summaries[a], ctl = b.walletControls?.(a);
          if (!tag) return null;
          const busy = !s || ((s.load === "loading" || s.load === "queued") && s.positions === undefined);
          return (
            <li key={a} className="wl" aria-current={b.only === a} data-level={level(s?.closest, s?.unknown)} data-load={s?.load}>
              <button className="flex min-w-0 items-center gap-2 rounded-md text-left" onClick={() => b.select(a)} title={`Show only ${walletName(tag)}`}>
                <WalletDot color={tag.color} />
                <span className={`truncate text-[13px] font-medium ${tag.label ? "" : "num"}`}>{walletName(tag)}</span>
              </button>
              <AccessBadge access={tag.access} via={tag.via} />
              <span className="ml-auto flex items-center gap-2 text-[11.5px] text-muted">
                {busy ? (
                  <Spinner size={12} />
                ) : s.load === "error" ? (
                  <span className="flex items-center gap-1 text-danger" title={s.error}>
                    <Alert size={12} /> not read
                  </span>
                ) : (
                  <>
                    <span className="num">
                      {s.positions ?? 0} position{s.positions === 1 ? "" : "s"}
                    </span>
                    <span className="num lvl-text text-[13px] font-semibold">{fmtPct(s.closest ?? null)}</span>
                  </>
                )}
                {s && (s.load === "error" || s.load === "stale") && (
                  <button className="btn btn-sm btn-ghost btn-icon !min-h-7 !w-7" onClick={() => b.retry(a)} aria-label={`Retry ${walletName(tag)}`} title={s.error}>
                    <Reset size={12} />
                  </button>
                )}
              </span>
              {ctl?.action}
              {ctl?.notice && <div className="w-full">{ctl.notice}</div>}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        {b.only && n > 1 && (
          <button className="btn btn-sm" onClick={() => b.select("all")}>
            Show all {n} wallets
          </button>
        )}
        <Link href="/wallets" className="btn btn-sm btn-ghost">
          <Gear size={13} /> Manage wallets
        </Link>
      </div>
    </Card>
  );
}
