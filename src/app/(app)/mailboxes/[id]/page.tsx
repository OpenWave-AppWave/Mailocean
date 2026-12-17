import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { mailboxCampaigns } from "@/lib/campaigns";
import { DAILY_CAP } from "@/lib/mail-discovery";
import { getMailbox } from "@/lib/mailboxes";
import { requireMember } from "@/lib/session";
import { MailboxStatusBadge } from "../status-badge";
import { warmupStatus } from "@/lib/warmup";
import { MicrosoftReconnect } from "../microsoft-connect";
import { EditMailboxForm, MailboxControls } from "./mailbox-forms";
import { MailboxCampaigns } from "./mailbox-campaigns";
import { WarmupForm } from "./warmup-form";
import { MailboxTabs } from "./tabs";
import { AutoRefresh } from "@/components/auto-refresh";
import { MorphName } from "@/components/morph-name";
import { rampedLimit } from "@/lib/send-guard";
import { usedToday } from "@/lib/sending";

export async function generateMetadata({ params }: PageProps<"/mailboxes/[id]">): Promise<Metadata> {
  const { id } = await params;
  await requireMember();
  const mailbox = /^[0-9a-f-]{36}$/i.test(id) ? await getMailbox(id) : null;
  return { title: mailbox?.email ?? (await getTranslations("mailboxes"))("title") };
}

