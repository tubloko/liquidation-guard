// Dev-only story of the phone view with SYNTHETIC positions (no wallet is read): several perps and borrow positions,
// so the list under the top position can be seen and tapped. Not part of the product: it answers 404 unless the
// server runs with DESIGN_PREVIEW=1.
//   /design/phone[?alert=1]
import { notFound } from "next/navigation";
import PhoneStory from "@/components/phone/PhoneStory";

export const dynamic = "force-dynamic";
export const metadata = { title: "Design preview: phone view", robots: { index: false, follow: false } };

export default async function PhoneStoryPage({ searchParams }: { searchParams: Promise<{ alert?: string }> }) {
  if (process.env.DESIGN_PREVIEW !== "1") notFound();
  const q = await searchParams;
  return <PhoneStory alert={q.alert === "1"} />;
}
