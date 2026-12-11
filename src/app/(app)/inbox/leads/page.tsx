import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { CategoryBadge } from "@/components/category-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LEAD_STATUSES } from "@/db/schema";
import { withoutQueryValues } from "@/lib/db";
import { listLeads } from "@/lib/replies";
import { requireMember } from "@/lib/session";
import { LeadStatusSelect } from "./lead-status-select";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inbox.tabs"))("leads") };
}

export default async function LeadsPage({ searchParams }: PageProps<"/inbox/leads">) {
  await requireMember();
  const { status } = await searchParams;
  const chosen = LEAD_STATUSES.find((s) => s === status);
  const [leads, t, format] = await Promise.all([withoutQueryValues(listLeads(chosen)), getTranslations("inbox"), getFormatter()]);
  return (
    <div className="grid gap-4">
      <nav aria-label={t("leads.filter")} className="flex flex-wrap gap-2">
        {[undefined, ...LEAD_STATUSES].map((s) => (
          <Link
            key={s ?? "all"}
            href={s ? `/inbox/leads?status=${s}` : "/inbox/leads"}
            aria-current={s === chosen ? "page" : undefined}
            className="rounded-full border border-border px-3 py-1 text-sm transition-colors hover:bg-accent aria-[current=page]:border-brand-ink aria-[current=page]:bg-brand/15 aria-[current=page]:font-medium"
          >
            {s ? t(`leads.status.${s}`) : t("leads.all")}
          </Link>
        ))}
      </nav>
      <section aria-labelledby="leads-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="leads-title" className="text-base font-semibold">
          {t("leads.title", { count: leads.length })}
        </h2>
        {leads.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("leads.empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("leads.contact")}</TableHead>
                <TableHead>{t("leads.campaign")}</TableHead>
                <TableHead>{t("leads.lastReply")}</TableHead>
                <TableHead>{t("leadStatus")}</TableHead>
                <TableHead>{t("leads.since")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {leads.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="max-w-64">
                    <Link href={`/contacts/${l.id}`} className="block truncate font-medium underline-offset-2 hover:underline">
                      {[l.firstName, l.lastName].filter(Boolean).join(" ") || l.email}
                    </Link>
                    <div className="truncate text-xs text-muted-foreground">{[l.company, l.email].filter(Boolean).join(" · ")}</div>
                  </TableCell>
                  <TableCell className="max-w-48 truncate text-sm">{l.campaign ?? "—"}</TableCell>
                  <TableCell>{l.lastCategory ? <CategoryBadge category={l.lastCategory} /> : "—"}</TableCell>
                  <TableCell>
                    <LeadStatusSelect contactId={l.id} status={l.leadStatus ?? ""} label={t("leads.statusFor", { name: l.email })} />
                  </TableCell>
                  <TableCell className="text-sm text-text-secondary tabular-nums">{l.leadAt ? format.dateTime(l.leadAt, { dateStyle: "short" }) : ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
