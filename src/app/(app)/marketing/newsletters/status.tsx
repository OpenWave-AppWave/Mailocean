import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { NEWSLETTER_STATUSES } from "@/db/schema";

const TONES = { draft: "neutral", scheduled: "info", active: "success", paused: "warning", stopped: "neutral", sent: "neutral" } as const;

export const shownStatus = (status: (typeof NEWSLETTER_STATUSES)[number], startsAt: Date | null) => (status === "active" && startsAt && startsAt.getTime() > Date.now() ? "scheduled" : status);

export function NewsletterStatus({ status, startsAt }: { status: (typeof NEWSLETTER_STATUSES)[number]; startsAt: Date | null }) {
  const t = useTranslations("marketing.newsletters.statuses");
  const shown = shownStatus(status, startsAt);
  return <Badge variant={TONES[shown]}>{t(shown)}</Badge>;
}
