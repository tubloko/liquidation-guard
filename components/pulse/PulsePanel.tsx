"use client";
// The market pulse panel (lazy chunk, opened from PulseChip): the level and why, per market the price move and the
// liquidations of the last hour, the nearest big wall, and links to the map, a replay of the last hours and the
// Latest liquidations strip. Numbers only; how they are made lives on /method#pulse.
import type { Pulse } from "@/lib/pulse/model";
import { pulseLinks } from "@/lib/pulse/links";
import { pctSigned, usdShort } from "@/lib/pulse/text";
import { fmtAge, fmtPrice } from "@/lib/format";
import { TLink } from "@/components/ui/RouteTransition";
import { ButtonLink } from "@/components/ui/Button";
import { WarnLine } from "@/components/ui/InfoPopover";
import { Close } from "@/components/ui/icons";
import { PULSE_LOOK } from "./PulseChip";

const STALE_MS = 30 * 60_000;
const pct = (f: number | null) => (f === null ? "—" : pctSigned(f));
const tone = (f: number | null) => (f === null || Math.abs(f) < 0.0005 ? "" : f < 0 ? "text-danger" : "text-safe");

export default function PulsePanel({ id, pulse, align, onClose }: { id: string; pulse: Pulse; align: "left" | "right"; onClose: () => void }) {
  const now = Date.now();
  const look = PULSE_LOOK[pulse.level ?? "calm"];
  const links = pulseLinks(pulse.lead, Date.parse(pulse.asOf));
  const liq = pulse.liq;
  const hasLiq = liq.h1 !== null;
  const dataAge = liq.dataAt ? now - Date.parse(liq.dataAt) : null;
  const lead = pulse.markets.find((m) => m.symbol === pulse.lead);
  const wall = lead?.wall ?? null;
  return (
    <div
      id={id}
      role="dialog"
      aria-labelledby={`${id}-t`}
      className={`absolute top-full z-40 mt-2 flex w-[min(360px,calc(100vw-32px))] flex-col gap-3 rounded-xl bg-raised p-3 text-[13px] shadow-[var(--elev-3)] ${align === "right" ? "right-0" : "left-0"}`}
      data-testid="pulse-panel"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p id={`${id}-t`} className="flex items-center gap-1.5 text-[15px] font-semibold">
            <span className="lvl-text" data-level={look.level}>
              <look.Icon size={15} strokeWidth={2.2} />
            </span>
            Market {look.name}
          </p>
          {pulse.reason && <p className="mt-0.5" data-testid="pulse-reason">{pulse.reason}</p>}
        </div>
        <button type="button" className="info-x" aria-label="Close" onClick={onClose}>
          <Close size={12} />
        </button>
      </div>

      <table className="num w-full text-left">
        <thead className="font-mono text-[11px] text-muted">
          <tr>
            <th scope="col" className="font-normal">Market</th>
            <th scope="col" className="text-right font-normal">1 h</th>
            <th scope="col" className="text-right font-normal">24 h</th>
            {hasLiq && <th scope="col" className="text-right font-normal">Liquidated 1 h</th>}
          </tr>
        </thead>
        <tbody>
          {pulse.markets.map((m) => (
            <tr key={m.symbol} data-testid={`pulse-row-${m.symbol}`}>
              <th scope="row" className="py-0.5 font-medium">
                <TLink href={`/map/${m.symbol}`} className="underline-offset-2 hover:underline">
                  {m.symbol}
                </TLink>
                {m.level && m.level !== "calm" && (
                  <span className="lvl-text ml-1 inline-flex align-[-2px]" data-level={PULSE_LOOK[m.level].level} title={PULSE_LOOK[m.level].name}>
                    {(() => {
                      const I = PULSE_LOOK[m.level].Icon;
                      return <I size={12} strokeWidth={2.2} />;
                    })()}
                  </span>
                )}
              </th>
              <td className={`text-right ${tone(m.move1h)}`}>{pct(m.move1h)}</td>
              <td className={`text-right ${tone(m.move24h)}`}>{pct(m.move24h)}</td>
              {hasLiq && <td className="text-right">{m.liq1h ? `${m.liq1h.partial ? "≥ " : ""}${usdShort(m.liq1h.usd)}` : "—"}</td>}
            </tr>
          ))}
          {hasLiq && (
            <tr>
              <th scope="row" className="py-0.5 font-medium">All</th>
              <td colSpan={2} className="text-right text-muted">
                {liq.h24 ? `24 h ${liq.h24.partial ? "≥ " : ""}${usdShort(liq.h24.usd)}` : ""}
              </td>
              <td className="text-right font-semibold" data-testid="pulse-liq-1h">
                {liq.h1!.partial ? "≥ " : ""}
                {usdShort(liq.h1!.usd)}
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {hasLiq && liq.base1h !== null && (
        <p>
          Usual hour {usdShort(liq.base1h)}
          {liq.ratio1h !== null && ` · now ${liq.ratio1h >= 10 ? Math.round(liq.ratio1h) : liq.ratio1h.toFixed(1)}×`}
        </p>
      )}
      {wall && lead?.mark && (
        <p data-testid="pulse-wall">
          Nearest wall {lead.symbol}: {usdShort(wall.usd)} {wall.side}s at {fmtPrice(wall.price)} ({pctSigned(wall.dist)})
        </p>
      )}
      {!hasLiq && <WarnLine>Liquidation totals unavailable. Level from price moves only.</WarnLine>}
      {hasLiq && dataAge !== null && dataAge > STALE_MS && <WarnLine>Liquidations read {fmtAge(dataAge)} ago: totals may be low.</WarnLine>}

      <div className="flex flex-wrap gap-2">
        <ButtonLink href={links.map} size="sm">
          {pulse.lead} map
        </ButtonLink>
        <ButtonLink href={links.replay} size="sm">
          Replay
        </ButtonLink>
        <ButtonLink href={links.feed} size="sm" variant="ghost">
          Latest liquidations
        </ButtonLink>
      </div>
      <p className="font-mono text-[11px] text-muted">
        Updated {fmtAge(Math.max(0, now - Date.parse(pulse.asOf)))} ago ·{" "}
        <TLink href="/method#pulse" className="underline underline-offset-2">
          Method
        </TLink>
      </p>
    </div>
  );
}
