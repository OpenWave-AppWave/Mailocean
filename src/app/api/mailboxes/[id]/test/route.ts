import { revalidatePath } from "next/cache";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { checkMailbox } from "@/lib/mailboxes";
import { allow } from "@/lib/rate-limit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "Test now": up to 20 s per protocol, so it runs outside the Server Action queue. */
export async function POST(request: Request, { params }: RouteContext<"/api/mailboxes/[id]/test">) {
  const user = await memberForRequest(request);
  if (!user) return unauthorized();
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ ok: false, error: "not_found" });
  // Each connection test counts; 10 per member per minute keeps the app from being used as a scanner.
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return Response.json({ ok: false, error: "rate_limited" });
  const result = await checkMailbox(id);
  revalidatePath("/", "layout");
  return Response.json(result);
}
