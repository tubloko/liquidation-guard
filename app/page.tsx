import Link from "next/link";
import AddressInput from "@/components/wallet/AddressInput";

// Public example wallets (large open positions seen on 2026-12-01; they may close at any time).
const EXAMPLES = [
  { label: "Jupiter: SOL long", address: "8Mtzci2dVHHFe7kVkXFCt9NegD84scFwGLjUp1WRZzoH" },
  { label: "Jupiter: BTC + ETH longs", address: "2sw6zoXbTeJzSpf1KVonwPUqtmPuWw7jYH2MUNW625se" },
  { label: "Phoenix: BTC long (cross)", address: "9o7hmuR2DpmuLEK5Xbyf97Ui6xrvqUu8vEXpgbvEDbqF" },
];

export default function Home() {
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold sm:text-3xl">How far is each of your perps positions from liquidation?</h1>
        <p className="max-w-2xl text-[var(--muted)]">
          Jupiter Perps and Phoenix positions of any wallet in one table: exact liquidation price, distance from the mark,
          and what holding the position costs per hour. Paste an address or connect Solflare / Phantom. Nothing to sign.
        </p>
        <div className="max-w-2xl">
          <AddressInput />
        </div>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--muted)]">Try a public wallet</h2>
        <ul className="flex flex-col gap-1 text-sm">
          {EXAMPLES.map((e) => (
            <li key={e.address}>
              <Link className="text-[var(--accent)] hover:underline" href={`/w/${e.address}`}>
                {e.label}
              </Link>{" "}
              <span className="num break-all text-[var(--muted)]">{e.address}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--muted)]">Market liquidation map</h2>
        <p className="text-sm text-[var(--muted)]">
          Where every open Jupiter Perps position on SOL, BTC and ETH gets liquidated, rebuilt from chain every 10 minutes.
        </p>
        <div className="flex gap-3 text-sm">
          {["SOL", "BTC", "ETH"].map((s) => (
            <Link key={s} className="rounded border border-[var(--border)] px-3 py-1 hover:bg-[var(--surface)]" href={`/map/${s}`}>
              {s}
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
