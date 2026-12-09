import { cspHeader } from "./lib/security/csp.mjs";
import { legacyHostRedirects } from "./lib/site.mjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Legacy host -> new domain, OFF unless REDIRECT_OLD_HOST_TO is set at build time (lib/site.mjs).
  async redirects() {
    return legacyHostRedirects(process.env);
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: cspHeader(process.env.NODE_ENV !== "production", [process.env.NEXT_PUBLIC_DATA_BASE_URL]) },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
        ],
      },
    ];
  },
};
export default nextConfig;
