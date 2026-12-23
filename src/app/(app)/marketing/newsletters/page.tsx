import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listNewsletters } from "@/lib/mailing/newsletters";
import { listTemplates } from "@/lib/mailing/templates";
import { requireMember } from "@/lib/session";
import { NewNewsletter } from "./new-newsletter";
import { NewsletterStatus } from "./status";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("marketing.newsletters"))("title") };
}

export default async function NewslettersPage() {
  await requireMember();
  const [rows, all, t, th, format] = await Promise.all([listNewsletters(), listTemplates(), getTranslations("marketing.newsletters"), getTranslations("pageHeader"), getFormatter()]);
  const templates = all.filter((template) => template.kind === "marketing");
  return (
    <div className="grid max-w-work gap-8">
      <PageHeader title={t("title")} description={th("newsletters")} />
      {rows.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead className="hidden @lg:table-cell">{t("brand")}</TableHead>
              <TableHead>{t("status")}</TableHead>
              <TableHead className="hidden @md:table-cell">{t("when")}</TableHead>
              <TableHead className="hidden text-right @sm:table-cell">{t("sent")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <Link href={`/marketing/newsletters/${row.id}`} className="block max-w-60 truncate font-medium underline-offset-2 hover:underline">
                    {row.name}
                  </Link>
                </TableCell>
                <TableCell className="hidden text-sm @lg:table-cell">
                  <div className="max-w-40 truncate">{row.brand}</div>
                </TableCell>
                <TableCell>
                  <NewsletterStatus status={row.status} startsAt={row.startsAt} />
                </TableCell>
                <TableCell className="hidden text-sm text-text-secondary tabular-nums @md:table-cell">{row.startsAt ? format.dateTime(row.startsAt, { dateStyle: "short", timeStyle: "short" }) : "—"}</TableCell>
                <TableCell className="hidden text-right text-sm tabular-nums @sm:table-cell">{row.status === "draft" ? "—" : t("sentOf", { sent: row.sent, people: row.people })}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {templates.length > 0 ? (
        <NewNewsletter templates={templates.map(({ id, name, brand }) => ({ id, name, brand }))} />
      ) : (
        <EmptyState
          title={t("noTemplate")}
          description={t("noTemplateHelp")}
          action={
            <Link href="/marketing/templates" className={buttonVariants()}>
              {t("toTemplates")}
            </Link>
          }
        />
      )}
    </div>
  );
}
