// Jupiter Perps constants (mainnet). Sources: Jupiter developer docs, the docs-linked reference repo
// (facts only), checked on-chain on 2026-12-01 (pool custodies read from the Pool account).
export const PERPS_PROGRAM_ID = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
export const JLP_POOL = "5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq";

export const CUSTODIES = {
  SOL: "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz",
  ETH: "AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn",
  BTC: "5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm",
  USDC: "G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa",
  USDT: "4vkNeXiYEUizLdrpdPS1eC2mccyM4NUPRtERrk6ZETkk",
  JUPUSD: "DdwY1ELc9rRK7xNL3hTXabSFBmVrTPpfsUZSv2Y3LL1U",
} as const;
export type CustodySymbol = keyof typeof CUSTODIES;
export type MarketSymbol = "SOL" | "ETH" | "BTC";
export const MARKETS: MarketSymbol[] = ["SOL", "ETH", "BTC"];
export const STABLES: CustodySymbol[] = ["USDC", "USDT", "JUPUSD"];
export const CUSTODY_SYMBOLS = Object.keys(CUSTODIES) as CustodySymbol[];

/** Token mints used for the keyless price endpoint (perps-api.jup.ag/v1/market-stats?mint=). */
export const MARKET_MINTS: Record<MarketSymbol, string> = {
  SOL: "So11111111111111111111111111111111111111112",
  ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  BTC: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
};

export const BPS_POWER = 10_000n;
export const DBPS_POWER = 100_000n; // hourlyFundingDbps is deci-bps
export const RATE_POWER = 1_000_000_000n; // cumulativeInterestRate is x1e9 (fraction of size)
export const HOURS_PER_YEAR = 8760n;
export const USD = 1_000_000n; // all *Usd fields and prices are x1e6

export const JUPITER_API = "https://perps-api.jup.ag";
