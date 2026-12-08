import { cspHeader } from "./lib/security/csp.mjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Waterline M7 route morph: React starts a view transition for route navigations (also back / forward) around
  // <RouteTransition> in app/layout.tsx. Experimental flag (SPEC R3): browsers without the API, and reduced motion,
  // get the plain instant swap, which is the same code path.
  experimental: { viewTransition: true },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: cspHeader(process.env.NODE_ENV !== "production") },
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
