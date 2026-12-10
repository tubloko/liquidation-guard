// Feedback: the parts shared by the dialog (client) and the API (lib/feedback/feedback.ts). No Node imports.
//
// What a submission carries (and nothing else): the message, up to four quick tags, an optional contact, the page
// (as "/w/[address]" unless the sender ticks "Attach the wallet on this page"), the theme, a viewport bucket
// (phone · tablet · desktop) and a coarse browser family (Chrome · Safari · Firefox · Edge · other, to reproduce
// bugs). The server adds the app commit. No IP address, no user-agent string, no cookies.
import type { Theme } from "@/lib/ui/theme";

export const MIN_MESSAGE = 5;
export const MAX_MESSAGE = 2000;
export const MAX_CONTACT = 254;
export const MAX_PAGE = 120;
export const MAX_BODY_BYTES = 8192;
/** Honeypot field (request body key and input name); a name no autofill recognises. */
export const FEEDBACK_HONEYPOT = "x_hpt_fb2";

export const TAGS = [
  { id: "bug", label: "Bug" },
  { id: "missing", label: "Missing feature" },
  { id: "confusing", label: "Confusing" },
  { id: "like", label: "Like it" },
] as const;
export type TagId = (typeof TAGS)[number]["id"];
export const TAG_IDS: readonly string[] = TAGS.map((t) => t.id);

export const VIEWPORTS = ["phone", "tablet", "desktop"] as const;
export type Viewport = (typeof VIEWPORTS)[number];
export const BROWSERS = ["chrome", "safari", "firefox", "edge", "other"] as const;
export type Browser = (typeof BROWSERS)[number];

export interface FeedbackPayload {
  message: string;
  tags: TagId[];
  contact?: string;
  page: string;
  attachWallet: boolean;
  theme?: Theme;
  viewport?: Viewport;
  browser?: Browser;
  [FEEDBACK_HONEYPOT]?: string;
}

/** Error codes of POST /api/feedback (the `code` field of a failed answer). */
export type FeedbackCode = "invalid" | "origin" | "too_large" | "rate_limited" | "busy" | "unconfigured" | "failed";

/** A cockpit page ("/w/<address>…") as "/w/[address]…"; the query string and hash are always dropped. */
export function redactPath(path: string): string {
  const p = path.split(/[?#]/, 1)[0] || "/";
  return p.replace(/^\/w\/[^/]+/, "/w/[address]");
}

/** True on a cockpit page (the only place the "Attach the wallet" box is offered). */
export const isWalletPage = (path: string) => /^\/w\/[^/?#]+/.test(path);

export function viewportBucket(width: number): Viewport {
  return width < 640 ? "phone" : width < 1024 ? "tablet" : "desktop";
}

/** A coarse browser family from a user-agent string; only the family is sent, never the string. */
export function browserFamily(ua: string): Browser {
  if (/\bEdg(e|A|iOS)?\//.test(ua)) return "edge";
  if (/\b(Firefox|FxiOS)\//.test(ua)) return "firefox";
  if (/\b(Chrome|CriOS|Chromium)\//.test(ua)) return "chrome";
  if (/\bSafari\//.test(ua) && /\bVersion\//.test(ua)) return "safari";
  return "other";
}
