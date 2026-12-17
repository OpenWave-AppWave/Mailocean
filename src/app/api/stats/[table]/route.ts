import { getTranslations } from "next-intl/server";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { toCsv } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { campaignTable, mailboxTable, memberTable, SEGMENTS, segmentTable, series, statsRange, variantStats } from "@/lib/stats";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABLES = ["series", "campaigns", "mailboxes", "variants", "members", "segments"] as const;
const text = (value: string | number | null | undefined) => (value === null || value === undefined ? "" : String(value));

/** CSV of one statistics table, for the same scope and period as the page (query string). Members only. */
export async function GET(request: Request, { params }: RouteContext<"/api/stats/[table]">) {
  const user = await memberForRead(request);
  if (!user) return unauthorized();
  const { table } = await params;
  if (!(TABLES as readonly string[]).includes(table)) return new Response(null, { status: 404 });
  // Each export runs the table's queries over up to a year: a budget per member.
  if (!allow(`stats-export:${user.id}`, 20, 60_000)) return new Response(null, { status: 429 });
  const query = new URL(request.url).searchParams;
  const campaignId = UUID.test(query.get("campaign") ?? "") ? (query.get("campaign") as string) : undefined;
  const mailboxId = UUID.test(query.get("mailbox") ?? "") ? (query.get("mailbox") as string) : undefined;
  const scope = { campaignId, mailboxId };
  const range = statsRange({ days: query.get("days") ?? undefined, from: query.get("from") ?? undefined, to: query.get("to") ?? undefined });
  const t = await getTranslations("stats.csv");
  let rows: (string | null)[][];
  if (table === "series") rows = [[t("bucket"), t("sent"), t("replied"), t("bounced")], ...(await withoutQueryValues(series(scope, range))).map((p) => [p.bucket, p.sent, p.replied, p.bounced].map(text))];
  else if (table === "campaigns")
    rows = [
      [t("campaign"), t("sent"), t("contacted"), t("replied"), t("positive"), t("bounced")],
      ...(await withoutQueryValues(campaignTable(scope, range))).map((c) => [c.name, c.sent, c.contacted, c.replied, c.positive, c.bounced].map(text)),
    ];
  else if (table === "mailboxes")
    rows = [
      [t("mailbox"), t("sent"), t("replied"), t("bounced"), t("warmupInbox"), t("warmupSpam"), t("warmupMissing")],
      ...(await withoutQueryValues(mailboxTable(scope, range))).map((m) => [m.email, m.sent, m.replied, m.bounced, m.warmup?.inbox, m.warmup?.spam, m.warmup?.missing].map(text)),
    ];
  else if (table === "variants")
    rows = [
      [t("step"), t("variant"), t("sent"), t("replied"), t("positive"), t("winner")],
      ...(campaignId ? await withoutQueryValues(variantStats(campaignId, range)) : []).map((v) => [v.step + 1, String.fromCharCode(65 + v.position), v.sent, v.replied, v.positive, v.winner ? 1 : 0].map(text)),
    ];
  else if (table === "members")
    rows = [
      [t("member"), t("sent"), t("contacted"), t("replied"), t("positive"), t("answers"), t("won"), t("wonValue")],
      ...(await withoutQueryValues(memberTable(scope, range))).map((m) => [m.name, m.sent, m.contacted, m.replied, m.positive, m.answers, m.won, m.wonValue].map(text)),
    ];
  else {
    rows = [[t("segment"), t("value"), t("contacted"), t("replied"), t("positive")]];
    for (const s of SEGMENTS) for (const g of await withoutQueryValues(segmentTable(scope, range, s))) rows.push([s, g.value ?? t("other"), ...[g.contacted, g.replied, g.positive].map(text)]);
  }
  const name = `mailocean-${table}-${range.buckets[0]}-${range.buckets.at(-1)}.csv`;
  return new Response(toCsv(rows), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store" },
  });
}
