"use client";
// Landing (SPEC §7): promise -> the Sweep (the scroll is the price) -> cards and roles -> proof.
// One SOL snapshot poll feeds the hero map and the story. Display headlines use the serif the page passes in
// (Instrument Serif via next/font, landing only); everything else is the app's own type.
import { TLink, useTransitionRouter } from "@/components/ui/RouteTransition";
import { useEffect, useRef } from "react";
import AddressInput from "@/components/wallet/AddressInput";
import HeroMap from "@/components/map/HeroMap";
import SweepStory from "./SweepStory";
import { DistanceBar } from "@/components/ui/risk";
import { ArrowRight, Clock, Code, Layers, Lock, Shield } from "@/components/ui/icons";
import { usePolling } from "@/lib/hooks/usePolling";
import { SLOW_MARKS_MS, useLiveMarks } from "@/lib/hooks/useLiveMarks";
import type { MarketSymbol } from "@/lib/jupiter/constants";
import { fetchMarketMap } from "@/lib/data/fetchMap";
import { liquidatedWithin } from "@/lib/data/queries";
import { layoutStore } from "@/lib/hooks/useLayout";
import { withPreset } from "@/lib/layout/store";
import { PRESETS, PRESET_IDS, type PresetId } from "@/lib/layout/presets";
import { isReducedMotion } from "@/lib/ui/motion";
import { fmtPrice, fmtUsd, shortAddr } from "@/lib/format";

export interface ExampleWallet { label: string; venue: string; address: string }
const SOL_ONLY: MarketSymbol[] = ["SOL"];
const ROLE_CHIPS: Record<PresetId, string[]> = {
  perps: ["Positions", "What-if", "Map", "5% / 10%", "Alerts"],
  borrower: ["Lending levels", "Borrows (planned)", "Alerts", "Add collateral"],
  all: [`All ${PRESETS.all.order.length} cards`, "Perps", "Lending"],
};
const PROOF = [
  { Icon: Lock, title: "No keys, no account", body: "Looking needs no signature. The one write, adding collateral, is built, guarded, simulated and shown before your wallet opens." },
  { Icon: Layers, title: "Computed from chain", body: "Positions and the map are decoded from Solana accounts. 189 liquidation prices checked against Jupiter's API: all within $0.005." },
  { Icon: Clock, title: "Age is always shown", body: "Every card says how old its data is. Map snapshots older than 6 h are not used at all." },
  { Icon: Code, title: "Open source, MIT", body: "The maths, the transaction guard and this interface are public. Aggregates only: no wallet or position addresses are published." },
];

/** M6: adds .in once when the element enters the viewport (static under reduced motion / without the observer). */
function useReveal() {
  const root = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const els = [...(root.current?.querySelectorAll(".rv") ?? [])];
    if (typeof IntersectionObserver === "undefined" || isReducedMotion()) return els.forEach((e) => e.classList.add("in"));
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (e.isIntersecting) {
        e.target.classList.add("in");
        io.unobserve(e.target);
      }
    }), { rootMargin: "0px 0px -8% 0px" });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
  return root;
}

