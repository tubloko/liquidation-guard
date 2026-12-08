import type { Metadata } from "next";
import Cockpit from "@/components/cockpit/Cockpit";
import { waitlistEnv } from "@/lib/waitlist/waitlist";

export const metadata: Metadata = {
  title: "All wallets",
  description: "Every watched wallet's Jupiter Perps and Phoenix positions in one cockpit: totals, a what-if slider across all wallets, alerts.",
};

export default function WalletsPage() {
  return <Cockpit initial={null} manager waitlistEnabled={!!waitlistEnv(process.env)} />;
}
