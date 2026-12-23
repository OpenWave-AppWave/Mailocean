import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { MAIL_STREAMS } from "@/db/schema";
import { listBrands } from "@/lib/mailing/brands";
import { requireMember } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("marketing.brands"))("title") };
}

export default async function BrandsPage() {
  await requireMember();
  const [brands, t, ts, th] = await Promise.all([listBrands(), getTranslations("marketing.brands"), getTranslations("marketing.senders"), getTranslations("pageHeader")]);
  const add = (
    <Link href="/marketing/brands/new" className={buttonVariants()}>
      {t("add")}
    </Link>
  );
  return (
    <div className="grid max-w-work gap-6">
      <PageHeader title={t("title")} description={th("brands")} actions={brands.length > 0 && add} />
      {brands.length === 0 ? (
        <EmptyState title={t("empty")} description={t("emptyHelp")} action={add} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("fields.name")}</TableHead>
              {MAIL_STREAMS.map((stream) => (
                <TableHead key={stream} className="hidden @lg:table-cell">
                  {ts(`${stream}.title`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {brands.map((b) => (
              <TableRow key={b.id}>
                <TableCell>
                  <Link href={`/marketing/brands/${b.id}`} className="block max-w-60 truncate font-medium underline-offset-2 hover:underline">
                    {b.name}
                  </Link>
                </TableCell>
                {MAIL_STREAMS.map((stream) => {
                  const sender = b.senders.find((s) => s.stream === stream);
                  return (
                    <TableCell key={stream} className="hidden text-sm @lg:table-cell">
                      {!sender ? <span className="text-text-secondary">{ts("none")}</span> : sender.status === "ok" ? <div className="max-w-60 truncate">{sender.fromEmail}</div> : <Badge variant="warning">{ts("broken")}</Badge>}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
