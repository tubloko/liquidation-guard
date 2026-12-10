import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isEvmAddress, normalizeAddress } from "@/lib/address";
import Cockpit from "@/components/cockpit/Cockpit";
import AddressInput from "@/components/wallet/AddressInput";
import { isValidAddress } from "@kroklabs/core/jupiter/pdas";
import { shortAddr } from "@/lib/format";
import { XOctagon } from "@/components/ui/icons";
import { waitlistEnv } from "@/lib/waitlist/waitlist";
import { Badge } from "@/components/ui/primitives";
import { ButtonLink } from "@/components/ui/Button";

export async function generateMetadata({ params }: { params: Promise<{ address: string }> }): Promise<Metadata> {
  const { address } = await params;
  const evm = isEvmAddress(address);
  return {
    title: isValidAddress(address) || evm ? `Wallet ${shortAddr(normalizeAddress(address))}` : "Not a valid address",
    description: evm
      ? "Hyperliquid perps positions of this account: exact liquidation prices, distance to liquidation and funding per hour."
      : "Jupiter Perps and Phoenix positions of this wallet: exact liquidation prices, distance, carry per hour and a what-if price slider.",
  };
}

export default async function WalletPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  // EVM (Hyperliquid) accounts are case-insensitive: one canonical, lowercase URL per account.
  if (isEvmAddress(address)) {
    const lower = normalizeAddress(address);
    if (lower !== address) redirect(`/w/${lower}`);
    return <Cockpit initial={lower} waitlistEnabled={!!waitlistEnv(process.env)} />;
  }
  if (!isValidAddress(address)) {
    return (
      <div className="mx-auto flex max-w-xl flex-col gap-4 py-10">
        <Badge level="danger" className="self-start">
          <XOctagon size={13} /> Invalid address
        </Badge>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Not a valid address</h1>
        <p className="num break-all rounded-lg bg-surface-2 p-3 text-[13px] text-muted">{address}</p>
        <p className="text-[13px] text-muted">A Solana wallet is 32–44 letters and digits; a Hyperliquid account is 0x and 40 hex digits.</p>
        <AddressInput />
        <ButtonLink href="/" transition={false} variant="ghost" className="self-start">
          Back to the start
        </ButtonLink>
      </div>
    );
  }
  // The waitlist form is shown only when its storage is configured (read on the server; never sent to the browser).
  return <Cockpit initial={address} waitlistEnabled={!!waitlistEnv(process.env)} />;
}
