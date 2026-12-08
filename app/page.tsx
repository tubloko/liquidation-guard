import { Instrument_Serif } from "next/font/google";
import Landing, { type ExampleWallet } from "@/components/home/Landing";

// Display serif for the landing's few large statements only (self-hosted by next/font: no font origin in the CSP).
// Declared in this route so no other page loads it.
const display = Instrument_Serif({ weight: "400", style: ["normal", "italic"], subsets: ["latin"], display: "swap", variable: "--font-display-loaded" });

// Public example wallets (large open positions seen on 2026-12-01; they may close at any time).
const EXAMPLES: ExampleWallet[] = [
  { label: "SOL long", venue: "Jupiter", address: "8Mtzci2dVHHFe7kVkXFCt9NegD84scFwGLjUp1WRZzoH" },
  { label: "BTC + ETH longs", venue: "Jupiter", address: "2sw6zoXbTeJzSpf1KVonwPUqtmPuWw7jYH2MUNW625se" },
  { label: "BTC long (cross)", venue: "Phoenix", address: "9o7hmuR2DpmuLEK5Xbyf97Ui6xrvqUu8vEXpgbvEDbqF" },
];

export default function Home() {
  return <Landing examples={EXAMPLES} displayClass={display.variable} />;
}
