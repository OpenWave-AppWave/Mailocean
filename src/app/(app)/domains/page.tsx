import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listDomains } from "@/lib/mailboxes";
import { requireMember } from "@/lib/session";
import { DnsSummary } from "./dns-summary";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("domains"))("title") };
}

export default async function DomainsPage() {
  const [, domains, t, format] = await Promise.all([requireMember(), listDomains(), getTranslations("domains"), getFormatter()]);
  return (
    <div className="grid max-w-work gap-6">
      <PageHeader title={t("title")} />
      <section>
        {domains.length === 0 ? (
          // Domains appear with their first mailbox: the one step to teach is adding it.
          <EmptyState title={t("empty")} options={[{ key: "mailbox", title: t("teach.mailbox"), description: t("teach.mailboxHelp"), href: "/mailboxes/new" }]} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("title")}</TableHead>
                <TableHead className="hidden @md:table-cell">{t("results")}</TableHead>
                <TableHead className="hidden @lg:table-cell">{t("lastCheck")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {domains.map((d) => (
                <TableRow key={d.id}>
                  <TableCell>
                    <Link href={`/domains/${d.id}`} className="font-medium underline-offset-2 hover:underline">
                      {d.name}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden @md:table-cell">
                    <DnsSummary check={d.dnsCheck} />
                  </TableCell>
                  <TableCell className="hidden text-sm text-text-secondary tabular-nums @lg:table-cell">
                    {d.dnsCheckedAt ? format.dateTime(d.dnsCheckedAt, { dateStyle: "short", timeStyle: "short" }) : t("neverChecked")}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
