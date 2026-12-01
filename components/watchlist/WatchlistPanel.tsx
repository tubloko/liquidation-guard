"use client";
// Watchlist: any number of wallets, kept only in this browser. Built for many (20–50+): a collapsed strip of chips,
// and an expanded list with search, collapsible groups, per-wallet load state (rows fill in as wallets arrive),
// rename / colour / group / remove. Presentation only: the parent owns the list (useWatchlist) and the data.
//
// Two modes:  link mode (`hrefFor`): a row opens that wallet's page (single-wallet deep links, used today).
//             filter mode (`onSelect`): a row filters the combined cockpit; "All wallets" clears the filter.
import Link from "next/link";
import { useMemo, useState } from "react";
import { filterWallets, groupWallets, LABEL_MAX, splitAddresses, WALLET_COLORS } from "@/lib/watchlist/store";
import type { WalletAccess, WalletSummary, WatchedWallet } from "@/lib/watchlist/types";
import { fmtPct, fmtUsd, shortAddr } from "@/lib/format";
import { Alert, Check, Chevron, Close, Pencil, Plus, Reset, Search, Spinner, Trash, Wallet } from "@/components/ui/icons";
import { AccessBadge, WalletChip, WalletDot, walletName } from "./WalletChip";

interface Props {
  wallets: WatchedWallet[];
  /** Highlighted wallet (link mode) or the active filter (filter mode); "all" = no filter. */
  selected?: string | "all" | null;
  hrefFor?: (address: string) => string;
  onSelect?: (address: string | "all") => void;
  /** Per-wallet load state + numbers. Absent = no numbers shown (link mode). */
  summaries?: Record<string, WalletSummary>;
  access?: (address: string) => WalletAccess;
  /** Extension holding an active / mine wallet, e.g. "Phantom". */
  via?: (address: string) => string | undefined;
  onAdd: (addresses: string[]) => void;
  onRemove: (address: string) => void;
  onUpdate: (address: string, patch: Partial<Pick<WatchedWallet, "label" | "color" | "group">>) => void;
  /** "Add the connected wallet" shortcut (shown when given and not already in the list). */
  connectedAddress?: string;
  onRetry?: (address: string) => void;
  /** Slot for the "use your own RPC" control next to the shared-endpoint speed note. */
  rpcControl?: React.ReactNode;
  /** True when a custom RPC is in use (hides the speed note). */
  customRpc?: boolean;
  defaultOpen?: boolean;
}

const SEARCH_FROM = 7;
const STRIP_MAX = 6;

