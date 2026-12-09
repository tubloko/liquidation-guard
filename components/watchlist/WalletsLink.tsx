"use client";
// Header link to the combined cockpit, with the number of watched wallets (read from this browser only).
import { useWatchlist } from "@/lib/hooks/useWatchlist";
import { Wallet } from "@/components/ui/icons";
import { ButtonLink } from "@/components/ui/Button";

export default function WalletsLink() {
  const { wallets } = useWatchlist();
  return (
    <ButtonLink href="/wallets" variant="ghost" size="sm">
      <Wallet size={15} />
      <span className="hidden sm:inline">Wallets</span>
      {wallets.length > 0 && <span className="num rounded-md bg-surface-2 px-1.5 text-[13px] font-medium text-muted">{wallets.length}</span>}
    </ButtonLink>
  );
}
