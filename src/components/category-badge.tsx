import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

const TONE: Record<string, string> = {
  interested: "border-success/40 text-success",
  meeting: "border-success/40 text-success",
  question: "border-brand-ink/40 text-brand-ink",
  not_now: "text-text-secondary",
  not_interested: "text-text-secondary",
  unsubscribe: "border-destructive/40 text-destructive",
  wrong_person: "text-text-secondary",
  other: "text-text-secondary",
};

/** Reply category; the label always carries the meaning, colour only supports it. */
export function CategoryBadge({ category }: { category: string | null }) {
  const t = useTranslations("inbox.categories");
  return (
    <Badge variant="outline" className={category ? TONE[category] : "text-muted-foreground"}>
      {t(category ?? "unclassified")}
    </Badge>
  );
}