export default async function MailboxPage({ params, searchParams }: PageProps<"/mailboxes/[id]">) {
  const { id } = await params;
  const back = (await searchParams).microsoft;
  // The Microsoft callback's result code (or "ok"), shown once next to "Reconnect".
  const microsoftResult = typeof back === "string" && /^[a-z_]{2,40}$/.test(back) ? back : undefined;
  await requireMember();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [mailbox, warmup, campaigns, t, format] = await Promise.all([getMailbox(id), warmupStatus(id), mailboxCampaigns(id), getTranslations(), getFormatter()]);
  if (!mailbox || !warmup) notFound();
  const now = new Date();
  const [ramp, used] = await Promise.all([rampedLimit(mailbox, now), usedToday(mailbox.id, now)]);
  const placed = warmup.inbox + warmup.spam + warmup.missing;
  const detail = mailbox.statusDetail;
  return (
    <div className="grid max-w-3xl gap-6">
      <div className="grid gap-1">
        <h1 className="truncate text-xl font-semibold tracking-tight">
          <MorphName name={`mailbox-${mailbox.id}`}>{mailbox.email}</MorphName>
        </h1>
        <Link href={`/domains/${mailbox.domainId}`} className="text-sm text-text-secondary underline-offset-2 hover:underline">
          {t("mailboxes.detail.domainLink", { domain: mailbox.domain })}
        </Link>
      </div>
      <MailboxTabs id={mailbox.id} />
      <section aria-labelledby="health-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="health-title" className="text-base font-semibold">
          {t("mailboxes.detail.health")}
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <MailboxStatusBadge status={mailbox.status} paused={mailbox.paused} />
          {detail && (
            <span className="text-sm text-destructive">
              {detail.split("_")[0].toUpperCase()}: {t(`mailboxes.connection.${detail.split("_").slice(1).join("_")}`)}
            </span>
          )}
          <span className="text-sm text-text-secondary tabular-nums">
            {t("mailboxes.detail.lastCheck", {
              date: mailbox.checkedAt ? format.dateTime(mailbox.checkedAt, { dateStyle: "medium", timeStyle: "short" }) : t("mailboxes.status.never"),
            })}
          </span>
        </div>
        {mailbox.paused && mailbox.autoPause && (
          <p className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm">
            {t(`guard.mailbox.${mailbox.autoPause.reason}`, { sent: mailbox.autoPause.sent, bounced: mailbox.autoPause.bounced })}
          </p>
        )}
        <p className="text-sm text-text-secondary tabular-nums">
          {ramp.ramping ? t("guard.ramp.ramping", { used, limit: ramp.limit, day: ramp.day, max: mailbox.dailyLimit }) : t("guard.ramp.full", { used, limit: ramp.limit })}
        </p>
        <MailboxControls id={mailbox.id} email={mailbox.email} paused={mailbox.paused} />
        {mailbox.provider === "microsoft" && <MicrosoftReconnect mailboxId={mailbox.id} email={mailbox.email} result={microsoftResult} />}
      </section>
      <section aria-labelledby="campaigns-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="grid gap-1">
          <h2 id="campaigns-title" className="text-base font-semibold">
            {t("mailboxes.campaigns.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("mailboxes.campaigns.intro")}</p>
        </div>
        <MailboxCampaigns mailboxId={mailbox.id} campaigns={campaigns} />
      </section>
      <section aria-labelledby="warmup-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <div className="grid gap-1">
          <h2 id="warmup-title" className="text-base font-semibold">
            {t("mailboxes.warmup.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("mailboxes.warmup.intro")}</p>
        </div>
        {warmup.enabled && (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(
              [
                ["day", String(warmup.day)],
                ["today", `${warmup.sentToday} / ${warmup.quota}`],
                ["inboxRate", placed ? `${Math.round((warmup.inbox / placed) * 100)}%` : "—"],
                ["spam", String(warmup.spam + warmup.missing)],
              ] as const
            ).map(([key, value]) => (
              <div key={key} className="grid gap-0.5 rounded-md bg-muted/60 p-3">
                <dt className="text-xs text-muted-foreground">{t(`mailboxes.warmup.stats.${key}`)}</dt>
                <dd className="text-lg font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {warmup.enabled && placed > 0 && (
          <p className="text-xs text-text-secondary">{t("mailboxes.warmup.week", { inbox: warmup.inbox, spam: warmup.spam, missing: warmup.missing })}</p>
        )}
        {warmup.enabled && warmup.pool < 2 && <p className="rounded-md bg-warning/10 p-3 text-sm text-warning">{t("mailboxes.warmup.pool")}</p>}
        {warmup.starting && (
          <p role="status" className="flex items-center gap-2 rounded-md bg-muted/60 p-3 text-sm">
            <span aria-hidden className="size-2 animate-pulse rounded-full bg-[var(--brand)]" />
            {t("mailboxes.warmup.starting")}
          </p>
        )}
        {!warmup.enabled && !warmup.starting && warmup.error && (
          <p className="rounded-md bg-warning/10 p-3 text-sm text-warning">{t("mailboxes.warmup.startFailed", { reason: t(warmup.error === "mailbox_unavailable" ? "mailboxes.warmup.errors.mailbox_unavailable" : "mailboxes.warmup.errors.warmup_unverified") })}</p>
        )}
        {warmup.starting && <AutoRefresh />}
        <WarmupForm id={mailbox.id} initial={{ enabled: warmup.enabled || warmup.starting, dailyMax: warmup.dailyMax, replyRate: warmup.replyRate }} />
      </section>
      <section aria-labelledby="settings-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <h2 id="settings-title" className="text-base font-semibold">
          {t("mailboxes.detail.settings")}
        </h2>
        <EditMailboxForm
          id={mailbox.id}
          cap={DAILY_CAP[mailbox.provider]}
          connection={mailbox.provider !== "microsoft"}
          initial={{
            displayName: mailbox.displayName,
            username: mailbox.username,
            password: "",
            smtpHost: mailbox.smtpHost,
            smtpPort: String(mailbox.smtpPort),
            imapHost: mailbox.imapHost,
            imapPort: String(mailbox.imapPort),
            dailyLimit: String(mailbox.dailyLimit),
            minIntervalMinutes: String(mailbox.minIntervalMinutes),
            signature: mailbox.signature ?? "",
          }}
        />
      </section>
    </div>
  );
}
