import Link from "next/link";
import AddressInput from "@/components/wallet/AddressInput";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-start gap-4 py-16">
      <p className="eyebrow">404</p>
      <h1 className="text-3xl font-semibold tracking-tight">There is nothing at this address.</h1>
      <p className="text-muted">Look up a wallet instead, or open the market liquidation map.</p>
      <AddressInput />
      <Link href="/map/SOL" className="btn">
        Open the liquidation map
      </Link>
    </div>
  );
}
