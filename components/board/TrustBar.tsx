// The non-hideable chip bar under the page title: read-only · no keys · computed from chain · open source · map
// snapshot age (with a warning once it is older than the collector's cadence allows for).
import { Alert, Clock, Code, Layers, Lock, Shield } from "@/components/ui/icons";
import { mapFreshness } from "@/lib/data/freshness";
import { fmtAge } from "@/lib/format";

export default function TrustBar({ mapGeneratedAt }: { mapGeneratedAt?: string }) {
  const f = mapFreshness(mapGeneratedAt, Date.now());
  return (
    <ul className="trustbar" aria-label="Trust signals">
      <li className="chip"><Lock size={13} /> Read-only</li>
      <li className="chip"><Shield size={13} /> No keys</li>
      <li className="chip"><Layers size={13} /> Computed from chain</li>
      <li className="chip"><Code size={13} /> Open source</li>
      {f.ageMs !== null && (
        <li
          className="chip"
          data-level={f.level === "fresh" ? undefined : "watch"}
          title={f.level === "expired" ? "Too old to compare with the live price: the open-interest numbers are hidden. The collector is a GitHub schedule, which can run late." : f.level === "stale" ? "The open-interest numbers may be out of date. The collector is a GitHub schedule, which can run late." : "Age of the market map snapshot"}
        >
          {f.level === "fresh" ? <Clock size={13} className="!text-muted" /> : <Alert size={13} className="!text-watch" />}
          <span className={f.level === "fresh" ? "" : "lvl-text"}>
            Map {fmtAge(f.ageMs)} old{f.level === "expired" ? " · hidden" : ""}
          </span>
        </li>
      )}
    </ul>
  );
}
