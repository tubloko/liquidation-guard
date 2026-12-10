// "How fast liquidations happen" (/liquidations/speed): every number on the page, with the measurement it comes from.
// Static content, refreshed by hand: re-measure, edit the numbers and their measurement entry (date, window, sample),
// bump SPEED_AS_OF. Rules (docs/UI-RULES.md and test/liqSpeed.test.ts):
//   - on-chain observations of the liquidation race only: winners, slots, counts; never a wallet, account or
//     transaction, never who measured it or with what infrastructure;
//   - each stat and split names its measurement (`m`), and each measurement has its date, window, sample and method;
//   - a split's parts sum to 1 (± 0.0005); a part's share is of the value named in `of`.

export const SPEED_AS_OF = "2026-12-10";

export type MeasurementId =
  | "kamino-delay"
  | "kamino-race"
  | "marginfi-push"
  | "marginfi-race"
  | "jlend-delay"
  | "jlend-stream"
  | "slot"
  | "save"
  | "jupiter-perps"
  | "gmtrade";

export interface Measurement {
  id: MeasurementId;
  /** What the numbers are, as the page names them. */
  title: string;
  /** Date the numbers were measured (YYYY-MM-DD). */
  measured: string;
  /** Period of chain data covered, in words. */
  window: string;
  sample: string;
  /** Short sentences, one idea each. */
  method: string[];
}

/** Delay classes, fastest first; "na" = not measured. */
export type DelayClass = "same" | "one" | "more" | "na";
export const DELAY_NAME: Record<DelayClass, string> = {
  same: "Same slot",
  one: "1 slot later",
  more: "2+ slots later",
  na: "Not measured",
};

export interface Split {
  /** What the shares are of ("winners' profit"). */
  of: string;
  /** What the delay is measured from. */
  after: string;
  parts: { cls: DelayClass; share: number }[];
  m: MeasurementId;
}

export interface Stat {
  label: string;
  value: string;
  sub: string;
  m: MeasurementId;
}

export interface VenueSpeed {
  id: "kamino" | "marginfi" | "jlend" | "jupiter-perps" | "save" | "gmtrade";
  name: string;
  /** Scope, window and sample size in one line. */
  meta: string;
  /** One or two sentences, numbers first; never a number the split or a stat already shows. */
  lead?: string;
  /** The measurement behind the lead's numbers. */
  leadM?: MeasurementId;
  split?: Split;
  stats: Stat[];
}

/** The same-slot share per lending venue (the summary at the top). */
export interface Headline {
  venue: VenueSpeed["id"];
  name: string;
  value: string;
  sub: string;
  m: MeasurementId;
}

export const SLOT_MS = { value: "200 ms", m: "slot" as MeasurementId };

export const HEADLINES: Headline[] = [
  { venue: "kamino", name: "Kamino", value: "70.9%", sub: "of winners' profit", m: "kamino-delay" },
  { venue: "marginfi", name: "marginfi", value: "66.8%", sub: "of liquidation bonus", m: "marginfi-push" },
  { venue: "jlend", name: "Jupiter Lend", value: "53.1%", sub: "of liquidator reward", m: "jlend-delay" },
  { venue: "save", name: "Save", value: "90.9%", sub: "of winners' profit", m: "save" },
];

