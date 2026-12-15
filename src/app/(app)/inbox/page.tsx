import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { CategoryBadge } from "@/components/category-badge";
import { NativeSelect } from "@/components/native-select";
import { LiveFilterForm } from "@/components/live-filter-form";
import { Label } from "@/components/ui/label";
import { REPLY_CATEGORIES } from "@/db/schema";
import { campaignNames } from "@/lib/campaigns";
import { withoutQueryValues } from "@/lib/db";
import { type InboxFilter, listReplies } from "@/lib/replies";
import { requireMember } from "@/lib/session";
import { BlobAvatar } from "@/components/blob-avatar";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inbox"))("title") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ["reply", "auto_reply", "bounce"] as const;

export default async function InboxPage({ searchParams }: PageProps<"/inbox">) {
  await requireMember();
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const category = one(params.category);
  const filter: InboxFilter = {
    category: category === "unclassified" ? "unclassified" : REPLY_CATEGORIES.find((c) => c === category),
    campaignId: UUID.test(one(params.campaign)) ? one(params.campaign) : undefined,
    kind: KINDS.find((k) => k === one(params.kind)) ?? "reply",
    showHandled: one(params.handled) === "1",
    valuePending: one(params.value) === "1",
  };
  const [replies, campaigns, t, format] = await Promise.all([withoutQueryValues(listReplies(filter)), campaignNames(), getTranslations("inbox"), getFormatter()]);

  return (
    <div className="group/live grid gap-4">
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

      <section aria-labelledby="replies-title" className="glass-dense grid gap-1 rounded-lg p-2 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60 sm:p-3">
        <h2 id="replies-title" className="sr-only">
          {t("title")}
        </h2>
        {replies.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <ul className="grid">
            {replies.map((r, i) => (
              // A short cascade on a new view; capped so the last rows are not kept waiting.
              <li key={r.id} className="animate-enter" style={{ animationDelay: `${Math.min(i, 12) * 16}ms` }}>
                <Link
                  href={`/inbox/${r.id}`}
                  className="grid gap-1 rounded-md px-3 py-3 transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 sm:grid-cols-[minmax(0,17rem)_minmax(0,1fr)_auto] sm:items-center sm:gap-4"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <BlobAvatar seed={r.fromEmail} label={r.fromName || r.fromEmail} />
                    <span className="grid min-w-0">
                      <span className={r.handled ? "truncate text-sm text-text-secondary" : "flex min-w-0 items-center gap-2 text-sm font-semibold"}>
                        {!r.handled && <span aria-hidden="true" className="size-1.5 shrink-0 animate-pop rounded-full bg-brand" />}
                        <span className="truncate">{r.fromName || r.fromEmail}</span>
                      </span>
                      <span className="truncate text-xs text-muted-foreground">{[r.fromName && r.fromEmail, r.company, r.campaign].filter(Boolean).join(" · ")}</span>
                      {!r.verified && <span className="text-xs text-warning">{t("unverified")}</span>}
                    </span>
                  </span>
                  <span className="grid min-w-0 gap-0.5">
                    <span className="truncate text-sm">{r.summary ?? r.subject}</span>
                    {r.summary && <span className="truncate text-xs text-muted-foreground">{r.subject}</span>}
                  </span>
                  <span className="flex flex-wrap items-center gap-3">
                    {r.valuePending && <span className="animate-pop rounded-full bg-brand/15 px-2 py-0.5 text-xs font-medium text-brand-ink">{t("valuePending")}</span>}
                    {filter.kind === "reply" && <CategoryBadge category={r.category} />}
                    <span className="text-xs text-text-secondary tabular-nums">{format.dateTime(r.receivedAt, { dateStyle: "short", timeStyle: "short" })}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
