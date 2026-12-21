import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listSequenceTemplates } from "@/lib/campaigns";
import { requireMember } from "@/lib/session";
import { DeleteTemplate } from "./delete-template";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("campaigns.templates"))("title") };
}

export default async function TemplatesPage() {
  await requireMember();
  const [templates, t, format] = await Promise.all([listSequenceTemplates(), getTranslations("campaigns.templates"), getFormatter()]);
  return (
    <section aria-labelledby="templates" className="grid max-w-work gap-3">
      <h2 id="templates" className="text-base font-medium">
        {t("title")}
      </h2>
      {templates.length === 0 ? (
        <EmptyState title={t("empty")} headingLevel={3} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.name")}</TableHead>
              <TableHead className="hidden text-right @md:table-cell">{t("columns.steps")}</TableHead>
              <TableHead className="hidden @xl:table-cell">{t("columns.createdBy")}</TableHead>
              <TableHead className="hidden @lg:table-cell">{t("columns.createdAt")}</TableHead>
              <TableHead>
                <span className="sr-only">{t("columns.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {templates.map((tpl) => (
              <TableRow key={tpl.id}>
                <TableCell className="font-medium">
                  <div className="max-w-58 truncate">{tpl.name}</div>
                </TableCell>
                <TableCell className="hidden text-right tabular-nums @md:table-cell">{tpl.steps}</TableCell>
                <TableCell className="hidden text-sm text-text-secondary @xl:table-cell">
                  <div className="max-w-42 truncate">{tpl.createdBy ?? "—"}</div>
                </TableCell>
                <TableCell className="hidden text-sm text-text-secondary tabular-nums @lg:table-cell">{format.dateTime(tpl.createdAt, { dateStyle: "medium" })}</TableCell>
                <TableCell className="text-right">
                  <DeleteTemplate id={tpl.id} name={tpl.name} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
