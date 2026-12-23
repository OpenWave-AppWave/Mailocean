import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { SectionTabs } from "@/components/section-tabs";
import { requireMember } from "@/lib/session";
import { CampaignHeader, StepNav, Stepper } from "./campaign-nav";
import { loadCampaign, loadReadiness } from "./data";
import { SaveProvider } from "@/components/save-bar";

export async function generateMetadata({ params }: LayoutProps<"/campaigns/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: (await loadCampaign(id))?.name ?? "" };
}

/**
 * A draft is set up step by step (audience, sequence, schedule, review); a launched campaign has tabs.
 * Every form below saves through the one save bar.
 */
export default async function CampaignLayout({ children, params }: LayoutProps<"/campaigns/[id]">) {
  await requireMember();
  const { id } = await params;
  const [data, readiness, t] = await Promise.all([loadCampaign(id), loadReadiness(id), getTranslations("campaigns.nav")]);
  if (!data || !readiness) notFound();
  const base = `/campaigns/${id}`;

  return (
    <SaveProvider>
      <div className="grid max-w-work gap-6">
        <CampaignHeader id={id} name={data.name} status={data.status} readiness={readiness} />
        {data.status === "draft" ? (
          <Stepper id={id} done={readiness.stepsDone} />
        ) : (
          <SectionTabs
            label={t("sections")}
            tabs={[
              { href: base, label: t("overview") },
              { href: `${base}/sequence`, label: t("sequence") },
              { href: `${base}/audience`, label: t("audience") },
              { href: `${base}/schedule`, label: t("schedule") },
              { href: `${base}/settings`, label: t("settings") },
              { href: `${base}/stats`, label: t("stats") },
            ]}
          />
        )}
        {children}
        {data.status === "draft" && <StepNav id={id} />}
      </div>
    </SaveProvider>
  );
}
