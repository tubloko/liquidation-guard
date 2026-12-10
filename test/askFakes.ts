// Shared fakes for the Ask Krok tests: a synthetic Kamino obligation over real reserve bytes (protocol accounts; the
// owner and obligation are synthetic keys), the position readers over it, a synthetic Jupiter Perps position, the
// bundled map snapshots, and a scripted model that streams messages the way the API does.
import { PublicKey } from "@solana/web3.js";
import type { BetaMessage, BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { readFixture } from "./helpers";
import { syntheticKey } from "./synthetic";
import { b64ToBytes } from "@kroklabs/core/jupiter/bytes";
import { KAMINO_MAIN_MARKET } from "@kroklabs/core/lending/kamino";
import { readObligation } from "@kroklabs/core/kamino/read";
import { metrics } from "@kroklabs/core/kamino/math";
import { isMarketMap, type MarketMap } from "@kroklabs/core/map/schema";
import type { JupiterPosition } from "@kroklabs/core/jupiter/positions";
import type { LendingPosition } from "@kroklabs/core/lending/wallet";
import { parseLendingMap } from "../lib/data/lendingSchema";
import { MODELS } from "../lib/ask/config";
import type { StreamFn } from "../lib/ask/engine";
import type { PositionDeps } from "../lib/ask/positions";
import type { MarketDeps } from "../lib/ask/tools";
import mapSol from "../public/data/map-SOL.json";
import lendingSol from "../public/data/lending-SOL.json";

const fx = readFixture("kamino-actions", "reserves.json") as { reserves: Record<string, { address: string; data: string }> };
export const RES = Object.fromEntries(Object.entries(fx.reserves).map(([k, v]) => [k, v.address])) as Record<"SOL" | "USDC" | "JitoSOL" | "PYUSD", string>;
export const OWNER = syntheticKey("ask/owner-01");
export const OTHER = syntheticKey("ask/owner-02");
export const OBLIGATION = syntheticKey("ask/obligation-01");
export const JUP_POSITION = syntheticKey("ask/jup-position-01");
export const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
export const SOL_PRICE = 140;

/** A synthetic 3344-byte obligation (same layout as test/kaminoActions.test.ts). */
export function obligationBytes(o: { owner: string; deposits: [string, bigint][]; borrows: [string, bigint][] }): Uint8Array {
  const b = new Uint8Array(3344);
  const dv = new DataView(b.buffer);
  b.set(new PublicKey(KAMINO_MAIN_MARKET).toBytes(), 32);
  b.set(new PublicKey(o.owner).toBytes(), 64);
  o.deposits.forEach(([r, c], k) => {
    b.set(new PublicKey(r).toBytes(), 96 + 136 * k);
    dv.setBigUint64(96 + 136 * k + 32, c, true);
  });
  o.borrows.forEach(([r, amt], k) => {
    const at = 1208 + 200 * k;
    b.set(new PublicKey(r).toBytes(), at);
    const sf = amt << 60n;
    dv.setBigUint64(at + 88, sf & ((1n << 64n) - 1n), true);
    dv.setBigUint64(at + 96, sf >> 64n, true);
  });
  return b;
}

/** Account reads over the synthetic obligation and the real reserves (no Scope feed: reserve prices are used). */
export function chain(owner = OWNER) {
  const accounts = new Map<string, Uint8Array>([
    [OBLIGATION, obligationBytes({ owner, deposits: [[RES.JitoSOL, 10_000_000_000n]], borrows: [[RES.USDC, 500_000_000n]] })],
    [KAMINO_MAIN_MARKET, new Uint8Array(4000)],
    ...Object.values(fx.reserves).map((r) => [r.address, b64ToBytes(r.data)] as [string, Uint8Array]),
  ]);
  const gma = async (keys: string[]) => keys.map((k) => accounts.get(k) ?? null);
  return { gma, gmo: async (keys: string[]) => keys.map((k) => (accounts.has(k) ? { data: accounts.get(k)!, owner: "x" } : null)) };
}

/** The obligation as the lending reader would list it (built from the same bytes and math). */
export async function kaminoPosition(owner = OWNER): Promise<LendingPosition> {
  const f = await readObligation(OBLIGATION, chain(owner).gma);
  const m = metrics(f.state);
  const leg = (l: (typeof f.state.collateral)[number]) => ({ mint: l.mint, symbol: l.symbol, amount: l.amount, usd: l.amount * l.price, sol: l.sol });
  return {
    id: `kamino:${OBLIGATION}`, protocol: "kamino", account: OBLIGATION, market: "Main market", marketAddress: KAMINO_MAIN_MARKET,
    collateral: f.state.collateral.map(leg), debt: f.state.debt.map(leg), collateralUsd: m.collateralUsd, debtUsd: m.debtUsd,
    health: m.health, buffer: m.buffer, ltv: null, liqLtv: null, trigger: "sol-down", solPrice: f.state.solPrice, liqPrice: m.liqPrice,
    distance: m.distance, state: "safe", priceAgeS: 10, exposure: null, notes: [],
    liqCost: { venue: "kamino", liquidatedValueUsd: 50, penaltyUsd: 2.5, penaltyRate: 0.05, partial: true, totalUsd: 500, note: "Kamino repays up to 10% of the debt per liquidation." },
  } as LendingPosition;
}

export const jupPosition = (): JupiterPosition => ({
  pubkey: JUP_POSITION, market: "SOL", collateral: "SOL", side: "long", sizeUsd: 1000, collateralUsd: 200, entryPrice: 150, liquidationPrice: 121.5,
  borrowFeeUsd: 1, closeFeeUsd: 0.6, maxLossUsd: 11.6, instantBurnUsdH: 0.02, core: null,
});

/** Position readers: one Kamino obligation and one Jupiter long; other venues empty. `fail` makes venues throw. */
export function fakePositions(o: { owner?: string; perps?: boolean; fail?: ("jupiter" | "lending" | "phoenix" | "gmtrade")[] } = {}): PositionDeps {
  const owner = o.owner ?? OWNER;
  const no = (v: string) => o.fail?.includes(v as never);
  return {
    lending: async () => (no("lending") ? Promise.reject(new Error("HTTP 429")) : { positions: [await kaminoPosition(owner)], depositOnly: 0, failed: {} }),
    jupiter: async () => (no("jupiter") ? Promise.reject(new Error("timed out")) : { source: "chain", slot: 1, nowSec: NOW / 1000, positions: o.perps === false ? [] : [jupPosition()], custodies: {}, samples: {} }),
    solPrice: async () => SOL_PRICE,
    phoenix: async () => (no("phoenix") ? Promise.reject(new Error("down")) : null),
    gmtrade: async () => (no("gmtrade") ? Promise.reject(new Error("down")) : ({ positions: [], failed: null, pending: false } as never)),
    hyperliquid: async () => ({ positions: [] } as never),
  };
}

export const fakeMarkets = (): MarketDeps => ({
  perps: async (m) => (m === "SOL" && isMarketMap(mapSol) ? (mapSol as MarketMap) : null),
  lending: async (m) => (m === "SOL" ? parseLendingMap(lendingSol) : null),
  feed: async () => null,
  solPrice: async () => SOL_PRICE,
});

// ---- a scripted model ----------------------------------------------------------------------------------------------
export type Block =
  | { type: "text"; text: string; citations?: unknown[] }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "server_tool_use"; id: string; name: string; input: unknown }
  | { type: "web_fetch_tool_result"; tool_use_id: string; content: unknown }
  | { type: "web_search_tool_result"; tool_use_id: string; content: unknown }
  | { type: "thinking"; thinking: string; signature: string };

