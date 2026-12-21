import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

// Reply category → DS status badge (DESIGN.md: reply classes are the status tints). The badge's square mark and the
// word carry the meaning, so it never depends on colour alone.
const VARIANT = {
  interested: "success",
  meeting: "success",
  question: "success",
  not_now: "warning",
  not_interested: "neutral",
  wrong_person: "neutral",
  unsubscribe: "violet",
  other: "info",
} as const;

export function CategoryBadge({ category }: { category: string | null }) {
  const t = useTranslations("inbox.categories");
  const variant = category ? VARIANT[category as keyof typeof VARIANT] : undefined;
  return <Badge variant={variant ?? "outline"}>{t(category ?? "unclassified")}</Badge>;
}
