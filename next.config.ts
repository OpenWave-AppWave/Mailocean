import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  output: "standalone",
  // Server Action arguments include mailbox passwords and API keys: never print them in development logs.
  logging: { serverFunctions: false },
  // Library uploads (feature 020): PDFs up to 2 MB plus multipart overhead.
  // The proxy keeps a copy of every body, also of strangers: no more than the largest one we take.
  experimental: { serverActions: { bodySizeLimit: "3mb" }, proxyClientMaxBodySize: "3mb" },
  poweredByHeader: false,
  // Library images are shown as they are: the optimizer would decode images for anybody who asks, also without a session.
  images: { unoptimized: true },
  async headers() {
    return [
      // Pages get a nonce-based Content-Security-Policy from src/proxy.ts; this covers what the proxy skips (static files).
      { source: "/((?!api/).*)", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] },
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
      {
        // API answers are data (JSON, library files): nothing served here may run code. A route's own header would lose to this one.
        source: "/api/:path*",
        headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'; sandbox" }],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withNextIntl(nextConfig);
