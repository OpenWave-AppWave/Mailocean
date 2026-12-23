import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

const PUBLIC_PATHS = [/^\/sign-in$/, /^\/forgot-password$/, /^\/reset-password\/[^/]+$/, /^\/invite\/[^/]+$/, /^\/oauth\/error$/, /^\/api\/health$/, /^\/u\/[^/]+$/, /^\/i\/[^/]+$/, /^\/c\/[^/]+$/, /^\/s\/[^/]+$/, /^\/s\/[^/]+\/join$/, /^\/s\/confirm\/[^/]+$/, /^\/api\/unsubscribe\/[^/]+$/];

// Leaflet and Radix set inline styles, so styles cannot be nonce-only. Map tiles come from OpenStreetMap.
function contentSecurityPolicy(nonce: string) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://tile.openstreetmap.org",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Not on a plain-http local stack, where it would send every asset to https.
    ...(process.env.BETTER_AUTH_URL?.startsWith("https:") ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (!PUBLIC_PATHS.some((path) => path.test(pathname)) && !getSessionCookie(request)) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const signIn = new URL("/sign-in", request.url);
    if (pathname !== "/") signIn.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(signIn);
  }

  // Lets server-side checks send an expired session back to the page it asked for.
  const forwarded = new Headers(request.headers);
  forwarded.set("x-pathname", `${pathname}${search}`);
  // API answers get their policy from next.config.ts (media keeps its sandbox).
  if (pathname.startsWith("/api/")) return NextResponse.next({ request: { headers: forwarded } });

  // Next.js reads the nonce from the request's policy and puts it on its own scripts.
  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce);
  forwarded.set("x-nonce", nonce);
  forwarded.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  // Only real static files skip the proxy: a page URL ending in ".png" must still get the CSP. api/v1/, api/mcp and
  // api/auth/ limit the raw body and check who asks themselves; the proxy would keep up to 10 MB of it first. .well-known/oauth-*: public documents.
  matcher: ["/((?!_next/|\\.well-known/oauth-|api/auth/|api/v1/|api/mcp$|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|robots\\.txt$|integrations/).*)"],
};
