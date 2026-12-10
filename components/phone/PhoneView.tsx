"use client";
// Phone view of /w/<wallet> (lib/layout/phone.ts): the position closest to liquidation (or the one an alert named) on
// top with its one action, a compact list of the others, and "Full view" for the board. Loaded only on phones
// (next/dynamic in components/cockpit/Cockpit.tsx). It reads what the cockpit already loaded and opens the cockpit's
// own sheets; it fetches nothing. No map, what-if, wallets manager or other cards here (UI-RULES: one job per screen).
import { useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import type { CockpitRow } from "@/lib/multi/merge";
import type { LendingRow } from "@/lib/lending/rows";
import type { WalletTag } from "@/lib/watchlist/types";
import { phoneFocus, phoneItems, phoneState, primaryAction, type PhoneItem } from "@/lib/layout/phone";
import { isMobileBrowser, walletBrowseLinks, type WalletBrowseLink } from "@/lib/wallet/deeplink";
import { fmtPct, fmtPrice } from "@/lib/format";
import { isReducedMotion } from "@/lib/ui/motion";
import { DistanceBar, RiskBadge, RiskIcon, riskLevel, SidePill, type RiskLevel } from "@/components/ui/risk";
import Odometer from "@/components/ui/Odometer";
import { Surface } from "@/components/ui/Surface";
import { Tile } from "@/components/ui/primitives";
import { Button, ButtonLink } from "@/components/ui/Button";
import { WarnLine } from "@/components/ui/InfoPopover";
import { Bell, Expand, External, Eye, Plus, Reset, Spinner, Wallet } from "@/components/ui/icons";
import { WalletDot, walletName } from "@/components/watchlist/WalletChip";
import LiqCostLine from "@/components/ui/LiqCostLine";
import DeRiskLine, { type DeRiskProps } from "@/components/cockpit/DeRiskLine";

/** What the alert link resolved to (Cockpit: resolveAlertFocus). `id` is the row id when the position is open. */
export interface PhoneAlert {
  id: string | null;
  missing: "closed" | "unread" | null;
  /** Venue name for "could not be read". */
  venue: string;
}

export interface PhoneViewProps {
  wallet?: WalletTag;
  rows: CockpitRow[];
  lending: LendingRow[];
  canAdd: (r: { id: string }) => boolean;
  canActLending: (r: LendingRow) => boolean;
  onAdd: (id: string) => void;
  onLend: (rowId: string) => void;
  alert: PhoneAlert | null;
  loadingFirst: boolean;
  lendLoading: boolean;
  incomplete: string | null;
  marksError?: string;
  onRetry: () => void;
  onFullView: () => void;
  /** Jupiter / Hyperliquid reduce (the de-risk line's reduce option). */
  onReduce?: (id: string) => void;
  /** The top position's de-risk line (lib/derisk/lines.ts), when it is closer than the target. */
  derisk?: DeRiskProps;
}

const NO_SOL_TRIGGER: Partial<Record<NonNullable<PhoneItem["trigger"]>, string>> = { jlp: "JLP leg", "no-sol-leg": "no SOL leg", hedged: "SOL on both sides" };
const sideText = (i: PhoneItem) => (i.side ? ` ${i.side}` : "");
const levelOf = (i: PhoneItem): RiskLevel => riskLevel(i.state, i.distance);

export default function PhoneView(p: PhoneViewProps) {
  const items = useMemo(() => phoneItems(p.rows, p.lending, p.canAdd, p.canActLending), [p.rows, p.lending, p.canAdd, p.canActLending]);
  const [picked, setPicked] = useState<string | null>(null);
  const { top, rest, fromAlert } = phoneFocus(items, picked, p.alert?.id ?? null);
  const alertPending = !!p.alert && !p.alert.id && !p.alert.missing && !picked;
  const state = phoneState({ items: items.length, loadingFirst: p.loadingFirst, lendLoading: p.lendLoading, incomplete: p.incomplete, alertPending });

  // A phone browser without a wallet (Telegram's, Safari, Chrome): acting means opening this page in the wallet app's
  // own browser (lib/wallet/deeplink.ts). Read after mount: the user agent and the wallets the page can see.
  const { wallets } = useWallet();
  const detected = wallets.some((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);
  const [env, setEnv] = useState<{ mobile: boolean; links: WalletBrowseLink[] }>({ mobile: false, links: [] });
  useEffect(() => setEnv({ mobile: isMobileBrowser(navigator.userAgent, navigator.maxTouchPoints), links: walletBrowseLinks(window.location.href) }), []);
  const noWallet = env.mobile && !detected && env.links.length > 0;

  // A tapped row becomes the top position: focus its heading and bring it into view.
  const head = useRef<HTMLHeadingElement>(null);
  const pick = (id: string) => {
    setPicked(id);
    requestAnimationFrame(() => {
      head.current?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: isReducedMotion() ? "auto" : "smooth" });
    });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="phone-view" data-state={state}>
      {p.wallet && (
        <h1 className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-muted">
          <WalletDot color={p.wallet.color} size={8} />
          <span className={`truncate ${p.wallet.label ? "" : "num"}`}>{walletName(p.wallet)}</span>
        </h1>
      )}

      {p.alert?.missing && !picked && (
        <p className="flex items-center gap-2 text-[13px]" data-testid="phone-alert" data-missing={p.alert.missing}>
          <Bell size={14} className="shrink-0 text-muted" />
          {p.alert.missing === "closed" ? "From your alert: that position is no longer open." : `From your alert: ${p.alert.venue} could not be read. Retrying.`}
        </p>
      )}

      {state === "loading" && (
        <p role="status" className="flex min-h-11 items-center gap-2 text-[13px] text-muted">
          <Spinner size={14} /> Reading positions…
        </p>
      )}
      {state === "empty" && (
        <p className="flex min-h-11 items-center text-[13px] text-muted" data-testid="phone-empty">
          No open positions on perps or lending.
        </p>
      )}
      {state === "error" && (
        <div role="alert" className="flex items-center justify-between gap-2" data-testid="phone-error">
          <WarnLine>{p.incomplete} Retrying.</WarnLine>
          <Button variant="ghost" size="lg" onClick={p.onRetry}>
            <Reset size={14} /> Retry
          </Button>
        </div>
      )}

      {state === "ready" && top && <Top item={top} fromAlert={fromAlert} head={head} noWallet={noWallet} links={env.links} onAdd={p.onAdd} onLend={p.onLend} onReduce={p.onReduce} derisk={p.derisk} />}

      {state === "ready" && p.marksError && <WarnLine>Jupiter mark prices unavailable: distances are not shown.</WarnLine>}
      {state === "ready" && p.incomplete && (
        <div className="flex items-center justify-between gap-2">
          <WarnLine>{p.incomplete}</WarnLine>
          <Button variant="ghost" size="lg" onClick={p.onRetry}>
            <Reset size={14} /> Retry
          </Button>
        </div>
      )}
      {state === "ready" && p.lendLoading && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-muted">
          <Spinner size={14} /> Reading lending positions…
        </p>
      )}

      {state === "ready" && rest.length > 0 && (
        <section aria-labelledby="phone-rest" className="mt-1 flex flex-col gap-1.5">
          <div className="flex items-center gap-2 px-2.5">
            <h2 id="phone-rest" className="eyebrow min-w-0 flex-1">
              Other positions · {rest.length}
            </h2>
            <span className="eyebrow w-16 text-right" aria-hidden>
              Distance
            </span>
            <span className="eyebrow w-24 text-right" aria-hidden>
              Liq. price
            </span>
          </div>
          <ul className="flex flex-col gap-1.5">
            {rest.map((i) => (
              <li key={i.id}>
                <Row item={i} onPick={pick} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <Button variant="ghost" size="lg" className="mt-2 mb-16 self-center" onClick={p.onFullView} data-testid="full-view">
        <Expand size={15} /> Full view
      </Button>
    </div>
  );
}

function Top({ item, fromAlert, head, noWallet, links, onAdd, onLend, onReduce, derisk }: { item: PhoneItem; fromAlert: boolean; head: React.RefObject<HTMLHeadingElement | null>; noWallet: boolean; links: WalletBrowseLink[]; onAdd: (id: string) => void; onLend: (id: string) => void; onReduce?: (id: string) => void; derisk?: DeRiskProps }) {
  const level = levelOf(item);
  const act = primaryAction(item, noWallet);
  const [browse, setBrowse] = useState(false);
  const open = () => (item.action === "add" || item.action === "margin" ? onAdd(item.id) : onLend(item.id));
  const label = item.metric === "buffer" ? "Health buffer" : item.metric === "sol" ? "Distance · SOL" : "Distance";
  return (
    <>
      {fromAlert && (
        <p className="flex items-center gap-2 text-[13px]" data-level={level} data-testid="phone-alert">
          <Bell size={14} className="lvl-text shrink-0" /> From your alert
        </p>
      )}
      <Surface as="section" aria-labelledby="phone-top" data-level={level} data-state={item.state} data-position={item.id} data-testid="phone-top" className="gap-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="phone-top" ref={head} tabIndex={-1} className="flex min-w-0 items-center gap-2 text-[15px] font-semibold">
              <span className="truncate">{item.market}</span>
              {item.side && <SidePill side={item.side} />}
            </h2>
            <p className="truncate text-[13px] text-muted">
              {item.venue}
              {item.place ? ` · ${item.place}` : ""}
            </p>
          </div>
          <RiskBadge level={level} />
        </div>
        <div>
          <div className="eyebrow">{label}</div>
          <div className="num lvl-text text-[48px] font-semibold leading-none tracking-tight" data-testid="phone-distance">
            {item.distance !== null ? <Odometer text={fmtPct(item.distance)} value={item.distance} /> : "—"}
          </div>
        </div>
        <DistanceBar distance={item.distance} level={level} />
        {item.metric === "buffer" ? (
          <p className="text-[13px] text-muted">No SOL trigger{item.trigger && NO_SOL_TRIGGER[item.trigger] ? ` (${NO_SOL_TRIGGER[item.trigger]})` : ""}</p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <Tile label={item.kind === "lending" ? "SOL liq. price" : "Liq. price"} value={fmtPrice(item.liqPrice)} data-testid="phone-liq" />
            <Tile label={item.kind === "lending" ? "SOL" : "Mark"} value={fmtPrice(item.mark)} />
          </div>
        )}
        <LiqCostLine cost={item.liqCost} />
        {derisk && derisk.lines.get(item.id) && (
          <DeRiskLine id={item.id} line={derisk.lines.get(item.id)!} derisk={derisk} open={item.kind === "lending" ? { lend: item.action ? onLend : undefined } : { add: item.action ? onAdd : undefined, reduce: item.action ? onReduce : undefined }} />
        )}
        {act?.kind === "sheet" && (
          <Button variant="primary" size="lg" className="w-full" onClick={open} data-testid="phone-action">
            {act.preview ? <Eye size={15} /> : <Plus size={15} />} {act.label}
          </Button>
        )}
        {!act && item.link && (
          <ButtonLink size="lg" className="w-full" href={item.link} target="_blank" rel="noreferrer" data-testid="phone-venue-link">
            <External size={15} /> Open on {item.venue}
          </ButtonLink>
        )}
        {act?.kind === "wallet" && (
          <div className="flex flex-col gap-2">
            <Button variant="primary" size="lg" className="w-full" onClick={() => setBrowse((b) => !b)} aria-expanded={browse} aria-controls="phone-wallets" data-testid="phone-action">
              <Wallet size={15} /> {act.label}
            </Button>
            {browse && (
              <div id="phone-wallets" className="grid grid-cols-2 gap-2">
                {links.map((l) => (
                  <ButtonLink key={l.name} size="lg" href={l.href} rel="noreferrer">
                    {l.name}
                  </ButtonLink>
                ))}
              </div>
            )}
            <Button variant="ghost" size="lg" className="w-full" onClick={open}>
              <Eye size={15} /> {act.secondary.label}
            </Button>
          </div>
        )}
      </Surface>
    </>
  );
}

function Row({ item, onPick }: { item: PhoneItem; onPick: (id: string) => void }) {
  const level = levelOf(item);
  const dist = item.distance !== null ? fmtPct(item.distance) : "—";
  const liq = item.metric === "buffer" ? "—" : fmtPrice(item.liqPrice);
  const name = `${item.market}${sideText(item)}`;
  return (
    <button
      type="button"
      className="wl min-h-12 w-full flex-nowrap text-left"
      data-level={level}
      data-position={item.id}
      onClick={() => onPick(item.id)}
      aria-label={`${name}, ${item.venue}. ${item.metric === "buffer" ? "Health buffer" : "Distance"} ${dist}, ${level}. Liq. price ${liq}.`}
    >
      <RiskIcon level={level} className="lvl-text shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{name}</span>
        <span className="block truncate text-[11px] text-muted">{item.venue}</span>
      </span>
      <span className="num lvl-text w-16 shrink-0 text-right text-[15px] font-semibold">{dist}</span>
      <span className="num w-24 shrink-0 text-right text-[13px] text-muted">{liq}</span>
    </button>
  );
}
