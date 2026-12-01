// Records Jupiter test fixtures: raw account bytes (12 position PDAs + 6 custodies, one getMultipleAccounts) and,
// right after, perps-api.jup.ag's own figures for the same wallet. Read-only, keyless by default.
// Usage: npx tsx scripts/record-fixtures.ts <owner> [<owner> ...]
import fs from "node:fs";
import path from "node:path";
import { CUSTODIES, CUSTODY_SYMBOLS, JUPITER_API } from "../lib/jupiter/constants";
import { walletPositionPdas } from "../lib/jupiter/pdas";
import { rpc } from "../lib/rpc/client";

const OUT = path.resolve("test/fixtures/jupiter");
const url = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";

for (const owner of process.argv.slice(2)) {
  const keys = [...walletPositionPdas(owner).map((p) => p.pubkey), ...CUSTODY_SYMBOLS.map((s) => CUSTODIES[s])];
  const nowSec = Math.floor(Date.now() / 1000);
  const r: any = await rpc("getMultipleAccounts", [keys, { encoding: "base64", commitment: "confirmed" }], { url, minGapMs: 800 });
  const api: any = await (await fetch(`${JUPITER_API}/v1/positions?walletAddress=${owner}`)).json();
  const fixture = {
    owner,
    nowSec,
    slot: r.context.slot,
    accounts: Object.fromEntries(keys.map((k, i) => [k, r.value[i]?.data[0] ?? null])),
    api: (api.dataList ?? []).map((x: any) => ({
      positionPubkey: x.positionPubkey,
      side: x.side,
      liquidationPrice: x.liquidationPrice,
      borrowFees: x.borrowFees,
      sizeUsdDelta: x.sizeUsdDelta,
      collateralUsd: x.collateralUsd,
      entryPrice: x.entryPrice,
    })),
  };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${owner.slice(0, 8)}.json`), JSON.stringify(fixture, null, 1) + "\n");
  console.log(owner.slice(0, 8), "positions in API:", fixture.api.length);
  await new Promise((res) => setTimeout(res, 800));
}
