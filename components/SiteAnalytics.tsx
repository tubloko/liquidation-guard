"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";
import { trackPage } from "@/lib/metrics/client";
import { routeBucket } from "@/lib/metrics/shared";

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

// Our own usage counts (lib/metrics): one page view per route change, sent as its route bucket only ("/w", "/map").
function PageCounter() {
  const path = usePathname() ?? "/";
  // The path is the dependency (each navigation counts once); only its bucket is sent.
  useEffect(() => trackPage(routeBucket(path)), [path]);
  return null;
}

export default function SiteAnalytics() {
  return (
    <>
      <Analytics beforeSend={beforeSend} />
      <PageCounter />
    </>
  );
}
