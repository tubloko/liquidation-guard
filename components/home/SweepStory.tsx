"use client";
// M3 The Sweep. A tall section with a sticky stage: scrolling moves the SOL price down across the REAL liquidation
// histogram (the snapshot the hero already loaded). Bars the line crosses drain to ghosts, a wash rises behind the
// line, and three counters run: price, move, longs liquidated on the way. Four captions hand over.
// - Native scrolling only: one passive scroll listener, throttled to one requestAnimationFrame; numbers are written
//   with textContent and the chart is one canvas repaint (no React render per frame; only the caption index is state).
// - Every number comes from lib/story/sweep.ts (tested against the snapshot).
// - Reduced motion: the section is normal flow, all four captions are listed and the chart is drawn once at -10%.
// - Canvas has no per-bar DOM, so it carries an aria-label summary; the map page keeps the accessible SVG chart.
import { TLink } from "@/components/ui/RouteTransition";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MarketMap } from "@/lib/data/mapSchema";
import { EXAMPLE_LIQ_MOVE, storyBins, storyFacts, storyFrame, type StoryFrame } from "@/lib/story/sweep";
import { useReducedMotion } from "@/lib/ui/useReducedMotion";
import { fmtAge, fmtPrice, fmtUsd } from "@/lib/format";
import { ArrowRight } from "@/components/ui/icons";

const WIN = 0.25;
const HEADER = 56;
export const fmtMove = (m: number) => `${m < 0 ? "−" : ""}${Math.abs(m * 100).toFixed(1)}%`;

