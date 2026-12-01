// Design reference for the multi-wallet cockpit (sample data, not wired to the chain). Not part of the product:
// it answers 404 unless the server runs with DESIGN_PREVIEW=1 (used for screenshots and by the implementer).
import { notFound } from "next/navigation";
import MultiWalletPreview from "@/components/design/MultiWalletPreview";

export const dynamic = "force-dynamic";
export const metadata = { title: "Design preview: multi-wallet", robots: { index: false, follow: false } };

export default function DesignPage() {
  if (process.env.DESIGN_PREVIEW !== "1") notFound();
  return <MultiWalletPreview />;
}
