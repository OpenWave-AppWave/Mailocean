import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CopyField } from "@/components/copy-field";
import { type CheckStatus, type ListStatus, suggestedRecords } from "@/lib/domain-auth";
import { getDomain } from "@/lib/mailboxes";
import { requireMember } from "@/lib/session";
import { DomainControls } from "./domain-controls";

export async function generateMetadata({ params }: PageProps<"/domains/[id]">): Promise<Metadata> {
  const { id } = await params;
  await requireMember();
  return { title: /^[0-9a-f-]{36}$/i.test(id) ? ((await getDomain(id))?.name ?? "") : "" };
}

const tone = (status: CheckStatus | ListStatus) =>
  status === "ok" || status === "clean" ? "text-success" : status === "unchecked" || status === "not_configured" ? "text-muted-foreground" : "text-destructive";

export default async function DomainPage({ params }: PageProps<"/domains/[id]">) {
  const { id } = await params;
  await requireMember();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [domain, t, format] = await Promise.all([getDomain(id), getTranslations("domains"), getFormatter()]);
  if (!domain) notFound();
  const records = suggestedRecords(domain.name, { publicKey: domain.dkimPublicKey, provider: domain.provider, dmarcReportEmail: domain.dmarcReportEmail });
  const check = domain.dnsCheck;
  const rows: { name: string; status: CheckStatus | ListStatus; note?: string }[] = check
    ? [
        { name: t("checks.spf"), status: check.spf.status, note: check.spf.detail && t(`detail.${check.spf.detail}`) },
        ...(domain.provider === "microsoft"
          ? [{ name: t("checks.microsoftDkim"), status: check.microsoftDkim?.status ?? "unchecked" }]
          : [
              { name: t("checks.dkim"), status: check.dkim.status, note: check.dkim.detail && t(`detail.${check.dkim.detail}`) },
              { name: t("checks.googleDkim"), status: check.googleDkim.status },
            ]),
        {
          name: t("checks.dmarc"),
          status: check.dmarc.status,
          note: check.dmarc.detail ? t(`detail.${check.dmarc.detail}`) : check.dmarc.policy && t("policy", { policy: check.dmarc.policy }),
        },
        { name: t("checks.surbl"), status: check.blocklists.surbl },
        { name: t("checks.spamhaus"), status: check.blocklists.spamhaus },
      ]
    : [];

  return (
    <div className="grid max-w-4xl gap-6">
      <h1 className="text-xl font-semibold tracking-tight">{domain.name}</h1>

      <section aria-labelledby="results-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="results-title" className="text-base font-semibold">
            {t("results")}
          </h2>
          <span className="text-sm text-text-secondary tabular-nums">
            {domain.dnsCheckedAt ? t("checkedAt", { date: format.dateTime(domain.dnsCheckedAt, { dateStyle: "medium", timeStyle: "short" }) }) : t("neverChecked")}
          </span>
        </div>
        {rows.length > 0 && (
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            {rows.map((row) => (
              <li key={row.name} className="flex flex-wrap gap-x-2">
                <span className="font-medium">{row.name}:</span>
                <span className={tone(row.status)}>{t(`status.${row.status}`)}</span>
                {row.note && <span className="text-text-secondary">({row.note})</span>}
              </li>
            ))}
          </ul>
        )}
        <DomainControls id={domain.id} dmarcReportEmail={domain.dmarcReportEmail ?? ""} />
      </section>

      <section aria-labelledby="records-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="records-title" className="text-base font-semibold">
          {t("records")}
        </h2>
        <p className="text-sm text-text-secondary">{t("recordsHelp")}</p>
        {domain.provider === "microsoft" && <p className="rounded-md bg-muted/60 px-3 py-2 text-sm">{t("microsoftDkimHelp")}</p>}
        <ul className="grid gap-4">
          {records.map((record) => {
            const kind = record.kind.toUpperCase();
            return (
              <li key={record.kind} className="grid gap-2 rounded-md border border-border p-3">
                <p className="text-sm font-medium">
                  {kind} · {record.type}
                </p>
                <div className="grid gap-1">
                  <span className="text-xs text-muted-foreground">{t("recordName")}</span>
                  <CopyField value={record.name} label={`${kind} ${t("recordName")}`} />
                </div>
                <div className="grid gap-1">
                  <span className="text-xs text-muted-foreground">{t("recordValue")}</span>
                  <CopyField value={record.value} label={`${kind} ${t("recordValue")}`} />
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="domain-mailboxes" className="glass-dense grid gap-2 rounded-lg p-5">
        <h2 id="domain-mailboxes" className="text-base font-semibold">
          {t("mailboxes")}
        </h2>
        <ul className="grid gap-1 text-sm">
          {domain.mailboxes.map((m) => (
            <li key={m.id}>
              <Link href={`/mailboxes/${m.id}`} className="underline-offset-2 hover:underline">
                {m.email}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
