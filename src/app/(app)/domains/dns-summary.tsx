import { useTranslations } from "next-intl";
import type { DnsCheck } from "@/lib/domain-auth";

/** The status legend mark (a 6 px square, as in Badge and StatusLine); the words beside it always say the same. */
export const statusMark = (status: string) =>
  status === "ok" || status === "clean" ? "bg-success" : status === "unchecked" || status === "not_configured" ? "bg-muted-foreground" : "bg-destructive";

/** Compact SPF / DKIM / DMARC state; the label always carries the result, colour is secondary. */
export function DnsSummary({ check }: { check: DnsCheck | null }) {
  const t = useTranslations("domains");
  if (!check) return <span className="text-xs text-muted-foreground">{t("neverChecked")}</span>;
  const items = [
    ["spf", check.spf.status],
    ["dkim", check.dkim.status],
    ["dmarc", check.dmarc.status],
  ] as const;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      {items.map(([name, status]) => (
        <span key={name} className="inline-flex items-center gap-1.5 text-text-secondary">
          <span aria-hidden="true" className={`size-1.5 shrink-0 ${statusMark(status)}`} />
          {t(`checks.${name}`)}: {t(`status.${status}`)}
        </span>
      ))}
    </span>
  );
}
