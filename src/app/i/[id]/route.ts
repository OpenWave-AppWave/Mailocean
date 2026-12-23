import { withoutQueryValues } from "@/lib/db";
import { getPublicImage } from "@/lib/media";
import { allow, clientIp } from "@/lib/rate-limit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A picture of a brand's mail, for its readers: no session. Only images placed in such mail; the rest of the library
 * answers as if it did not exist. Mail services fetch for many readers from one address, hence the high limit.
 */
export async function GET(request: Request, { params }: RouteContext<"/i/[id]">) {
  const { id } = await params;
  if (!allow(`mail-image:${clientIp(request.headers)}`, 600, 60_000)) return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
  const file = UUID.test(id) ? await withoutQueryValues(getPublicImage(id)) : null;
  if (!file) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(file.data), {
    // A picture never changes under its address, so nobody has to ask twice.
    headers: { "Content-Type": file.contentType, "Cache-Control": "public, max-age=31536000, immutable", "Cross-Origin-Resource-Policy": "cross-origin" },
  });
}
