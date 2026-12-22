import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

/** `unread`: signing in works, but reading the answers keeps failing. */
export function MailboxStatusBadge({ status, paused, unread }: { status: "ok" | "auth_failed" | "connection_failed"; paused: boolean; unread: boolean }) {
  const t = useTranslations("mailboxes.status");
  if (paused) return <Badge variant="neutral">{t("paused")}</Badge>;
  if (status === "ok" && unread) return <Badge variant="danger">{t("unread")}</Badge>;
  return <Badge variant={status === "ok" ? "success" : "danger"}>{t(status)}</Badge>;
}
