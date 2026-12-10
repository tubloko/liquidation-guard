"use client";
import { useState } from "react";
import { useTransitionRouter } from "@/components/ui/RouteTransition";
import { isValidAddress } from "@kroklabs/core/jupiter/pdas";
import { isEvmAddress, normalizeAddress } from "@/lib/address";
import { ArrowRight, Search } from "@/components/ui/icons";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/primitives";

export default function AddressInput({ initial = "", size = "md" }: { initial?: string; size?: "md" | "lg" }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const router = useTransitionRouter();
  const lg = size === "lg";
  return (
    <form
      className="flex w-full flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        // A Solana wallet, or a Hyperliquid account (0x…, any letter case; kept lowercase).
        const v = normalizeAddress(value);
        if (!isValidAddress(v) && !isEvmAddress(v)) {
          setError(v ? "Not a valid Solana or Hyperliquid address." : "Paste an address first.");
          return;
        }
        setError(null);
        router.push(`/w/${v}`);
      }}
    >
      <label className="sr-only" htmlFor="addr">
        Wallet address
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
          <Field
            id="addr"
            className={`num pl-10 text-[13px] ${lg ? "min-h-[52px] sm:text-[15px]" : ""}`}
            placeholder="Paste a Solana or Hyperliquid address"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(null);
            }}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            invalid={!!error}
            aria-describedby={error ? "addr-error" : undefined}
          />
        </div>
        <Button variant="primary" size="lg" className={lg ? "min-h-[52px]" : undefined} type="submit">
          Show positions <ArrowRight size={16} />
        </Button>
      </div>
      {error && (
        <p id="addr-error" role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
