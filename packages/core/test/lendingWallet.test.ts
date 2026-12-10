// Per-wallet lending positions (src/lending/wallet.ts): discovery and the batched read, replayed on the recorded
// lending fixtures. The protocol accounts (reserves, market, banks, oracles, vault accounts) are the recorded ones;
// the wallet's own accounts are rebuilt around the recorded borrower slices with a SYNTHETIC owner (test/synthetic.ts),
// so the same numbers the market-wide decoders produce (and the protocol references stored with them) must come out
// of the per-wallet path.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { b58decode, b58encode } from "../src/tx/base58.ts";
import { SOL_MINT } from "../src/lending/groups.ts";
import * as K from "../src/lending/kamino.ts";
import * as M from "../src/lending/marginfi.ts";
import * as J from "../src/lending/jlend.ts";
import {
  discover, isBareNftMint, jlPosition, jlTick, jlVaultConfig, jlVaultMetadata, jlVaultState, KAMINO_SOL_RESERVE, MARGINFI_SOL_BANK, newReadCache, readWallets,
  TOKEN_SLICE, type Filter, type LendingIo, type LendingPosition,
} from "../src/lending/wallet.ts";
import { syntheticKey } from "./synthetic.ts";
import { fixtureDir } from "./helpers.ts";

const dir = fixtureDir("lending");
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
const rel = (a: number, b: number) => Math.abs(a / b - 1);
const put = (b: Uint8Array, o: number, key: string) => b.set(b58decode(key), o);

/** In-memory chain: accounts by key, gPA answered by evaluating the filters, call counts kept. */
class FakeChain implements LendingIo {
  accounts = new Map<string, Uint8Array>();
  programOf = new Map<string, string>();
  tokens = new Map<string, Uint8Array[]>();
  calls = { gpa: 0, gma: 0, tok: 0 };
  fail = new Set<string>();
  constructor(public now: number) {}
  nowSec = () => this.now;
  add(key: string, program: string, data: Uint8Array) {
    this.accounts.set(key, data);
    this.programOf.set(key, program);
  }
  async gpa(program: string, filters: Filter[], slice: { offset: number; length: number }) {
    this.calls.gpa++;
    if (this.fail.has(program)) throw new Error("HTTP 503");
    const out: { pubkey: string; data: Uint8Array }[] = [];
    for (const [k, d] of this.accounts) {
      if (this.programOf.get(k) !== program) continue;
      const ok = filters.every((f) => ("dataSize" in f ? d.length === f.dataSize : b58encode(d.subarray(f.memcmp.offset, f.memcmp.offset + b58decode(f.memcmp.bytes).length)) === f.memcmp.bytes));
      if (ok) out.push({ pubkey: k, data: d.slice(slice.offset, slice.offset + slice.length) });
    }
    return out;
  }
  async tokenAccounts(owner: string) {
    this.calls.tok++;
    if (this.fail.has("token")) throw new Error("HTTP 503");
    if (this.fail.has("token-429")) throw Object.assign(new Error("getTokenAccountsByOwner: HTTP 429"), { status: 429 });
    return (this.tokens.get(owner) ?? []).map((t) => t.slice(TOKEN_SLICE.offset, TOKEN_SLICE.length));
  }
  async gma(keys: string[]) {
    this.calls.gma += Math.ceil(keys.length / 100);
    if (this.fail.has("gma")) throw new Error("HTTP 503");
    return keys.map((k) => this.accounts.get(k) ?? null);
  }
}

const read = async (chain: FakeChain, owner: string, cache = newReadCache()) => {
  const d = await discover(owner, chain);
  return (await readWallets([{ owner, discovery: d }], chain, cache)).wallets[owner];
};
const solMove = (p: LendingPosition) => (p.trigger === "sol-down" ? "down" : p.trigger === "sol-up" ? "up" : p.trigger === "jlp" ? "partly-sol" : p.trigger === "past" ? "now" : "none");

