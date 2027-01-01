import { cn } from "cn";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { BlobAvatar } from "@/components/blob-avatar";
import { CategoryBadge } from "@/components/category-badge";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { REPLY_CATEGORIES } from "@/db/schema";
import { campaignNames } from "@/lib/campaigns";
import { withoutQueryValues } from "@/lib/db";
import { type InboxFilter, listReplies } from "@/lib/replies";
import { InboxKeys } from "./inbox-keys";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ["reply", "auto_reply", "bounce", "junk"] as const;
const FILTER_KEYS = ["kind", "category", "campaign", "handled", "value"];

/**
 * Replies as a mail client: filters on top, the list on the left and the open conversation on the right from `lg`
 * up. On small screens the list and the conversation are separate pages. Callers run `requireMember()` first.
 */
export async function InboxView({ query, selectedId, children }: { query: Record<string, string | string[] | undefined>; selectedId?: string; children?: ReactNode }) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const category = one(query.category);
  const filter: InboxFilter = {
    category: category === "unclassified" ? "unclassified" : REPLY_CATEGORIES.find((c) => c === category),
    campaignId: UUID.test(one(query.campaign)) ? one(query.campaign) : undefined,
    kind: KINDS.find((k) => k === one(query.kind)) ?? "reply",
    showHandled: one(query.handled) === "1",
    valuePending: one(query.value) === "1",
  };
  // Opening a conversation keeps the list's filters.
  const kept = new URLSearchParams(FILTER_KEYS.flatMap((k) => (one(query[k]) ? [[k, one(query[k])]] : [])));
  const qs = kept.size ? `?${kept}` : "";
  const [replies, campaigns, t, te, format] = await Promise.all([
    withoutQueryValues(listReplies(filter)),
    campaignNames(),
    getTranslations("inbox"),
    getTranslations("emptyStates"),
    getFormatter(),
  ]);

  return (
    <div className="group/live grid gap-4">
      <div className={cn("flex flex-wrap items-end justify-between gap-2", selectedId && "max-lg:hidden")}>
        <LiveFilterForm className="flex flex-wrap items-end gap-2" aria-label={t("filters.label")}>
          <div className="grid gap-1">
            <Label htmlFor="filter-kind">{t("filters.kind")}</Label>
            <NativeSelect id="filter-kind" name="kind" defaultValue={filter.kind}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`kinds.${k}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="filter-category">{t("filters.category")}</Label>
            <NativeSelect id="filter-category" name="category" defaultValue={category}>
              <option value="">{t("filters.anyCategory")}</option>
              {[...REPLY_CATEGORIES, "unclassified" as const].map((c) => (
                <option key={c} value={c}>
                  {t(`categories.${c}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="filter-campaign">{t("filters.campaign")}</Label>
            <NativeSelect id="filter-campaign" name="campaign" defaultValue={filter.campaignId ?? ""}>
              <option value="">{t("filters.allCampaigns")}</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <label className="flex h-8 items-center gap-2 text-sm">
            <Checkbox name="handled" value="1" defaultChecked={filter.showHandled} />
            {t("filters.showHandled")}
          </label>
          <label className="flex h-8 items-center gap-2 text-sm">
            <Checkbox name="value" value="1" defaultChecked={filter.valuePending} />
            {t("filters.valuePending")}
          </label>
        </LiveFilterForm>
        <InboxKeys ids={replies.map((r) => r.id)} current={selectedId} query={qs} />
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <section
          aria-labelledby="replies-title"
          className={cn(
            "surface-panel grid py-1 transition-opacity duration-150 group-has-[[data-pending]]/live:opacity-60 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto",
            selectedId && "max-lg:hidden",
          )}
        >
          <h2 id="replies-title" className="sr-only">
            {t("title")}
          </h2>
          {replies.length === 0 ? (
            <EmptyState
              compact
              headingLevel={3}
              title={t("empty")}
              description={te("inboxBody")}
              action={
                <Link href="/inbox?handled=1" className={buttonVariants({ variant: "secondary", size: "sm" })}>
                  {te("inboxAction")}
                </Link>
              }
            />
          ) : (
            <ul className="grid">
              {replies.map((r) => (
                <li key={r.id}>
                  <Link
                    href={`/inbox/${r.id}${qs}`}
                    data-reply-id={r.id}
                    aria-current={r.id === selectedId ? "page" : undefined}
                    className="relative grid scroll-my-2 gap-1.5 px-3 py-2.5 transition-colors duration-150 hover:bg-accent focus-visible:bg-accent aria-[current=page]:before:absolute aria-[current=page]:before:inset-y-0 aria-[current=page]:before:left-0 aria-[current=page]:before:w-0.5 aria-[current=page]:before:bg-foreground aria-[current=page]:[&_.reply-from]:font-medium"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <BlobAvatar seed={r.fromEmail} label={r.fromName || r.fromEmail} />
                      <span className="grid min-w-0 flex-1">
                        <span className="flex min-w-0 items-baseline justify-between gap-2">
                          <span className={r.handled ? "reply-from truncate text-sm text-text-secondary" : "reply-from flex min-w-0 items-center gap-2 text-sm font-medium"}>
                            {!r.handled && <span aria-hidden="true" className="size-1.5 shrink-0 self-center bg-brand-ink" />}
                            <span className="truncate">{r.fromName || r.fromEmail}</span>
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{format.dateTime(r.receivedAt, { dateStyle: "short", timeStyle: "short" })}</span>
                        </span>
                        <span className="truncate text-xs text-muted-foreground">{[r.fromName && r.fromEmail, r.company, r.campaign].filter(Boolean).join(", ")}</span>
                      </span>
                    </span>
                    <span className="truncate text-sm text-text-secondary">{r.summary ?? r.subject}</span>
                    {(r.valuePending || filter.kind === "reply" || filter.kind === "junk" || !r.verified) && (
                      <span className="flex flex-wrap items-center gap-2">
                        {r.valuePending && <Badge variant="info">{t("valuePending")}</Badge>}
                        {r.kind === "junk" && <Badge variant="warning">{t("fromJunk")}</Badge>}
                        {(r.kind === "reply" || (r.kind === "junk" && r.category)) && <CategoryBadge category={r.category} />}
                        {!r.verified && <span className="text-xs text-warning">{t("unverified")}</span>}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        {children ?? (
          <div className="hidden min-h-72 content-center justify-items-center gap-1 p-8 text-center shadow-[inset_0_0_0_1px_var(--border)] lg:grid">
            <p className="text-sm font-medium">{t("pick")}</p>
            <p className="text-sm text-text-secondary">{t("pickHint")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
