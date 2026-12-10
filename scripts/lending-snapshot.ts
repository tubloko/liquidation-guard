// Lending liquidation levels collector (SOL): Kamino main market, marginfi main group, Jupiter Lend vaults.
// Runs as a step of the perps map workflow (.github/workflows/snapshot.yml, the only writer of the `data` branch)
// when the published file is older than ~3 h (--if-older-than), so it rides on that workflow's self-chaining runs.
//
//   npm run lending-snapshot -- --out public/data            # writes lending-SOL.json (aggregates only)
//   npm run lending-snapshot -- --out snapshot-out --survey  # + diagnostics (counts, skip reasons, call budget, and
//                                                            #   mints that look like SOL / LSTs but are not in SOL_GROUP)
//   npm run lending-snapshot -- --out data-branch --if-older-than 170   # no-op while the file is younger (minutes)
//
// Reads (one run, measured 2026-12-04 on the public endpoint; see docs/lending-levels.md):
//   Kamino   : gPA reserves (main market) + gMA market + ONE gPA of every obligation with debt (has_debt memcmp,
//              2,190-byte slice, base64+zstd, ~26 MB) = 3 calls
//   marginfi : gPA banks + ONE gPA of every main-group account (1,664-byte slice, zstd, ~64 MB) + gMA of the oracle
//              accounts the borrowing banks use (1-2 calls of <=100 keys) = 3-4 calls
//   Jupiter Lend: gPA vault configs, states, metadata + gPA positions (63-byte slice) + gPA ticks (19-byte slice) = 5
// Endpoint: the public mainnet endpoint first; LENDING_RPC_URL (optional CI secret with its own key, never printed)
// only when the public one refuses a call.
// Output: lending-SOL.json. Only sums and counts per price bucket; no wallet, obligation, account or position address.
// Fail-soft per protocol: a protocol that fails keeps its previous part (<= 24 h old, and only if it passes the deep
// check in lib/data/lendingSchema.ts) with its own timestamp and an error code (timeout | refused | http_429 | other).
// A protocol whose SOL reference price is older than MAX_PRICE_AGE_S counts as failed (stale oracle / reserve).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { rpc } from "../lib/rpc/client";
import { niceStep } from "../lib/data/aggregate";
import { LENDING_PROTOCOLS, parseLendingMap, type LendingError, type LendingMap, type LendingPart, type LendingProtocol } from "../lib/data/lendingSchema";
import { isPartlySol, isSolGroup, SOL_GROUP, SOL_MINT } from "@kroklabs/core/lending/groups";
import { addExposure, chooseParts, classifyLendingError, combine, DEFAULT_MIN_DEBT_USD, newTally, partFromTally, type Grid, type Tally } from "../lib/lending/levels";
import * as K from "@kroklabs/core/lending/kamino";
import * as M from "@kroklabs/core/lending/marginfi";
import * as J from "@kroklabs/core/lending/jlend";

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const OUT = path.resolve(arg("--out") ?? "snapshot-out");
const SURVEY = args.includes("--survey");
const MIN_DEBT = Number(arg("--min-debt") ?? DEFAULT_MIN_DEBT_USD);
const ONLY = (arg("--only") ?? LENDING_PROTOCOLS.join(",")).split(",") as LendingProtocol[];
const KEEP_MS = 24 * 3_600_000;
const FILE = "lending-SOL.json";
const IF_OLDER_MIN = arg("--if-older-than") !== undefined ? Number(arg("--if-older-than")) : null;
/** A protocol's SOL reference price older than this (Kamino reserve refresh / Pyth publish time) fails the protocol. */
const MAX_PRICE_AGE_S = 30 * 60;

const SECRET = process.env.LENDING_RPC_URL?.trim();
const PUBLIC = { url: "https://api.mainnet-beta.solana.com", minGapMs: 1500, retries: 2 };
const PRIVATE = SECRET ? { url: SECRET, minGapMs: 300, retries: 2 } : null;
const ZSTD = typeof (zlib as { zstdDecompressSync?: unknown }).zstdDecompressSync === "function";

function scrub(m: unknown, max = 300): string {
  let s = String((m as { message?: string })?.message ?? m);
  if (SECRET) s = s.split(SECRET).join("[rpc]");
  return s.replace(/https?:\/\/[^\s"')]+/g, "[url]").replace(/api[-_]?key=[^\s&"]+/gi, "[key]").slice(0, max);
}
const log = (...a: unknown[]) => console.log(...a.map((x) => scrub(x)));