// ---- Kamino ---------------------------------------------------------------------------------------------------------
describe("per-wallet Kamino (recorded main-market reserves, obligations rebuilt around a synthetic owner)", () => {
  const fx = load("kamino.json");
  const reserveBytes = Object.entries(fx.reserves as Record<string, string>).map(([k, v]) => [k, bytes(v)] as const);
  const newest = Math.max(...reserveBytes.map(([k, b]) => K.parseReserve(k, b).priceTs));
  const chain = new FakeChain(newest + 30);
  for (const [k, b] of reserveBytes) chain.add(k, K.KLEND_PROGRAM, b);
  chain.add(K.KAMINO_MAIN_MARKET, K.KLEND_PROGRAM, bytes(fx.market));
  const owner = syntheticKey("lending/kamino-owner");
  const obligations = (fx.cases as any[]).map((c, i) => {
    const b = new Uint8Array(K.OBLIGATION_SIZE);
    put(b, 32, K.KAMINO_MAIN_MARKET);
    put(b, 64, owner);
    b.set(bytes(c.obligation), K.OBLIGATION_SLICE.offset);
    const key = syntheticKey(`lending/kamino-obligation-${i + 1}`);
    chain.add(key, K.KLEND_PROGRAM, b);
    return key;
  });
  // another wallet's obligation in the same program: must not be discovered for `owner`
  const other = new Uint8Array(K.OBLIGATION_SIZE);
  put(other, 32, K.KAMINO_MAIN_MARKET);
  put(other, 64, syntheticKey("lending/someone-else"));
  other.set(bytes(fx.cases[0].obligation), K.OBLIGATION_SLICE.offset);
  chain.add(syntheticKey("lending/kamino-obligation-other"), K.KLEND_PROGRAM, other);

  it("the recorded SOL reserve is the app's Kamino SOL reference", () => expect(fx.solReserve).toBe(KAMINO_SOL_RESERVE));

  it("discovers exactly the wallet's obligations with one keys-only getProgramAccounts", async () => {
    const d = await discover(owner, chain);
    expect(new Set(d.kamino)).toEqual(new Set(obligations));
    expect(d.errors).toEqual({});
  });

  it("each position: the same SOL liquidation price and debt as the market-wide decoder, LTVs as Kamino's API", async () => {
    const w = await read(chain, owner);
    expect(w.failed).toEqual({});
    for (const [i, c] of (fx.cases as any[]).entries()) {
      const p = w.positions.find((x) => x.account === obligations[i])!;
      expect(p, `case ${i + 1}`).toBeDefined();
      expect(p.protocol).toBe("kamino");
      expect(p.market).toBe("Main market");
      expect(p.notParityChecked).toBeUndefined();
      expect(p.marketAddress).toBe(K.KAMINO_MAIN_MARKET);
      expect(solMove(p)).toBe(c.expected.kind);
      if (c.expected.liq !== null && p.liqPrice !== null) expect(rel(p.liqPrice, c.expected.liq)).toBeLessThan(1e-9);
      expect(rel(p.debtUsd, c.expected.debtUsd)).toBeLessThan(1e-9);
      expect(rel(p.collateralUsd, c.expected.collateralUsd)).toBeLessThan(1e-9);
      // legs add up to the totals
      expect(rel(p.debt.reduce((s, l) => s + l.usd, 0), p.debtUsd)).toBeLessThan(1e-9);
      if (c.kaminoApi) {
        expect(Math.abs(p.ltv! - c.kaminoApi.ltv)).toBeLessThan(0.002);
        expect(Math.abs(p.liqLtv! - c.kaminoApi.liquidationLtv)).toBeLessThan(0.002);
      }
      // distance = the SOL move to the liquidation price, relative to the protocol's own SOL price
      if (p.liqPrice !== null) expect(p.distance).toBeCloseTo(Math.abs(1 - p.liqPrice / p.solPrice!), 12);
      expect(p.health).toBeGreaterThan(1);
      // every leg is named (the app labels a position "collateral symbols / debt symbols")
      for (const l of [...p.collateral, ...p.debt]) expect(l.symbol).toMatch(/\S/);
    }
  });

  it("each position carries its liquidation cost: 1% bonus on up to 10% of the debt at the SOL liquidation price", async () => {
    const w = await read(chain, owner);
    for (const p of w.positions) {
      const c = p.liqCost!;
      expect(c, p.account).toBeTruthy();
      expect(c.venue).toBe("kamino");
      expect(c.penaltyRate).toBeCloseTo(0.01, 12); // every recorded reserve: min bonus 100 bps
      const k = p.liqPrice !== null ? p.liqPrice / p.solPrice! : 1;
      const debtAtLiq = p.debt.reduce((s, l) => s + l.usd * (l.sol ? k : 1), 0);
      expect(rel(c.totalUsd!, debtAtLiq)).toBeLessThan(1e-9);
      expect(c.liquidatedValueUsd!).toBeLessThanOrEqual(debtAtLiq * 0.1 * (1 + 1e-9));
      expect(c.penaltyUsd).toBeCloseTo(c.liquidatedValueUsd! * 0.01, 9);
    }
  });

  it("an obligation in another Kamino market is read with the same rule and marked not parity-checked", async () => {
    const other = new FakeChain(chain.now);
    for (const [k, v] of chain.accounts) other.add(k, chain.programOf.get(k)!, v);
    const market = syntheticKey("lending/kamino-other-market");
    other.add(market, K.KLEND_PROGRAM, bytes(fx.market));
    const owner2 = syntheticKey("lending/kamino-owner-other-market");
    const b = new Uint8Array(K.OBLIGATION_SIZE);
    put(b, 32, market);
    put(b, 64, owner2);
    b.set(bytes(fx.cases[0].obligation), K.OBLIGATION_SLICE.offset);
    other.add(syntheticKey("lending/kamino-obligation-other-market"), K.KLEND_PROGRAM, b);
    const [p] = (await read(other, owner2)).positions;
    expect(p).toMatchObject({ notParityChecked: true, marketAddress: market, market: `Market ${market.slice(0, 4)}…` });
    expect(rel(p.debtUsd, fx.cases[0].expected.debtUsd)).toBeLessThan(1e-9);
  });

  it("a second refresh with the same cache is ONE getMultipleAccounts (dependencies requested up front)", async () => {
    const cache = newReadCache();
    const d = await discover(owner, chain);
    await readWallets([{ owner, discovery: d }], chain, cache);
    const before = chain.calls.gma;
    const r = await readWallets([{ owner, discovery: d }], chain, cache);
    expect(chain.calls.gma - before).toBe(1);
    expect(r.calls.gma).toBe(1);
  });

  it("a reserve price older than 30 min makes the position Unknown, never Safe", async () => {
    const old = new FakeChain(newest + 3 * 3600);
    for (const [k, v] of chain.accounts) old.add(k, chain.programOf.get(k)!, v);
    const w = await read(old, owner);
    expect(w.positions.length).toBe(obligations.length);
    for (const p of w.positions) {
      expect(p.state).toBe("unknown");
      expect(p.notes.join(" ")).toMatch(/min old/);
    }
  });

  it("price age: shown past 2 min; past 5 min a position is never Safe (Watch / Danger stay); past 30 min Unknown", async () => {
    const at = async (age: number) => {
      const c = new FakeChain(0);
      for (const [k, v] of chain.accounts) c.add(k, chain.programOf.get(k)!, v);
      const fresh = await read(c, owner); // nowSec 0: each position's oldest price time is -priceAgeS
      const ts = fresh.positions.map((p) => -p.priceAgeS!);
      c.now = (age > 100 ? Math.max(...ts) : Math.min(...ts)) + age; // every position at least / at most `age` old
      return (await read(c, owner)).positions;
    };
    const young = await at(60);
    expect(young.every((p) => !p.stalePrice)).toBe(true);
    const shown = await at(200);
    expect(shown.some((p) => p.stalePrice)).toBe(true);
    const old5 = await at(400);
    expect(old5.some((p) => p.state === "safe")).toBe(false);
    expect(old5.filter((p) => p.state === "unknown").every((p) => p.notes.join(" ").includes("not shown as Safe") || p.notes.join(" ").includes("min old"))).toBe(true);
    expect(young.some((p) => p.state === "safe")).toBe(true); // the same positions are Safe on fresh prices
  });

  it("Kamino discovery failing is reported for that protocol, not as no positions", async () => {
    const bad = new FakeChain(chain.now);
    for (const [k, v] of chain.accounts) bad.add(k, chain.programOf.get(k)!, v);
    bad.fail.add(K.KLEND_PROGRAM);
    const w = await read(bad, owner);
    expect(w.failed.kamino).toMatch(/503/);
    expect(w.positions).toEqual([]);
    // a previous discovery is kept when a later one fails
    const d1 = await discover(owner, chain);
    const d2 = await discover(owner, bad, d1);
    expect(d2.kamino).toEqual(d1.kamino);
    expect(d2.errors.kamino).toBeUndefined();
  });
});

