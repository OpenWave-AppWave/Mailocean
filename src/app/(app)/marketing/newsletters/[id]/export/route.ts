import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { toCsv } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { getNewsletter, newsletterResults } from "@/lib/mailing/newsletters";
import { allow } from "@/lib/rate-limit";

/** The numbers of a newsletter and of each of its links; nobody's address. */
export async function GET(request: Request, { params }: RouteContext<"/marketing/newsletters/[id]/export">) {
  const user = await memberForRead(request);
  if (!user) return unauthorized();
  const id = z.uuid().safeParse((await params).id);
  const row = id.success ? await getNewsletter(id.data) : null;
  if (!row || row.status === "draft") return new Response(null, { status: 404 });
  if (!allow(`contacts-export:${user.id}`, 10, 60 * 60_000)) return new Response(null, { status: 429 });
  const [{ totals, links, test }, t] = await Promise.all([withoutQueryValues(newsletterResults(row.id)), getTranslations("marketing.newsletters")]);
  const lines = [
    [t("name"), row.name],
    ...(["people", "sent", "clicked", "unsubscribed", "bounced", "complained", "skipped", "failed"] as const).map((key) => [t(`totals.${key}`), String(totals[key])]),
    ...(test && row.subjectB ? (["a", "b"] as const).flatMap((v) => [[`${t("test.subjects")}: ${v === "a" ? row.subject : row.subjectB}`, String(test[v].sent)], [t("totals.clicked"), String(test[v].clicked)]]) : []),
    ...links.map((link) => [`${t("link")}: ${link.url}`, String(link.clicked)]),
  ];
  return new Response(toCsv(lines), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="mailocean-newsletter-${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "no-store" },
  });
}
