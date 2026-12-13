import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { WaveMark } from "@/components/wave-mark";
import { listMailboxes } from "@/lib/mailboxes";
import { sentTodayByMailbox } from "@/lib/sending";
import { requireMember } from "@/lib/session";
import { DnsSummary } from "../domains/dns-summary";
import { MailboxStatusBadge } from "./status-badge";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("mailboxes"))("title") };
}

export default async function MailboxesPage() {
  await requireMember();
  const [mailboxes, sentToday, t, format] = await Promise.all([listMailboxes(), sentTodayByMailbox(), getTranslations(), getFormatter()]);
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{t("mailboxes.title")}</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/mailboxes/import" className={buttonVariants({ variant: "secondary" })}>
            {t("mailboxes.addMany")}
          </Link>
          <Link href="/mailboxes/new" className={buttonVariants()}>
            {t("mailboxes.add")}
          </Link>
        </div>
      </div>
      {mailboxes.length === 0 ? (
        <section className="glass-panel mx-auto mt-8 grid max-w-md justify-items-center gap-3 rounded-xl p-8 text-center">
          <WaveMark className="h-5 w-12" />
          <h2 className="text-base font-semibold">{t("mailboxes.empty")}</h2>
          <p className="text-sm text-text-secondary">{t("mailboxes.emptyBody")}</p>
        </section>
      ) : (
        <section className="glass-dense rounded-lg p-5">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("mailboxes.columns.mailbox")}</TableHead>
                <TableHead>{t("mailboxes.columns.status")}</TableHead>
                <TableHead className="text-right">{t("mailboxes.columns.usage")}</TableHead>
                <TableHead>{t("mailboxes.columns.domain")}</TableHead>
                <TableHead>{t("mailboxes.columns.checked")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {mailboxes.map((m) => (
                <TableRow key={m.id}>
                  <TableCell className="max-w-72">
                    <Link href={`/mailboxes/${m.id}`} className="block truncate font-medium underline-offset-2 hover:underline">
                      {m.email}
                    </Link>
                    <div className="truncate text-xs text-muted-foreground">
                      {m.displayName} · {t("mailboxes.columns.addedBy")}: {m.createdBy}
                    </div>
                  </TableCell>
                  <TableCell>
                    <MailboxStatusBadge status={m.status} paused={m.paused} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {sentToday.get(m.id) ?? 0} / {m.dailyLimit}
                  </TableCell>
                  <TableCell>
                    <Link href={`/domains/${m.domainId}`} className="grid gap-1 underline-offset-2 hover:underline">
                      <span className="text-sm">{m.domain}</span>
                      <DnsSummary check={m.dnsCheck} />
                    </Link>
                  </TableCell>
                  <TableCell className="text-sm text-text-secondary tabular-nums">
                    {m.checkedAt ? format.dateTime(m.checkedAt, { dateStyle: "short", timeStyle: "short" }) : t("mailboxes.status.never")}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  );
}
