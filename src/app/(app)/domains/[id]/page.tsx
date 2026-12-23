import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CopyField } from "@/components/copy-field";
import { PageHeader } from "@/components/page-header";
import { StatusLine } from "@/components/status-line";
import { statusMark } from "../dns-summary";
import { type CheckStatus, type ListStatus, suggestedRecords } from "@/lib/domain-auth";
import { getDomain } from "@/lib/mailboxes";
import { dmarcSummary, isConnectedMailbox } from "@/lib/dmarc";
import { requireMember } from "@/lib/session";
import { DomainControls } from "./domain-controls";

export async function generateMetadata({ params }: PageProps<"/domains/[id]">): Promise<Metadata> {
  const { id } = await params;
  await requireMember();
  return { title: /^[0-9a-f-]{36}$/i.test(id) ? ((await getDomain(id))?.name ?? "") : "" };
}


export default async function DomainPage({ params }: PageProps<"/domains/[id]">) {
  const { id } = await params;
  await requireMember();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [domain, t, format] = await Promise.all([getDomain(id), getTranslations("domains"), getFormatter()]);
  if (!domain) notFound();
  const [dmarc, readable] = await Promise.all([dmarcSummary(domain.id), domain.dmarcReportEmail ? isConnectedMailbox(domain.dmarcReportEmail) : false]);
  const share = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "—");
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
    <div className="grid max-w-work gap-10">
      <PageHeader title={domain.name} />

      <section aria-labelledby="results-title" className="surface-panel grid gap-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="results-title" className="text-base font-medium">
            {t("results")}
          </h2>
          <span className="text-xs text-muted-foreground tabular-nums">
            {domain.dnsCheckedAt ? t("checkedAt", { date: format.dateTime(domain.dnsCheckedAt, { dateStyle: "medium", timeStyle: "short" }) }) : t("neverChecked")}
          </span>
        </div>
        {rows.length > 0 && (
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            {rows.map((row) => (
              <li key={row.name} className="flex flex-wrap items-center gap-x-2">
                <span className="font-medium">{row.name}:</span>
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className={`size-1.5 shrink-0 ${statusMark(row.status)}`} />
                  {t(`status.${row.status}`)}
                </span>
                {row.note && <span className="text-text-secondary">({row.note})</span>}
              </li>
            ))}
          </ul>
        )}
        <DomainControls id={domain.id} dmarcReportEmail={domain.dmarcReportEmail ?? ""} />
      </section>

      <section aria-labelledby="records-title" className="grid gap-3">
        <h2 id="records-title" className="text-base font-medium">
          {t("records")}
        </h2>
        <p className="text-sm text-text-secondary">{t("recordsHelp")}</p>
        {domain.provider === "microsoft" && <StatusLine tone="stale" items={[t("microsoftDkimHelp")]} />}
        <ul className="grid gap-4">
          {records.map((record) => {
            const kind = record.kind === "dmarc_report" ? t("reportAuth") : record.kind.toUpperCase();
            return (
              <li key={record.kind} className="surface-panel grid gap-3 p-4">
                <h3 className="flex items-baseline gap-2 text-sm font-medium">
                  {kind}
                  <span className="font-mono text-xs font-normal text-muted-foreground">{record.type}</span>
                </h3>
                {record.kind === "dmarc_report" && <p className="text-xs text-muted-foreground">{t("reportAuthHelp", { domain: record.name.split("._report._dmarc.")[1] })}</p>}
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

      <section aria-labelledby="dmarc-title" className="grid gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="dmarc-title" className="text-base font-medium">
            {t("dmarc.title")}
          </h2>
          {dmarc.latest && <span className="text-xs text-muted-foreground tabular-nums">{t("dmarc.latest", { date: format.dateTime(dmarc.latest, { dateStyle: "medium" }) })}</span>}
        </div>
        {!readable && <StatusLine tone="stale" items={[domain.dmarcReportEmail ? t("dmarc.notConnected", { email: domain.dmarcReportEmail }) : t("dmarc.noAddress")]} />}
        {dmarc.reports === 0 ? (
          <p className="text-sm text-text-secondary">{t("dmarc.empty")}</p>
        ) : (
          <>
            <p className="text-sm">{t("dmarc.summary", { messages: dmarc.messages, passed: share(dmarc.passed, dmarc.messages), reports: dmarc.reports })}</p>
            <div className="overflow-x-auto contain-inline-size focus-visible:outline-2" tabIndex={0}>
              <table className="w-full text-sm">
                <caption className="sr-only">{t("dmarc.caption")}</caption>
                <thead className="text-xs text-text-secondary">
                  <tr className="shadow-[inset_0_-1px_0_var(--foreground)]">
                    <th className="py-2 pr-3 text-left font-medium">{t("dmarc.ip")}</th>
                    <th className="px-3 py-2 text-right font-medium">{t("dmarc.messages")}</th>
                    <th className="px-3 py-2 text-right font-medium">{t("dmarc.passed")}</th>
                    <th className="px-3 py-2 text-right font-medium">SPF</th>
                    <th className="px-3 py-2 text-right font-medium">DKIM</th>
                    <th className="py-2 pl-3 text-left font-medium">{t("dmarc.reporters")}</th>
                  </tr>
                </thead>
                <tbody>
                  {dmarc.sources.map((s) => (
                    <tr key={s.ip} className="border-b border-border last:border-0">
                      <td className="py-2 pr-3 font-mono text-xs">
                        {s.ip}
                        {s.passed === 0 && <span className="ml-2 font-sans text-xs font-medium text-destructive">{t("dmarc.unknownSender")}</span>}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{s.messages}</td>
                      <td className={s.passed < s.messages ? "px-3 py-2 text-right tabular-nums text-destructive" : "px-3 py-2 text-right tabular-nums"}>{share(s.passed, s.messages)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{share(s.spf, s.messages)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{share(s.dkim, s.messages)}</td>
                      <td className="py-2 pl-3 text-text-secondary">
                        <div className="max-w-45 truncate">{s.reporters.join(", ")}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">{t("dmarc.help")}</p>
          </>
        )}
      </section>

      <section aria-labelledby="domain-mailboxes" className="grid gap-2">
        <h2 id="domain-mailboxes" className="text-base font-medium">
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
          {domain.senders.map((s) => (
            <li key={s.email}>
              <Link href={`/marketing/brands/${s.brandId}`} className="underline-offset-2 hover:underline">
                {s.email}
              </Link>
              <span className="ml-2 text-text-secondary">{s.brand}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
