import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config, proxy } from "./proxy";

const SESSION = { cookie: "better-auth.session_token=abc.def" };
const request = (path: string, headers: Record<string, string> = SESSION) => new NextRequest(`http://localhost:3000${path}`, { headers });
const policyOf = (path: string) => proxy(request(path)).headers.get("content-security-policy") ?? "";
const directive = (policy: string, name: string) => policy.split("; ").find((d) => d === name || d.startsWith(`${name} `));

afterEach(() => vi.unstubAllEnvs());

describe("proxy Content-Security-Policy", () => {
  it("gives every page a policy with a fresh nonce that Next.js and the layout receive", () => {
    vi.stubEnv("NODE_ENV", "production");
    const nonces = ["/", "/sign-in", "/contacts/1"].map((path) => {
      const response = proxy(request(path));
      const policy = response.headers.get("content-security-policy") ?? "";
      const nonce = response.headers.get("x-middleware-request-x-nonce") ?? "";
      expect(nonce).toMatch(/^[A-Za-z0-9+/=]{20,}$/);
      expect(directive(policy, "script-src")).toBe(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
      expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
      for (const d of ["default-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'", "connect-src 'self'"]) expect(policy).toContain(d);
      return nonce;
    });
    expect(new Set(nonces).size).toBe(3);
  });

  it("allows eval in development only and never inline scripts", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(directive(policyOf("/"), "script-src")).toMatch(/'strict-dynamic' 'unsafe-eval'$/);
    vi.stubEnv("NODE_ENV", "production");
    expect(policyOf("/")).not.toContain("unsafe-eval");
    expect(directive(policyOf("/"), "script-src")).not.toContain("unsafe-inline");
  });

  it("upgrades insecure requests only behind https", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://mailocean.example");
    expect(directive(policyOf("/"), "upgrade-insecure-requests")).toBeDefined();
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    expect(directive(policyOf("/"), "upgrade-insecure-requests")).toBeUndefined();
  });

  it("leaves route handlers to next.config.ts and still refuses signed-out requests", () => {
    expect(proxy(request("/api/media/1")).headers.get("content-security-policy")).toBeNull();
    expect(proxy(request("/api/media/1", {})).status).toBe(401);
    expect(proxy(request("/api/health", {})).status).toBe(200);
    expect(proxy(request("/i/0b9f6a52", {})).status).toBe(200);
    expect(proxy(request("/i/0b9f6a52/x", {})).status).toBe(307);
    for (const path of ["/s/0b9f6a52", "/s/0b9f6a52/join", "/s/confirm/abc"]) expect(proxy(request(path, {})).status, path).toBe(200);
    for (const path of ["/s", "/s/0b9f6a52/people", "/s/confirm/abc/x"]) expect(proxy(request(path, {})).status, path).toBe(307);
    expect(proxy(request("/contacts/1", {})).headers.get("location")).toBe("http://localhost:3000/sign-in?next=%2Fcontacts%2F1");
    expect(proxy(request("/u/token", {})).headers.get("content-security-policy")).toContain("base-uri 'none'");
  });

  it("skips only the listed static files, not page URLs that look like files", () => {
    const matches = getPathMatch(config.matcher[0]);
    for (const path of ["/_next/static/chunks/a.js", "/favicon.ico", "/icon.svg", "/apple-icon.png", "/robots.txt", "/integrations/logo.svg", "/api/v1/contacts", "/api/mcp", "/api/auth/sign-in/email", "/.well-known/oauth-protected-resource/api/mcp"]) expect(matches(path)).toBe(false);
    for (const path of ["/", "/contacts", "/contacts/report.png", "/api/media/1", "/api/v1", "/api/v10/x", "/api/mcp/x", "/api/authentic", "/.well-known/other", "/u/a.txt"]) expect(matches(path)).not.toBe(false);
  });
});
