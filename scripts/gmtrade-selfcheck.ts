// GMTrade self-check against real liquidations (docs/gmtrade.md "Self-check"). Reads the latest liquidation
// TradeEvents from GMTrade's public indexer (each is the decoded event of a `liquidate` transaction) and the markets'
// config from chain, then checks, per liquidation:
//   1. our price PnL (packages/core/src/gmtrade/math.ts pricePnl) equals the program's own PnL;
//   2. collateral + PnL - borrow - funding - close fee was below max(min collateral, size x factor) at execution;
//   3. how far past our liquidation price (with the event's borrow / funding and the negative-impact close fee) the
//      position was executed, in bps.
// No wallet is printed. Usage: npx tsx scripts/gmtrade-selfcheck.ts [--n 100] [--rpc <url>]
import { decodeMarket, type GmPosition } from "@kroklabs/core/gmtrade/layout";
import { marketPda } from "@kroklabs/core/gmtrade/wallet";
import { pricePnl } from "@kroklabs/core/gmtrade/math";
import { USD_UNIT } from "@kroklabs/core/gmtrade/constants";
import { getMultipleAccounts } from "../lib/rpc/client";

const INDEXER = "https://gmx-solana-sqd.squids.live/gmx-solana-base:prod/api/graphql";
const arg = (k: string, d: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const N = Number(arg("--n", "100"));
const RPC = arg("--rpc", process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
const B = (s: string) => BigInt(s);

const FIELDS = "timestamp flags marketToken beforeSizeInUsd beforeSizeInTokens beforeCollateralAmount pricesIndexMin pricesIndexMax pricesLongMin pricesShortMin pnlPnl feesTotalBorrowingFeeAmount feesFundingFeeAmount feesOrderFeeForReceiverAmount feesOrderFeeForPoolAmount";
type Ev = Record<string, string>;

async function main() {
  const r = await fetch(INDEXER, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "curl/8" },
    body: JSON.stringify({ query: `{ tradeEvents(limit: ${N}, orderBy: timestamp_DESC, where: {feesLiquidationFeeAmount_gt: "0"}) { ${FIELDS} } }` }),
  });
  const events = ((await r.json()) as { data: { tradeEvents: Ev[] } }).data.tradeEvents;
  const tokens = [...new Set(events.map((e) => e.marketToken))];
  const keys = tokens.map(marketPda);
  const acc = (await getMultipleAccounts(keys, { url: RPC })).data;
  const markets = new Map(tokens.map((t, i) => [t, acc[i] ? decodeMarket(keys[i], acc[i]!) : null]));
  let pnlOk = 0, below = 0, belowNoClose = 0, closed = 0, n = 0;
  const gaps: number[] = [];
  for (const e of events) {
    const m = markets.get(e.marketToken);
    if (!m) continue;
    n++;
    const long = (Number(e.flags) & 1) === 1, collLong = (Number(e.flags) & 2) === 2;
    const pos = { side: long ? "long" : "short", sizeInUsd: B(e.beforeSizeInUsd), sizeInTokens: B(e.beforeSizeInTokens), collateralAmount: B(e.beforeCollateralAmount) } as GmPosition;
    const idx = { min: B(e.pricesIndexMin), max: B(e.pricesIndexMax) };
    const cp = B(collLong ? e.pricesLongMin : e.pricesShortMin);
    const pnl = pricePnl(pos, idx);
    if (pnl === BigInt.asIntN(128, B(e.pnlPnl))) pnlOk++;
    const f = (pos.sizeInUsd * m.cfg.minCollateralFactorForLiquidation) / USD_UNIT;
    const thr = f > m.cfg.minCollateralValue ? f : m.cfg.minCollateralValue;
    const bf = (B(e.feesTotalBorrowingFeeAmount) + B(e.feesFundingFeeAmount)) * cp;
    const order = (B(e.feesOrderFeeForReceiverAmount) + B(e.feesOrderFeeForPoolAmount)) * cp;
    const rem = pos.collateralAmount * cp + pnl - bf;
    if (rem - order < thr) below++;
    else if (rem - order < (pos.sizeInUsd * m.cfg.marketClosedMinCollateralFactorForLiquidation) / USD_UNIT) closed++; // off-hours factor
    if (rem < thr) belowNoClose++;
    const K = thr + bf + (pos.sizeInUsd * m.cfg.orderFeeFactorForNegativeImpact) / USD_UNIT;
    const coll = pos.collateralAmount * cp;
    const liq = long ? Number(K + pos.sizeInUsd - coll) / Number(pos.sizeInTokens) : Number(coll + pos.sizeInUsd - K) / Number(pos.sizeInTokens);
    const ex = Number(long ? idx.min : idx.max);
    gaps.push(((long ? liq - ex : ex - liq) / ex) * 1e4);
  }
  gaps.sort((a, b) => a - b);
  const q = (p: number) => gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))]?.toFixed(2);
  console.log(`liquidations: ${n} (from ${events.at(-1)?.timestamp} to ${events[0]?.timestamp})`);
  console.log(`PnL equal to the program's: ${pnlOk}/${n}`);
  console.log(`below the threshold with the close fee: ${below}/${n}; without it: ${belowNoClose}/${n}; the rest below the market-closed threshold: ${closed}/${n - below}`);
  console.log(`executed past our liquidation price (bps; > 0 = past): min ${q(0)} p5 ${q(0.05)} median ${q(0.5)} p95 ${q(0.95)} max ${q(0.999)}; at or past: ${gaps.filter((g) => g >= 0).length}/${n}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
