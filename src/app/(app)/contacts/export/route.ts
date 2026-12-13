import { contactFilterQuery, isFiltered, parseContactFilter } from "@/lib/contact-filter";
import { toCsv } from "@/lib/contact-import";
import { exportContacts } from "@/lib/contacts";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";

export async function GET(request: Request) {
  const { user } = await requireMember();
  const filter = parseContactFilter(new URL(request.url).searchParams);
  const rows = await withoutQueryValues(exportContacts(filter, user.id));
  // Accountability for bulk personal data access (SR-207): who and how many, never the data (filter values can be names).
  console.info(`contacts export: member ${user.id}, ${rows.length - 1} rows${isFiltered(filter) ? `, filtered by ${[...contactFilterQuery({ ...filter, page: 1 }).keys()].join("+")}` : ""}`);
  return new Response(toCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="mailocean-contacts-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
