// Pieces of /liquidations/speed (app/liquidations/speed/page.tsx): the delay split, a stat tile and a venue section.
// Static (no state, no effects); data and rules in lib/speed/data.ts.
//
// Split: a thin segmented bar (8 px, no text) with a legend that carries the figures (dataviz "thin segmented bar").
// Delay is ordered, so one hue, strongest = fastest: the accent at 100 / 75 / 45 % over the card surface (each step
// checked for every theme: monotone lightness, visible gaps, the lightest clears the surface); "Not measured" is a
// neutral hatch, not a step of the ramp.
import type { CSSProperties } from "react";
import { Surface } from "@/components/ui/Surface";
import { Tile } from "@/components/ui/primitives";
import { DELAY_NAME, type DelayClass, type Split, type Stat, type VenueSpeed } from "@/lib/speed/data";

const FILL: Record<DelayClass, CSSProperties> = {
  same: { background: "var(--accent)" },
  one: { background: "color-mix(in srgb, var(--accent) 75%, var(--surface))" },
  more: { background: "color-mix(in srgb, var(--accent) 45%, var(--surface))" },
  na: { backgroundImage: "repeating-linear-gradient(135deg, var(--faint) 0 2px, transparent 2px 5px)" },
};

export const pct = (share: number) => `${(share * 100).toFixed(1)}%`;

export function SplitBar({ split }: { split: Split }) {
  const parts = split.parts.filter((p) => p.share > 0);
  return (
    <figure className="flex flex-col gap-2.5" data-testid="speed-split">
      <figcaption className="text-[13px] text-muted">
        Delay after {split.after} · share of {split.of}
      </figcaption>
      <div className="flex h-2 w-full gap-[2px]" aria-hidden>
        {parts.map((p) => (
          <span
            key={p.cls}
            className="h-full min-w-[3px] rounded-full"
            style={{ ...FILL[p.cls], flexGrow: p.share, flexBasis: 0 }}
            title={`${DELAY_NAME[p.cls]}: ${pct(p.share)}`}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
        {parts.map((p) => (
          <li key={p.cls} className="flex items-center gap-2">
            <span className="h-2 w-3.5 flex-none rounded-full" style={FILL[p.cls]} aria-hidden />
            <span className="text-muted">{DELAY_NAME[p.cls]}</span>
            <span className="num font-semibold">{pct(p.share)}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

export function StatTile({ stat, className = "" }: { stat: Stat; className?: string }) {
  return (
    <Tile className={`flex min-w-0 flex-col gap-1 px-3 py-2.5 ${className}`} data-testid="speed-stat">
      <span className="font-mono text-[11px] text-muted">{stat.label}</span>
      <span className="num text-[20px] font-semibold leading-tight">{stat.value}</span>
      <span className="text-[13px] leading-snug text-muted">{stat.sub}</span>
    </Tile>
  );
}

export function VenueSection({ venue, measuredOn }: { venue: VenueSpeed; measuredOn: string }) {
  const first = venue.split?.m ?? venue.stats[0].m;
  const n = venue.stats.length;
  return (
    <Surface as="section" id={venue.id} aria-labelledby={`${venue.id}-h`} className="scroll-mt-20">
      <div className="wcard-b !gap-4 !px-4 !py-5 sm:!px-6">
        <div className="flex flex-col gap-1">
          <h2 id={`${venue.id}-h`} className="text-[20px] font-semibold tracking-tight">
            {venue.name}
          </h2>
          <p className="text-[13px] text-muted">
            {venue.meta} · <a className="underline underline-offset-2" href={`#m-${first}`}>Measured {measuredOn}</a>
          </p>
        </div>
        {venue.lead && <p className="text-[15px]">{venue.lead}</p>}
        {venue.split && <SplitBar split={venue.split} />}
        <div className={`grid grid-cols-2 gap-2 ${n > 2 ? "@lg:grid-cols-3" : ""}`}>
          {venue.stats.map((s, i) => (
            // two columns on narrow cards: an odd last tile takes the whole row
            <StatTile key={s.label} stat={s} className={i === n - 1 && n % 2 === 1 ? "col-span-2 @lg:col-span-1" : ""} />
          ))}
        </div>
      </div>
    </Surface>
  );
}
