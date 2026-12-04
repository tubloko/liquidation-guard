// Assets whose price moves with SOL in the lending map's "SOL moves by x%" model: native SOL and SOL liquid-staking
// tokens (a claim on staked SOL; protocols price it as SOL x a stake-pool exchange rate). Everything else (stables,
// BTC, ETH, JUP, tokenized stocks, ...) is held at its current price. LST depegs are not modelled. Tokens whose price
// only PARTLY follows SOL (JLP, a basket that holds SOL next to BTC, ETH and stables) fit neither rule: a borrower with
// such a leg is counted apart ("partly-SOL leg") and not drawn (PARTLY_SOL below).
// Sources, checked 2026-12-04: the on-chain names of Kamino main-market reserves (Reserve.config.token_info.name),
// and Jupiter Lend's public vault list (symbols) for japanSOL, rkuSOL, INF and four single-validator staked-SOL
// tokens; the same single-validator mints are marginfi StakedWithPythPush banks (SOL price x stake / supply).
// `npm run lending-snapshot -- --survey` lists any Kamino reserve named *SOL* that is missing here.
export const SOL_MINT = "So11111111111111111111111111111111111111112";

export const SOL_GROUP: Record<string, string> = {
  [SOL_MINT]: "SOL",
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: "JitoSOL",
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: "mSOL",
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: "bSOL",
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: "JupSOL",
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": "INF",
  he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A: "hSOL",
  Bybit2vBJGhPF52GBdNaQfUJ6ZpThSgHBobjWZpLPb4B: "bbSOL",
  BNso1VUJnh4zcfpZa6986Ea66P6TCp59hvtNJ8b1X85: "bnSOL",
  Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ: "dSOL",
  sctmB7GPi5L2Q5G9tUSzXvhZ4YiDMEGcRov9KfArQpx: "dfdvSOL",
  vSoLxydx6akxyMD9XEcPvGYNGq6Nn66oqVb3UkGkei7: "vSOL",
  LAinEtNLgpmCP9Rvsf5Hn8W6EhNiKLZQti1xfWMLy6X: "laineSOL",
  picobAEvs6w7QEknPce34wAE4gknZA9v5tTonnmHYdX: "picoSOL",
  strng7mqqc1MBJJV6vMzYbEqnwVGvKKGKedeCvtktWA: "strongSOL",
  "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj": "stSOL",
  sctmY8fJucsJatwHz6P48RuWBBkdBMNmSMuBYrWFdrw: "adraSOL",
  stke7uu3fXHsGqKVVjKnkmj65LRPVrqr4bLG2SJg7rh: "stkeSOL",
  sctmTAsDn4tLUcemqoqYijfuRkiEfAMPi84PNq2EueR: "nxSOL",
  cPQPBN7WubB3zyQDpzTK2ormx1BMdAym9xkrYUJsctm: "fwdSOL",
  HUBsveNpjo5pWqNkH57QzxjQASdTVXcSK7bVKTSZtcSX: "hubSOL",
  CgnTSoL3DgY9SFHxcLj6CgCgKKoTBr6tp4CPAEWy25DE: "cgntSOL",
  CDCSoLckzozyktpAp9FWT3w92KFJVEUxAU7cNu2Jn3aX: "cdcSOL",
  "7Q2afV64in6N6SeZsAAB81TJzwDoD6zpqmHkzi9Dcavn": "jSOL",
  pSo1f9nQXWgXibFtKf7NWYxb5enAM4qfP6UJSiXRQfL: "pSOL",
  BonK1YhkXEGLZzwtcvRTip3gAL9nCeQD7ppZBLXhtTs: "bonkSOL",
  LnTRntk2kTfWEY6cVB8K9649pgJbt6dJLS1Ns1GZCWg: "lanternSOL",
  JApan7h6JoKBXwSGzaNmTanfY3sBWDiirWp2gqZkMGtH: "japanSOL",
  rkubjTrZYioRSeXwDnhwGQzvW3qkcin72JSxUt3WMVp: "rkuSOL",
  "9yQLxEzusZ7QiZNafDNdzbEaTCPuJToGjMhLRJtZbgsd": "st2NxEEbh",
  "98B1NMLYaNJQNxiQGr53vbjNFMNTYFmDqoCgj7qD9Vhm": "stCatzoSM",
  "2pMCRTPxF355vC56r6mL8vfnqa24up5CfZmcX1HkFj7i": "stFKsC411",
  "2k79y8CApbU9jAvWhLS2j6uRbaVjpLJTUzstBTho9vGq": "sthe1iusu",
};

/** By mint. marginfi staked-SOL banks (StakedWithPythPush, one LST mint per validator) are matched by their setup in
 *  ./marginfi.ts instead of being listed here one by one. */
export const isSolGroup = (mint: string) => Object.prototype.hasOwnProperty.call(SOL_GROUP, mint);

/** Jupiter Perps liquidity-pool token (JLP). */
export const JLP_MINT = "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4";

/**
 * Tokens whose price partly follows SOL (a basket with a SOL share that changes over time). Holding them at their
 * current price misplaces a JLP-collateral / SOL-debt position (it looks like a short SOL), and treating them as SOL
 * would be just as wrong; so any position with such a leg is excluded from the bars and counted (LendingPart.partlySol).
 */
export const PARTLY_SOL: Record<string, string> = { [JLP_MINT]: "JLP" };
export const isPartlySol = (mint: string) => Object.prototype.hasOwnProperty.call(PARTLY_SOL, mint);
