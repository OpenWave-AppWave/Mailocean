import { Check, CircleAlert, X } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PERSONALIZATION_SOURCES } from "@/db/schema";
import { audienceOptions, getCampaign, getReadiness, knownVariables, listProducts } from "@/lib/campaigns";
import { DEFAULT_UNSUBSCRIBE_TEXT } from "@/lib/compose-message";
import { DEFAULT_LINE_INSTRUCTION } from "@/lib/ai-line";
import { apifyConfigured } from "@/lib/apify";
import { withoutQueryValues } from "@/lib/db";
import { mediaOptions } from "@/lib/media";
import { listLines } from "@/lib/personalization";
import { campaignStats } from "@/lib/sending";
import { CampaignTabs } from "./tabs";
import { requireMember } from "@/lib/session";
import { AudienceForm, DeleteCampaign, LaunchControls, ScheduleForm, SettingsForm } from "./campaign-forms";
import { Personalization } from "./personalization";
import { Preview } from "./preview";
import { SequenceEditor } from "./sequence-editor";
import { ValueMessage } from "./value-message";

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
  const [products, options, known, readiness, stats, lines, media, t, locale] = await Promise.all([
    listProducts(),
    audienceOptions(),
    knownVariables(id),
    getReadiness(id),
    campaignStats(id),
    withoutQueryValues(listLines(id, "all", 0)),
    mediaOptions(),
    getTranslations("campaigns"),
    getLocale(),
  ]);
  const chosenMailboxes = options.mailboxes.filter((m) => data.mailboxIds.includes(m.id));

  return (
    <div className="grid max-w-4xl gap-5">
      <h2 className="truncate text-lg font-semibold">{data.name}</h2>
      <CampaignTabs id={id} />

      <section aria-labelledby="status" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h3 id="status" className="text-base font-semibold">
            {t("launch.title")}
          </h3>
          <span className={data.status === "active" ? "inline-flex items-center gap-2 text-sm font-medium text-success" : "text-sm text-text-secondary"}>
            {data.status === "active" && (
              <span aria-hidden="true" className="relative inline-flex size-2">
                <span className="absolute inset-0 animate-live rounded-full bg-brand" />
                <span className="relative size-2 rounded-full bg-brand" />
              </span>
            )}
            {t(`status.${data.status}`)}
          </span>
        </div>
        {data.status === "paused" && data.autoPause && (
          <p className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm">
            {t("launch.autoPaused", { sent: data.autoPause.sent, bounced: data.autoPause.bounced })}
          </p>
        )}
        <LaunchControls campaignId={id} status={data.status} ready={readiness?.ready ?? false} />
        {data.status !== "draft" && (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(
              [
                ["enrolled", stats.enrolled],
                ["active", stats.active],
                ["finished", stats.finished],
                ["sent", stats.sent],
                ["today", stats.today],
                ...Object.entries(stats.stopped).map(([reason, total]) => [`stopped.${reason}`, total] as const),
              ] as const
            ).map(([key, value]) => (
              <div key={key} className="rounded-md border border-border p-3">
                <dt className="text-xs text-text-secondary">{t(`launch.stats.${key}`)}</dt>
                <dd className="text-xl font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {data.status !== "draft" && (
        <Link href={`/campaigns/${id}/stats`} className="text-sm font-medium underline-offset-2 hover:underline">
          {t("abResults.seeStats")}
        </Link>
      )}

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
          initial={{ name: data.name, productId: data.productId ?? "", audience: data.audience ?? "", unsubscribeText: data.unsubscribeText ?? "" }}
          defaultUnsubscribeText={DEFAULT_UNSUBSCRIBE_TEXT[locale === "en" ? "en" : "pl"]}
        />
      </section>

      <section aria-labelledby="sequence" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="sequence" className="text-base font-semibold">
          {t("sequence.title")}
        </h3>
        <SequenceEditor
          campaignId={id}
          initialSteps={data.steps}
          known={[...known]}
          hasProduct={data.productId !== null}
          businessDays={data.businessDays}
          images={media.images}
          hasValue={Boolean(data.valueBody)}
        />
      </section>

      <section aria-labelledby="value" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="value" className="text-base font-semibold">
          {t("value.title")}
        </h3>
        <ValueMessage
          // Remounts when the saved message changes elsewhere (an AI draft saves it), so the form shows it.
          key={`${data.valueImageId}:${data.valueAttachmentId}:${data.valueBody?.length ?? 0}:${data.valueBody?.slice(0, 40)}`}
          campaignId={id}
          initial={{ body: data.valueBody ?? "", imageId: data.valueImageId, attachmentId: data.valueAttachmentId }}
          known={[...known]}
          images={media.images}
          pdfs={media.pdfs}
        />
      </section>

      <section aria-labelledby="audience" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="audience" className="text-base font-semibold">
          {t("audience.title")}
        </h3>
        <AudienceForm campaignId={id} options={options} initial={{ listIds: data.listIds, mailboxIds: data.mailboxIds }} size={readiness?.audience ?? 0} />
      </section>

      <section aria-labelledby="personalization" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="personalization" className="text-base font-semibold">
          {t("personalization.title")}
        </h3>
        <Personalization
          campaignId={id}
          apify={await apifyConfigured()}
          defaultInstruction={DEFAULT_LINE_INSTRUCTION}
          initial={{
            prompt: data.personalizationPrompt ?? "",
            sources: data.personalizationSources.filter((s): s is (typeof PERSONALIZATION_SOURCES)[number] => (PERSONALIZATION_SOURCES as readonly string[]).includes(s)),
            page: lines,
          }}
        />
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
