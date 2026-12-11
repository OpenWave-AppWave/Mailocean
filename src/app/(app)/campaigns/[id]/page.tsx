import { Check, CircleAlert, X } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { audienceOptions, getCampaign, getReadiness, knownVariables, listProducts } from "@/lib/campaigns";
import { requireMember } from "@/lib/session";
import { AudienceForm, DeleteCampaign, ScheduleForm, SettingsForm } from "./campaign-forms";
import { Preview } from "./preview";
import { SequenceEditor } from "./sequence-editor";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/campaigns/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: UUID.test(id) ? ((await getCampaign(id))?.name ?? "") : "" };
}

export default async function CampaignPage({ params }: PageProps<"/campaigns/[id]">) {
  await requireMember();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const data = await getCampaign(id);
  if (!data) notFound();
  const [products, options, known, readiness, t] = await Promise.all([
    listProducts(),
    audienceOptions(),
    knownVariables(id),
    getReadiness(id),
    getTranslations("campaigns"),
  ]);
  const chosenMailboxes = options.mailboxes.filter((m) => data.mailboxIds.includes(m.id));

  return (
    <div className="grid max-w-4xl gap-5">
      <h2 className="truncate text-lg font-semibold">{data.name}</h2>

      <section aria-labelledby="readiness" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h3 id="readiness" className="text-base font-semibold">
            {t("readiness.title")}
          </h3>
          <span className={readiness?.ready ? "text-sm font-medium text-success" : "text-sm text-text-secondary"}>
            {readiness?.ready ? t("readiness.ready") : t("readiness.notReady")}
          </span>
        </div>
        <ul className="grid gap-1.5 text-sm">
          {readiness?.items.map((item) => {
            const Icon = item.ok ? Check : item.required ? X : CircleAlert;
            return (
              <li key={`${item.key}-${item.params?.name ?? ""}`} className="flex items-start gap-2">
                <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${item.ok ? "text-success" : item.required ? "text-destructive" : "text-warning"}`} />
                <span>
                  <span className="sr-only">{item.ok ? t("readiness.done") : item.required ? t("readiness.missing") : t("readiness.warning")}: </span>
                  {t(`readiness.items.${item.key}`, item.params ?? {})}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-muted-foreground">{t("readiness.launchLater")}</p>
      </section>

      <section aria-labelledby="settings" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="settings" className="text-base font-semibold">
          {t("settings.title")}
        </h3>
        <SettingsForm
          campaignId={id}
          products={products.map((p) => ({ id: p.id, name: p.name }))}
          initial={{ name: data.name, productId: data.productId ?? "", audience: data.audience ?? "" }}
        />
      </section>

      <section aria-labelledby="sequence" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="sequence" className="text-base font-semibold">
          {t("sequence.title")}
        </h3>
        <SequenceEditor campaignId={id} initialSteps={data.steps} known={[...known]} hasProduct={data.productId !== null} businessDays={data.businessDays} />
      </section>

      <section aria-labelledby="audience" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="audience" className="text-base font-semibold">
          {t("audience.title")}
        </h3>
        <AudienceForm campaignId={id} options={options} initial={{ listIds: data.listIds, mailboxIds: data.mailboxIds }} size={readiness?.audience ?? 0} />
      </section>

      <section aria-labelledby="schedule" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="schedule" className="text-base font-semibold">
          {t("schedule.title")}
        </h3>
        <ScheduleForm
          campaignId={id}
          timeZones={Intl.supportedValuesOf("timeZone")}
          initial={{
            timeZone: data.timeZone,
            sendDays: data.sendDays,
            windowStart: data.windowStart,
            windowEnd: data.windowEnd,
            dailyNewLimit: data.dailyNewLimit,
            businessDays: data.businessDays,
            stopOnCompanyReply: data.stopOnCompanyReply,
          }}
        />
      </section>

      <section aria-labelledby="preview" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="preview" className="text-base font-semibold">
          {t("preview.title")}
        </h3>
        <Preview campaignId={id} mailboxes={chosenMailboxes.map((m) => ({ id: m.id, email: m.email }))} />
      </section>

      <DeleteCampaign campaignId={id} name={data.name} />
    </div>
  );
}
