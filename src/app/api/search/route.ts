import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { searchAll, searchQuery } from "./search";

const PRIVATE = { "Cache-Control": "private, no-store" };

/** Command palette search over contacts, campaigns and mailboxes (`?q=`). Members only, same origin. */
export async function GET(request: Request) {
  const user = await memberForRequest(request);
  if (!user) return unauthorized();
  // The palette searches as the member types (debounced): a budget per member.
  if (!allow(`search:${user.id}`, 60, 60_000)) return Response.json({ ok: false, error: "rate_limited" }, { status: 429, headers: PRIVATE });
  const q = searchQuery.safeParse(new URL(request.url).searchParams.get("q") ?? "");
  if (!q.success) return Response.json({ ok: false, error: "invalid_input" }, { status: 400, headers: PRIVATE });
  return Response.json({ ok: true, ...(await withoutQueryValues(searchAll(q.data))) }, { headers: PRIVATE });
}
