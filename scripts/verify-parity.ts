// Live parity check (read-only, keyless): the app's own read path vs the venues' APIs.
//   Jupiter: readJupiterWalletChain (through RPC_URL, e.g. the local /api/rpc) vs perps-api.jup.ag/v1/positions.
//   Phoenix: fetchPhoenixAccount vs the raw trader-state margin block, plus our closed form as a cross-check.
// Usage: RPC_URL=http://localhost:3200/api/rpc npx tsx scripts/verify-parity.ts jup:<wallet> ... phx:<wallet> ...
import { readJupiterWalletChain } from "../lib/jupiter/read";
import { JUPITER_API } from "@kroklabs/core/jupiter/constants";
import { fetchPhoenixAccount, fetchUpnlFactors, PHOENIX_API } from "../lib/phoenix/client";

const url = process.env.RPC_URL || "https://api.mainnet-beta.solana.com";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const upnl = await fetchUpnlFactors();

for (const arg of process.argv.slice(2)) {
  const [venue, w] = arg.split(":");
  if (venue === "jup") {
    const ours = await readJupiterWalletChain(w, { url });
    const api: any = await (await fetch(`${JUPITER_API}/v1/positions?walletAddress=${w}`)).json();
    for (const a of api.dataList ?? []) {
      const p = ours.positions.find((x) => x.pubkey === a.positionPubkey);
      if (!p) { failures++; console.log(`JUP ${w.slice(0, 8)} ${a.positionPubkey.slice(0, 8)} MISSING in our read`); continue; }
      const dl = Math.abs(p.liquidationPrice - Number(a.liquidationPrice));
      const ok = dl <= 0.01 && Math.abs(p.sizeUsd - Number(a.sizeUsdDelta) / 1e6) < 1e-6 && Math.abs(p.collateralUsd - Number(a.collateralUsd) / 1e6) < 1e-6;
      if (!ok) failures++;
      console.log(
        `JUP ${w.slice(0, 8)} ${p.market} ${p.side.padEnd(5)} size $${p.sizeUsd.toFixed(2)} liq ours ${p.liquidationPrice.toFixed(4)} api ${a.liquidationPrice} |Δ| ${dl.toFixed(4)} ` +
          `borrow ours ${p.borrowFeeUsd.toFixed(2)} api ${(Number(a.borrowFees) / 1e6).toFixed(2)} ≈carry/h ${p.instantBurnUsdH?.toFixed(3)} ${ok ? "OK" : "DIFF"}`,
      );
    }
    if (ours.positions.length !== (api.dataList ?? []).length) { failures++; console.log(`JUP ${w.slice(0, 8)} count ours ${ours.positions.length} api ${api.dataList?.length}`); }
  } else if (venue === "phx") {
    const acct = await fetchPhoenixAccount(w, { upnlFactors: upnl });
    const raw: any = await (await fetch(`${PHOENIX_API}/v1/trader/state/${w}`)).json();
    for (const s of raw.snapshot?.subaccounts ?? []) {
      for (const [sym, pm] of Object.entries<any>(s.margin?.positions ?? {})) {
        const p = acct.positions.find((x) => x.subaccountIndex === s.subaccountIndex && x.symbol === sym);
        const v = Number(pm.liquidationPrice?.value);
        const api = v < 0 ? null : v / 10 ** pm.liquidationPrice.decimals;
        const ok = !!p && (p.liquidationPriceUsd === null ? api === null : Math.abs(p.liquidationPriceUsd - (api ?? NaN)) / (api ?? 1) < 0.005);
        if (!ok) failures++;
        const local = p?.liquidationPriceLocalUsd;
        console.log(
          `PHX ${w.slice(0, 8)} sub ${s.subaccountIndex} ${sym} ${p?.side} liq ours ${p?.liquidationPriceUsd} api(now) ${api} closed-form ${local?.toFixed(2)} ` +
            `(${local && api ? (((local - api) / api) * 100).toFixed(4) : "-"}%) ${ok ? "OK" : "DIFF"}`,
        );
      }
    }
  }
  await sleep(1000);
}
console.log(failures ? `FAILURES: ${failures}` : "ALL OK");
process.exit(failures ? 1 : 0);
