// One wallet's Jupiter Perps positions: 12 PDAs + 6 custodies in ONE getMultipleAccounts (SP1: identical to
// perps-api.jup.ag for 149/149 wallets). Fallback when RPC fails: the keyless perps-api positions endpoint.
import { CUSTODIES, CUSTODY_SYMBOLS, JUPITER_API, type CustodySymbol, type MarketSymbol } from "./constants";
import { decodeCustody, decodePosition, type Custody, type PositionCore } from "./layout";
import { walletPositionPdas } from "./pdas";
import { getMultipleAccounts, type RpcOptions } from "../rpc/client";
import { liquidationPrice } from "../risk-core/jupiterMath";
import { instantHourlyCarryUsd, type CumSample } from "../risk-core/jupiterCarry";

export interface JupiterPosition {
  pubkey: string;
  market: MarketSymbol;
  collateral: CustodySymbol;
  side: "long" | "short";
  sizeUsd: number;
  collateralUsd: number;
  entryPrice: number;
  liquidationPrice: number;
  borrowFeeUsd: number;
  closeFeeUsd: number;
  /** size/maxLeverage + close fee + borrow fee (USD): equity below this liquidates (what-if slider). */
  maxLossUsd: number;
  /** ≈ instant carry at current utilisation, USD/h. */
  instantBurnUsdH: number | null;
  /** Exact inputs (chain path only) for what-if / write packages. */
  core: PositionCore | null;
}

export interface JupiterWallet {
  source: "chain" | "api";
  slot: number | null;
  nowSec: number;
  positions: JupiterPosition[];
  /** Custodies by symbol (chain path only). */
  custodies: Partial<Record<CustodySymbol, Custody>>;
  /** cumulativeInterestRate samples for measured carry (chain path only). */
  samples: Partial<Record<CustodySymbol, CumSample>>;
}

const usd = (x: bigint) => Number(x) / 1e6;

/** Pure: builds the wallet view from one getMultipleAccounts result (12 PDAs then 6 custodies). */
export function buildJupiterWallet(owner: string, slot: number, data: (Uint8Array | null)[], nowSec: number): JupiterWallet {
  const pdas = walletPositionPdas(owner);
  if (data.length !== pdas.length + CUSTODY_SYMBOLS.length) throw new Error("unexpected account count");
  const custodies: Partial<Record<CustodySymbol, Custody>> = {};
  const samples: Partial<Record<CustodySymbol, CumSample>> = {};
  CUSTODY_SYMBOLS.forEach((s, i) => {
    const d = data[pdas.length + i];
    if (!d) return;
    const c = decodeCustody(d);
    custodies[s] = c;
    samples[s] = { cum: c.fundingRateState.cumulativeInterestRate, t: c.fundingRateState.lastUpdate };
  });
  const positions: JupiterPosition[] = [];
  pdas.forEach((key, i) => {
    const d = data[i];
    if (!d) return; // PDA never created
    const p = decodePosition(d);
    if (p.sizeUsd === 0n) return; // closed positions keep an account with size 0
    if (p.owner !== owner || p.custody !== CUSTODIES[key.market] || p.collateralCustody !== CUSTODIES[key.collateral])
      throw new Error("position account does not match its seeds");
    const c = custodies[key.market], cc = custodies[key.collateral];
    if (!c || !cc) throw new Error("custody missing");
    const liq = liquidationPrice(p, c, cc, { nowSec: BigInt(nowSec) });
    positions.push({
      pubkey: key.pubkey, market: key.market, collateral: key.collateral, side: p.side,
      sizeUsd: usd(p.sizeUsd), collateralUsd: usd(p.collateralUsd), entryPrice: usd(p.price),
      liquidationPrice: usd(liq.liquidationPrice), borrowFeeUsd: usd(liq.borrowFeeUsd), closeFeeUsd: usd(liq.closeFeeUsd),
      maxLossUsd: usd(liq.maxLossUsd),
      instantBurnUsdH: usd(instantHourlyCarryUsd(p, cc)),
      core: { side: p.side, price: p.price, sizeUsd: p.sizeUsd, collateralUsd: p.collateralUsd, cumulativeInterestSnapshot: p.cumulativeInterestSnapshot },
    });
  });
  return { source: "chain", slot, nowSec, positions, custodies, samples };
}

export async function readJupiterWalletChain(owner: string, o: RpcOptions & { nowSec?: number } = {}): Promise<JupiterWallet> {
  const pdas = walletPositionPdas(owner);
  const { slot, data } = await getMultipleAccounts([...pdas.map((p) => p.pubkey), ...CUSTODY_SYMBOLS.map((s) => CUSTODIES[s])], o);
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
