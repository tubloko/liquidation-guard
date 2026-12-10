"use client";
// Landing (SPEC §7): promise -> the Sweep (the scroll is the price) -> cards and roles -> proof.
// One SOL snapshot poll feeds the hero map and the story. Display headlines use the serif the page passes in
// (Instrument Serif via next/font, landing only); everything else is the app's own type.
import AskPrompt from "@/components/ask/AskPrompt";
import { useTransitionRouter } from "@/components/ui/RouteTransition";
import { useEffect, useRef } from "react";
import AddressInput from "@/components/wallet/AddressInput";
import HeroMap from "@/components/map/HeroMap";
import PulseChip from "@/components/pulse/PulseChip";
import SweepStory from "./SweepStory";
import { DistanceBar } from "@/components/ui/risk";
import { ArrowRight, Clock, Code, Layers, Lock, Shield } from "@/components/ui/icons";
import { usePolling } from "@/lib/hooks/usePolling";
import { SLOW_MARKS_MS, useLiveMarks } from "@/lib/hooks/useLiveMarks";
import type { MarketSymbol } from "@kroklabs/core/jupiter/constants";
import { fetchMarketMap } from "@/lib/data/fetchMap";
import { liquidatedWithin } from "@kroklabs/core/map/queries";
import { layoutStore } from "@/lib/hooks/useLayout";
import { withPreset } from "@/lib/layout/store";
import { PRESETS, PRESET_IDS, type PresetId } from "@/lib/layout/presets";
import { isReducedMotion } from "@/lib/ui/motion";
import { fmtPrice, fmtUsd, shortAddr } from "@/lib/format";
import { ButtonLink } from "@/components/ui/Button";
import { Surface } from "@/components/ui/Surface";
import { CORE_REPO_URL } from "@/lib/brand/name";

export interface ExampleWallet { label: string; venue: string; address: string }
const SOL_ONLY: MarketSymbol[] = ["SOL"];
const PROOF: { Icon: typeof Lock; title: string; body: string; href?: string }[] = [
  { Icon: Lock, title: "No keys, no account", body: "Add collateral and Kamino or marginfi repay are simulated and shown before your wallet opens." },
  { Icon: Layers, title: "Computed from chain", body: "189 liquidation prices checked against Jupiter's API: all within $0.005." },
  { Icon: Clock, title: "Age is always shown", body: "Map snapshots older than 6 h are not used." },
  { Icon: Code, title: "Open core (MIT)", href: CORE_REPO_URL, body: "The liquidation math, decoders and transaction checks are public. The map publishes aggregates only, never wallet addresses." },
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
          <PulseChip place="page" className="self-start" />
          <p className="eyebrow rise flex items-center gap-2">
            <span className="live-dot" data-live="true" /> Jupiter Perps + Phoenix · Solana · Hyperliquid
          </p>
          <h1 className="display rise rise-2">
            Know your liquidation price <em>before the market does.</em>
          </h1>
          <p className="lede rise rise-3">
            Paste a wallet. See each position&apos;s exact liquidation price, the distance to it, and what gets liquidated before you.
          </p>
          <div className="rise rise-3 flex max-w-xl flex-col gap-3">
            <AddressInput size="lg" />
            <AskPrompt />
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="text-muted">Try:</span>
              {examples.map((e) => (
                <ButtonLink key={e.address} href={`/w/${e.address}`} size="sm" className="group" title={`${e.venue} · ${e.address}`}>
                  <span className="text-muted">{e.venue}</span>
                  {e.label}
                  <span className="num hidden text-muted sm:inline">{shortAddr(e.address)}</span>
                  <ArrowRight size={13} className="text-muted transition-transform group-hover:translate-x-0.5" />
                </ButtonLink>
              ))}
            </div>
          </div>
          <ul className="rise rise-4 flex flex-wrap gap-x-5 gap-y-2 text-[13px] text-muted">
            <li className="flex items-center gap-1.5"><Lock size={14} className="text-safe" /> Read-only</li>
            <li className="flex items-center gap-1.5"><Shield size={14} className="text-safe" /> No keys</li>
            <li className="flex items-center gap-1.5"><Code size={14} className="text-safe" /> Open core (MIT)</li>
          </ul>
        </div>
        <div ref={stage} className="stage3d rise rise-2 min-w-0" onPointerMove={tilt} onPointerLeave={untilt}>
          <div className="herocard">
            <HeroMap sol={sol} />
            <Surface as="aside" className="float" data-level="watch" aria-label="Example of a cockpit card">
              <div className="wcard-b !gap-1.5 !p-3.5">
                <span className="eyebrow">Example · closest</span>
                <span className="num lvl-text text-[20px] font-semibold leading-tight">5.8%</span>
                <DistanceBar distance={0.058} level="watch" />
                <span className="text-[13px] text-muted">
                  SOL long · liquidates at <span className="num">{mark ? fmtPrice(mark * (1 - 0.058)) : "—"}</span>
                </span>
              </div>
            </Surface>
          </div>
        </div>
      </section>

      <SweepStory map={sol.data ?? null} mark={mark} />

      <section className="lsection">
        <h2 className="display rv">
          Every feature is a card. <em>Deal your own hand.</em>
        </h2>
        <p className="lede rv">Pick a role. Switch any time.</p>
        <div className="deck" aria-hidden>
          <Surface className="mini w" data-level="watch">
            <span className="eyebrow">Closest</span>
            <span className="mid num lvl-text">5.8%</span>
            <DistanceBar distance={0.058} level="watch" />
          </Surface>
          <Surface className="mini">
            <span className="eyebrow">5% SOL move</span>
            <span className="mid num">{five ? fmtUsd(five.long.usd, { compact: true }) : "—"}</span>
          </Surface>
          <Surface className="mini">
            <span className="eyebrow">What-if</span>
            <span className="mid">Drag the price</span>
          </Surface>
          <Surface className="mini">
            <span className="eyebrow">Alerts</span>
            <span className="mid">Below <span className="num">10%</span></span>
          </Surface>
          <Surface className="mini">
            <span className="eyebrow">Lending levels</span>
            <span className="mid">Debt by SOL price</span>
          </Surface>
          <Surface className="mini">
            <span className="eyebrow">Wallets</span>
            <span className="mid">Many wallets, one view</span>
          </Surface>
          <Surface className="mini w">
            <span className="eyebrow">Positions</span>
            <span className="mid">One table per venue</span>
          </Surface>
        </div>
        <div className="roles">
          {PRESET_IDS.map((p, i) => (
            <Surface key={p} as="button" className="role rv" style={{ ["--d" as string]: i }} onClick={() => pick(p)} data-preset={p}>
              <span className="role-name">{PRESETS[p].label}</span>
              <span className="text-[13px] text-muted">{PRESETS[p].hint}</span>
              <span className="flex items-center gap-1.5 text-[13px] font-semibold text-accent">
                Open <ArrowRight size={13} />
              </span>
            </Surface>
          ))}
        </div>
      </section>

      <section className="lsection !pt-0">
        <h2 className="display rv">
          Read-only. <em>Checkable.</em>
        </h2>
        <div className="proof">
          {PROOF.map(({ Icon, title, body, href }, i) => (
            <Surface key={title} as="article" className="rv" style={{ ["--d" as string]: i }}>
              <span className="wcard-ic"><Icon size={14} /></span>
              <h3>
                {href ? (
                  <a className="underline underline-offset-2" href={href} target="_blank" rel="noreferrer">
                    {title}
                  </a>
                ) : (
                  title
                )}
              </h3>
              <p>{body}</p>
            </Surface>
          ))}
        </div>
      </section>
    </div>
  );
}