export const VENUES: VenueSpeed[] = [
  {
    id: "kamino",
    name: "Kamino",
    meta: "Main market · 1 Sep – 29 Nov 2026 · 980 liquidations",
    lead: "63.9% of winners' profit went to bots that posted a fresh oracle price and liquidated in the same slot.",
    leadM: "kamino-delay",
    split: {
      of: "winners' profit",
      after: "the oracle price post that allowed it",
      parts: [
        { cls: "same", share: 0.7093 },
        { cls: "one", share: 0.1001 },
        { cls: "more", share: 0.0044 },
        { cls: "na", share: 0.1862 },
      ],
      m: "kamino-delay",
    },
    stats: [
      { label: "Next transaction", value: "662 of 798", sub: "same-slot own posts sat directly before the liquidation", m: "kamino-delay" },
      { label: "Wallets per race", value: "4", sub: "median wallets trying one liquidation; p90 8", m: "kamino-race" },
      { label: "Losing tries", value: "92%", sub: "of liquidations had one; median 5 failed transactions", m: "kamino-race" },
    ],
  },
  {
    id: "marginfi",
    name: "marginfi",
    meta: "Receivership liquidations · Sep – Nov 2026 · 87 decoded",
    lead: "In 54 of 87 liquidations the winner pushed a fresh Pyth price first. 52 of those pushes shared the liquidation's slot.",
    leadM: "marginfi-push",
    split: {
      of: "liquidation bonus",
      after: "the winner's own price push",
      parts: [
        { cls: "same", share: 0.6681 },
        { cls: "na", share: 0.3319 },
      ],
      m: "marginfi-push",
    },
    stats: [
      { label: "Price age", value: "0 s", sub: "median at landing; p90 1 s", m: "marginfi-push" },
      { label: "Tips", value: "0 of 912", sub: "landed liquidations paid a tip", m: "marginfi-race" },
      { label: "Lost races", value: "81%", sub: "of November's failed tries", m: "marginfi-race" },
    ],
  },
  {
    id: "jlend",
    name: "Jupiter Lend",
    meta: "1 Sep – 29 Nov 2026 · 1,441 liquidations of $10 or more",
    lead: "9 of 15 same-slot winners on 3 Dec had already sent tries in that slot before the price report.",
    leadM: "jlend-stream",
    split: {
      of: "liquidator reward",
      after: "the Chainlink price report",
      parts: [
        { cls: "same", share: 0.531 },
        { cls: "one", share: 0.2842 },
        { cls: "more", share: 0.1199 },
        { cls: "na", share: 0.0649 },
      ],
      m: "jlend-delay",
    },
    stats: [
      { label: "Place in slot", value: "70", sub: "median transactions after the price report", m: "jlend-delay" },
      { label: "After the report", value: "27 ms", sub: "median for same-slot winners, 3 Dec", m: "jlend-stream" },
      { label: "Bot transactions", value: "36,494", sub: "in 1.77 h on 3 Dec; 99.8% failed", m: "jlend-stream" },
    ],
  },
  {
    id: "jupiter-perps",
    name: "Jupiter Perps",
    meta: "24 latest liquidations",
    stats: [
      { label: "Past liq. price", value: "0.5 bps", sub: "median; max 5.1 bps", m: "jupiter-perps" },
      { label: "Margin kept", value: "97.3%", sub: "median share of the margin left at the liq. price", m: "jupiter-perps" },
    ],
  },
  {
    id: "save",
    name: "Save",
    meta: "Sep – Nov 2026 · 207 liquidations of $5 or more",
    lead: "In 33.2% of winners' profit, the winner's Pyth price push sat inside the liquidation transaction.",
    leadM: "save",
    split: {
      of: "winners' profit",
      after: "the last price write",
      parts: [
        { cls: "same", share: 0.9088 },
        { cls: "one", share: 0.007 },
        { cls: "more", share: 0.0244 },
        { cls: "na", share: 0.0599 },
      ],
      m: "save",
    },
    stats: [
      { label: "Price age", value: "0 s", sub: "median at landing; p90 1 s", m: "save" },
      { label: "Winners", value: "12", sub: "wallets; the top 3 took 76.8% of profit", m: "save" },
    ],
  },
  {
    id: "gmtrade",
    name: "GMTrade",
    meta: "300 latest liquidations",
    stats: [
      { label: "At or past", value: "296 of 300", sub: "liquidations closed at or past the liq. price", m: "gmtrade" },
      { label: "Past liq. price", value: "2.4 bps", sub: "median, against the liq. price this app computes", m: "gmtrade" },
    ],
  },
];

export const NOT_MEASURED = "Phoenix and Hyperliquid: not measured.";