// ---- marginfi -------------------------------------------------------------------------------------------------------
describe("per-wallet marginfi (recorded banks and oracles, accounts rebuilt around a synthetic authority)", () => {
  const fx = load("marginfi.json");
  const pyth = M.parsePythPush(bytes((fx.oracles as Record<string, string>)[M.parseBank(fx.solBank, bytes(fx.banks[fx.solBank])).oracleKeys[0]]))!;
  const chain = new FakeChain(pyth.publishTime + 30);
  for (const [k, v] of Object.entries(fx.banks as Record<string, string>)) chain.add(k, M.MARGINFI_PROGRAM, bytes(v));
  for (const [k, v] of Object.entries(fx.oracles as Record<string, string>)) chain.add(k, "oracle", bytes(v));
  const owner = syntheticKey("lending/marginfi-owner");
  const accounts = (fx.cases as any[]).map((c, i) => {
    const b = new Uint8Array(M.ACCOUNT_SIZE);
    put(b, 8, M.MARGINFI_GROUP);
    put(b, 40, owner);
    b.set(bytes(c.account), M.ACCOUNT_SLICE.offset);
    const key = syntheticKey(`lending/marginfi-account-${i + 1}`);
    chain.add(key, M.MARGINFI_PROGRAM, b);
    return key;
  });

  it("the recorded SOL bank is the app's marginfi SOL reference", () => expect(fx.solBank).toBe(MARGINFI_SOL_BANK));

  it("each account: A and L equal the market-wide decoder's (and the program's ratio), same SOL liquidation price", async () => {
    const w = await read(chain, owner);
    expect(w.failed).toEqual({});
    for (const [i, c] of (fx.cases as any[]).entries()) {
      const p = w.positions.find((x) => x.account === accounts[i])!;
      expect(p, `case ${i + 1}`).toBeDefined();
      const A = p.exposure!.collSol + p.exposure!.collOther;
      const L = p.exposure!.debtSol + p.exposure!.debtOther;
      expect(rel(A, c.expected.A)).toBeLessThan(1e-9);
      expect(rel(L, c.expected.L)).toBeLessThan(1e-9);
      expect(rel(p.health!, A / L)).toBeLessThan(1e-12);
      if (c.program) expect(rel(p.health!, c.program.assetToLiab)).toBeLessThan(0.002);
      expect(solMove(p)).toBe(c.expected.kind);
      if (c.expected.liq !== null && p.liqPrice !== null) expect(rel(p.liqPrice, c.expected.liq)).toBeLessThan(1e-9);
      expect(p.ltv).toBeNull(); // marginfi has no LTV / liquidation LTV pair: health only
    }
  });

  it("each account carries its liquidation cost: restore to the threshold at the FeeState premium cap (5.26% classic when FeeState is not read)", async () => {
    const noFee = await read(chain, owner);
    for (const p of noFee.positions) expect(p.liqCost!.penaltyRate).toBeCloseTo(0.05 / 0.95, 9);
    const withFee = new FakeChain(chain.now);
    for (const [k, v] of chain.accounts) withFee.add(k, chain.programOf.get(k)!, v);
    withFee.add(M.FEE_STATE, M.MARGINFI_PROGRAM, bytes(load("../liq-cost/events.json").marginfi.feeState));
    const w = await read(withFee, owner);
    expect(w.positions.length).toBe(accounts.length);
    for (const p of w.positions) {
      const c = p.liqCost!;
      expect(c.venue).toBe("marginfi");
      expect(c.penaltyRate).toBeCloseTo(0.06, 9);
      expect(c.upTo).toBe(true);
      expect(c.penaltyUsd).toBeCloseTo(c.liquidatedValueUsd! * 0.06, 9);
      if (c.partial) expect(c.perPct).toBe(true);
    }
  });

  it("an unpriceable bank makes the position Unknown (nothing guessed)", async () => {
    const noOracle = new FakeChain(chain.now);
    for (const [k, v] of chain.accounts) if (chain.programOf.get(k) !== "oracle" || k === M.parseBank(fx.solBank, bytes(fx.banks[fx.solBank])).oracleKeys[0]) noOracle.add(k, chain.programOf.get(k)!, v);
    const w = await read(noOracle, owner);
    const unknown = w.positions.filter((p) => p.state === "unknown");
    expect(unknown.length).toBeGreaterThan(0);
    for (const p of unknown) {
      expect(p.trigger).toBe("unpriced");
      expect(p.distance).toBeNull();
      expect(p.health).toBeNull();
    }
  });
});