export function msg(content: Block[], stop: BetaMessage["stop_reason"], usage: Record<string, unknown> = { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 1600, cache_creation_input_tokens: 0 }, model: string = MODELS.haiku): BetaMessage {
  return { id: "msg_test", type: "message", role: "assistant", model, content, stop_reason: stop, stop_sequence: null, usage } as unknown as BetaMessage;
}

export function scripted(turns: BetaMessage[]): { stream: StreamFn; calls: BetaMessageStreamParams[] } {
  const calls: BetaMessageStreamParams[] = [];
  const stream: StreamFn = (params) => {
    calls.push(JSON.parse(JSON.stringify(params)));
    const m = turns[calls.length - 1];
    if (!m) throw new Error("no scripted turn left");
    const events: unknown[] = [{ type: "message_start", message: { ...m, content: [], stop_reason: null, usage: { ...m.usage, output_tokens: 1 } } }];
    m.content.forEach((b, index) => {
      if (b.type === "text") {
        events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
        for (const part of b.text.match(/.{1,7}/gs) ?? []) events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: part } });
      } else if (b.type === "tool_use" || b.type === "server_tool_use") {
        events.push({ type: "content_block_start", index, content_block: { ...b, input: {} } });
        events.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
      } else events.push({ type: "content_block_start", index, content_block: b });
      events.push({ type: "content_block_stop", index });
    });
    events.push({ type: "message_delta", delta: { stop_reason: m.stop_reason, stop_sequence: null }, usage: { output_tokens: m.usage.output_tokens } }, { type: "message_stop" });
    return {
      async *[Symbol.asyncIterator]() {
        for (const e of events) yield e as { type: string };
      },
      finalMessage: async () => m,
    };
  };
  return { stream, calls };
}
