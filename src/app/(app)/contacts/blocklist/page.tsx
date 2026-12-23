import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { listSuppressions } from "@/lib/contacts";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { BlocklistForm, BlocklistTable } from "./blocklist-forms";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("contacts.tabs"))("blocklist") };
}

export default async function BlocklistPage({ searchParams }: PageProps<"/contacts/blocklist">) {
  await requireMember();
  const { q } = await searchParams;
  const query = (Array.isArray(q) ? q[0] : q)?.trim().slice(0, 100) || undefined;
  const [entries, t, tOrigin, format] = await Promise.all([withoutQueryValues(listSuppressions(query)), getTranslations("contacts.blocklist"), getTranslations("origin"), getFormatter()]);
  return (
    <div className="grid max-w-work gap-10">
      <section aria-labelledby="blocklist-add" className="surface-panel grid gap-3 p-5">
        <h2 id="blocklist-add" className="text-base font-medium">
          {t("addTitle")}
        </h2>
        <p className="text-sm text-text-secondary">{t("help")}</p>
        <BlocklistForm />
      </section>
      <section aria-labelledby="blocklist-entries" className="grid gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="blocklist-entries" className="text-base font-medium">
            {t("entries")}
          </h2>
          <form role="search" className="flex w-full items-end gap-2 sm:w-auto">
            <div className="grid flex-1 gap-1">
              <Label htmlFor="blocklist-q">{t("search")}</Label>
              <Input id="blocklist-q" name="q" type="search" defaultValue={query} className="w-full sm:w-56" />
            </div>
            <Button type="submit" variant="secondary">
              {t("searchButton")}
            </Button>
          </form>
        </div>
        {entries.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("empty")}</p>
        ) : (
          <BlocklistTable
            entries={entries.map((e) => ({ id: e.id, kind: e.kind, value: e.value, createdBy: e.createdBy ?? (e.originKind ? tOrigin(e.originKind, { name: e.originName ?? "" }) : ""), created: format.dateTime(e.createdAt, { dateStyle: "short" }) }))}
          />
        )}
        {entries.length === 500 && <p className="text-xs text-muted-foreground">{t("limited")}</p>}
      </section>
    </div>
  );
}