// ---- Jupiter Lend ---------------------------------------------------------------------------------------------------
describe("per-wallet Jupiter Lend (recorded vault accounts; NFT, position and prices rebuilt around a synthetic owner)", () => {
  const fx = load("jlend.json");
  const kfx = load("kamino.json");
  const template = bytes(kfx.reserves[kfx.solReserve]);
  /** A main-market reserve carrying `price` for `mint` (no Scope feed: its cached price is used). */
  const reserveFor = (mint: string, price: number, ts: number) => {
    const b = template.slice();
    put(b, 128, mint);
    const sf = (BigInt(Math.round(price * 1e12)) << 60n) / 1_000_000_000_000n;
    const dv = new DataView(b.buffer);
    dv.setBigUint64(248, sf & ((1n << 64n) - 1n), true);
    dv.setBigUint64(256, sf >> 64n, true);
    dv.setBigUint64(264, BigInt(ts), true);
    b.fill(0, K.SCOPE_FEED_AT, K.SCOPE_FEED_AT + 32);
    b.fill(0, 5032, 5064); // no reserve name: the symbol table names the legs
    return b;
  };
  const now = 1_800_000_000;

  function chainFor(i: number) {
    const c = fx.cases[i];
    const chain = new FakeChain(now);
    const pos = J.parsePosition(bytes(c.position));
    const owner = syntheticKey(`lending/jlend-owner-${i + 1}`);
    const mint = syntheticKey(`lending/jlend-position-mint-${i + 1}`);
    const posKey = jlPosition(pos.vaultId, pos.nftId);
    const full = new Uint8Array(71);
    full.set(b58decode(J.DISC.position).slice(0, 8), 0);
    full.set(bytes(c.position), 8);
    put(full, 14, mint);
    chain.add(posKey, J.JLEND_VAULTS_PROGRAM, full);
    chain.add(jlVaultConfig(pos.vaultId), J.JLEND_VAULTS_PROGRAM, bytes(c.vault.config));
    chain.add(jlVaultState(pos.vaultId), J.JLEND_VAULTS_PROGRAM, bytes(c.vault.state));
    chain.add(jlVaultMetadata(pos.vaultId), J.JLEND_VAULTS_PROGRAM, bytes(c.vault.metadata));
    if (c.tick) {
      const t = new Uint8Array(8 + 19);
      t.set(bytes(c.tick), 8);
      chain.add(jlTick(pos.vaultId, pos.tick), J.JLEND_VAULTS_PROGRAM, t);
    }
    // the bare NFT mint and the wallet's token account holding it (amount 1), plus an unrelated token (amount 5)
    const m = new Uint8Array(82);
    new DataView(m.buffer).setBigUint64(36, 1n, true);
    m[45] = 1;
    chain.add(mint, "token", m);
    const ta = (mt: string, amount: bigint) => {
      const t = new Uint8Array(165);
      put(t, 0, mt);
      put(t, 32, owner);
      new DataView(t.buffer).setBigUint64(64, amount, true);
      return t;
    };
    chain.tokens.set(owner, [ta(mint, 1n), ta(SOL_MINT, 5n)]);
    for (const [mt, price] of Object.entries(c.prices as Record<string, number>)) chain.add(syntheticKey(`lending/jlend-reserve-${i}-${mt}`), K.KLEND_PROGRAM, reserveFor(mt, price, now - 10));
    if (!c.prices[SOL_MINT]) throw new Error("fixture without a SOL price");
    // the app's fixed SOL reference reserve, at the same SOL price
    chain.add(KAMINO_SOL_RESERVE, K.KLEND_PROGRAM, reserveFor(SOL_MINT, c.prices[SOL_MINT], now - 10));
    return { chain, owner, posKey, c };
  }

  it("a bare NFT mint is recognised by its shape only (supply 1, 0 decimals, no authorities)", () => {
    const m = new Uint8Array(82);
    new DataView(m.buffer).setBigUint64(36, 1n, true);
    m[45] = 1;
    expect(isBareNftMint(m)).toBe(true);
    const withAuth = m.slice();
    withAuth[0] = 1;
    expect(isBareNftMint(withAuth)).toBe(false);
    const twoSupply = m.slice();
    twoSupply[36] = 2;
    expect(isBareNftMint(twoSupply)).toBe(false);
    expect(isBareNftMint(null)).toBe(false);
  });

  for (const i of fx.cases.keys()) {
    it(`position ${i + 1} (${fx.cases[i].expected.kind}): found from the wallet's NFT; debt and liquidation price as the market-wide decoder`, async () => {
      const { chain, owner, posKey, c } = chainFor(i);
      const d = await discover(owner, chain);
      expect(d.jlend).toEqual([posKey]);
      const w = await read(chain, owner);
      expect(w.failed).toEqual({});
      const p = w.positions.find((x) => x.account === posKey)!;
      expect(p).toBeDefined();
      expect(solMove(p)).toBe(c.expected.kind);
      expect(rel(p.debtUsd, c.expected.debtUsd)).toBeLessThan(1e-6);
      if (c.expected.liq !== null && p.liqPrice !== null) expect(rel(p.liqPrice, c.expected.liq)).toBeLessThan(1e-6);
      if (c.jupiterApi) {
        // tick debt per collateral token (the program's own ratio) vs the API's, recorded to 4 significant digits
        const v = J.parseVaultConfig(bytes(c.vault.config));
        expect(rel((p.ltv! * c.prices[v.supplyToken]) / c.prices[v.borrowToken], c.jupiterApi.tickDebtPerSupply)).toBeLessThan(0.003);
      }
      if (c.expected.kind === "partly-sol") {
        expect(p.trigger).toBe("jlp");
        expect(p.distance).toBeNull();
      }
      // liquidation cost: the vault's penalty on what is repaid
      expect(p.liqCost!.venue).toBe("jlend");
      expect(p.liqCost!.penaltyRate).toBe(J.parseVaultConfig(bytes(c.vault.config)).liquidationPenalty);
    });
  }

  it("a wallet with no position NFT has no Jupiter Lend positions (not an error)", async () => {
    const { chain } = chainFor(0);
    const owner = syntheticKey("lending/jlend-nobody");
    const d = await discover(owner, chain);
    expect(d.jlend).toEqual([]);
    expect(d.errors).toEqual({});
  });

  it("token accounts failing: Jupiter Lend is reported as failed for the wallet, the others still read", async () => {
    const { chain, owner } = chainFor(0);
    chain.fail.add("token");
    const w = await read(chain, owner);
    expect(w.failed.jlend).toMatch(/503/);
  });

  it("a rate limit is not a failure: never listed -> pending (retried next refresh); listed before -> old list, marked out of date", async () => {
    const { chain, owner, posKey } = chainFor(0);
    chain.fail.add("token-429");
    const d = await discover(owner, chain, undefined, 5_000);
    expect(d.pending).toEqual({ jlend: true });
    expect(d.errors).toEqual({});
    expect(d.rateLimited).toBe(true);
    expect(d.at).toBe(0);
    const w = (await readWallets([{ owner, discovery: d }], chain)).wallets[owner];
    expect(w.pending).toEqual({ jlend: true });
    expect(w.failed).toEqual({});
    chain.fail.delete("token-429");
    const good = await discover(owner, chain, undefined, 10_000);
    expect(good.okAt?.jlend).toBe(10_000);
    chain.fail.add("token-429");
    const again = await discover(owner, chain, good, 400_000);
    expect(again.jlend).toEqual([posKey]);
    expect(again.outdated).toEqual({ jlend: 10_000 });
    expect(again.at).toBe(10_000); // repeated at the next refresh
    expect((await readWallets([{ owner, discovery: again }], chain)).wallets[owner].outdated).toEqual({ jlend: 10_000 });
  });
});

