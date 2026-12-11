import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { NativeSelect } from "@/components/native-select";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { WaveMark } from "@/components/wave-mark";
import { type ContactFilter, listLists, searchContacts } from "@/lib/contacts";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { ContactsTable } from "./contacts-table";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("contacts"))("title") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ["valid", "invalid", "blocked"] as const;

export default async function ContactsPage({ searchParams }: PageProps<"/contacts">) {
  await requireMember();
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const filter: ContactFilter = {
    q: one(params.q).trim().slice(0, 100) || undefined,
    listId: UUID.test(one(params.list)) ? one(params.list) : undefined,
    status: STATUSES.find((s) => s === one(params.status)),
    page: Math.max(1, Number.parseInt(one(params.page), 10) || 1),
  };
  const [lists, result, t, format] = await Promise.all([listLists(), withoutQueryValues(searchContacts(filter)), getTranslations("contacts"), getFormatter()]);
  const filtered = Boolean(filter.q || filter.listId || filter.status);
  const pageHref = (page: number) => {
    const query = new URLSearchParams();
    if (filter.q) query.set("q", filter.q);
    if (filter.listId) query.set("list", filter.listId);
    if (filter.status) query.set("status", filter.status);
    query.set("page", String(page));
    return `/contacts?${query}`;
  };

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
        </div>
      </section>
    );
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <form className="flex flex-wrap items-end gap-2" role="search">
          <div className="grid gap-1">
            <Label htmlFor="filter-q">{t("filters.search")}</Label>
            <Input id="filter-q" name="q" type="search" defaultValue={filter.q} className="w-56" />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="filter-list">{t("filters.list")}</Label>
            <NativeSelect id="filter-list" name="list" defaultValue={filter.listId ?? ""}>
              <option value="">{t("filters.allLists")}</option>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="filter-status">{t("filters.status")}</Label>
            <NativeSelect id="filter-status" name="status" defaultValue={filter.status ?? ""}>
              <option value="">{t("filters.anyStatus")}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <Button type="submit" variant="secondary">
            {t("filters.apply")}
          </Button>
        </form>
        <div className="flex flex-wrap gap-2">
          <a href={`/contacts/export${filter.listId ? `?list=${filter.listId}` : ""}`} className={buttonVariants({ variant: "secondary" })}>
            {t("export")}
          </a>
          <Link href="/contacts/new" className={buttonVariants()}>
            {t("add")}
          </Link>
        </div>
      </div>

      <section aria-labelledby="contacts-count" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="contacts-count" className="text-sm font-medium text-text-secondary">
          {t("count", { count: result.total })}
        </h2>
        {result.total === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noResults")}</p>
        ) : (
          <ContactsTable
            lists={lists.map((l) => ({ id: l.id, name: l.name }))}
            currentListId={filter.listId}
            rows={result.rows.map((r) => ({
              id: r.id,
              email: r.email,
              name: [r.firstName, r.lastName].filter(Boolean).join(" "),
              company: r.company ?? "",
              lists: r.lists,
              status: r.blocked ? "blocked" : r.emailStatus,
              added: format.dateTime(r.createdAt, { dateStyle: "short" }),
            }))}
          />
        )}
        {result.pages > 1 && (
          <nav aria-label={t("pagination.label")} className="flex items-center justify-between gap-3 text-sm">
            {result.page > 1 ? <Link href={pageHref(result.page - 1)}>{t("pagination.previous")}</Link> : <span />}
            <span className="tabular-nums text-text-secondary">{t("pagination.page", { page: result.page, pages: result.pages })}</span>
            {result.page < result.pages ? <Link href={pageHref(result.page + 1)}>{t("pagination.next")}</Link> : <span />}
          </nav>
        )}
      </section>
    </div>
  );
}
