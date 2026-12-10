"use client";
// Connect an EVM wallet for a Hyperliquid account (lib/wallet/evm.ts): the wallets this browser announces (EIP-6963),
// one button each. Connecting shares the account address only; nothing is signed. Inline list, no popover: it lives
// inside the Hyperliquid action sheet.
import { connectEvm, disconnectEvm } from "@/lib/wallet/evm";
import { useEvmWallet } from "@/lib/hooks/useEvmWallet";
import { shortAddr } from "@/lib/format";
import { Lock, Spinner, Wallet } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";

export default function EvmConnect({ label = "Connect" }: { label?: string }) {
  const evm = useEvmWallet();
  if (evm.active?.address)
    return (
      <span className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="live-dot" data-live="true" />
        {evm.active.icon && <img src={evm.active.icon} alt="" width={14} height={14} className="rounded" />}
        {evm.active.name} · <span className="num">{shortAddr(evm.active.address)}</span>
        <Button variant="ghost" size="xs" onClick={disconnectEvm}>
          Disconnect
        </Button>
      </span>
    );
  return (
    <div className="flex flex-col gap-2 text-[13px]" data-testid="evm-connect">
      <p className="flex items-center gap-2 text-muted">
        <Lock size={13} className="shrink-0 text-safe" /> Shares your address only. Nothing is signed on connect.
      </p>
      {evm.wallets.length === 0 ? (
        <p className="text-muted">No EVM wallet found in this browser.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {evm.wallets.map((w) => (
            <Button key={w.id} size="sm" disabled={evm.connecting} onClick={() => void connectEvm(w.id)}>
              {evm.connecting ? <Spinner size={13} /> : w.icon ? <img src={w.icon} alt="" width={14} height={14} className="rounded" /> : <Wallet size={13} />}
              {label} {w.name}
            </Button>
          ))}
        </div>
      )}
      {evm.error && (
        <p role="alert" className="text-danger">
          {evm.error}
        </p>
      )}
    </div>
  );
}
