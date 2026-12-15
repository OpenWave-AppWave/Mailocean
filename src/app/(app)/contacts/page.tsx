import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { ChevronRightIcon, XIcon } from "lucide-react";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { WaveMark } from "@/components/wave-mark";
import { LEAD_STATUSES } from "@/db/schema";
import {
  ADDED,
  CONTACT_STATUSES,
  type ContactFilter,
  contactFilterQuery,
  ENGAGEMENTS,
  HAS,
  isFiltered,
  parseContactFilter,
  SOURCES,
  TEXT_FIELDS,
} from "@/lib/contact-filter";
import { listLists, searchContacts } from "@/lib/contacts";
import { activeMembers } from "@/lib/crm";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { ContactsTable } from "./contacts-table";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("contacts"))("title") };
}

// One-click views for the questions asked right after adding contacts; each replaces the filters, keeps the sort.
const VIEWS: { key: string; filter: ContactFilter }[] = [
  { key: "all", filter: {} },
  { key: "today", filter: { added: "today" } },
  { key: "week", filter: { added: "7d" } },
  { key: "apollo", filter: { source: "apollo" } },
  { key: "maps", filter: { source: "maps" } },
  { key: "new", filter: { engagement: "new" } },
  { key: "replied", filter: { engagement: "replied" } },
  { key: "leads", filter: { stage: "any" } },
];

function href(filter: ContactFilter) {
  const query = contactFilterQuery(filter).toString();
  return query ? `/contacts?${query}` : "/contacts";
}

