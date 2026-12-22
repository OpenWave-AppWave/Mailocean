import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { withoutQueryValues } from "@/lib/db";
import { completeSignIn, openPending, type PendingSignIn, pendingCookie } from "@/lib/microsoft-signin";
import { requireMember } from "@/lib/session";

// Microsoft sends the member back here after "Connect with Microsoft" (redirect URI of the Entra app).
export async function GET(request: Request) {
  const { user, session } = await requireMember();
  const params = new URL(request.url).searchParams;
  const state = params.get("state") ?? "";
  // Only a state we could have made names a cookie: anything else would be written into Set-Cookie as is.
  const valid = /^[A-Za-z0-9_-]{32}$/.test(state);
  const store = await cookies();
  const pending = valid ? openPending(store.get(pendingCookie(state))?.value, state) : null;
  // One use only: the cookie goes whatever happens next.
  if (valid) store.delete({ name: pendingCookie(state), path: "/api/microsoft" });
  if (!pending) return finish(null, { ok: false, error: "microsoft_signin_expired" });
  const code = params.get("code");
  if (!code) return finish(pending, { ok: false, error: params.get("error") === "access_denied" ? "microsoft_denied" : "oauth_failed" });
  return finish(pending, await withoutQueryValues(completeSignIn({ id: user.id, sessionId: session.id }, pending, code)));
}

function finish(pending: PendingSignIn | null, result: { ok: true; mailboxId: string } | { ok: false; error: string }) {
  const status = result.ok ? "ok" : result.error;
  let path: string;
  if (pending?.mode === "popup") path = `/mailboxes/microsoft-done?${new URLSearchParams({ status, email: pending.email })}`;
  else if (pending?.mode === "reconnect" && pending.mailboxId) path = `/mailboxes/${pending.mailboxId}?microsoft=${status}`;
  else if (result.ok) path = `/mailboxes/${result.mailboxId}?microsoft=ok`;
  else path = `/mailboxes/new?${new URLSearchParams({ microsoft: status, ...(pending && { email: pending.email }) })}`;
  return NextResponse.redirect(new URL(path, process.env.BETTER_AUTH_URL));
}
