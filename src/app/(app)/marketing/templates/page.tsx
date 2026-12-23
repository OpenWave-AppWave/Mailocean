import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listBrands } from "@/lib/mailing/brands";
import { listTemplates, renderBrand } from "@/lib/mailing/templates";
import { requireMember } from "@/lib/session";
import { Gallery } from "./gallery";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("marketing.templates"))("title") };
}

export default async function TemplatesPage() {
  await requireMember();
  const [templates, all, t, th, format] = await Promise.all([listTemplates(), listBrands(), getTranslations("marketing.templates"), getTranslations("pageHeader"), getFormatter()]);
  const brands = (await Promise.all(all.map(async ({ id }) => ({ id, look: await renderBrand(id) })))).flatMap(({ id, look }) => (look ? [{ id, ...look }] : []));
  return (
    <div className="grid max-w-work gap-10">
      <PageHeader title={t("title")} description={th("templates")} />
      {templates.length > 0 && (
        <section aria-labelledby="own-title" className="grid gap-3">
          <h2 id="own-title" className="text-base font-medium">
            {t("own")}
          </h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("fields.name")}</TableHead>
                <TableHead className="hidden @md:table-cell">{t("brand")}</TableHead>
                <TableHead className="hidden @lg:table-cell">{t("kind")}</TableHead>
                <TableHead className="hidden @xl:table-cell">{t("changed")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {templates.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <Link href={`/marketing/templates/${row.id}`} className="block max-w-60 truncate font-medium underline-offset-2 hover:underline">
                      {row.name}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden text-sm @md:table-cell">
                    <div className="max-w-40 truncate">{row.brand}</div>
                  </TableCell>
                  <TableCell className="hidden text-sm text-text-secondary @lg:table-cell">{t(`kinds.${row.kind}`)}</TableCell>
                  <TableCell className="hidden text-sm text-text-secondary tabular-nums @xl:table-cell">{format.dateTime(row.updatedAt, { dateStyle: "short", timeStyle: "short" })}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
      {brands.length > 0 ? (
        <Gallery brands={brands} />
      ) : (
        <EmptyState
          title={t("noBrand")}
          description={t("noBrandHelp")}
          action={
            <Link href="/marketing/brands/new" className={buttonVariants()}>
              {t("addBrand")}
            </Link>
          }
        />
      )}
    </div>
  );
}
