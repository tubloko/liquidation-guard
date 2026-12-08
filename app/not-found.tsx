import Link from "next/link";
import AddressInput from "@/components/wallet/AddressInput";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-start gap-4 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">Page not found.</h1>
      <AddressInput />
      <Link href="/map/SOL" className="btn">
        Open the map
      </Link>
    </div>
  );
}