export default function Landing({ examples, displayClass }: { examples: ExampleWallet[]; displayClass: string }) {
  const sol = usePolling("map:SOL", (s) => fetchMarketMap("SOL", s), 120_000);
  // The story is about SOL whatever market the hero map shows: SOL stays subscribed (slowly) while the landing is
  // mounted, so its mark does not go stale after the hero switches to BTC or ETH. Shared with the hero's own SOL read.
  const live = useLiveMarks(SOL_ONLY, SLOW_MARKS_MS);
  const mark = sol.data ? live.lastGood.SOL ?? sol.data.mark : null;
  const router = useTransitionRouter();
  const root = useReveal();
  const stage = useRef<HTMLDivElement | null>(null);
  const five = sol.data && mark ? liquidatedWithin(sol.data, mark, 0.05) : null;

  // M2 hero tilt: two CSS variables from one pointermove (hover devices, motion on).
  const tilt = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || isReducedMotion()) return;
    const el = stage.current!, r = el.getBoundingClientRect();
    el.style.setProperty("--rx", String(((e.clientX - r.left) / r.width - 0.5) * 2));
    el.style.setProperty("--ry", String(((e.clientY - r.top) / r.height - 0.5) * 2));
  };
  const untilt = () => {
    stage.current?.style.setProperty("--rx", "0");
    stage.current?.style.setProperty("--ry", "0");
  };
  const pick = (p: PresetId) => {
    layoutStore.set((s) => withPreset(s, p));
    router.push("/wallets");
  };

  return (
    <div ref={root} className={`landing ${displayClass}`}>
      <div className="progress" aria-hidden />
      <section className="hero">
        <div className="flex min-w-0 flex-col gap-5">
          <p className="eyebrow rise flex items-center gap-2">
            <span className="live-dot" data-live="true" /> Jupiter Perps + Phoenix · Solana mainnet
          </p>
          <h1 className="display rise rise-2">
            Know your liquidation price <em>before the market does.</em>
          </h1>
          <p className="lede rise rise-3">
            Paste a wallet. Every perps position becomes a card: the exact price that liquidates it, how far away that is, what it costs per hour, and
            how much real open interest is liquidated before you.
          </p>
          <div className="rise rise-3 flex max-w-xl flex-col gap-3">
            <AddressInput size="lg" />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-muted">No wallet handy? Try</span>
              {examples.map((e) => (
                <TLink key={e.address} href={`/w/${e.address}`} className="btn btn-sm group" title={`${e.venue} · ${e.address}`}>
                  <span className="text-muted">{e.venue}</span>
                  {e.label}
                  <span className="num hidden text-muted sm:inline">{shortAddr(e.address)}</span>
                  <ArrowRight size={13} className="text-muted transition-transform group-hover:translate-x-0.5" />
                </TLink>
              ))}
            </div>
          </div>
          <ul className="rise rise-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted">
            <li className="flex items-center gap-1.5"><Lock size={14} className="text-safe" /> Nothing to sign to look</li>
            <li className="flex items-center gap-1.5"><Shield size={14} className="text-safe" /> No keys, no account, no custody</li>
            <li className="flex items-center gap-1.5"><Code size={14} className="text-safe" /> Open source (MIT)</li>
          </ul>
        </div>
        <div ref={stage} className="stage3d rise rise-2 min-w-0" onPointerMove={tilt} onPointerLeave={untilt}>
          <div className="herocard">
            <HeroMap sol={sol} />
            <aside className="wcard float" data-level="watch" aria-label="Example of a cockpit card">
              <div className="wcard-b !gap-1.5 !p-3.5">
                <span className="eyebrow">Example · closest to liquidation</span>
                <span className="num lvl-text text-[22px] font-semibold leading-tight">5.8%</span>
                <DistanceBar distance={0.058} level="watch" />
                <span className="text-[11.5px] text-muted">
                  SOL long · liquidates at <span className="num">{mark ? fmtPrice(mark * (1 - 0.058)) : "—"}</span>
                </span>
              </div>
            </aside>
          </div>
        </div>
      </section>

      <SweepStory map={sol.data ?? null} mark={mark} />

      <section className="lsection">
        <p className="eyebrow rv">Built from cards</p>
        <h2 className="display rv">
          Every feature is a card. <em>Deal your own hand.</em>
        </h2>
        <p className="lede rv">Pick a role and get a cockpit that already makes sense. The choice stays in this browser.</p>
        <div className="deck" aria-hidden>
          <div className="wcard mini w" data-level="watch" style={{ ["--fx" as string]: "28%", ["--fy" as string]: "60px", ["--fr" as string]: "-7deg" }}>
            <span className="eyebrow">Closest to liquidation · example</span>
            <span className="mid num lvl-text">5.8%</span>
            <DistanceBar distance={0.058} level="watch" />
          </div>
          <div className="wcard mini" style={{ ["--fx" as string]: "-90%", ["--fy" as string]: "40px", ["--fr" as string]: "6deg" }}>
            <span className="eyebrow">Liquidated by a 5% move</span>
            <span className="mid num">{five ? fmtUsd(five.long.usd, { compact: true }) : "—"}</span>
            <span className="text-xs text-muted">SOL longs, real snapshot</span>
          </div>
          <div className="wcard mini" style={{ ["--fx" as string]: "100%", ["--fy" as string]: "-70px", ["--fr" as string]: "9deg" }}>
            <span className="eyebrow">What-if slider</span>
            <span className="mid">Drag the price</span>
            <span className="text-xs text-muted">nothing is fetched while you drag</span>
          </div>
          <div className="wcard mini" style={{ ["--fx" as string]: "0%", ["--fy" as string]: "-90px", ["--fr" as string]: "-4deg" }}>
            <span className="eyebrow">Alerts</span>
            <span className="mid">Closer than <span className="num">10%</span></span>
            <span className="text-xs text-muted">in this tab · Telegram</span>
          </div>
          <div className="wcard mini" style={{ ["--fx" as string]: "-100%", ["--fy" as string]: "-110px", ["--fr" as string]: "-10deg" }}>
            <span className="eyebrow">Lending levels</span>
            <span className="mid">Debt by SOL price</span>
            <span className="text-xs text-muted">Kamino · marginfi · Jupiter Lend</span>
          </div>
          <div className="wcard mini" style={{ ["--fx" as string]: "-28%", ["--fy" as string]: "-200px", ["--fr" as string]: "5deg" }}>
            <span className="eyebrow">Wallet groups</span>
            <span className="mid">Many wallets, one view</span>
            <span className="text-xs text-muted">stored only in this browser</span>
          </div>
          <div className="wcard mini w" style={{ ["--fx" as string]: "-56%", ["--fy" as string]: "-190px", ["--fr" as string]: "-3deg" }}>
            <span className="eyebrow">Positions · Jupiter Perps · Phoenix</span>
            <span className="mid">One table per venue</span>
            <span className="text-xs text-muted">exact liquidation price, distance, burn per hour</span>
          </div>
        </div>
        <div className="roles">
          {PRESET_IDS.map((p, i) => (
            <button key={p} className="wcard role rv" style={{ ["--d" as string]: i }} onClick={() => pick(p)} data-preset={p}>
              <span className="eyebrow">Preset</span>
              <span className="role-name">{PRESETS[p].label}</span>
              <span className="text-[13px] text-muted">{PRESETS[p].hint}</span>
              <span className="flex flex-wrap gap-1.5">
                {ROLE_CHIPS[p].map((c) => (
                  <span key={c} className="chip">{c}</span>
                ))}
              </span>
              <span className="flex items-center gap-1.5 text-[13px] font-semibold text-accent">
                Open <ArrowRight size={13} />
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="lsection !pt-0">
        <p className="eyebrow rv">Why you can trust a number here</p>
        <h2 className="display rv">
          Read-only. <em>Checkable.</em>
        </h2>
        <div className="proof">
          {PROOF.map(({ Icon, title, body }, i) => (
            <article key={title} className="wcard rv" style={{ ["--d" as string]: i }}>
              <span className="wcard-ic"><Icon size={14} /></span>
              <h3>{title}</h3>
              <p>{body}</p>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