let calls = 0;
async function call<T>(method: string, params: unknown[]): Promise<T> {
  calls++;
  try {
    return await rpc<T>(method, params, { ...PUBLIC, signal: AbortSignal.timeout(180_000) });
  } catch (e) {
    if (!PRIVATE) throw e;
    log(`public endpoint refused ${method} (${scrub(e)}); trying LENDING_RPC_URL`);
    calls++;
    return rpc<T>(method, params, { ...PRIVATE, signal: AbortSignal.timeout(180_000) });
  }
}

const decode = (d: [string, string]): Uint8Array => {
  const raw = Buffer.from(d[0], "base64");
  return new Uint8Array(d[1] === "base64+zstd" ? (zlib as unknown as { zstdDecompressSync(b: Buffer): Buffer }).zstdDecompressSync(raw) : raw);
};
const encoding = () => (ZSTD ? "base64+zstd" : "base64");

type Filter = { dataSize: number } | { memcmp: { offset: number; bytes: string } };
interface Got { pubkey: string; data: Uint8Array }

async function gpa(program: string, filters: Filter[], slice?: { offset: number; length: number }): Promise<{ slot: number; accounts: Got[] }> {
  const cfg: Record<string, unknown> = { encoding: encoding(), commitment: "confirmed", withContext: true, filters };
  if (slice) cfg.dataSlice = slice;
  const r = await call<{ context: { slot: number }; value: { pubkey: string; account: { data: [string, string] } }[] }>("getProgramAccounts", [program, cfg]);
  return { slot: r.context.slot, accounts: r.value.map((a) => ({ pubkey: a.pubkey, data: decode(a.account.data) })) };
}

async function gma(keys: string[]): Promise<{ slot: number; data: Map<string, Uint8Array | null> }> {
  const data = new Map<string, Uint8Array | null>();
  let slot = 0;
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100);
    const r = await call<{ context: { slot: number }; value: ({ data: [string, string] } | null)[] }>("getMultipleAccounts", [
      chunk,
      { encoding: encoding(), commitment: "confirmed" },
    ]);
    slot = r.context.slot;
    r.value.forEach((v, j) => data.set(chunk[j], v ? decode(v.data) : null));
  }
  return { slot, data };
}

function readJson(f: string): any {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}

const bump = (m: Record<string, number>, k: string, by = 1) => (m[k] = (m[k] ?? 0) + by);
/** Survey hint: a token priced like SOL or an LST (0.95..1.6 SOL) that SOL_GROUP does not list. Console only. */
const looksSolLike = (mint: string, price: number | undefined, solPrice: number) =>
  !isSolGroup(mint) && !isPartlySol(mint) && !!price && price / solPrice >= 0.95 && price / solPrice <= 1.6;

interface Loaded { tally: Tally; refPrice: number; slot: number; rpcCalls: number; diag: Record<string, unknown> }

/** mint -> USD per token from on-chain protocol prices (Kamino reserves first, then marginfi oracles). */
const priceByMint = new Map<string, { price: number; src: string }>();

// ---- Kamino --------------------------------------------------------------------------------------------------------
async function loadKamino(): Promise<Loaded> {
  const c0 = calls;
  const res = await gpa(K.KLEND_PROGRAM, [{ dataSize: K.RESERVE_SIZE }, { memcmp: { offset: 32, bytes: K.KAMINO_MAIN_MARKET } }]);
  const reserves = new Map<string, K.KReserve>();
  for (const a of res.accounts) reserves.set(a.pubkey, K.parseReserve(a.pubkey, a.data));
  const mk = await gma([K.KAMINO_MAIN_MARKET]);
  const groups = K.parseElevationGroups(mk.data.get(K.KAMINO_MAIN_MARKET) ?? new Uint8Array());
  // SOL reference: the SOL reserve refreshed last (the main market has one; take the newest if more appear).
  const sol = [...reserves.values()].filter((r) => r.mint === SOL_MINT && r.price > 0).sort((a, b) => b.priceTs - a.priceTs)[0];
  if (!sol) throw new Error("Kamino: no SOL reserve price");
  const solAgeS = Date.now() / 1000 - sol.priceTs;
  if (!(solAgeS <= MAX_PRICE_AGE_S)) throw new Error(`Kamino: SOL reserve price is ${Math.round(solAgeS)} s old (stale)`);
  for (const r of [...reserves.values()].sort((a, b) => a.priceTs - b.priceTs)) if (r.price > 0) priceByMint.set(r.mint, { price: r.price, src: "kamino" });
  const obl = await gpa(K.KLEND_PROGRAM, [{ dataSize: K.OBLIGATION_SIZE }, { memcmp: { offset: 32, bytes: K.KAMINO_MAIN_MARKET } }, K.HAS_DEBT_FILTER], K.OBLIGATION_SLICE);
  const t = newTally();
  const reasons: Record<string, number> = {};
  const outcomes: Record<string, number> = {};
  for (const a of obl.accounts) {
    t.scanned++;
    const r = K.kaminoExposure(K.parseObligation(a.data), reserves, groups, sol.price);
    if (!r.ok) {
      bump(reasons, r.reason);
      if (r.reason !== "no-debt") t.unresolved++;
      continue;
    }
    bump(outcomes, addExposure(t, r.exposure, sol.price, MIN_DEBT));
  }
  const solLike = [...reserves.values()].filter((r) => /sol/i.test(r.name) && !SOL_GROUP[r.mint]).map((r) => `${r.name}:${r.mint}`);
  return {
    tally: t, refPrice: sol.price, slot: obl.slot, rpcCalls: calls - c0,
    diag: { reserves: reserves.size, elevationGroups: groups.size, obligationsWithDebt: obl.accounts.length, reasons, outcomes, solLikeNotInGroup: solLike, solPriceAgeS: Math.round(Date.now() / 1000 - sol.priceTs) },
  };
}

