import { describe, expect, it } from "vitest";
import bs58 from "bs58";
import { b58 } from "../lib/data/b58";

describe("b58 (memcmp filter bytes)", () => {
  it("matches bs58 for every 1-byte and many 2-byte values", () => {
    for (let a = 0; a < 256; a++) {
      expect(b58([a])).toBe(bs58.encode(Uint8Array.from([a])));
      for (let c = 0; c < 256; c += 5) expect(b58([c, a])).toBe(bs58.encode(Uint8Array.from([c, a])));
    }
  });
});
