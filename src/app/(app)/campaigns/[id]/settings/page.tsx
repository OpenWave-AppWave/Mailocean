import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { listProducts } from "@/lib/campaigns";
import { DEFAULT_UNSUBSCRIBE_TEXT } from "@/lib/compose-message";
import { requireMember } from "@/lib/session";
import { DeleteCampaign, DuplicateCampaign, SettingsForm } from "../campaign-forms";
import { loadCampaign } from "../data";

export default async function CampaignSettingsPage({ params }: PageProps<"/campaigns/[id]/settings">) {
  await requireMember();
  const { id } = await params;
  const [data, products, t, locale] = await Promise.all([loadCampaign(id), listProducts(), getTranslations("campaigns"), getLocale()]);
  if (!data) notFound();
  return (
    <div className="grid gap-5">
      <section aria-labelledby="settings" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="settings" className="text-base font-semibold">
          {t("settings.title")}
        </h3>
        <SettingsForm
          campaignId={id}
          products={products.map((p) => ({ id: p.id, name: p.name }))}
          initial={{ name: data.name, productId: data.productId ?? "", audience: data.audience ?? "", unsubscribeText: data.unsubscribeText ?? "" }}
          defaultUnsubscribeText={DEFAULT_UNSUBSCRIBE_TEXT[locale === "en" ? "en" : "pl"]}
        />
      </section>
      <section aria-labelledby="campaign-actions" className="glass-dense grid gap-4 rounded-lg p-5">
        <h3 id="campaign-actions" className="text-base font-semibold">
          {t("settings.actions")}
        </h3>
        <DuplicateCampaign campaignId={id} />
        <DeleteCampaign campaignId={id} name={data.name} />
      </section>
    </div>
  );
}
