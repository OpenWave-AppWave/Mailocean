import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { Verdict } from "@/lib/verification";

/** Address status; a valid address the verification service could not confirm (catch-all, unknown) shows as risky. */
export function ContactStatus({ status, verification }: { status: "valid" | "invalid" | "blocked"; verification?: Verdict | null }) {
  const t = useTranslations("contacts.status");
  if (status === "valid" && (verification === "catch_all" || verification === "unknown")) return <Badge variant="outline" className="text-warning">{t("risky")}</Badge>;
  if (status === "valid") return <span className="text-sm text-text-secondary">{t("valid")}</span>;
  return <Badge variant={status === "blocked" ? "secondary" : "outline"} className={status === "invalid" ? "text-destructive" : undefined}>{t(status)}</Badge>;
}
