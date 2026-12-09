// The default alert lines per protocol, for the Alerts info popover (UI rule 4: method in the popover and on /method,
// never on the card). Numbers and reasons: lib/alerts/tiers.ts, docs/alerts.md.
import { ALERT_PROTOCOLS, DEFAULT_LINE, DEFAULT_WHY, PROTOCOL_LABEL } from "@/lib/alerts/tiers";

export default function AlertLines({ lead }: { lead?: string }) {
  return (
    <>
      {lead && <span className="block">{lead}</span>}
      <span className="block">Auto lines per protocol. Danger at half the line, Imminent at a quarter.</span>
      {ALERT_PROTOCOLS.map((p) => (
        <span key={p} className="block" data-protocol={p}>
          <b>
            {PROTOCOL_LABEL[p]} <span className="num">{Math.round(DEFAULT_LINE[p] * 100)}%</span>
          </b>{" "}
          · {DEFAULT_WHY[p]}
        </span>
      ))}
    </>
  );
}
