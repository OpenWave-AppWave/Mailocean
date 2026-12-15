import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { apifyConfigured } from "@/lib/apify";
import { listLists } from "@/lib/contacts";
import { withoutQueryValues } from "@/lib/db";
import { recentMapsSearches, refreshMapsSearch } from "@/lib/prospects";
import { requireMember } from "@/lib/session";
import { MapsFinder } from "./maps-finder";

export async function generateMetadata(): Promise<Metadata> {
  await requireMember();
  return { title: (await getTranslations("prospects"))("tabs.maps") };
}

export default async function MapsPage() {
  await requireMember();
  const t = await getTranslations("prospects.maps");
  if (!(await apifyConfigured())) {
    return (
      <section aria-labelledby="maps-setup" className="glass-dense grid max-w-3xl gap-2 rounded-lg p-5">
        <h2 id="maps-setup" className="text-base font-semibold">
          {t("setupTitle")}
        </h2>
        <p className="text-sm text-text-secondary">{t("setup")}</p>
      </section>
    );
  }
  const [lists, searches] = await Promise.all([listLists(), recentMapsSearches()]);
  const first = searches[0] ? await withoutQueryValues(refreshMapsSearch(searches[0].id)) : null;
  return (
    <MapsFinder
      lists={lists.map((l) => ({ id: l.id, name: l.name }))}
      first={first}
      searches={searches.map((s) => ({ id: s.id, terms: s.input.terms, location: s.input.location, areas: s.input.areas?.length ?? 0, status: s.status, places: s.places, createdAt: s.createdAt.toISOString() }))}
    />
  );
}
