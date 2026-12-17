import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

const rules = await nextConfig.headers!();
const headersFor = (path: string) => rules.filter((rule) => getPathMatch(rule.source)(path) !== false).flatMap((rule) => rule.headers);
const valuesOf = (path: string, key: string) => headersFor(path).filter((h) => h.key === key).map((h) => h.value);

describe("next.config headers", () => {
  it("gives route handlers a sandbox policy that nothing served there can escape", () => {
    for (const path of ["/api/media/1", "/api/stats/series", "/api/run/test"]) expect(valuesOf(path, "Content-Security-Policy")).toEqual(["default-src 'none'; frame-ancestors 'none'; sandbox"]);
  });

  it("keeps other paths (static files the proxy skips) out of frames", () => {
    for (const path of ["/_next/static/chunks/a.js", "/icon.svg", "/contacts"]) expect(valuesOf(path, "Content-Security-Policy")).toEqual(["frame-ancestors 'none'"]);
  });

  it("sends HSTS, nosniff and no framing everywhere, and no X-Powered-By", () => {
    for (const path of ["/", "/api/health", "/_next/static/a.js"]) {
      expect(valuesOf(path, "Strict-Transport-Security")).toEqual(["max-age=63072000; includeSubDomains"]);
      expect(valuesOf(path, "X-Content-Type-Options")).toEqual(["nosniff"]);
      expect(valuesOf(path, "X-Frame-Options")).toEqual(["DENY"]);
    }
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