// ---- marginfi ------------------------------------------------------------------------------------------------------
async function loadMarginfi(): Promise<Loaded> {
  const c0 = calls;
  const bk = await gpa(M.MARGINFI_PROGRAM, [{ dataSize: M.BANK_SIZE }, { memcmp: { offset: 41, bytes: M.MARGINFI_GROUP } }]);
  const banks = new Map<string, M.MBank>();
  for (const a of bk.accounts) banks.set(a.pubkey, M.parseBank(a.pubkey, a.data));
  const acc = await gpa(M.MARGINFI_PROGRAM, [{ dataSize: M.ACCOUNT_SIZE }, { memcmp: { offset: 8, bytes: M.MARGINFI_GROUP } }], M.ACCOUNT_SLICE);
  const borrowers: M.MAccount[] = [];
  for (const a of acc.accounts) {
    const p = M.parseAccount(a.data);
    if (p.balances.some((b) => b.liabShares > 0.0001)) borrowers.push(p);
  }
  const used = new Set<string>();
  for (const b of borrowers) for (const x of b.balances) used.add(x.bank);
  // Staked-SOL banks are priced even without borrowers: Jupiter Lend vaults use the same single-validator LST mints.
  for (const b of banks.values()) if (b.setup === "StakedWithPythPush") used.add(b.address);
  const oracleKeys = [...new Set([...used].flatMap((k) => (banks.get(k) ? M.oracleAccountsFor(banks.get(k)!) : [])))];
  const or = await gma(oracleKeys);
  const kaminoRate = (rb: Uint8Array) => {
    try {
      const r = K.parseReserve("", rb);
      return r.ctokenSupply ? (r.available + r.borrowed - r.fees) / r.ctokenSupply : null;
    } catch {
      return null;
    }
  };
  const prices = new Map<string, { price: number; conf: number } | null>();
  const setups: Record<string, number> = {};
  for (const k of used) {
    const B = banks.get(k);
    if (!B) continue;
    const p = M.bankPrice(B, (key) => or.data.get(key), kaminoRate);
    prices.set(k, p);
    bump(setups, `${B.setup}${p ? "" : " (unpriced)"}`);
  }
  // Price table for Jupiter Lend: marginfi's plain (non-Kamino-wrapped) bank prices for mints Kamino does not list.
  // (Kamino- and Jupiter-Lend-wrapped banks price a receipt token under the underlying mint: not usable per mint.)
  for (const [k, p] of prices) {
    const B = banks.get(k)!;
    if (p && !/^(Kamino|Juplend|ScopeJuplend)/.test(B.setup) && !priceByMint.has(B.mint)) priceByMint.set(B.mint, { price: p.price, src: "marginfi" });
  }
  // SOL reference: the plain Pyth SOL bank (not a Kamino- / Jupiter-Lend-wrapped SOL bank, whose price includes a receipt rate).
  const solBank = [...banks.values()].find((b) => b.mint === SOL_MINT && b.setup === "PythPushOracle" && prices.get(b.address));
  const solPrice = solBank ? prices.get(solBank.address)!.price : undefined;
  if (!solPrice) throw new Error("marginfi: no SOL bank price");
  const pyth = M.parsePythPush(or.data.get(solBank!.oracleKeys[0]) ?? new Uint8Array());
  const solAgeS = pyth ? Date.now() / 1000 - pyth.publishTime : NaN;
  if (!(solAgeS <= MAX_PRICE_AGE_S)) throw new Error(`marginfi: SOL oracle price is ${Math.round(solAgeS)} s old (stale)`);
  const t = newTally();
  t.scanned = acc.accounts.length;
  const reasons: Record<string, number> = {};
  const outcomes: Record<string, number> = {};
  for (const b of borrowers) {
    const r = M.marginfiExposure(b, banks, prices);
    if (!r.ok) {
      bump(reasons, r.reason === "no-price" && r.bank ? `no-price:${banks.get(r.bank)?.setup}` : r.reason);
      if (r.reason !== "no-debt") t.unresolved++;
      continue;
    }
    bump(outcomes, addExposure(t, r.exposure, solPrice, MIN_DEBT));
  }
  return {
    tally: t, refPrice: solPrice, slot: acc.slot, rpcCalls: calls - c0,
    diag: {
      banks: banks.size, accounts: acc.accounts.length, borrowers: borrowers.length, oracleAccounts: oracleKeys.length, setups, reasons, outcomes, solPriceAgeS: Math.round(solAgeS),
      // banks counted as non-SOL whose price is SOL-like: candidates for SOL_GROUP (by-setup SOL banks are already SOL)
      solLikeByPriceNotInGroup: [...new Set([...prices].filter(([k, p]) => !M.isSolBank(banks.get(k)!) && looksSolLike(banks.get(k)!.mint, p?.price, solPrice)).map(([k, p]) => `${banks.get(k)!.setup}:${banks.get(k)!.mint}@${(p!.price / solPrice).toFixed(3)}SOL`))],
    },
  };
}

