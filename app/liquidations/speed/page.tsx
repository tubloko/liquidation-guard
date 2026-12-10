// "How fast liquidations happen": per venue, how soon a liquidatable position is taken on chain (same-slot wins,
// price pushes, how many wallets race). Static; every number and its measurement live in lib/speed/data.ts.
// Linked from /method (alerts) and the footer.
import type { Metadata } from "next";
import Link from "next/link";
import { Surface } from "@/components/ui/Surface";
import { Tile } from "@/components/ui/primitives";
import { VenueSection } from "@/components/speed/SpeedParts";
import { COULD_NOT_VERIFY, HEADLINES, MEASUREMENTS, NOT_MEASURED, SLOT_MS, SPEED_AS_OF, VENUES, type MeasurementId } from "@/lib/speed/data";

const PATH = "/liquidations/speed";
const TITLE = "How fast liquidations happen";
const DESCRIPTION =
  "How fast Solana liquidations happen, measured on chain. Same-slot wins, price pushes and bot races on Kamino, marginfi, Jupiter Lend and Jupiter Perps.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  openGraph: { title: TITLE, description: DESCRIPTION, url: PATH, type: "article" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-30" → "30 Nov 2026". */
function fmtDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
const measuredOn = (id: MeasurementId) => fmtDay(MEASUREMENTS.find((x) => x.id === id)!.measured);

export default function LiquidationSpeedPage() {
  return (
    <article className="flex max-w-4xl flex-col gap-6">
      <header className="flex flex-col gap-3">
        <h1 className="text-[28px] font-semibold leading-tight tracking-tight">{TITLE}</h1>
        <p className="max-w-[46rem] text-[15px] leading-relaxed text-muted">
          Solana liquidation races, read from transactions and blocks, September to December 2026. A slot lasted a median{" "}
          <a className="num text-ink underline underline-offset-2" href={`#m-${SLOT_MS.m}`}>{SLOT_MS.value}</a>.
        </p>
        <p className="text-[13px]">
          <Link className="underline underline-offset-2" href="/method#alerts">How alert lines are set</Link>
        </p>
      </header>

      <Surface as="section" aria-labelledby="same-slot-h">
        <div className="wcard-b !gap-4 !px-4 !py-5 sm:!px-6">
          <div className="flex flex-col gap-1">
            <h2 id="same-slot-h" className="text-[20px] font-semibold tracking-tight">Same slot as a fresh price</h2>
            <p className="text-[13px] text-muted">Share of each venue&apos;s liquidations that landed in the slot of the price write that preceded them.</p>
          </div>
          <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-3">
            {HEADLINES.map((h, i) => (
              <Tile key={h.venue} className={`min-w-0 ${i === HEADLINES.length - 1 && HEADLINES.length % 2 === 1 ? "col-span-2 @2xl:col-span-1" : ""}`} data-testid="speed-headline">
                <a href={`#${h.venue}`} className="flex h-full flex-col gap-1 rounded-[10px] px-3 py-3">
                  <span className="font-mono text-[11px] text-muted">{h.name}</span>
                  <span className="num text-[28px] font-semibold leading-none">{h.value}</span>
                  <span className="text-[13px] leading-snug text-muted">{h.sub}</span>
                </a>
              </Tile>
            ))}
          </div>
        </div>
      </Surface>

      {VENUES.map((v) => (
        <VenueSection key={v.id} venue={v} measuredOn={measuredOn(v.split?.m ?? v.stats[0].m)} />
      ))}
      <p className="text-[13px] text-muted">
        {NOT_MEASURED}
      </p>

      <section className="prose-page mt-2" aria-labelledby="how-h">
        <h2 id="how-h">How we measured</h2>
        <p>
          Each liquidation was decoded from its Solana transaction and block. Wallets are counted, never named. Numbers as of{" "}
          {fmtDay(SPEED_AS_OF)}.
        </p>
        {MEASUREMENTS.map((m) => (
          <div key={m.id} id={`m-${m.id}`} className="flex scroll-mt-20 flex-col gap-1.5" data-testid="speed-measurement">
            <h3 className="text-[15px] font-semibold text-ink">{m.title}</h3>
            <p className="text-[13px]">
              Measured {fmtDay(m.measured)} · {m.window} · {m.sample}
            </p>
            <ul className="text-[13px]">
              {m.method.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ))}
        <h3 className="text-[15px] font-semibold text-ink">Could not verify</h3>
        <ul className="text-[13px]">
          {COULD_NOT_VERIFY.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
    </article>
  );
}
