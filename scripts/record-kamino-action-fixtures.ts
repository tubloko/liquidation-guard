// Records the Kamino reserve accounts the action tests use (packages/core/test/fixtures/kamino-actions/reserves.json): protocol
// accounts only (reserves of the main market), no obligation and no wallet. RPC: SOLANA_RPC_URL (never printed).
//   npx tsx scripts/record-kamino-action-fixtures.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rpc } from "../lib/rpc/client";

const URL = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const RESERVES = {
  SOL: "d4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q",
  USDC: "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59",
  JitoSOL: "EVbyPKrHG6WBfm4dLxLMJpUDY43cCAcHSpV3KYjKsktW",
  PYUSD: "2gc9Dm1eB6UgVYFBUN9bWks6Kes9PbWSaPaa9DqyvEiN",
};
const r = await rpc<{ context: { slot: number }; value: ({ data: [string, string] } | null)[] }>("getMultipleAccounts", [Object.values(RESERVES), { encoding: "base64", commitment: "confirmed" }], { url: URL });
const out = { slot: r.context.slot, recordedAt: new Date().toISOString().slice(0, 10), reserves: Object.fromEntries(Object.entries(RESERVES).map(([k, a], i) => [k, { address: a, data: r.value[i]!.data[0] }])) };
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "packages", "core", "test", "fixtures", "kamino-actions");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "reserves.json"), JSON.stringify(out, null, 1) + "\n");
console.log(`recorded ${Object.keys(RESERVES).length} reserves at slot ${out.slot}`);
