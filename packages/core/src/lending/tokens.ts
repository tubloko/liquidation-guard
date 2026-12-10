// Display symbols for lending legs. Kamino reserves carry their own on-chain name (Reserve.config.token_info.name),
// which wins when it is known; marginfi banks and Jupiter Lend vaults carry no name, so common mints are listed here
// and anything else is shown as a short mint address. Display only: no number depends on this table.
import { PARTLY_SOL, SOL_GROUP } from "./groups.ts";

const OTHER: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: "USDS",
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH": "USDG",
  JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD: "JupUSD",
  USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB: "USD1",
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: "JUP",
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: "cbBTC",
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": "WBTC",
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": "ETH",
  JitoMxaNQsrbYxdtwohTGnkGKPkHsmPYxpYZ1UBdfLaJ: "JTO",
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "RAY",
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: "PYTH",
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: "BONK",
};

/** "USDC", "JitoSOL", the reserve's own name, or a short mint address. */
export function tokenSymbol(mint: string, reserveName?: string): string {
  if (reserveName && reserveName.trim()) return reserveName.trim();
  return SOL_GROUP[mint] ?? PARTLY_SOL[mint] ?? OTHER[mint] ?? `${mint.slice(0, 4)}…`;
}
