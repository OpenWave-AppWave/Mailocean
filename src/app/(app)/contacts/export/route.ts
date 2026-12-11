import { z } from "zod";
import { toCsv } from "@/lib/contact-import";
import { exportContacts } from "@/lib/contacts";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";

export async function GET(request: Request) {
  const { user } = await requireMember();
  const list = z.uuid().safeParse(new URL(request.url).searchParams.get("list"));
  const rows = await withoutQueryValues(exportContacts(list.success ? list.data : undefined));
  // Accountability for bulk personal data access (SR-207): who and how many, never the data.
  console.info(`contacts export: member ${user.id}, ${rows.length - 1} rows${list.success ? `, list ${list.data}` : ""}`);
  return new Response(toCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="mailocean-contacts-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
