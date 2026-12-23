import { ChevronRightIcon } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { PEER_APPS } from "@/db/schema";
import { requireMember } from "@/lib/session";
import { aiModelStatus, secretStatus, unreadableSecrets } from "@/lib/app-secrets";
import { listConnections } from "@/lib/connect/connections";
import { listKeys } from "@/lib/connect/keys";
import { brandNames } from "@/lib/mailing/brands";
import { withoutQueryValues } from "@/lib/db";
import { redirectUri } from "@/lib/microsoft";
import { listGrants, oauthPossible } from "@/lib/oauth-grants";
import { listModels } from "@/lib/openai";
import { CopyField } from "@/components/copy-field";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { ApiSection } from "./api-section";
import { AiModelForm } from "./ai-model";
import { ApiKeyCard } from "./api-keys";
import { OceanApp } from "./ocean-apps";
import { McpSection } from "./mcp-section";
import { SmtpConfirm, SmtpServer } from "./smtp-form";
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
  const [keys, unreadable, apiKeys, assistants, connections, brands, model, models, smtp, verifier, t, format] = await Promise.all([
    secretStatus(),
    unreadableSecrets(),
    withoutQueryValues(listKeys()),
    withoutQueryValues(listGrants()),
    withoutQueryValues(listConnections()),
    brandNames(),
    aiModelStatus(),
    listModels(),
    smtpStatus(),
    verifierError(),
    getTranslations("integrations"),
    getFormatter(),
  ]);
  const openaiSet = keys.some((k) => k.name === "openai" && k.set);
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
          warning: unreadable.has(k.name)
            ? t("keys.unreadable")
            : k.name === "millionverifier" && k.set && verifier
              ? t(`keys.verifierErrors.${verifier.error}`, { date: format.dateTime(new Date(verifier.at), { dateStyle: "medium", timeStyle: "short" }) })
              : null,
        }}
      />
    );
  };

  // Needed again only when the app is registered anew: folded away once both are saved.
  const microsoftSet = keys.every((k) => k.set || !k.name.startsWith("microsoft_"));
  const microsoftSteps = (
    <>
      <ol className="grid max-w-[68ch] list-decimal gap-1.5 pl-5 text-sm">
        {["1", "2", "3", "4", "5", "6"].map((step) => (
          <li key={step}>{t(`microsoft.steps.${step}`)}</li>
        ))}
      </ol>
      <CopyField label={t("microsoft.redirect")} value={redirectUri()} />
    </>
  );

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

      <Group id="deliverability" title={t("groups.deliverability.title")} intro={t("groups.deliverability.intro")}>
        <ul className="grid gap-3">
          {card("millionverifier")}
          {card("spamhaus")}
        </ul>
      </Group>

      <Group id="microsoft" title={t("microsoft.title")} intro={t("microsoft.intro")}>
        {microsoftSet ? (
          <details className="group/steps">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-text-secondary select-none transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRightIcon aria-hidden className="size-4 transition-transform duration-150 group-open/steps:rotate-90" />
              {t("microsoft.how")}
            </summary>
            <div className="grid gap-3 pt-3">{microsoftSteps}</div>
          </details>
        ) : (
          microsoftSteps
        )}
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
          <Badge variant={!smtp ? "neutral" : smtp.trusted && smtp.readable ? "success" : "warning"}>{!smtp ? t("smtp.off") : !smtp.readable ? t("smtp.broken") : smtp.trusted ? t("smtp.on") : t("smtp.confirm.badge")}</Badge>
        }
      >
        {smtp && !smtp.trusted && (
          <div className="surface-panel p-4">
            <SmtpConfirm host={smtp.host} seen={smtp.updatedAt.toISOString()} />
          </div>
        )}
        <div className="surface-panel p-4">
          <SmtpServer
            changed={smtp && dated(smtp.updatedBy, smtp.updatedAt)}
            saved={smtp && { host: smtp.host, port: smtp.port, username: smtp.username, fromEmail: smtp.fromEmail, fromName: smtp.fromName, trusted: smtp.trusted, readable: smtp.readable }}
          />
        </div>
      </Group>

      <Group id="ocean" title={t("ocean.title")} intro={t("ocean.intro")}>
        <ul className="grid gap-3">
          {PEER_APPS.map((app) => (
            <OceanApp key={app} app={app} connection={connections.find((c) => c.app === app) ?? null} />
          ))}
        </ul>
      </Group>

      <Group
        id="api"
        title={t("api.title")}
        intro={t.rich("api.intro", {
          link: (chunks) => (
            <a href="/api/v1/openapi.json" className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">
              {chunks}
            </a>
          ),
        })}
      >
        <div className="surface-panel p-4">
          <ApiSection keys={apiKeys} brands={brands} />
        </div>
        <div className="surface-panel grid gap-5 p-4">
          <McpSection signIn={oauthPossible()} assistants={assistants} address={new URL("/api/mcp", process.env.BETTER_AUTH_URL ?? "http://localhost:3000").href} />
        </div>
      </Group>
    </div>
  );
}

// One section per purpose (UI polish after feature 025): each service sits next to the settings it unlocks.
const GROUPS = ["ai", "leads", "deliverability", "microsoft", "mail", "ocean", "api"] as const;
type GroupId = (typeof GROUPS)[number];
function Group({ id, title, intro, status, children }: { id: GroupId; title: string; intro: ReactNode; status?: ReactNode; children: ReactNode }) {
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
