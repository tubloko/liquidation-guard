// Position PDA derivation, verified in SP1 against live accounts (149 wallets):
//   ["position", owner, pool, custody, collateralCustody, [side]]   side: 1 = long, 2 = short
import { PublicKey } from "@solana/web3.js";
import { CUSTODIES, JLP_POOL, MARKETS, PERPS_PROGRAM_ID, STABLES, type CustodySymbol, type MarketSymbol } from "./constants.ts";
import type { Side } from "./layout.ts";

export interface PositionKey { pubkey: string; market: MarketSymbol; collateral: CustodySymbol; side: Side }

const enc = new TextEncoder();

export function positionPda(owner: string, custody: string, collateralCustody: string, side: Side): string {
  const [pda] = PublicKey.findProgramAddressSync(
    [
      enc.encode("position"),
      new PublicKey(owner).toBytes(),
      new PublicKey(JLP_POOL).toBytes(),
      new PublicKey(custody).toBytes(),
      new PublicKey(collateralCustody).toBytes(),
      new Uint8Array([side === "long" ? 1 : 2]),
    ],
    new PublicKey(PERPS_PROGRAM_ID),
  );
  return pda.toBase58();
}

/** All 12 position PDAs a wallet can own: 3 longs (collateral = market custody) + 3 markets x 3 stables for shorts. */
export function walletPositionPdas(owner: string): PositionKey[] {
  const out: PositionKey[] = [];
  for (const m of MARKETS) {
    out.push({ pubkey: positionPda(owner, CUSTODIES[m], CUSTODIES[m], "long"), market: m, collateral: m, side: "long" });
    for (const s of STABLES)
      out.push({ pubkey: positionPda(owner, CUSTODIES[m], CUSTODIES[s], "short"), market: m, collateral: s, side: "short" });
  }
  return out;
}

export function isValidAddress(s: string): boolean {
  try {
    const k = new PublicKey(s.trim());
    return k.toBase58() === s.trim();
  } catch {
    return false;
  }
}
