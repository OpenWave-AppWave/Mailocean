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
import { Facts } from "@/components/facts";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { AiModelForm } from "./ai-model";
import { ApiKeyCard } from "./api-keys";
import { HubspotForm } from "./hubspot-form";
import { SmtpForm } from "./smtp-form";
import { smtpStatus } from "@/lib/system-mail";
import { verifierError } from "@/lib/verification";
import type { SecretName } from "@/lib/app-secrets";
import type { ReactNode } from "react";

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
  let problem: "errors.hubspot_unauthorized" | "errors.hubspot_failed" | null = null;
  if (settings.configured) {
    try {
      pipelines = await hubspotClient().pipelines();
    } catch (error) {
      problem = error instanceof HubspotError && (error.status === 401 || error.status === 403) ? "errors.hubspot_unauthorized" : "errors.hubspot_failed";
    }
  }
  const config = settings.row?.config ?? {};
  const pipeline = pipelines.find((p) => p.id === config.pipelineId) ?? pipelines[0];

  const dated = (name: string | null, at: Date) => t("keys.changed", { name: name ?? t("keys.system"), date: format.dateTime(at, { dateStyle: "medium", timeStyle: "short" }) });
  const card = (name: SecretName) => {
    const k = keys.find((key) => key.name === name);
    if (!k) return null;
    return (
      <ApiKeyCard
        key={k.name}
        status={{
          name: k.name,
          set: k.set,
          last4: k.last4,
          changed: k.updatedAt ? dated(k.updatedBy, k.updatedAt) : null,
          warning:
            k.name === "millionverifier" && k.set && verifier
              ? t(`keys.verifierErrors.${verifier.error}`, { date: format.dateTime(new Date(verifier.at), { dateStyle: "medium", timeStyle: "short" }) })
              : null,
        }}
      />
    );
  };
  const hubspotOn = settings.row?.enabled && settings.configured && !problem;

  return (
    <div className="grid max-w-work gap-10">
      <div className="grid gap-4">
        <PageHeader title={t("title")} description={t("keys.intro")} />
        <nav aria-label={t("groups.nav")}>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {GROUPS.map((group) => (
              <li key={group}>
                <a href={`#${group}`} className="text-text-secondary underline decoration-1 underline-offset-4 transition-colors duration-150 hover:text-foreground">
                  {t(`groups.${group}.title`)}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>

      <Group id="ai" title={t("groups.ai.title")} intro={t("groups.ai.intro")}>
        <ul className="grid gap-3">{card("openai")}</ul>
        <section aria-labelledby="ai-model-title" className="grid gap-3 surface-panel p-4">
          <div className="grid gap-1">
            <h3 id="ai-model-title" className="text-base font-medium">
              {t("model.title")}
            </h3>
            <p className="text-sm text-text-secondary">{t("model.intro")}</p>
            <p className="text-sm">{t("model.current", { model: model.model })}</p>
            {model.updatedAt && <p className="text-xs text-muted-foreground">{dated(model.updatedBy, model.updatedAt)}</p>}
          </div>
          {!openaiSet ? (
            <p className="text-sm text-text-secondary">{t("model.needsKey")}</p>
          ) : models ? (
            <AiModelForm current={model.model} models={models} />
          ) : (
            <p className="text-sm text-warning">{t("model.listFailed")}</p>
          )}
        </section>
      </Group>

      <Group id="leads" title={t("groups.leads.title")} intro={t("groups.leads.intro")}>
        <ul className="grid gap-3">
          {card("apollo")}
          {card("apify")}
        </ul>
      </Group>

      <Group
        id="crm"
        title="HubSpot"
        intro={t("intro")}
        status={
          <Badge variant={hubspotOn ? "success" : problem ? "danger" : "neutral"}>
            {!settings.configured ? t("status.missing") : problem ? t(problem) : settings.row?.enabled ? t("status.on") : t("status.off")}
          </Badge>
        }
      >
        <ul className="grid gap-3">{card("hubspot")}</ul>
        {!settings.configured && <p className="text-sm">{t("setup")}</p>}
        {settings.row && (
          <Facts
            items={(
              [
                ["lastSync", settings.row.lastSyncAt ? format.dateTime(settings.row.lastSyncAt, { dateStyle: "medium", timeStyle: "short" }) : "—"],
                ["contacts", settings.links.contacts],
                ["deals", settings.links.deals],
                ["notes", settings.links.notes],
              ] as const
            ).map(([key, value]) => ({ key, label: t(`stats.${key}`), value: <span className="tabular-nums">{value}</span> }))}
          />
        )}
        {settings.row?.lastError && (
          <p role="alert" className="text-sm text-destructive">
            {t("lastError", { code: settings.row.lastError })}
          </p>
        )}
        {pipeline && (
          <div className="surface-panel p-4">
          <HubspotForm
            pipelines={pipelines}
            initial={{
              enabled: settings.row?.enabled ?? false,
              pipelineId: pipeline.id,
              stageMap: config.pipelineId === pipeline.id && config.stageMap ? { ...suggestStageMap(pipeline), ...config.stageMap } : suggestStageMap(pipeline),
            }}
          />
          </div>
        )}
      </Group>

      <Group id="deliverability" title={t("groups.deliverability.title")} intro={t("groups.deliverability.intro")}>
        <ul className="grid gap-3">
          {card("millionverifier")}
          {card("spamhaus")}
        </ul>
      </Group>

      <Group id="microsoft" title={t("microsoft.title")} intro={t("microsoft.intro")}>
        <ol className="grid max-w-[68ch] list-decimal gap-1.5 pl-5 text-sm">
          {["1", "2", "3", "4", "5", "6"].map((step) => (
            <li key={step}>{t(`microsoft.steps.${step}`)}</li>
          ))}
        </ol>
        <CopyField label={t("microsoft.redirect")} value={redirectUri()} />
        <ul className="grid gap-3">
          {card("microsoft_client_id")}
          {card("microsoft_client_secret")}
        </ul>
      </Group>

      <Group
        id="mail"
        title={t("smtp.title")}
        intro={t("smtp.intro")}
        status={
          <Badge variant={smtp ? "success" : "neutral"}>{smtp ? t("smtp.on") : t("smtp.off")}</Badge>
        }
      >
        {smtp?.updatedAt && <p className="text-xs text-muted-foreground">{dated(smtp.updatedBy, smtp.updatedAt)}</p>}
        <div className="surface-panel p-4">
          <SmtpForm saved={smtp && { host: smtp.host, port: smtp.port, username: smtp.username, fromEmail: smtp.fromEmail, fromName: smtp.fromName }} />
        </div>
      </Group>
    </div>
  );
}

// One section per purpose (UI polish after feature 025): each service sits next to the settings it unlocks.
const GROUPS = ["ai", "leads", "crm", "deliverability", "microsoft", "mail"] as const;
type GroupId = (typeof GROUPS)[number];
function Group({ id, title, intro, status, children }: { id: GroupId; title: string; intro: string; status?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="grid scroll-mt-20 gap-3">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id={`${id}-title`} className="text-base font-medium">
            {title}
          </h2>
          {status}
        </div>
        <p className="max-w-[68ch] text-sm text-text-secondary">{intro}</p>
      </div>
      {children}
    </section>
  );
}
