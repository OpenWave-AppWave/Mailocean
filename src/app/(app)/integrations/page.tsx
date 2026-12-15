import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { hubspotClient, HubspotError, type Pipeline } from "@/lib/hubspot";
import { suggestStageMap } from "@/lib/hubspot-stages";
import { hubspotSettings } from "@/lib/hubspot-sync";
import { requireMember } from "@/lib/session";
import { aiModelStatus, secretStatus } from "@/lib/app-secrets";
import { redirectUri } from "@/lib/microsoft";
import { listModels } from "@/lib/openai";
import { CopyField } from "@/components/copy-field";
import { AiModelForm } from "./ai-model";
import { ApiKeyCard } from "./api-keys";
import { HubspotForm } from "./hubspot-form";
import { SmtpForm } from "./smtp-form";
import { smtpStatus } from "@/lib/system-mail";
import { verifierError } from "@/lib/verification";

export async function generateMetadata(): Promise<Metadata> {
  await requireMember();
  return { title: (await getTranslations("integrations"))("title") };
}

export default async function IntegrationsPage() {
  await requireMember();
  const [settings, keys, model, models, smtp, verifier, t, format] = await Promise.all([
    hubspotSettings(),
    secretStatus(),
    aiModelStatus(),
    listModels(),
    smtpStatus(),
    verifierError(),
    getTranslations("integrations"),
    getFormatter(),
  ]);
  const openaiSet = keys.some((k) => k.name === "openai" && k.set);
  let pipelines: Pipeline[] = [];
  let problem: string | null = null;
  if (settings.configured) {
    try {
      pipelines = await hubspotClient().pipelines();
    } catch (error) {
      problem = error instanceof HubspotError && (error.status === 401 || error.status === 403) ? "hubspot_unauthorized" : "hubspot_failed";
    }
  }
  const config = settings.row?.config ?? {};
  const pipeline = pipelines.find((p) => p.id === config.pipelineId) ?? pipelines[0];

  return (
    <div className="grid max-w-3xl gap-6">
      <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
      <section aria-labelledby="api-keys" className="glass-dense grid gap-4 rounded-lg p-5">
        <div className="grid gap-1">
          <h2 id="api-keys" className="text-base font-semibold">
            {t("keys.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("keys.intro")}</p>
        </div>
        <ul className="grid gap-3">
          {keys.map((k) => (
            <ApiKeyCard
              key={k.name}
              status={{
                name: k.name,
                set: k.set,
                last4: k.last4,
                changed: k.updatedAt ? t("keys.changed", { name: k.updatedBy ?? t("keys.system"), date: format.dateTime(k.updatedAt, { dateStyle: "medium", timeStyle: "short" }) }) : null,
                warning:
                  k.name === "millionverifier" && k.set && verifier
                    ? t(`keys.verifierErrors.${verifier.error}`, { date: format.dateTime(new Date(verifier.at), { dateStyle: "medium", timeStyle: "short" }) })
                    : null,
              }}
            />
          ))}
        </ul>
      </section>
      <section aria-labelledby="smtp-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <div className="grid gap-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 id="smtp-title" className="text-base font-semibold">
              {t("smtp.title")}
            </h2>
            <span className={smtp ? "inline-flex items-center gap-1.5 text-xs font-medium text-success" : "text-xs text-text-secondary"}>
              {smtp && <span aria-hidden className="size-1.5 rounded-full bg-current" />}
              {smtp ? t("smtp.on") : t("smtp.off")}
            </span>
          </div>
          <p className="text-sm text-text-secondary">{t("smtp.intro")}</p>
          {smtp?.updatedAt && (
            <p className="text-xs text-muted-foreground">
              {t("keys.changed", { name: smtp.updatedBy ?? t("keys.system"), date: format.dateTime(smtp.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
            </p>
          )}
        </div>
        <SmtpForm saved={smtp && { host: smtp.host, port: smtp.port, username: smtp.username, fromEmail: smtp.fromEmail, fromName: smtp.fromName }} />
      </section>
      <section aria-labelledby="microsoft-setup" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="grid gap-1">
          <h2 id="microsoft-setup" className="text-base font-semibold">
            {t("microsoft.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("microsoft.intro")}</p>
        </div>
        <ol className="grid list-decimal gap-1.5 pl-5 text-sm">
          {["1", "2", "3", "4", "5", "6"].map((step) => (
            <li key={step}>{t(`microsoft.steps.${step}`)}</li>
          ))}
        </ol>
        <CopyField label={t("microsoft.redirect")} value={redirectUri()} />
      </section>
      <section aria-labelledby="ai-model-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="grid gap-1">
          <h2 id="ai-model-title" className="text-base font-semibold">
            {t("model.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("model.intro")}</p>
          <p className="text-sm">
            {t("model.current", { model: model.model })}
            {model.updatedAt && (
              <span className="text-xs text-muted-foreground">
                {" · "}
                {t("keys.changed", { name: model.updatedBy ?? t("keys.system"), date: format.dateTime(model.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
              </span>
            )}
          </p>
        </div>
        {!openaiSet ? (
          <p className="text-sm text-text-secondary">{t("model.needsKey")}</p>
        ) : models ? (
          <AiModelForm current={model.model} models={models} />
        ) : (
          <p className="text-sm text-warning">{t("model.listFailed")}</p>
        )}
      </section>
      <section aria-labelledby="hubspot" className="glass-dense grid gap-4 rounded-lg p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="hubspot" className="text-base font-semibold">
            HubSpot
          </h2>
          <span className={settings.row?.enabled && settings.configured && !problem ? "text-sm font-medium text-success" : "text-sm text-text-secondary"}>
            {!settings.configured ? t("status.missing") : problem ? t(`errors.${problem}`) : settings.row?.enabled ? t("status.on") : t("status.off")}
          </span>
        </div>
        <p className="text-sm text-text-secondary">{t("intro")}</p>
        {!settings.configured && <p className="text-sm">{t("setup")}</p>}
        {settings.row && (
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            {(
              [
                ["lastSync", settings.row.lastSyncAt ? format.dateTime(settings.row.lastSyncAt, { dateStyle: "medium", timeStyle: "short" }) : "—"],
                ["contacts", settings.links.contacts],
                ["deals", settings.links.deals],
                ["notes", settings.links.notes],
              ] as const
            ).map(([key, value]) => (
              <div key={key} className="rounded-md border border-border p-3">
                <dt className="text-xs text-text-secondary">{t(`stats.${key}`)}</dt>
                <dd className="font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {settings.row?.lastError && (
          <p role="alert" className="text-sm text-destructive">
            {t("lastError", { code: settings.row.lastError })}
          </p>
        )}
        {pipeline && (
          <HubspotForm
            pipelines={pipelines}
            initial={{
              enabled: settings.row?.enabled ?? false,
              pipelineId: pipeline.id,
              stageMap: config.pipelineId === pipeline.id && config.stageMap ? { ...suggestStageMap(pipeline), ...config.stageMap } : suggestStageMap(pipeline),
            }}
          />
        )}
      </section>
    </div>
  );
}
