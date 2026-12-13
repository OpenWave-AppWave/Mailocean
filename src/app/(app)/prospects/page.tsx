import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { apolloConfigured } from "@/lib/apollo";
import { listLists } from "@/lib/contacts";
import { requireMember } from "@/lib/session";
import { ApolloFinder } from "./apollo-finder";

export async function generateMetadata(): Promise<Metadata> {
  await requireMember();
  return { title: (await getTranslations("prospects"))("title") };
}

export default async function ApolloPage() {
  await requireMember();
  const t = await getTranslations("prospects.apollo");
  if (!(await apolloConfigured())) {
    return (
      <section aria-labelledby="apollo-setup" className="glass-dense grid max-w-3xl gap-2 rounded-lg p-5">
        <h2 id="apollo-setup" className="text-base font-semibold">
          {t("setupTitle")}
        </h2>
        <p className="text-sm text-text-secondary">{t("setup")}</p>
      </section>
    );
  }
  const lists = await listLists();
  return <ApolloFinder lists={lists.map((l) => ({ id: l.id, name: l.name }))} />;
}
