"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { isValidAddress } from "@/lib/jupiter/pdas";

export default function AddressInput({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  return (
    <form
      className="flex w-full flex-col gap-2 sm:flex-row"
      onSubmit={(e) => {
        e.preventDefault();
        const v = value.trim();
        if (!isValidAddress(v)) {
          setError("Not a valid Solana address.");
          return;
        }
        setError(null);
        router.push(`/w/${v}`);
      }}
    >
      <label className="sr-only" htmlFor="addr">
        Wallet address
      </label>
      <input
        id="addr"
        className="num min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
        placeholder="Paste a Solana wallet address"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={!!error}
        aria-describedby={error ? "addr-error" : undefined}
      />
      <button className="rounded border border-[var(--border)] px-4 py-2 text-sm font-medium hover:bg-[var(--surface)]" type="submit">
        Show positions
      </button>
      {error && (
        <p id="addr-error" className="text-sm text-[var(--liquidated)] sm:basis-full">
          {error}
        </p>
      )}
    </form>
  );
}
