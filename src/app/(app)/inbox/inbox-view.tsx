import { cn } from "cn";
import { MailOpen } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { BlobAvatar } from "@/components/blob-avatar";
import { CategoryBadge } from "@/components/category-badge";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { REPLY_CATEGORIES } from "@/db/schema";
import { campaignNames } from "@/lib/campaigns";
import { withoutQueryValues } from "@/lib/db";
import { type InboxFilter, listReplies } from "@/lib/replies";
import { InboxKeys } from "./inbox-keys";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ["reply", "auto_reply", "bounce"] as const;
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
          <label className="flex h-9 items-center gap-2 text-sm">
            <input type="checkbox" name="handled" value="1" defaultChecked={filter.showHandled} className="size-4 accent-[var(--brand-ink)]" />
            {t("filters.showHandled")}
          </label>
          <label className="flex h-9 items-center gap-2 text-sm">
            <input type="checkbox" name="value" value="1" defaultChecked={filter.valuePending} className="size-4 accent-[var(--brand-ink)]" />
            {t("filters.valuePending")}
          </label>
        </LiveFilterForm>
        <InboxKeys ids={replies.map((r) => r.id)} current={selectedId} query={qs} />
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <section
          aria-labelledby="replies-title"
          className={cn(
            "glass-dense grid gap-1 rounded-lg p-2 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60 lg:sticky lg:top-18 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto",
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
              {replies.map((r, i) => (
                // A short cascade on a new view; capped so the last rows are not kept waiting.
                <li key={r.id} className="animate-enter" style={{ animationDelay: `${Math.min(i, 12) * 16}ms` }}>
                  <Link
                    href={`/inbox/${r.id}${qs}`}
                    data-reply-id={r.id}
                    aria-current={r.id === selectedId ? "page" : undefined}
                    className="grid scroll-my-2 gap-1.5 rounded-md px-3 py-2.5 transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 aria-[current=page]:bg-accent"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <BlobAvatar seed={r.fromEmail} label={r.fromName || r.fromEmail} />
                      <span className="grid min-w-0 flex-1">
                        <span className="flex min-w-0 items-baseline justify-between gap-2">
                          <span className={r.handled ? "truncate text-sm text-text-secondary" : "flex min-w-0 items-center gap-2 text-sm font-semibold"}>
                            {!r.handled && <span aria-hidden="true" className="size-1.5 shrink-0 animate-pop self-center rounded-full bg-brand" />}
                            <span className="truncate">{r.fromName || r.fromEmail}</span>
                          </span>
                          <span className="shrink-0 text-xs text-text-secondary tabular-nums">{format.dateTime(r.receivedAt, { dateStyle: "short", timeStyle: "short" })}</span>
                        </span>
                        <span className="truncate text-xs text-muted-foreground">{[r.fromName && r.fromEmail, r.company, r.campaign].filter(Boolean).join(" · ")}</span>
                      </span>
                    </span>
                    <span className="truncate text-sm">{r.summary ?? r.subject}</span>
                    {(r.valuePending || filter.kind === "reply" || !r.verified) && (
                      <span className="flex flex-wrap items-center gap-2">
                        {r.valuePending && <span className="animate-pop rounded-full bg-brand/15 px-2 py-0.5 text-xs font-medium text-brand-ink">{t("valuePending")}</span>}
                        {filter.kind === "reply" && <CategoryBadge category={r.category} />}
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
          <div className="glass-panel hidden min-h-72 content-center justify-items-center gap-2 rounded-xl p-8 text-center lg:grid">
            <MailOpen aria-hidden="true" strokeWidth={1.75} className="size-5 text-text-secondary" />
            <p className="text-sm font-medium">{t("pick")}</p>
            <p className="text-sm text-text-secondary">{t("pickHint")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
