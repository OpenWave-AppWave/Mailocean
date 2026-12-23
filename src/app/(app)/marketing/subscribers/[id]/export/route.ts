import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { toCsv } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { allSubscribers, getMailingList } from "@/lib/mailing/subscribers";
import { allow } from "@/lib/rate-limit";

/** Everyone on the list with the proof of their consent. */
export async function GET(request: Request, { params }: RouteContext<"/marketing/subscribers/[id]/export">) {
  const user = await memberForRead(request);
  if (!user) return unauthorized();
  const id = z.uuid().safeParse((await params).id);
  if (!id.success || !(await getMailingList(id.data))) return new Response(null, { status: 404 });
  if (!allow(`contacts-export:${user.id}`, 10, 60 * 60_000)) return new Response(null, { status: 429 });
  const [rows, t] = await Promise.all([withoutQueryValues(allSubscribers(id.data)), getTranslations("marketing.subscribers")]);
  // Who and how many, never the data.
  console.info(`subscribers export: member ${user.id}, list ${id.data}, ${rows.length} rows`);
  const header = (["email", "firstName", "lastName", "status", "source", "consentAt", "consent", "confirmedAt", "unsubscribedAt"] as const).map((key) => t(`columns.${key}`));
  const body = rows.map((r) => [r.email, r.firstName, r.lastName, t(`statuses.${r.status === "unsubscribed" ? "unsubscribed" : r.gets ? "active" : "stopped"}`), t(`sources.${r.source}`, { name: r.originName ?? r.addedBy ?? "" }), r.consentAt.toISOString(), r.consentText, r.confirmedAt?.toISOString(), r.unsubscribedAt?.toISOString()]);
  return new Response(toCsv([header, ...body]), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="mailocean-subscribers-${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "no-store" },
  });
}
