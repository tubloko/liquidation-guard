// Dev-only story of the Waterline board with SYNTHETIC positions (no wallet is read): the three presets with
// real-looking rows, used for screenshots and for the re-deal frame measurement. Not part of the product: it
// answers 404 unless the server runs with DESIGN_PREVIEW=1.
//   /design/board?rows=20&technique=vt|flip
import { notFound } from "next/navigation";
import BoardStory from "@/components/board/BoardStory";

export const dynamic = "force-dynamic";
export const metadata = { title: "Design preview: board", robots: { index: false, follow: false } };

export default async function BoardStoryPage({ searchParams }: { searchParams: Promise<{ rows?: string; technique?: string }> }) {
  if (process.env.DESIGN_PREVIEW !== "1") notFound();
  const q = await searchParams;
  const rows = Math.max(0, Math.min(200, Math.round(Number(q.rows ?? 20)) || 0));
  return <BoardStory rows={rows} technique={q.technique === "flip" ? "flip" : q.technique === "vt" ? "vt" : undefined} />;
}
