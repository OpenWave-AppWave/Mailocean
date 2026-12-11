import { cn } from "cn";
import { useTranslations } from "next-intl";

// DESIGN.md reply classification tokens; a category maps onto the closest of the five classes.
const TONE: Record<string, string> = {
  interested: "bg-cls-interested-bg text-cls-interested-fg",
  meeting: "bg-cls-interested-bg text-cls-interested-fg",
  question: "bg-cls-interested-bg text-cls-interested-fg",
  not_now: "bg-cls-ooo-bg text-cls-ooo-fg",
  not_interested: "bg-cls-not-interested-bg text-cls-not-interested-fg",
  wrong_person: "bg-cls-not-interested-bg text-cls-not-interested-fg",
  unsubscribe: "bg-cls-unsubscribe-bg text-cls-unsubscribe-fg",
  other: "bg-cls-other-bg text-cls-other-fg",
};

/** Reply category: a dot and the label, so the meaning never depends on colour alone. */
export function CategoryBadge({ category }: { category: string | null }) {
  const t = useTranslations("inbox.categories");
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs font-medium whitespace-nowrap",
        category ? TONE[category] : "border border-dashed border-border text-muted-foreground",
      )}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t(category ?? "unclassified")}
    </span>
  );
}
