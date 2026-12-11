import { withoutQueryValues } from "@/lib/db";
import { unsubscribe } from "@/lib/sending";

/** RFC 8058 one-click unsubscribe: mail providers POST here from the List-Unsubscribe header. */
export async function POST(_request: Request, { params }: RouteContext<"/api/unsubscribe/[token]">) {
  const { token } = await params;
  const result = await withoutQueryValues(unsubscribe(token));
  return new Response(null, { status: result.ok ? 200 : 404, headers: { "Cache-Control": "no-store" } });
}
