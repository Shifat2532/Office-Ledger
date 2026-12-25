import type { NextConfig } from "next";

// Content-Security-Policy for the whole app. Everything is served from this
// origin (fonts are self-hosted, no CDNs). Next.js needs inline scripts/styles;
// the dev server additionally needs eval for hot reloading.
const isDev = process.env.NODE_ENV !== "production";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
  "frame-src 'self'",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Content-Security-Policy", value: csp },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // HTTPS only from now on (browsers ignore this on plain http, e.g. local development).
  // Behind Caddy the same value is also set there; on Render this is the only source.
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["@node-rs/argon2", "playwright-core", "exceljs"],
  // Fonts embedded into PDF reports are read from disk at runtime. generator-function / async-function (pulled in
  // by exceljs → unzipper) export "./require.mjs" under Node 22's "module-sync"
  // condition, which Next's file tracer does not follow — include them explicitly or
  // every route that loads exceljs fails in the standalone (Docker) build.
  outputFileTracingIncludes: {
    "/api/ledgers/[ledger]/reports/[kind]": ["./assets/fonts/**"],
    "/**": ["./node_modules/generator-function/**", "./node_modules/async-function/**"],
  },
  async headers() {
    // Report documents (preview iframe and browser print view) send their own, stricter
    // CSP and frame policy from the route. A config header would replace it, so for those
    // responses only the other security headers are added here.
    const reportDoc = { type: "query" as const, key: "format", value: "(html|print)" };
    const reportPath = "/api/ledgers/:ledger/reports/:kind";
    const withoutDocPolicy = securityHeaders.filter((h) => h.key !== "Content-Security-Policy" && h.key !== "X-Frame-Options");
    return [
      // Every path that is not a report document: full headers (unchanged).
      { source: "/:path((?!api/ledgers/[^/]+/reports/).*)", headers: securityHeaders },
      // Report route, non-document formats (json, pdf, xlsx): full headers (unchanged).
      { source: reportPath, headers: securityHeaders, missing: [reportDoc] },
      // Report route, html / print: route sets CSP + frame policy itself.
      { source: reportPath, headers: withoutDocPolicy, has: [reportDoc] },
    ];
  },
};

export default nextConfig;
