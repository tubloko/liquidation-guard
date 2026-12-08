"use client";
// Header link to the combined cockpit, with the number of watched wallets (read from this browser only).
import { TLink } from "@/components/ui/RouteTransition";
import { useWatchlist } from "@/lib/hooks/useWatchlist";
import { Wallet } from "@/components/ui/icons";

export default function WalletsLink() {
  const { wallets } = useWatchlist();
  return (
    <TLink href="/wallets" className="btn btn-ghost btn-sm">
      <Wallet size={15} />
      <span className="hidden sm:inline">Wallets</span>
      {wallets.length > 0 && <span className="num rounded-md bg-surface-2 px-1.5 text-[13px] font-medium text-muted">{wallets.length}</span>}
    </TLink>
  );
}
