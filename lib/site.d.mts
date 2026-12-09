export const LEGACY_HOST: string;
export const LEGACY_SITE: string;
export const SITE_URL: string;
export function parseOrigin(raw: string | undefined | null): string | null;
export function siteOrigin(raw: string | undefined | null): string;
export function siteOrigins(raw: string | undefined | null): string[];
export function legacyHostRedirects(
  env: Record<string, string | undefined>,
): { source: string; has: { type: "host"; value: string }[]; destination: string; permanent: true }[];