export default function SweepStory({ map, mark }: { map: MarketMap | null; mark: number | null }) {
  const reduce = useReducedMotion();
  const section = useRef<HTMLElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const price = useRef<HTMLDivElement | null>(null), move = useRef<HTMLDivElement | null>(null), usd = useRef<HTMLDivElement | null>(null), count = useRef<HTMLDivElement | null>(null);
  const [step, setStep] = useState(0);
  const facts = useMemo(() => (map && mark ? storyFacts(map, mark) : null), [map, mark]);

  const paint = useCallback(
    (f: StoryFrame) => {
      const cv = canvas.current;
      if (!cv || !map || !mark) return;
      const W = cv.clientWidth, H = cv.clientHeight;
      if (!W || !H) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
        cv.width = Math.round(W * dpr);
        cv.height = Math.round(H * dpr);
      }
      const c = cv.getContext("2d");
      if (!c) return;
      const cs = getComputedStyle(document.documentElement), col = (n: string) => cs.getPropertyValue(n).trim();
      const C = { long: col("--long"), short: col("--short"), liq: col("--liquidated"), text: col("--text"), muted: col("--muted"), accent: col("--accent"), ink: col("--accent-ink"), risk: col("--risk"), surface: col("--surface"), mono: col("--font-mono") || "monospace" };
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, W, H);
      const pl = 10, pr = 10, pt = 30, pb = 26, base = H - pb, ih = base - pt;
      const lo = mark * (1 - WIN), hi = mark * (1 + WIN);
      const n = Math.max(24, Math.floor((W - pl - pr) / 6));
      const x = (p: number) => pl + ((p - lo) / (hi - lo)) * (W - pl - pr);
      const bins = storyBins(map, mark, WIN, n);
      // Scale to the 96th percentile so one huge cluster does not flatten the rest; taller bars are clipped.
      const vals = bins.flatMap((b) => [b.long, b.short]).filter(Boolean).sort((a, b) => a - b);
      const cap = vals[Math.floor(vals.length * 0.96)] || vals[vals.length - 1] || 1;
      const bw = (W - pl - pr) / n;
      const sw = f.move === 0 ? null : f.price;
      if (sw !== null) {
        const g = c.createLinearGradient(0, pt, 0, base);
        g.addColorStop(0, "transparent");
        g.addColorStop(1, C.liq);
        c.globalAlpha = 0.16;
        c.fillStyle = g;
        c.fillRect(x(sw), pt, x(mark) - x(sw), ih);
        c.globalAlpha = 1;
      }
      bins.forEach((b, i) => {
        const mid = (b.lo + b.hi) / 2;
        for (const side of ["long", "short"] as const) {
          const v = b[side];
          if (!v) continue;
          const h = Math.max(1.5, (Math.min(v, cap) / cap) * ih), bx = pl + i * bw + 0.5, w = Math.max(1, bw - 1.5);
          // A swept bar is a GHOST (26% fill + a 2 px cap): --short and --liquidated are almost the same hue, so it
          // cannot be shown by recolouring (SPEC §2.2).
          const dead = side === "long" && sw !== null && mid < mark && mid >= sw;
          c.fillStyle = side === "long" ? C.long : C.short;
          c.globalAlpha = dead ? 0.26 : 1;
          c.fillRect(bx, base - h, w, h);
          c.globalAlpha = 1;
          if (dead) {
            c.fillStyle = C.liq;
            c.fillRect(bx, base - h, w, 2);
          }
        }
      });
      c.font = `10px ${C.mono}`;
      c.fillStyle = C.muted;
      c.textBaseline = "alphabetic";
      c.textAlign = "left";
      c.fillText(fmtPrice(lo), pl, H - 8);
      c.textAlign = "right";
      c.fillText(fmtPrice(hi), W - pr, H - 8);
      const pill = (cx: number, cy: number, text: string, bg: string, fg: string) => {
        c.font = `600 10px ${C.mono}`;
        const w = c.measureText(text).width + 12, x0 = Math.min(W - w - 2, Math.max(2, cx - w / 2));
        c.fillStyle = bg;
        c.beginPath();
        if (c.roundRect) c.roundRect(x0, cy - 8, w, 16, 5);
        else c.rect(x0, cy - 8, w, 16);
        c.fill();
        c.fillStyle = fg;
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillText(text, x0 + w / 2, cy + 0.5);
      };
      if (f.showExample) {
        const ux = Math.round(x(mark * (1 + EXAMPLE_LIQ_MOVE))) + 0.5;
        c.strokeStyle = C.risk;
        c.lineWidth = 1.5;
        c.beginPath();
        c.moveTo(ux, pt + 14);
        c.lineTo(ux, base);
        c.stroke();
        pill(ux, pt + 8, "EXAMPLE LONG", C.risk, C.surface);
      }
      const mx = Math.round(x(mark)) + 0.5;
      c.setLineDash([4, 3]);
      c.strokeStyle = C.text;
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(mx, pt - 2);
      c.lineTo(mx, base);
      c.stroke();
      c.setLineDash([]);
      pill(mx, pt - 14, `MARK ${fmtPrice(mark)}`, C.text, C.surface);
      if (sw !== null) {
        const sx = Math.round(x(Math.max(lo, sw))) + 0.5;
        c.strokeStyle = C.accent;
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(sx, pt - 2);
        c.lineTo(sx, base);
        c.stroke();
        pill(sx, base + 12, fmtPrice(sw), C.accent, C.ink);
      }
    },
    [map, mark],
  );

  const update = useCallback(() => {
    const el = section.current;
    if (!el || !map || !mark) return;
    const r = el.getBoundingClientRect(), vh = window.innerHeight - HEADER;
    const p = reduce ? 0 : Math.min(1, Math.max(0, (-r.top + HEADER) / Math.max(1, r.height - vh)));
    const f = storyFrame(map, mark, p, reduce);
    if (price.current) price.current.textContent = fmtPrice(f.price);
    if (move.current) move.current.textContent = f.move === 0 ? "0.0%" : fmtMove(f.move);
    if (usd.current) usd.current.textContent = fmtUsd(f.swept.usd, { compact: true });
    if (count.current) count.current.textContent = `${f.swept.n.toLocaleString("en-US")} positions`;
    setStep(f.step);
    paint(f);
  }, [map, mark, reduce, paint]);

  useEffect(() => {
    update();
    let queued = false;
    const onScroll = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        update();
      });
    };
    const theme = new MutationObserver(update); // colours come from the theme tokens
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener("resize", onScroll);
    if (!reduce) window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      theme.disconnect();
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("scroll", onScroll);
    };
  }, [update, reduce]);

  /** Caption 04's button: bring the address field into view and put the cursor in it. */
  const toAddress = () => {
    const el = document.getElementById("addr");
    if (!el) return;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
    el.focus({ preventScroll: true });
  };
  const age = map ? fmtAge(Math.max(0, Date.now() - Date.parse(map.generatedAt))) : null;
  const caps = [
    {
      eyebrow: "01 · The book",
      title: <>Every bar is <em>real money.</em></>,
      body: <><span className="num">{facts ? facts.positions.toLocaleString("en-US") : "Every"}</span> open Jupiter Perps positions on SOL, stacked at the exact price that liquidates each one. Decoded from chain accounts, not modelled.</>,
    },
    { eyebrow: "02 · The move", title: <>Now the price <em>starts to fall.</em></>, body: <>Your scroll is the price. Every bar the line crosses is a long that no longer exists: its collateral is gone and its size was sold into the drop.</> },
    {
      eyebrow: "03 · The cascade",
      title: <>Liquidations <em>feed liquidations.</em></>,
      body: <>A 10% drop force-sells <span className="num text-ink" data-testid="story-ten">{facts ? fmtUsd(facts.tenPercent.usd, { compact: true }) : "—"}</span> of longs ({facts ? facts.tenPercent.n.toLocaleString("en-US") : "—"} positions). That selling is what pushes the price toward the next cluster.</>,
    },
    {
      eyebrow: "04 · You",
      title: <>Where are you <em>in this queue?</em></>,
      body: <>The marker is an example: a long that is liquidated 15% below the mark, at <span className="num">{facts ? fmtPrice(facts.exampleLiq) : "—"}</span>. <span className="num text-ink" data-testid="story-before">{facts ? fmtUsd(facts.beforeExample.usd, { compact: true }) : "—"}</span> in {facts ? facts.beforeExample.n.toLocaleString("en-US") : "—"} positions goes before it. Paste a wallet to see yours.</>,
    },
  ];

  return (
    <section ref={section} className="story" aria-label="What a price move does to the market">
      {/* Screen readers get all four captions with their numbers at once, always (the visual ones hand over with the
          scroll position, which a screen reader does not have). Under reduced motion the visual list is the full one. */}
      {!reduce && (
        <div className="sr-only" data-testid="story-sr">
          {caps.map((c) => (
            <div key={c.eyebrow}>
              <h2>{c.title}</h2>
              <p>{c.body}</p>
            </div>
          ))}
          <p>Then paste a wallet address at the top of the page to see your own positions.</p>
        </div>
      )}
      <div className="stage">
        <div className="caps" aria-hidden={!reduce || undefined}>
          {caps.map((c, i) => (
            <div key={c.eyebrow} className={`cap ${reduce || i === step ? "on" : ""}`}>
              <p className="eyebrow">{c.eyebrow}</p>
              <h2 className="display">{c.title}</h2>
              <p>{c.body}</p>
              {i === 0 && !reduce && (
                <span className="scrollhint">
                  <i /> Scroll to move the price
                </span>
              )}
              {i === 3 && (
                <div>
                  <button type="button" className="btn btn-primary btn-lg" tabIndex={!reduce && i !== step ? -1 : undefined} onClick={toAddress}>
                    Paste a wallet <ArrowRight size={16} />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="scene">
          {/* A fixed three-column grid: the values change every frame, the layout never does (widths are reserved
              for the widest format and the type scales with the scene's width; app/globals.css .counter). */}
          <div className="counter" aria-hidden data-testid="story-counter">
            <div>
              <div className="eyebrow">SOL price</div>
              <div ref={price} className="n num" data-testid="story-price">—</div>
            </div>
            <div>
              <div className="eyebrow">Move</div>
              <div ref={move} className="n num text-muted" data-testid="story-move">—</div>
            </div>
            <div>
              <div className="eyebrow">Longs liquidated</div>
              <div ref={usd} className="n num text-danger" data-testid="story-usd">—</div>
              <div ref={count} className="sub num text-muted" data-testid="story-n">&nbsp;</div>
            </div>
          </div>
          <div className="well story-chart">
            <canvas
              ref={canvas}
              role="img"
              aria-label={
                facts
                  ? `SOL liquidation histogram from the real snapshot. A 10% fall liquidates ${fmtUsd(facts.tenPercent.usd, { compact: true })} of longs in ${facts.tenPercent.n} positions; a 15% fall, ${fmtUsd(facts.beforeExample.usd, { compact: true })} in ${facts.beforeExample.n} positions.`
                  : "SOL liquidation histogram (loading the snapshot)"
              }
            />
          </div>
          <p className="text-[11.5px] text-muted">
            {map ? <>Real snapshot: Jupiter Perps SOL, {age} old. Buckets of {fmtPrice(map.step)}; no wallet or position addresses are published.</> : "Loading the latest snapshot…"}{" "}
            <TLink href="/map/SOL" className="text-accent">Open the full map</TLink>
          </p>
        </div>
      </div>
    </section>
  );
}