// ---- Jupiter Lend --------------------------------------------------------------------------------------------------
async function loadJlend(): Promise<Loaded> {
  const c0 = calls;
  const disc = (b: string) => ({ memcmp: { offset: 0, bytes: b } });
  const [cf, st, md] = [await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.vaultConfig)]), await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.vaultState)]), await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.vaultMetadata)])];
  const vaults = new Map<number, J.JVault>();
  const sts = new Map(st.accounts.map((a) => { const s = J.parseVaultState(a.data); return [s.vaultId, s] as const; }));
  const mds = new Map(md.accounts.map((a) => { const s = J.parseVaultMetadata(a.data); return [s.vaultId, s] as const; }));
  for (const a of cf.accounts) {
    const c = J.parseVaultConfig(a.data);
    const s = sts.get(c.vaultId);
    const m = mds.get(c.vaultId);
    if (!s || !m) continue;
    vaults.set(c.vaultId, { ...c, ...s, ...m });
  }
  const pos = await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.position)], J.POSITION_SLICE);
  const tk = await gpa(J.JLEND_VAULTS_PROGRAM, [disc(J.DISC.tick)], J.TICK_SLICE);
  const ticks = new Map<string, J.JTick>();
  for (const a of tk.accounts) {
    const x = J.parseTick(a.data);
    ticks.set(J.tickKey(x.vaultId, x.tick), x);
  }
  const price = (mint: string) => priceByMint.get(mint)?.price;
  const solPrice = price(SOL_MINT);
  if (!solPrice) throw new Error("Jupiter Lend: no on-chain SOL price (Kamino and marginfi both failed)");
  const t = newTally();
  t.scanned = pos.accounts.length;
  const reasons: Record<string, number> = {};
  const outcomes: Record<string, number> = {};
  const noPrice = new Set<string>();
  for (const a of pos.accounts) {
    const p = J.parsePosition(a.data);
    const v = vaults.get(p.vaultId);
    if (!v) {
      bump(reasons, "unknown-vault");
      continue;
    }
    const r = J.jlendExposure(p, v, ticks.get(J.tickKey(p.vaultId, p.tick)), price);
    if (!r.ok) {
      bump(reasons, r.reason);
      if (r.reason === "liquidated-tick" || r.reason === "no-price") t.unresolved++;
      if (r.reason === "no-price") noPrice.add(`${v.vaultId}`);
      continue;
    }
    bump(outcomes, addExposure(t, r.exposure, solPrice, MIN_DEBT));
  }
  const types: Record<string, number> = {};
  for (const v of vaults.values()) bump(types, `type${v.vaultType}`);
  const tokens = new Set([...vaults.values()].flatMap((v) => [v.supplyToken, v.borrowToken]));
  const tokenSurvey = {
    solLikeByPriceNotInGroup: [...tokens].filter((m) => looksSolLike(m, price(m), solPrice)).map((m) => `${m}@${(price(m)! / solPrice).toFixed(3)}SOL`),
    unpriced: [...tokens].filter((m) => !price(m)),
  };
  return {
    tally: t, refPrice: solPrice, slot: pos.slot, rpcCalls: calls - c0,
    diag: { vaults: vaults.size, vaultTypes: types, positions: pos.accounts.length, ticks: tk.accounts.length, reasons, outcomes, noPriceVaults: [...noPrice], vaultTokens: tokenSurvey },
  };
}