export default function WatchlistPanel({
  wallets, selected = null, hrefFor, onSelect, summaries, access, via, onAdd, onRemove, onUpdate, connectedAddress, onRetry, rpcControl, customRpc = false, defaultOpen = true,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState("");
  const [paste, setPaste] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [closed, setClosed] = useState<Set<string>>(new Set());

  const shown = useMemo(() => filterWallets(wallets, query), [wallets, query]);
  const groups = useMemo(() => groupWallets(shown), [shown]);
  const counts = useMemo(() => {
    const c = { ready: 0, loading: 0, error: 0 };
    if (summaries) for (const w of wallets) {
      const s = summaries[w.address]?.load ?? "queued";
      if (s === "ready" || s === "stale") c.ready++;
      else if (s === "error") c.error++;
      else c.loading++;
    }
    return c;
  }, [wallets, summaries]);
  const progress = summaries && wallets.length ? (counts.ready + counts.error) / wallets.length : 1;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const { valid, invalid } = splitAddresses(paste);
    const fresh = valid.filter((a) => !wallets.some((w) => w.address === a));
    if (fresh.length) onAdd(fresh);
    setNote(
      !valid.length && !invalid.length
        ? "Paste one or more Solana addresses."
        : [fresh.length ? `Added ${fresh.length}.` : "", valid.length - fresh.length ? `${valid.length - fresh.length} already in the list.` : "", invalid.length ? `${invalid.length} not a valid address: ${invalid.slice(0, 2).map((s) => shortAddr(s)).join(", ")}${invalid.length > 2 ? "…" : ""}` : ""].filter(Boolean).join(" "),
    );
    if (fresh.length || !invalid.length) setPaste(invalid.join(" "));
  };

  const row = (w: WatchedWallet) => {
    const s = summaries?.[w.address];
    const a = access?.(w.address) ?? "watch";
    const isSel = selected === w.address;
    const main = (
      <>
        <WalletDot color={w.color} size={9} />
        <span className="min-w-0">
          <span className={`block truncate text-[13px] font-medium ${w.label ? "" : "num"}`}>{walletName(w)}</span>
          {w.label && <span className="num block truncate text-[11px] text-faint">{shortAddr(w.address)}</span>}
        </span>
      </>
    );
    return (
      <li key={w.address} className={`group/row relative flex items-center gap-2 rounded-lg px-2 py-1.5 ${isSel ? "bg-surface-2 ring-1 ring-line-strong" : "hover:bg-surface-2/70"}`} data-load={s?.load} data-pending={s?.pending ? "true" : undefined}>
        {editing === w.address ? (
          <EditRow wallet={w} onUpdate={onUpdate} onDone={() => setEditing(null)} />
        ) : (
          <>
            {hrefFor ? (
              <Link href={hrefFor(w.address)} className="flex min-w-0 flex-1 items-center gap-2.5" aria-current={isSel ? "page" : undefined} title={w.address}>
                {main}
              </Link>
            ) : (
              <button className="flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => onSelect?.(isSel ? "all" : w.address)} aria-pressed={isSel} title={w.address}>
                {main}
              </button>
            )}
            <span className="hidden sm:inline-flex">
              <AccessBadge access={a} via={via?.(w.address)} />
            </span>
            {summaries && (
              <span className="num flex w-[8.5rem] shrink-0 items-center justify-end gap-2 text-right text-xs">
                {(!s || s.load === "queued") && <span className="text-faint">queued</span>}
                {s?.load === "loading" && (
                  <span className="flex items-center gap-1.5 text-muted">
                    <Spinner size={12} /> loading
                  </span>
                )}
                {s?.load === "error" && (
                  <button className="flex items-center gap-1 text-danger hover:underline" onClick={() => onRetry?.(w.address)} title={s.error}>
                    <Alert size={12} /> failed · retry
                  </button>
                )}
                {(s?.load === "ready" || s?.load === "stale") && (
                  <>
                    <span className="whitespace-nowrap text-muted" title={s.pending ? `${s.pending} still loading` : undefined}>
                      {s.positions ? `${s.positions} · ${fmtUsd(s.sizeUsd ?? 0, { compact: true })}` : s.pending ? "" : "no positions"}
                      {s.pending && <Spinner size={11} className="ml-1 inline" />}
                    </span>
                    {s.closest !== null && s.closest !== undefined && (
                      <span className="lvl-text w-11 font-semibold" data-level={s.closest <= 0 ? "liquidated" : s.closest < 0.05 ? "danger" : s.closest < 0.1 ? "watch" : s.unknown ? "unknown" : "safe"}>
                        {fmtPct(s.closest)}
                      </span>
                    )}
                  </>
                )}
              </span>
            )}
            <span className="flex shrink-0 items-center opacity-70 group-hover/row:opacity-100">
              <button className="btn btn-ghost btn-icon !min-h-7 !w-7" onClick={() => setEditing(w.address)} aria-label={`Rename ${walletName(w)}`} title="Label, colour, group">
                <Pencil size={13} />
              </button>
              <button className="btn btn-ghost btn-icon !min-h-7 !w-7" onClick={() => onRemove(w.address)} aria-label={`Remove ${walletName(w)} from the watchlist`} title="Remove">
                <Trash size={13} />
              </button>
            </span>
          </>
        )}
      </li>
    );
  };

  return (
    <section aria-label="Watchlist" className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4">
        <button className="flex items-center gap-2 text-sm font-semibold" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <Chevron size={15} className={`text-muted transition-transform ${open ? "" : "-rotate-90"}`} />
          Watchlist
          <span className="num rounded-md bg-surface-2 px-1.5 py-0.5 text-xs font-medium text-muted">{wallets.length}</span>
        </button>
        {summaries && counts.loading > 0 && (
          <span className="flex items-center gap-1.5 text-xs text-muted" role="status">
            <Spinner size={12} /> <span className="num">{counts.ready + counts.error}</span> of <span className="num">{wallets.length}</span> loaded
          </span>
        )}
        {summaries && counts.error > 0 && (
          <span className="badge" data-level="danger">
            <Alert size={12} /> {counts.error} failed
          </span>
        )}
        {!open && (
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            {wallets.slice(0, STRIP_MAX).map((w) =>
              hrefFor ? (
                <Link key={w.address} href={hrefFor(w.address)} className={`shrink-0 rounded-md ${selected === w.address ? "ring-1 ring-[var(--accent)]" : ""}`}>
                  <WalletChip wallet={w} />
                </Link>
              ) : (
                <button key={w.address} onClick={() => onSelect?.(selected === w.address ? "all" : w.address)} className={`shrink-0 rounded-md ${selected === w.address ? "ring-1 ring-[var(--accent)]" : ""}`} aria-pressed={selected === w.address}>
                  <WalletChip wallet={w} />
                </button>
              ),
            )}
            {wallets.length > STRIP_MAX && (
              <button className="num shrink-0 text-xs text-muted hover:text-ink" onClick={() => setOpen(true)}>
                +{wallets.length - STRIP_MAX} more
              </button>
            )}
          </div>
        )}
        {open && onSelect && (
          <button className="btn btn-sm ml-auto" onClick={() => onSelect("all")} aria-pressed={selected === "all" || selected === null}>
            All wallets
          </button>
        )}
      </div>
      {summaries && progress < 1 && (
        <div className="h-0.5 bg-surface-2" aria-hidden>
          <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${progress * 100}%` }} />
        </div>
      )}

      {open && (
        <div className="border-t border-line px-3 py-3 sm:px-4">
          <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
            <label htmlFor="wl-add" className="sr-only">
              Addresses to add
            </label>
            <input
              id="wl-add"
              className="field num !min-h-10 flex-1 text-[13px]"
              placeholder="Paste one or many addresses (space, comma or new line)"
              value={paste}
              onChange={(e) => {
                setPaste(e.target.value);
                setNote(null);
              }}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
            <div className="flex gap-2">
              <button type="submit" className="btn btn-primary !min-h-10 flex-1 sm:flex-none">
                <Plus size={14} /> Add
              </button>
              {connectedAddress && !wallets.some((w) => w.address === connectedAddress) && (
                <button type="button" className="btn !min-h-10" onClick={() => onAdd([connectedAddress])}>
                  <Wallet size={14} /> Add connected
                </button>
              )}
            </div>
          </form>
          {note && (
            <p className="mt-1.5 text-xs text-muted" role="status">
              {note}
            </p>
          )}

          {wallets.length >= SEARCH_FROM && (
            <div className="relative mt-3">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
              <input
                className="field !min-h-9 pl-9 text-[13px]"
                placeholder={`Search ${wallets.length} wallets by label, group or address`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search the watchlist"
              />
              {query && (
                <button className="btn btn-ghost btn-icon absolute right-1 top-1/2 !min-h-7 !w-7 -translate-y-1/2" onClick={() => setQuery("")} aria-label="Clear search">
                  <Close size={13} />
                </button>
              )}
            </div>
          )}

          <div className="-mx-1 mt-2 max-h-[340px] overflow-y-auto px-1">
            {shown.length === 0 && (
              <p className="py-6 text-center text-sm text-muted">{wallets.length ? `No wallet matches “${query}”.` : "No wallets yet. Paste an address above."}</p>
            )}
            {groups.map(({ group, wallets: ws }) => {
              const k = group ?? "";
              const isClosed = closed.has(k);
              return (
                <div key={k} className="mt-1 first:mt-0">
                  {(group || groups.length > 1) && (
                    <button
                      className="flex w-full items-center gap-1.5 px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-faint hover:text-muted"
                      onClick={() => setClosed((c) => { const n = new Set(c); n.has(k) ? n.delete(k) : n.add(k); return n; })}
                      aria-expanded={!isClosed}
                    >
                      <Chevron size={12} className={`transition-transform ${isClosed ? "-rotate-90" : ""}`} />
                      {group ?? "Ungrouped"} <span className="num">· {ws.length}</span>
                    </button>
                  )}
                  {!isClosed && <ul className="flex flex-col gap-0.5">{ws.map(row)}</ul>}
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-xs text-faint">
            <span>
              The list is stored only in this browser; reading positions sends the addresses to the RPC and to the Jupiter / Phoenix APIs.
              {!customRpc && wallets.length > 2 && (
                <> Loading {wallets.length} wallets may take a few seconds on the shared free endpoint: add your own RPC for instant refresh.</>
              )}
            </span>
            {rpcControl}
          </div>
        </div>
      )}
    </section>
  );
}

function EditRow({ wallet, onUpdate, onDone }: { wallet: WatchedWallet; onUpdate: Props["onUpdate"]; onDone: () => void }) {
  const [label, setLabel] = useState(wallet.label ?? "");
  const [group, setGroup] = useState(wallet.group ?? "");
  const [color, setColor] = useState(wallet.color);
  const save = () => {
    onUpdate(wallet.address, { label, group, color });
    onDone();
  };
  return (
    <form className="flex w-full flex-wrap items-center gap-2" onSubmit={(e) => (e.preventDefault(), save())}>
      <div className="flex items-center gap-1" role="radiogroup" aria-label="Colour">
        {WALLET_COLORS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={c === color} aria-label={`Colour ${c}`} onClick={() => setColor(c)} className={`grid h-6 w-6 place-items-center rounded-full ${c === color ? "ring-2 ring-[var(--text)]" : ""}`}>
            <WalletDot color={c} size={14} />
          </button>
        ))}
      </div>
      <input className="field !min-h-8 min-w-0 flex-1 basis-32 px-2 text-[13px]" placeholder={`Label (${shortAddr(wallet.address)})`} value={label} maxLength={LABEL_MAX} onChange={(e) => setLabel(e.target.value)} aria-label="Label" autoFocus />
      <input className="field !min-h-8 min-w-0 flex-1 basis-24 px-2 text-[13px]" placeholder="Group (optional)" value={group} maxLength={LABEL_MAX} onChange={(e) => setGroup(e.target.value)} aria-label="Group" />
      <button type="submit" className="btn btn-sm btn-primary">
        <Check size={13} /> Save
      </button>
      <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={onDone} aria-label="Cancel">
        <Reset size={13} />
      </button>
    </form>
  );
}
