"use client";
import { useState } from "react";
import { useTransitionRouter } from "@/components/ui/RouteTransition";
import { isValidAddress } from "@/lib/jupiter/pdas";
import { ArrowRight, Search } from "@/components/ui/icons";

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
        const v = value.trim();
        if (!isValidAddress(v)) {
          setError(v ? "That is not a valid Solana address. Check for a missing or extra character." : "Paste a Solana wallet address first.");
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
          <input
            id="addr"
            className={`field num pl-10 text-sm ${lg ? "min-h-[52px] sm:text-[15px]" : ""}`}
            placeholder="Paste a Solana wallet address"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(null);
            }}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={!!error}
            aria-describedby={error ? "addr-error" : undefined}
          />
        </div>
        <button className={`btn btn-primary ${lg ? "btn-lg min-h-[52px]" : "btn-lg"}`} type="submit">
          Show positions <ArrowRight size={16} />
        </button>
      </div>
      {error && (
        <p id="addr-error" role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
