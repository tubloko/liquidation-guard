// Records Jupiter test fixtures: raw account bytes (12 position PDAs + 6 custodies, one getMultipleAccounts) and,
// right after, perps-api.jup.ag's own figures for the same wallet. Read-only, keyless by default.
// The real wallet is never written: each fixture is rekeyed to a synthetic owner (test/synthetic.ts: position PDAs
// re-derived, Position.owner / bump rewritten) and saved as packages/core/test/fixtures/jupiter/wallet-NN.json (next free NN).
// Usage: npx tsx scripts/record-fixtures.ts <owner> [<owner> ...]
import fs from "node:fs";
import path from "node:path";
import { CUSTODIES, CUSTODY_SYMBOLS, JUPITER_API } from "@kroklabs/core/jupiter/constants";
import { walletPositionPdas } from "@kroklabs/core/jupiter/pdas";
import { rpc } from "../lib/rpc/client";
import { rekeyJupiterFixture, syntheticKey } from "../test/synthetic";

const OUT = path.resolve("packages/core/test/fixtures/jupiter");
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
  const used = fs.readdirSync(OUT).map((f) => /^wallet-(\d+)/.exec(f)?.[1]).filter(Boolean).map(Number);
  const name = `wallet-${String(Math.max(0, ...used) + 1).padStart(2, "0")}`;
  const scrubbed = rekeyJupiterFixture(fixture, syntheticKey(`jupiter/${name}`));
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(scrubbed, null, 1) + "\n");
  console.log(`${name}.json`, "positions in API:", fixture.api.length);
  await new Promise((res) => setTimeout(res, 800));
}
