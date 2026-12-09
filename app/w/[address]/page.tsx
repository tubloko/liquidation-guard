import type { Metadata } from "next";
import Cockpit from "@/components/cockpit/Cockpit";
import AddressInput from "@/components/wallet/AddressInput";
import { isValidAddress } from "@/lib/jupiter/pdas";
import { shortAddr } from "@/lib/format";
import { XOctagon } from "@/components/ui/icons";
import { waitlistEnv } from "@/lib/waitlist/waitlist";
import { Badge } from "@/components/ui/primitives";
import { ButtonLink } from "@/components/ui/Button";

export async function generateMetadata({ params }: { params: Promise<{ address: string }> }): Promise<Metadata> {
  const { address } = await params;
  return {
    title: isValidAddress(address) ? `Wallet ${shortAddr(address)}` : "Not a valid address",
    description: "Jupiter Perps and Phoenix positions of this wallet: exact liquidation prices, distance, carry per hour and a what-if price slider.",
  };
}

export default async function WalletPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!isValidAddress(address)) {
    return (
      <div className="mx-auto flex max-w-xl flex-col gap-4 py-10">
        <Badge level="danger" className="self-start">
          <XOctagon size={13} /> Invalid address
        </Badge>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Not a valid Solana address</h1>
        <p className="num break-all rounded-lg bg-surface-2 p-3 text-[13px] text-muted">{address}</p>
        <p className="text-[13px] text-muted">A wallet address is 32–44 characters of letters and digits. Paste it again:</p>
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