export default async function ContactsPage({ searchParams }: PageProps<"/contacts">) {
  const { user } = await requireMember();
  const raw = await searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) params.set(key, first);
  }
  const filter = parseContactFilter(params);
  const [lists, members, result, t, tc, format] = await Promise.all([
    listLists(),
    activeMembers(),
    withoutQueryValues(searchContacts(filter, user.id)),
    getTranslations("contacts"),
    getTranslations("crm"),
    getFormatter(),
  ]);
  const filtered = isFiltered(filter);
  const sorting = { sort: filter.sort, dir: filter.dir };

  if (!filtered && result.total === 0) {
    return (
      <section className="glass-panel mx-auto mt-4 grid max-w-md justify-items-center gap-3 rounded-xl p-8 text-center">
        <WaveMark className="h-5 w-12" />
        <h2 className="text-base font-semibold">{t("empty")}</h2>
        <p className="text-sm text-text-secondary">{t("emptyBody")}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Link href="/contacts/import" className={buttonVariants()}>
            {t("tabs.import")}
          </Link>
          <Link href="/contacts/new" className={buttonVariants({ variant: "secondary" })}>
            {t("add")}
          </Link>
          <Link href="/prospects" className={buttonVariants({ variant: "secondary" })}>
            {t("findLeads")}
          </Link>
        </div>
      </section>
    );
  }

  // Applied filters as removable chips, so a narrowed list never looks like the whole one.
  const listName = lists.find((l) => l.id === filter.listId)?.name;
  const ownerName = filter.owner === "me" ? t("filters.ownerMe") : members.find((m) => m.id === filter.owner)?.name;
  const chips: { key: keyof ContactFilter; label: string }[] = [];
  const chip = (key: keyof ContactFilter, label: string, value: string | undefined) => {
    if (value) chips.push({ key, label: `${label}: ${value}` });
  };
  chip("q", t("filters.search"), filter.q);
  chip("listId", t("filters.list"), filter.listId && (listName ?? "?"));
  chip("status", t("filters.status"), filter.status && t(`status.${filter.status}`));
  chip("stage", t("filters.stage"), filter.stage && (filter.stage === "none" ? t("filters.stageNone") : filter.stage === "any" ? t("filters.stageAny") : tc(`stages.${filter.stage}`)));
  chip("source", t("filters.source"), filter.source && t(`filters.sources.${filter.source}`));
  chip("engagement", t("filters.engagement"), filter.engagement && t(`filters.engagements.${filter.engagement}`));
  chip("added", t("filters.added"), filter.added && t(`filters.addedOptions.${filter.added}`));
  chip("owner", t("filters.owner"), filter.owner && (ownerName ?? "?"));
  chip("has", t("filters.has"), filter.has?.map((h) => t(`filters.hasOptions.${h}`)).join(", "));
  for (const key of TEXT_FIELDS) chip(key, t(`filters.${key}`), filter[key]);
  const moreOpen = Boolean(filter.owner || filter.has || TEXT_FIELDS.some((key) => filter[key]));
  const viewActive = (view: ContactFilter) => contactFilterQuery({ ...view, ...sorting }).toString() === contactFilterQuery({ ...filter, page: 1 }).toString();
  const query = contactFilterQuery({ ...filter, page: 1 }).toString();

  return (
    <div className="group/live grid gap-4">
      <LiveFilterForm keep={["sort", "dir"]} className="grid gap-3" aria-label={t("filters.label")}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid w-full gap-1.5 sm:w-auto">
            <Label htmlFor="filter-q">{t("filters.search")}</Label>
            <Input id="filter-q" name="q" type="search" defaultValue={filter.q} placeholder={t("filters.searchPlaceholder")} aria-keyshortcuts="/" className="w-full sm:w-72" />
          </div>
          <div className="flex flex-wrap gap-2">
            <a href={`/contacts/export${query ? `?${query}` : ""}`} className={buttonVariants({ variant: "secondary" })}>
              {filtered ? t("exportFiltered") : t("export")}
            </a>
            <Link href="/contacts/new" className={buttonVariants()}>
              {t("add")}
            </Link>
          </div>
        </div>

        <nav aria-label={t("views.label")} className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
          {VIEWS.map((view) => (
            <Link
              key={view.key}
              href={href({ ...view.filter, ...sorting })}
              scroll={false}
              aria-current={viewActive(view.filter) ? "page" : undefined}
              className="shrink-0 rounded-full border border-border px-3 py-1 text-sm whitespace-nowrap transition-colors duration-120 hover:bg-accent active:scale-[.98] aria-[current=page]:border-brand-ink aria-[current=page]:bg-brand/15 aria-[current=page]:font-medium"
            >
              {t(`views.${view.key}`)}
            </Link>
          ))}
        </nav>

        <div className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
          <FilterSelect id="filter-list" name="list" label={t("filters.list")} value={filter.listId} any={t("filters.allLists")} options={lists.map((l) => [l.id, l.name])} />
          <FilterSelect id="filter-status" name="status" label={t("filters.status")} value={filter.status} any={t("filters.anyStatus")} options={CONTACT_STATUSES.map((s) => [s, t(`status.${s}`)])} />
          <FilterSelect
            id="filter-stage"
            name="stage"
            label={t("filters.stage")}
            value={filter.stage}
            any={t("filters.anyStage")}
            options={[["any", t("filters.stageAny")], ...LEAD_STATUSES.map((s): [string, string] => [s, tc(`stages.${s}`)]), ["none", t("filters.stageNone")]]}
          />
          <FilterSelect id="filter-source" name="source" label={t("filters.source")} value={filter.source} any={t("filters.anySource")} options={SOURCES.map((s) => [s, t(`filters.sources.${s}`)])} />
          <FilterSelect
            id="filter-engagement"
            name="engagement"
            label={t("filters.engagement")}
            value={filter.engagement}
            any={t("filters.anyEngagement")}
            options={ENGAGEMENTS.map((s) => [s, t(`filters.engagements.${s}`)])}
          />
          <FilterSelect id="filter-added" name="added" label={t("filters.added")} value={filter.added} any={t("filters.anyTime")} options={ADDED.map((s) => [s, t(`filters.addedOptions.${s}`)])} />
        </div>

        <details open={moreOpen} className="group/more rounded-lg border border-border/70 px-3 py-2">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-text-secondary select-none transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon aria-hidden className="size-4 transition-transform duration-240 ease-glide group-open/more:rotate-90" />
            {t("filters.more")}
          </summary>
          <div className="grid animate-enter gap-3 pt-3 pb-1">
            <div className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
              <FilterSelect id="filter-owner" name="owner" label={t("filters.owner")} value={filter.owner} any={t("filters.anyOwner")} options={[["me", t("filters.ownerMe")], ...members.map((m): [string, string] => [m.id, m.name])]} />
              {TEXT_FIELDS.map((key) => (
                <div key={key} className="grid gap-1.5">
                  <Label htmlFor={`filter-${key}`}>{t(`filters.${key}`)}</Label>
                  <Input id={`filter-${key}`} name={key} type="text" defaultValue={filter[key]} className="w-full sm:w-40" />
                </div>
              ))}
            </div>
            <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <legend className="mb-1.5 text-sm font-medium">{t("filters.has")}</legend>
              {HAS.map((h) => (
                <label key={h} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="has" value={h} defaultChecked={filter.has?.includes(h)} className="size-4 accent-[var(--brand-ink)]" />
                  {t(`filters.hasOptions.${h}`)}
                </label>
              ))}
            </fieldset>
          </div>
        </details>
      </LiveFilterForm>

      {chips.length > 0 && (
        <div role="group" aria-label={t("filters.active")} className="flex flex-wrap items-center gap-1.5">
          {chips.map((c) => (
            <Link
              key={c.key}
              href={href({ ...filter, [c.key]: undefined, page: 1 })}
              scroll={false}
              aria-label={t("filters.remove", { label: c.label })}
              className="inline-flex animate-pop items-center gap-1 rounded-full bg-brand/15 py-0.5 pr-1.5 pl-2.5 text-xs font-medium text-foreground transition-colors hover:bg-brand/25"
            >
              <span className="max-w-56 truncate">{c.label}</span>
              <XIcon aria-hidden className="size-3.5" />
            </Link>
          ))}
          <Link href={href(sorting)} scroll={false} className="px-1.5 text-xs font-medium text-text-secondary underline-offset-2 hover:text-foreground hover:underline">
            {t("filters.clear")}
          </Link>
        </div>
      )}

      <section aria-labelledby="contacts-count" className="glass-dense grid gap-3 rounded-lg p-5 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="contacts-count" aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
          {t("count", { count: result.total })}
        </h2>
        {result.total === 0 ? (
          <div className="grid justify-items-start gap-2 py-6">
            <p className="text-sm">{t("noResults")}</p>
            <Link href={href(sorting)} scroll={false} className={buttonVariants({ variant: "secondary", size: "sm" })}>
              {t("filters.clear")}
            </Link>
          </div>
        ) : (
          <ContactsTable
            // A new view starts with an empty selection.
            key={query}
            lists={lists.map((l) => ({ id: l.id, name: l.name }))}
            currentListId={filter.listId}
            query={query}
            total={result.total}
            sort={filter.sort ?? "added"}
            dir={filter.dir}
            rows={result.rows.map((r) => ({
              id: r.id,
              email: r.email,
              name: [r.firstName, r.lastName].filter(Boolean).join(" "),
              company: r.company ?? "",
              title: r.title ?? "",
              location: [r.city, r.country].filter(Boolean).join(", "),
              source: r.source === "Apollo" ? "apollo" : r.source === "Google Maps" ? "maps" : r.imported ? "import" : "manual",
              stage: r.leadStatus,
              lists: r.lists,
              status: r.blocked ? "blocked" : r.emailStatus,
              verification: r.verification,
              added: format.dateTime(r.createdAt, { dateStyle: "short" }),
            }))}
          />
        )}
        {result.pages > 1 && (
          <nav aria-label={t("pagination.label")} className="flex items-center justify-between gap-3 text-sm">
            {result.page > 1 ? <Link href={href({ ...filter, page: result.page - 1 })}>{t("pagination.previous")}</Link> : <span />}
            <span className="tabular-nums text-text-secondary">{t("pagination.page", { page: result.page, pages: result.pages })}</span>
            {result.page < result.pages ? <Link href={href({ ...filter, page: result.page + 1 })}>{t("pagination.next")}</Link> : <span />}
          </nav>
        )}
      </section>
    </div>
  );
}

function FilterSelect({ id, name, label, value, any, options }: { id: string; name: string; label: string; value?: string; any: string; options: [string, string][] }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect id={id} name={name} defaultValue={value ?? ""} className="w-full sm:w-auto sm:max-w-48">
        <option value="">{any}</option>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
