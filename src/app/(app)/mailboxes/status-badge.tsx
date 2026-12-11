import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

export function MailboxStatusBadge({ status, paused }: { status: "ok" | "auth_failed" | "connection_failed"; paused: boolean }) {
  const t = useTranslations("mailboxes.status");
  if (paused) return <Badge variant="secondary">{t("paused")}</Badge>;
  const dot = status === "ok" ? "bg-brand-ink" : "bg-destructive";
  return (
    <Badge variant="outline" className="gap-1.5">
      <span className={`size-1.5 rounded-full ${dot}`} aria-hidden="true" />
      {t(status)}
    </Badge>
  );
}
