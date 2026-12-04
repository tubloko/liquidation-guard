// Waitlist contact parsing and the user-facing texts. No Node imports: shared by the page (client) and the API.
export const CONSENT_VERSION = "2026-12-04";
export const CONSENT_TEXT =
  "I agree that Liquidation Guard stores this Telegram username or e-mail address to tell me when Pro alerts open. Nothing else is stored with it, and I can delete it at any time.";
export const JOINED = "You are on the list. We will write once, when Pro alerts open.";
export const DELETED = "If this contact was on the list, it has been deleted.";
export const CONTACT_ERROR = "Enter an e-mail address or a Telegram username (5–32 letters, digits or _).";
/** Honeypot field (request body key and input name): a name no browser autofill or password manager recognises. */
export const HONEYPOT_FIELD = "x_hpt_7q";

export type ContactKind = "email" | "telegram";
export interface Contact { kind: ContactKind; value: string }

const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})*\.[a-z]{2,24}$/;
const TELEGRAM = /^(?:@|(?:https?:\/\/)?t\.me\/)?([a-z][a-z0-9_]{4,31})$/;

/** Normalises and validates an e-mail address or a Telegram username (@name, name or t.me/name). */
export function parseContact(raw: unknown): Contact | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (!s || s.length > 254) return null;
  if (s.indexOf("@") > 0) {
    if (!EMAIL.test(s) || s.includes("..")) return null;
    return { kind: "email", value: s };
  }
  const m = TELEGRAM.exec(s);
  if (!m || m[1].endsWith("_") || m[1].includes("__")) return null;
  return { kind: "telegram", value: `@${m[1]}` };
}
