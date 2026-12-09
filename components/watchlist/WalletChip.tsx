// Wallet identity chip (colour dot + label or short address) and the access badge (Active / Mine / Watch-only).
import type { WalletAccess, WalletTag } from "@/lib/watchlist/types";
import { shortAddr } from "@/lib/format";
import { CheckCircle, Eye, Shield } from "@/components/ui/icons";
import { Badge } from "@/components/ui/primitives";
import type { RiskLevel } from "@/components/ui/risk";

export const walletName = (w: { address: string; label?: string }) => w.label || shortAddr(w.address);

export function WalletDot({ color, size = 8 }: { color: string; size?: number }) {
  return <i className="inline-block shrink-0 rounded-full" style={{ width: size, height: size, background: color }} aria-hidden />;
}

export function WalletChip({ wallet, className = "" }: { wallet: Pick<WalletTag, "address" | "label" | "color">; className?: string }) {
  return (
    <span
      className={`inline-flex h-[22px] max-w-[11rem] items-center gap-1.5 rounded-md bg-surface-2 px-1.5 text-[11px] font-medium ${className}`}
      title={wallet.address}
    >
      <WalletDot color={wallet.color} />
      <span className={`truncate ${wallet.label ? "" : "num"}`}>{walletName(wallet)}</span>
    </span>
  );
}

const ACCESS: Record<WalletAccess, { label: string; hint: string; level: RiskLevel; Icon: typeof Eye }> = {
  active: { label: "Active", hint: "Connected now: can sign", level: "safe", Icon: CheckCircle },
  mine: { label: "Mine", hint: "Connected before in this browser: switch to it in the wallet to sign", level: "watch", Icon: Shield },
  watch: { label: "Watch-only", hint: "Read-only until its owner connects", level: "unknown", Icon: Eye },
};

export function AccessBadge({ access, via, long = false }: { access: WalletAccess; via?: string; long?: boolean }) {
  const a = ACCESS[access];
  return (
    <Badge level={a.level} title={`${a.hint}${via ? ` (${via})` : ""}`}>
      <a.Icon size={12} strokeWidth={2.2} />
      {long ? a.hint : a.label}
      {via && !long && access !== "watch" && <span className="font-normal opacity-75">· {via}</span>}
    </Badge>
  );
}
