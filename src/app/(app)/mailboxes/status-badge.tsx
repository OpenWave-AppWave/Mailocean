import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

export function MailboxStatusBadge({ status, paused }: { status: "ok" | "auth_failed" | "connection_failed"; paused: boolean }) {
  const t = useTranslations("mailboxes.status");
  if (paused) return <Badge variant="neutral">{t("paused")}</Badge>;
  return <Badge variant={status === "ok" ? "success" : "danger"}>{t(status)}</Badge>;
}
