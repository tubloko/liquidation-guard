// EIP-712 field lists of two user-signed actions the app does not send, used only to replay the official SDK's
// published test vectors (test/hyperliquidSigning.test.ts).
import type { TypedField } from "../lib/hyperliquid/act/sign";

export const USD_SEND_FIELDS: TypedField[] = [
  { name: "hyperliquidChain", type: "string" },
  { name: "destination", type: "string" },
  { name: "amount", type: "string" },
  { name: "time", type: "uint64" },
];
export const WITHDRAW_FIELDS = USD_SEND_FIELDS;