describe("per-wallet risk states (pure)", () => {
  it("never calls an unpriced or stale position Safe; past threshold is liquidated", async () => {
    // covered above per protocol; here the combined ordering: unknown positions sort last, SOL distances first
    const { chain, owner } = (() => {
      const fx = load("kamino.json");
      const c = new FakeChain(Math.max(...Object.entries(fx.reserves as Record<string, string>).map(([k, v]) => K.parseReserve(k, bytes(v)).priceTs)) + 30);
      for (const [k, v] of Object.entries(fx.reserves as Record<string, string>)) c.add(k, K.KLEND_PROGRAM, bytes(v));
      c.add(K.KAMINO_MAIN_MARKET, K.KLEND_PROGRAM, bytes(fx.market));
      const o = syntheticKey("lending/kamino-owner");
      (fx.cases as any[]).forEach((cs, i) => {
        const b = new Uint8Array(K.OBLIGATION_SIZE);
        put(b, 32, K.KAMINO_MAIN_MARKET);
        put(b, 64, o);
        b.set(bytes(cs.obligation), K.OBLIGATION_SLICE.offset);
        c.add(syntheticKey(`lending/kamino-obligation-${i + 1}`), K.KLEND_PROGRAM, b);
      });
      return { chain: c, owner: o };
    })();
    const w = await read(chain, owner);
    const keys = w.positions.map((p) => p.distance ?? p.buffer ?? Infinity);
    expect([...keys].sort((a, b) => a - b)).toEqual(keys);
    for (const p of w.positions) if (p.trigger === "past") expect(p.state).toBe("liquidated");
  });
});