const LOADERS: Record<LendingProtocol, () => Promise<Loaded>> = { kamino: loadKamino, marginfi: loadMarginfi, jlend: loadJlend };

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(OUT, { recursive: true });
  if (!ZSTD) log("note: this Node has no zstd; reading uncompressed base64 (larger responses)");
  const prev = readJson(path.join(OUT, FILE));
  // Deep check: a previous part that fails it is never carried forward.
  const prevMap: LendingMap | null = parseLendingMap(prev);
  if (prev && !prevMap) log("previous file failed validation; not reusing any of it");
  if (IF_OLDER_MIN !== null && prevMap) {
    const ageMin = (Date.now() - Date.parse(prevMap.generatedAt)) / 60_000;
    if (ageMin < IF_OLDER_MIN) {
      log(`lending levels are ${ageMin.toFixed(0)} min old (< ${IF_OLDER_MIN}); nothing to do`);
      return;
    }
  }
  const generatedAt = new Date().toISOString();
  const loaded: Partial<Record<LendingProtocol, Loaded>> = {};
  const errors: Partial<Record<LendingProtocol, LendingError>> = {};
  for (const p of LENDING_PROTOCOLS) {
    if (!ONLY.includes(p)) continue;
    const ts = Date.now();
    try {
      loaded[p] = await LOADERS[p]();
      const l = loaded[p]!;
      log(`${p}: scanned ${l.tally.scanned}, drawn ${l.tally.points.length}, now ${l.tally.now.n}, no-SOL-trigger ${l.tally.none.n}, partly-SOL (JLP) leg ${l.tally.partlySol.n}, unresolved ${l.tally.unresolved}; ${l.rpcCalls} calls, ${((Date.now() - ts) / 1000).toFixed(1)} s`);
      if (SURVEY) console.log(scrub(JSON.stringify(l.diag, null, 1), 20_000));
    } catch (e) {
      errors[p] = classifyLendingError(e);
      log(`${p}: FAILED (${errors[p]}): ${scrub(e)}`);
    }
  }
  const ref = loaded.kamino?.refPrice ?? loaded.marginfi?.refPrice ?? loaded.jlend?.refPrice ?? prevMap?.mark;
  if (!ref) {
    log("fatal: no protocol answered and no previous file");
    process.exit(1);
  }
  const step = niceStep(ref * 0.0025);
  const start = Math.floor((ref * 0.5) / step) * step;
  const grid: Grid = { start, step, nBuckets: Math.round((Math.ceil((ref * 1.5) / step) * step - start) / step) };
  const fresh: Partial<Record<LendingProtocol, LendingPart>> = {};
  for (const p of LENDING_PROTOCOLS) {
    const l = loaded[p];
    if (l) fresh[p] = partFromTally(l.tally, { generatedAt, slot: l.slot, refPrice: l.refPrice, rpcCalls: l.rpcCalls }, ref);
  }
  // Fresh parts that fail the readers' own deep check are never published (e.g. a NaN from an unexpected layout), and
  // previous parts are reused only if they pass it.
  const { parts, rejectedFresh } = chooseParts(fresh, prev, errors, Date.now(), KEEP_MS);
  for (const p of rejectedFresh) {
    log(`${p}: fresh part failed validation; treated as failed`);
    delete loaded[p];
  }
  const map = combine(parts, grid, { generatedAt, mark: ref, minDebtUsd: MIN_DEBT });
  const ok = Object.keys(loaded).length;
  if (ok === 0) {
    log("all protocols failed; keeping the previous file");
    process.exit(1);
  }
  fs.writeFileSync(path.join(OUT, FILE), JSON.stringify(map) + "\n");
  log(
    `done: ${ok}/${ONLY.length} protocols, ${calls} RPC calls, ${((Date.now() - t0) / 1000).toFixed(1)} s; SOL ref $${ref.toFixed(3)}; ` +
      `down $${map.totals.long.usd} (${map.totals.long.n}), up $${map.totals.short.usd} (${map.totals.short.n})`,
  );
}

main().catch((e) => {
  log(`fatal: ${scrub(e)}`);
  process.exit(1);
});
