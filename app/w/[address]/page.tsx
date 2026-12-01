import type { Metadata } from "next";
import Cockpit from "@/components/cockpit/Cockpit";
import AddressInput from "@/components/wallet/AddressInput";
import { isValidAddress } from "@/lib/jupiter/pdas";
import { shortAddr } from "@/lib/format";

export async function generateMetadata({ params }: { params: Promise<{ address: string }> }): Promise<Metadata> {
  const { address } = await params;
  return { title: `${shortAddr(address)} — Liquidation Guard` };
}

export default async function WalletPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!isValidAddress(address)) {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold">Not a valid Solana address</h1>
        <p className="num break-all text-sm text-[var(--muted)]">{address}</p>
        <div className="max-w-2xl">
          <AddressInput />
        </div>
      </div>
    );
  }
  return <Cockpit address={address} />;
}
