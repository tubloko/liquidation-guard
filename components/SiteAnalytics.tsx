"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";

// Vercel Web Analytics counts page views without cookies. Wallet addresses must never reach it:
// /w/<address> is reported as /w/[address], and the query string and hash are dropped everywhere.
export function redactAnalyticsUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.search = "";
    url.hash = "";
    url.pathname = url.pathname.replace(/^\/w\/[^/]+/, "/w/[address]");
    return url.toString();
  } catch {
    return raw;
  }
}

function beforeSend(event: BeforeSendEvent): BeforeSendEvent {
  return { ...event, url: redactAnalyticsUrl(event.url) };
}

export default function SiteAnalytics() {
  return <Analytics beforeSend={beforeSend} />;
}
