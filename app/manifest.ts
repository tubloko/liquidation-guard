// Web app manifest: name and icons only (no service worker, no offline mode). Icons from the Krok Labs brand assets:
// full-bleed dark square, mark inside the central 56 %, so the same file is safe for maskable crops.
import type { MetadataRoute } from "next";
import { BRAND, CHAINS_LINE, TAGLINE } from "@/lib/brand/name";

export default function manifest(): MetadataRoute.Manifest {
  const icon = (size: number, purpose: "any" | "maskable") => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: "image/png", purpose });
  return {
    name: BRAND,
    short_name: BRAND,
    description: `${TAGLINE}. ${CHAINS_LINE}.`,
    start_url: "/",
    display: "standalone",
    background_color: "#07090c",
    theme_color: "#07090c",
    icons: [icon(192, "any"), icon(512, "any"), icon(192, "maskable"), icon(512, "maskable")],
  };
}
