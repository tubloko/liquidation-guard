// One wallet's Jupiter Perps positions over JSON-RPC (lib/rpc/client.ts): the 12 PDAs + 6 custodies in ONE
// getMultipleAccounts, decoded by the open core (@kroklabs/core/jupiter/positions). Fallback when RPC fails: the keyless
// perps-api positions endpoint.
import { JUPITER_API, type CustodySymbol, type MarketSymbol } from "@kroklabs/core/jupiter/constants";
import { buildJupiterWallet, walletAccountKeys, type JupiterPosition, type JupiterWallet } from "@kroklabs/core/jupiter/positions";
import { getMultipleAccounts, type RpcOptions } from "../rpc/client";

export async function readJupiterWalletChain(owner: string, o: RpcOptions & { nowSec?: number } = {}): Promise<JupiterWallet> {
  const { slot, data } = await getMultipleAccounts(walletAccountKeys(owner), o);
  return buildJupiterWallet(owner, slot, data, o.nowSec ?? Math.floor(Date.now() / 1000));
}

const MINT_TO_MARKET: Record<string, MarketSymbol> = {
  So11111111111111111111111111111111111111112: "SOL",
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": "ETH",
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": "BTC",
};
const MINT_TO_COLLATERAL: Record<string, CustodySymbol> = {
  ...MINT_TO_MARKET,
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD: "JUPUSD",
};

/** Fallback read path: perps-api.jup.ag (liq price from the API; no carry, no exact inputs). */
export async function readJupiterWalletApi(owner: string, signal?: AbortSignal): Promise<JupiterWallet> {
  const r = await fetch(`${JUPITER_API}/v1/positions?walletAddress=${encodeURIComponent(owner)}`, { signal, cache: "no-store" });
  if (!r.ok) throw new Error(`perps-api positions: HTTP ${r.status}`);
  const j = (await r.json()) as { dataList?: any[] };
  const positions: JupiterPosition[] = (j.dataList ?? [])
    .filter((x) => MINT_TO_MARKET[x.marketMint])
    .map((x) => {
      const side: "long" | "short" = x.side === "short" ? "short" : "long";
      const sizeUsd = Number(x.sizeUsdDelta) / 1e6, collateralUsd = Number(x.collateralUsd) / 1e6;
      const entryPrice = Number(x.entryPrice), liquidationPrice = Number(x.liquidationPrice);
      // maxLoss is not in the API: equity at the liquidation price is exactly maxLoss.
      const pnlAtLiq = entryPrice > 0 ? (sizeUsd * (liquidationPrice - entryPrice)) / entryPrice * (side === "long" ? 1 : -1) : 0;
      return {
      pubkey: String(x.positionPubkey),
      market: MINT_TO_MARKET[x.marketMint],
      collateral: MINT_TO_COLLATERAL[x.collateralMint] ?? "USDC",
      side,
      sizeUsd,
      collateralUsd,
      entryPrice,
      liquidationPrice,
      maxLossUsd: collateralUsd + pnlAtLiq,
      borrowFeeUsd: Number(x.borrowFees) / 1e6,
      closeFeeUsd: Number(x.closeFees) / 1e6,
      instantBurnUsdH: null,
      core: null,
      };
    });
  return { source: "api", slot: null, nowSec: Math.floor(Date.now() / 1000), positions, custodies: {}, samples: {} };
}

/** Chain first (exact), API on failure. */
export async function readJupiterWallet(owner: string, o: RpcOptions = {}): Promise<JupiterWallet> {
  try {
    return await readJupiterWalletChain(owner, o);
  } catch (e) {
    if (o.signal?.aborted) throw e;
    return await readJupiterWalletApi(owner, o.signal);
  }
}