export const MEASUREMENTS: Measurement[] = [
  {
    id: "kamino-delay",
    title: "Kamino: delay, own price post, next transaction",
    measured: "2026-11-30",
    window: "1 Sep – 29 Nov 2026",
    sample: "980 main-market liquidations: every one with a bonus of $10 or more, plus a sample under $10 (92–93% of the bonus).",
    method: [
      "Each winning transaction and its block were decoded from chain.",
      "The trigger is the oracle price post that made the position liquidatable.",
      "Delay is the liquidation's slot minus the trigger's slot.",
      "Own price post: the winning wallet posted that Pyth Lazer price itself.",
      "Not measured: no trigger was found in the transactions read.",
      "Profit is the bonus minus the winner's fees and tips.",
      "A second, independent decoder re-derived 10 events; all matched.",
    ],
  },
  {
    id: "kamino-race",
    title: "Kamino: wallets per race, lost races",
    measured: "2026-11-28",
    window: "90 days to 28 Nov 2026",
    sample: "802 main-market liquidations with a bonus of $10 or more.",
    method: [
      "Failed liquidation transactions on the same obligation within 5 slots either side were counted.",
      "Wallets per race: distinct wallets that signed a try.",
      "A losing try fails with Kamino's ObligationHealthy error after the winner.",
      "Tries that never landed on chain are not visible, so both counts are lower bounds.",
    ],
  },
  {
    id: "marginfi-push",
    title: "marginfi: same slot, own price push, price age",
    measured: "2026-11-30",
    window: "Sep – Nov 2026",
    sample: "87 receivership liquidations with a bonus of $5 or more (Sep 42, Oct 17, Nov 28). A decoded sample, not a monthly total.",
    method: [
      "Own price push: a Pyth price update sent by the winning wallet before its liquidation.",
      "The slot was read for 52 of the 54 pushes; all 52 shared the liquidation's slot.",
      "Price age is block time minus the price's publish time, both in whole seconds.",
      "Bonus is the value seized minus the debt repaid.",
    ],
  },
  {
    id: "marginfi-race",
    title: "marginfi: tips, lost races",
    measured: "2026-11-28",
    window: "30 Aug – 28 Nov 2026",
    sample: "20,008 liquidation tries; 1,644 decoded, sampled per month, including 912 landed liquidations.",
    method: [
      "Tip: a transfer to a tip account of five known transaction relays.",
      "Lost race: a failed try with marginfi's HealthyAccount error, weighted by month.",
    ],
  },
  {
    id: "jlend-delay",
    title: "Jupiter Lend: delay, place in slot",
    measured: "2026-11-28",
    window: "1 Sep – 29 Nov 2026",
    sample: "1,441 liquidations with a reward of $10 or more (94% of the value). Re-computed on 30 Nov 2026 with the same result.",
    method: [
      "The trigger is the latest Chainlink price report among the feeds the vault reads.",
      "Delay is the slots between that report and the liquidation.",
      "Place in slot: transactions between the two in the same block (745 liquidations).",
      "Not measured: no report was found for the liquidation.",
    ],
  },
  {
    id: "jlend-stream",
    title: "Jupiter Lend: after the report, tried earlier, bot transactions",
    measured: "2026-12-03",
    window: "3 Dec 2026, 08:12–09:58 UTC (1.77 h)",
    sample: "281 price reports, 22 liquidations, 36,867 Jupiter Lend transactions from 191 wallets.",
    method: [
      "Read from one live transaction stream.",
      "A bot is a wallet with at least 5 failed Jupiter Lend transactions; 23 qualified.",
      "The winner is the first success by a bot within 2 slots of a report.",
      "Milliseconds are receive times on one clock, not chain time.",
    ],
  },
  {
    id: "slot",
    title: "Slot length",
    measured: "2026-12-03",
    window: "3 Dec 2026, 08:12–09:58 UTC",
    sample: "28,714 slots.",
    method: ["Time between the first data of consecutive slots, on one receiving clock; median."],
  },
  {
    id: "save",
    title: "Save: same slot, same transaction, price age, winners",
    measured: "2026-11-30",
    window: "Sep – Nov 2026",
    sample: "207 liquidations with $5 or more gross.",
    method: [
      "Own push: a Pyth price update by the winner, in the liquidation or earlier in its slot.",
      "Otherwise the delay runs from the last price write by any wallet.",
      "Price age as for marginfi, on the 132 pushes inside a liquidation.",
      "Profit is the bonus minus the winner's fees and tips.",
    ],
  },
  {
    id: "jupiter-perps",
    title: "Jupiter Perps: past liq. price, margin kept",
    measured: "2026-12-09",
    window: "9 Dec 2026",
    sample: "The 24 latest liquidations.",
    method: [
      "Read from the program's LiquidateFullPositionEvent.",
      "Margin kept: the liquidation fee the program kept, divided by size ÷ 500.",
      "Past liq. price is derived as (1 − margin kept) ÷ 500; it assumes 500× max leverage.",
    ],
  },
  {
    id: "gmtrade",
    title: "GMTrade: at or past, past liq. price",
    measured: "2026-12-08",
    window: "8 Dec 2026",
    sample: "The 300 latest liquidations from GMTrade's public indexer.",
    method: [
      "Each execution price was compared with the liq. price this app computes from the position and market accounts.",
      "The other 4 closed under the market-closed rule.",
    ],
  },
];

/** What could not be measured, said once. */
export const COULD_NOT_VERIFY: string[] = [
  "Time from a price to its liquidation in milliseconds on chain: Solana block times are whole seconds.",
  "Tries that never landed, such as lost bundles.",
  "Who runs each winning wallet. Wallets are counted, not named.",
];
