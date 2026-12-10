import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
import { b64ToBytes } from "../src/jupiter/bytes.ts";

export const fixtureDir = (...p: string[]) => path.join(HERE, "fixtures", ...p);
export const readFixture = (...p: string[]) => JSON.parse(fs.readFileSync(fixtureDir(...p), "utf8"));

export interface JupFixture {
  owner: string;
  nowSec: number;
  slot: number;
  accounts: Record<string, string | null>;
  api: { positionPubkey: string; side: string; liquidationPrice: string; borrowFees: string; sizeUsdDelta: string; collateralUsd: string; entryPrice: string }[];
}
/** wallet-00-empty.json (owner = System Program, no positions) first, then wallet-01..NN (synthetic owners, see
 *  test/synthetic.ts); several tests take custodies / slot / time from fixtures[0]. */
export function jupiterFixtures(): JupFixture[] {
  return fs.readdirSync(fixtureDir("jupiter")).filter((f) => f.endsWith(".json")).sort().map((f) => readFixture("jupiter", f));
}
export const fixtureData = (f: JupFixture) => Object.values(f.accounts).map((v) => (v ? b64ToBytes(v) : null));

/** base58 strings of 32+ chars (Solana addresses/signatures). */
export const BASE58_ADDR = /[1-9A-HJ-NP-Za-km-z]{32,}/;
