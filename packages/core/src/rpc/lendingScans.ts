// The only getProgramAccounts / getTokenAccountsByOwner requests /api/rpc forwards: the per-wallet lending discovery of
// src/lending/wallet.ts (and the Kamino reserve list it prices Jupiter Lend with) and the per-wallet GMTrade position
// listing of src/gmtrade/wallet.ts (Position size + discriminator + owner, a 16-byte slice). Each shape is exact: one program,
// fixed filters with one address where a wallet / mint goes, base64, and a data slice of at most 72 bytes, so the
// endpoint cannot be used to download program state in bulk or to scan any other program. Pure; unit-tested.
import { KLEND_PROGRAM, KAMINO_MAIN_MARKET, OBLIGATION_SIZE, RESERVE_SIZE } from "../lending/kamino.ts";
import { ACCOUNT_SIZE, MARGINFI_GROUP, MARGINFI_PROGRAM } from "../lending/marginfi.ts";
import { DISC, JLEND_VAULTS_PROGRAM } from "../lending/jlend.ts";
import { GMTRADE_PROGRAM, POSITION_DISC_B58, POSITION_OWNER_AT, POSITION_SIZE, POSITION_SIZE_SLICE } from "../gmtrade/constants.ts";

export const HAS_LENDING_SCAN = new Set(["getProgramAccounts", "getTokenAccountsByOwner"]);
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const MAX_SCAN_SLICE = 72;

const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ANY = Symbol("address");
type Want = { dataSize: number } | { memcmp: { offset: number; bytes: string | typeof ANY } };

/** program -> allowed filter lists (order as sent by src/lending/wallet.ts). */
const SHAPES: Record<string, Want[][]> = {
  [KLEND_PROGRAM]: [
    [{ dataSize: OBLIGATION_SIZE }, { memcmp: { offset: 64, bytes: ANY } }], // a wallet's obligations (any market)
    [{ dataSize: RESERVE_SIZE }, { memcmp: { offset: 32, bytes: KAMINO_MAIN_MARKET } }], // main-market reserve list
  ],
  [MARGINFI_PROGRAM]: [[{ dataSize: ACCOUNT_SIZE }, { memcmp: { offset: 8, bytes: MARGINFI_GROUP } }, { memcmp: { offset: 40, bytes: ANY } }]],
  [JLEND_VAULTS_PROGRAM]: [[{ memcmp: { offset: 0, bytes: DISC.position } }, { memcmp: { offset: 14, bytes: ANY } }]], // position by its mint
  // a wallet's GMTrade Position accounts
  [GMTRADE_PROGRAM]: [[{ dataSize: POSITION_SIZE }, { memcmp: { offset: 0, bytes: POSITION_DISC_B58 } }, { memcmp: { offset: POSITION_OWNER_AT, bytes: ANY } }]],
};
/** Programs whose scan must use exactly this data slice (GMTrade: Position.size_in_usd only). */
const SLICE_PIN: Record<string, { offset: number; length: number }> = { [GMTRADE_PROGRAM]: POSITION_SIZE_SLICE };
const GPA_KEYS = new Set(["encoding", "commitment", "filters", "dataSlice"]);
const TOK_KEYS = new Set(["encoding", "commitment", "dataSlice"]);
const COMMITMENTS = new Set(["processed", "confirmed", "finalized"]);

function filterMatches(got: unknown, want: Want): boolean {
  if (!got || typeof got !== "object" || Array.isArray(got)) return false;
  const g = got as Record<string, unknown>;
  if ("dataSize" in want) return Object.keys(g).length === 1 && g.dataSize === want.dataSize;
  const m = g.memcmp as Record<string, unknown> | undefined;
  if (Object.keys(g).length !== 1 || !m || typeof m !== "object") return false;
  const keys = Object.keys(m);
  if (!keys.every((k) => k === "offset" || k === "bytes" || (k === "encoding" && m.encoding === "base58"))) return false;
  if (m.offset !== want.memcmp.offset || typeof m.bytes !== "string") return false;
  return want.memcmp.bytes === ANY ? ADDR.test(m.bytes) : m.bytes === want.memcmp.bytes;
}

function checkSlice(s: unknown): string | null {
  if (!s || typeof s !== "object" || Array.isArray(s)) return "dataSlice is required";
  const d = s as Record<string, unknown>;
  if (Object.keys(d).some((k) => k !== "offset" && k !== "length")) return "bad dataSlice";
  if (!Number.isInteger(d.offset) || !Number.isInteger(d.length) || (d.offset as number) < 0 || (d.length as number) < 0) return "bad dataSlice";
  if ((d.length as number) > MAX_SCAN_SLICE) return `dataSlice longer than ${MAX_SCAN_SLICE} bytes`;
  return null;
}

function checkCfg(cfg: unknown, allowed: Set<string>): string | null {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return "config is required";
  const c = cfg as Record<string, unknown>;
  if (c.encoding !== "base64") return "config.encoding must be base64";
  for (const k of Object.keys(c)) if (!allowed.has(k)) return `config key not allowed: ${k.slice(0, 30)}`;
  if (c.commitment !== undefined && !COMMITMENTS.has(c.commitment as string)) return "bad commitment";
  return checkSlice(c.dataSlice);
}

/** null when the request is one of the allowed shapes, else why not. */
export function checkLendingScan(method: string, params: unknown): string | null {
  if (!Array.isArray(params)) return "expected params";
  if (method === "getProgramAccounts") {
    if (params.length !== 2 || typeof params[0] !== "string") return "expected [program, config]";
    const shapes = SHAPES[params[0]];
    if (!shapes) return "program not allowed";
    const err = checkCfg(params[1], GPA_KEYS);
    if (err) return err;
    const filters = (params[1] as { filters?: unknown }).filters;
    if (!Array.isArray(filters)) return "filters are required";
    const ok = shapes.some((want) => want.length === filters.length && want.every((w, i) => filterMatches(filters[i], w)));
    if (!ok) return "filters not allowed";
    const pin = SLICE_PIN[params[0]];
    const sl = (params[1] as { dataSlice?: { offset?: unknown; length?: unknown } }).dataSlice;
    if (pin && (sl?.offset !== pin.offset || sl?.length !== pin.length)) return `dataSlice must be ${pin.offset}+${pin.length}`;
    return null;
  }
  if (method === "getTokenAccountsByOwner") {
    if (params.length !== 3 || typeof params[0] !== "string" || !ADDR.test(params[0])) return "expected [owner, { programId }, config]";
    const f = params[1] as Record<string, unknown> | null;
    if (!f || typeof f !== "object" || Object.keys(f).length !== 1 || f.programId !== TOKEN_PROGRAM_ID) return "only { programId: SPL Token } is allowed";
    return checkCfg(params[2], TOK_KEYS);
  }
  return "method not allowed";
}
