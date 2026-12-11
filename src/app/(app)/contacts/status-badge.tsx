import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

export function ContactStatus({ status }: { status: "valid" | "invalid" | "blocked" }) {
  const t = useTranslations("contacts.status");
  if (status === "valid") return <span className="text-sm text-text-secondary">{t("valid")}</span>;
  return <Badge variant={status === "blocked" ? "secondary" : "outline"} className={status === "invalid" ? "text-destructive" : undefined}>{t(status)}</Badge>;
}
