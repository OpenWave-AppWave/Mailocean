import { after } from "next/server";
import { withoutQueryValues } from "@/lib/db";
import { linkOf, recordClick } from "@/lib/mailing/clicks";
import { allow, clientIp } from "@/lib/rate-limit";

const go = (url: string | undefined) => new Response(null, url ? { status: 302, headers: { Location: url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } } : { status: 404, headers: { "Cache-Control": "no-store" } });

/** A link of a newsletter: on to the address stored with it. Nothing about the visitor is kept. */
export async function GET(request: Request, { params }: RouteContext<"/c/[token]">) {
  const link = await withoutQueryValues(linkOf((await params).token));
  // Whoever opens very many still gets where they want; it only counts no more.
  if (link && allow(`mail-click:${clientIp(request.headers)}`, 120, 60_000)) after(() => withoutQueryValues(recordClick(link)));
  return go(link?.url);
}

/** Programs that only look where a link leads: no click. */
export async function HEAD(_request: Request, { params }: RouteContext<"/c/[token]">) {
  return go((await withoutQueryValues(linkOf((await params).token)))?.url);
}
