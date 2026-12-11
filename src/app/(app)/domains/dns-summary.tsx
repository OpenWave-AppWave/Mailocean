import { useTranslations } from "next-intl";
import type { DnsCheck } from "@/lib/domain-auth";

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
        <span key={name} className={status === "ok" ? "text-success" : status === "unchecked" ? "text-muted-foreground" : "text-destructive"}>
          {t(`checks.${name}`)}: {t(`status.${status}`)}
        </span>
      ))}
    </span>
  );
}
