import Link from "next/link";
import AddressInput from "@/components/wallet/AddressInput";
import HeroMap from "@/components/map/HeroMap";
import { ArrowRight, Layers, Lock, Shield, Sliders } from "@/components/ui/icons";
import { shortAddr } from "@/lib/format";

// Public example wallets (large open positions seen on 2026-12-01; they may close at any time).
const EXAMPLES = [
  { label: "SOL long", venue: "Jupiter", address: "8Mtzci2dVHHFe7kVkXFCt9NegD84scFwGLjUp1WRZzoH" },
  { label: "BTC + ETH longs", venue: "Jupiter", address: "2sw6zoXbTeJzSpf1KVonwPUqtmPuWw7jYH2MUNW625se" },
  { label: "BTC long (cross)", venue: "Phoenix", address: "9o7hmuR2DpmuLEK5Xbyf97Ui6xrvqUu8vEXpgbvEDbqF" },
];

const FEATURES = [
  {
    Icon: Sliders,
    title: "Drag the price",
    body: "A what-if slider per market. Every position's PnL, margin buffer and status update as you drag, with the exact price where each one dies.",
  },
  {
    Icon: Layers,
    title: "See who goes first",
    body: "Every open Jupiter Perps position on SOL, BTC and ETH, decoded from chain on a ~10-minute schedule (the snapshot age is always shown). Real open interest, not a model.",
  },
  {
    Icon: Shield,
    title: "Add collateral, safely",
    body: "One action. The transaction is checked instruction by instruction, simulated, and shown in plain language before your wallet opens.",
  },
];

export default function Home() {
  return (
    <div className="flex flex-col gap-12 sm:gap-16">
      <section className="grid items-center gap-8 pt-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)] lg:gap-10 lg:pt-8">
        <div className="flex flex-col gap-5">
          <p className="eyebrow rise flex items-center gap-2">
            <span className="live-dot" data-live="true" /> Jupiter Perps + Phoenix · Solana mainnet
          </p>
          <h1 className="rise rise-2 text-balance text-[2.1rem] font-semibold leading-[1.05] tracking-[-0.035em] sm:text-5xl lg:text-[3.4rem]">
            Know your liquidation price <span className="text-muted">before the market does.</span>
          </h1>
          <p className="rise rise-3 max-w-xl text-pretty text-[15px] leading-relaxed text-muted sm:text-base">
            Paste a wallet and see every perps position on one screen: exact liquidation price, distance from the mark, what it costs per hour,
            and how much real open interest gets liquidated before you.
          </p>
          <div className="rise rise-3 flex max-w-xl flex-col gap-3">
            <AddressInput size="lg" />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-faint">No wallet handy? Try</span>
              {EXAMPLES.map((e) => (
                <Link key={e.address} href={`/w/${e.address}`} className="btn btn-sm group" title={`${e.venue} · ${e.address}`}>
                  <span className="text-muted">{e.venue}</span>
                  {e.label}
                  <span className="num hidden text-faint sm:inline">{shortAddr(e.address)}</span>
                  <ArrowRight size={13} className="text-faint transition-transform group-hover:translate-x-0.5" />
                </Link>
              ))}
            </div>
          </div>
          <ul className="rise rise-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted">
            <li className="flex items-center gap-1.5">
              <Lock size={14} className="text-safe" /> Nothing to sign to look
            </li>
            <li className="flex items-center gap-1.5">
              <Shield size={14} className="text-safe" /> No keys, no account, no custody
            </li>
          </ul>
        </div>
        <div className="rise rise-2 min-w-0">
          <HeroMap />
        </div>
      </section>

      <section aria-label="What it does" className="grid gap-3 sm:grid-cols-3">
        {FEATURES.map(({ Icon, title, body }, i) => (
          <article key={title} className="card flex flex-col gap-2 p-5">
            <div className="flex items-center gap-3">
              <span className="grid h-9 w-9 place-items-center rounded-lg bg-surface-2 text-accent ring-1 ring-line">
                <Icon size={18} />
              </span>
              <span className="eyebrow">0{i + 1}</span>
            </div>
            <h2 className="mt-1 text-base font-semibold tracking-tight">{title}</h2>
            <p className="text-sm leading-relaxed text-muted">{body}</p>
          </article>
        ))}
      </section>

      <section className="card flex flex-col items-start gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Market liquidation map</h2>
          <p className="mt-1 max-w-xl text-sm text-muted">
            Where every open Jupiter Perps position gets liquidated, as price buckets against the live mark. Only aggregates are published: no
            wallet or position addresses.
          </p>
        </div>
        <div className="flex gap-2">
          {["SOL", "BTC", "ETH"].map((s) => (
            <Link key={s} className="btn" href={`/map/${s}`}>
              {s} <ArrowRight size={14} className="text-faint" />
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
