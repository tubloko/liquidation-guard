// Network-fee hint for Telegram alerts (alerts v2): is the fee market busy around the account a repay / deposit of
// this protocol locks? One `getRecentPrioritizationFees` per protocol per worker run, asked only when a message about a
// Kamino or marginfi position is about to go out (lib/alerts/telegram.ts runAlerts), on the server's RPC.
//
// The RPC answers, for the last 150 slots (~1 min), the lowest priority fee that landed a transaction writing the
// given account. "Busy" = in at least a quarter of those slots that floor was at or above the compute-unit price the
// app's own repay / deposit transaction pays (Kamino and marginfi: 50,000 micro-lamports per CU), so such a transaction
// would wait for a quieter slot. Kamino: the main market's SOL reserve (every SOL obligation's repay refreshes it);
// marginfi: its SOL bank. Jupiter Perps is not checked: the user's add-collateral request is executed by Jupiter's keeper.
import { rpc, type RpcOptions } from "../rpc/client";
import { KAMINO_CU_PRICE_MICROLAMPORTS } from "@kroklabs/core/kamino/constants";
import { MARGINFI_CU_PRICE_MICROLAMPORTS } from "@kroklabs/core/marginfi/constants";
import { KAMINO_SOL_RESERVE, MARGINFI_SOL_BANK } from "@kroklabs/core/lending/wallet";
import type { AlertProtocol } from "./tiers";

export const HOT_ACCOUNT: Partial<Record<AlertProtocol, { account: string; cuPrice: number }>> = {
  kamino: { account: KAMINO_SOL_RESERVE, cuPrice: KAMINO_CU_PRICE_MICROLAMPORTS },
  marginfi: { account: MARGINFI_SOL_BANK, cuPrice: MARGINFI_CU_PRICE_MICROLAMPORTS },
};

/** Busy when the 75th percentile of the per-slot fee floors reaches `cuPrice`; null with fewer than 20 slots. */
export function isBusy(fees: { prioritizationFee: number }[], cuPrice: number): boolean | null {
  const f = fees.map((x) => x.prioritizationFee).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (f.length < 20) return null;
  return f[Math.floor(f.length * 0.75)] >= cuPrice;
}

/** The worker's BusyCheck on the server's RPC; `calls` counts requests (reported in the run's JSON). */
export function rpcBusyCheck(o: RpcOptions & { timeoutMs?: number } = {}) {
  const calls = { fees: 0 };
  const check = async (p: AlertProtocol): Promise<boolean | null> => {
    const hot = HOT_ACCOUNT[p];
    if (!hot) return null;
    calls.fees++;
    const { timeoutMs = 3_000, ...base } = o;
    const fees = await rpc<{ slot: number; prioritizationFee: number }[]>("getRecentPrioritizationFees", [[hot.account]], { ...base, retries: 0, signal: AbortSignal.timeout(timeoutMs) });
    return Array.isArray(fees) ? isBusy(fees, hot.cuPrice) : null;
  };
  return { check, calls };
}
