import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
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
    <div className="grid gap-6">
      <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
      <section className="glass-dense rounded-lg p-5">
        {domains.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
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
