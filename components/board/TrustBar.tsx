// Under the page title: nothing while the map snapshot is fresh (its age is in the map card's header). Once it is
// stale or expired, ONE warning line that says the consequence in words (copy review 2026-12-08; the static
// read-only / no keys / open source chips moved to the "How this is computed" card and the footer).
import { WarnLine } from "@/components/ui/InfoPopover";
import { mapFreshness } from "@/lib/data/freshness";
import { fmtAge } from "@/lib/format";

export default function TrustBar({ mapGeneratedAt }: { mapGeneratedAt?: string }) {
  const f = mapFreshness(mapGeneratedAt, Date.now());
  if (f.ageMs === null || f.level === "fresh") return null;
  return (
    <WarnLine role="status" data-testid="map-age" data-level={f.level}>
      Map {fmtAge(f.ageMs)} old: open-interest numbers {f.level === "expired" ? "hidden" : "may be out of date"}
    </WarnLine>
  );
}
