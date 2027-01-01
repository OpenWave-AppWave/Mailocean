import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { mailboxCampaigns } from "@/lib/campaigns";
import { DAILY_CAP } from "@/lib/mail-discovery";
import { getMailbox } from "@/lib/mailboxes";
import { skippedMessages } from "@/lib/replies";
import { requireMember } from "@/lib/session";
import { MailboxStatusBadge } from "../status-badge";
import { warmupStatus } from "@/lib/warmup";
import { MicrosoftReconnect } from "../microsoft-connect";
import { EditMailboxForm, MailboxControls } from "./mailbox-forms";
import { MailboxCampaigns } from "./mailbox-campaigns";
import { WarmupForm } from "./warmup-form";
import { MailboxTabs } from "./tabs";
import { AutoRefresh } from "@/components/auto-refresh";
import { Facts } from "@/components/facts";
import { StatusLine } from "@/components/status-line";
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
  const [mailbox, warmup, campaigns, skipped, t, format] = await Promise.all([getMailbox(id), warmupStatus(id), mailboxCampaigns(id), skippedMessages(id), getTranslations(), getFormatter()]);
  if (!mailbox || !warmup) notFound();
  const now = new Date();
  const [ramp, used] = await Promise.all([rampedLimit(mailbox, now), usedToday(mailbox.id, now)]);
  const placed = warmup.inbox + warmup.spam + warmup.missing;
  const detail = mailbox.statusDetail;
  const wasDown = mailbox.status === "ok" && mailbox.downSince && mailbox.upSince && now.getTime() - mailbox.upSince.getTime() < 30 * 86_400_000 ? { from: mailbox.downSince, to: mailbox.upSince } : null;
  return (
    <div className="grid max-w-work gap-6">
      {/* PageHeader's title cannot truncate: a long address would widen the page on a phone. Same look, title truncated. */}
      <header className="grid gap-1">
        <h1 className="truncate text-2xl font-medium">
          <MorphName name={`mailbox-${mailbox.id}`}>{mailbox.email}</MorphName>
        </h1>
        <div className="max-w-2xl text-sm text-text-secondary">
          <Link href={`/domains/${mailbox.domainId}`} className="underline decoration-1 underline-offset-2 hover:text-foreground">
            {t("mailboxes.detail.domainLink", { domain: mailbox.domain })}
          </Link>
        </div>
      </header>
      <MailboxTabs id={mailbox.id} />
      <section aria-labelledby="health-title" className="surface-panel grid gap-3 p-5">
        <h2 id="health-title" className="text-base font-medium">
          {t("mailboxes.detail.health")}
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <MailboxStatusBadge status={mailbox.status} paused={mailbox.paused} unread={mailbox.unread} />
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
          <StatusLine tone="error" items={[t(`guard.mailbox.${mailbox.autoPause.reason}`, { sent: mailbox.autoPause.sent, bounced: mailbox.autoPause.bounced })]} />
        )}
        {mailbox.status !== "ok" && mailbox.downSince && <StatusLine tone="error" items={[t("mailboxes.detail.downSince", { date: format.dateTime(mailbox.downSince, { dateStyle: "medium", timeStyle: "short" }) })]} />}
        {wasDown && <StatusLine tone="stale" items={[t("mailboxes.detail.wasDown", { from: format.dateTime(wasDown.from, { dateStyle: "medium", timeStyle: "short" }), to: format.dateTime(wasDown.to, { dateStyle: "medium", timeStyle: "short" }) })]} />}
        {mailbox.status === "ok" && mailbox.junkGone && !mailbox.junkFailedSince && <StatusLine tone="stale" items={[t("mailboxes.detail.junkGone")]} />}
        {mailbox.status === "ok" && mailbox.junkFailedSince && (mailbox.junkOpened || now.getTime() - mailbox.junkFailedSince.getTime() > 3_600_000) && (
          <StatusLine tone={mailbox.junkOpened ? "error" : "stale"} items={[mailbox.junkOpened ? t("mailboxes.detail.junkSince", { date: format.dateTime(mailbox.junkFailedSince, { dateStyle: "medium", timeStyle: "short" }) }) : t("mailboxes.detail.junkNever")]} />
        )}
        {mailbox.unread && (mailbox.status === "ok" || !mailbox.downSince) && (
          <StatusLine
            tone="error"
            items={[mailbox.repliesCheckedAt ? t("mailboxes.detail.unreadSince", { date: format.dateTime(mailbox.repliesCheckedAt, { dateStyle: "medium", timeStyle: "short" }) }) : t("mailboxes.detail.unread")]}
          />
        )}
        {skipped > 0 && <StatusLine tone="stale" items={[t("mailboxes.detail.skipped", { count: skipped })]} />}
        <p className="text-sm text-text-secondary tabular-nums">
          {ramp.ramping ? t("guard.ramp.ramping", { used, limit: ramp.limit, day: ramp.day, max: mailbox.dailyLimit }) : t("guard.ramp.full", { used, limit: ramp.limit })}
        </p>
        <MailboxControls id={mailbox.id} email={mailbox.email} paused={mailbox.paused} />
        {mailbox.provider === "microsoft" && <MicrosoftReconnect mailboxId={mailbox.id} email={mailbox.email} result={microsoftResult} />}
      </section>
      <section aria-labelledby="campaigns-title" className="surface-panel grid gap-3 p-5">
        <div className="grid gap-1">
          <h2 id="campaigns-title" className="text-base font-medium">
            {t("mailboxes.campaigns.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("mailboxes.campaigns.intro")}</p>
        </div>
        <MailboxCampaigns mailboxId={mailbox.id} campaigns={campaigns} />
      </section>
      <section aria-labelledby="warmup-title" className="surface-panel grid gap-4 p-5">
        <div className="grid gap-1">
          <h2 id="warmup-title" className="text-base font-medium">
            {t("mailboxes.warmup.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("mailboxes.warmup.intro")}</p>
        </div>
        {warmup.enabled && (
          <Facts
            items={(
              [
                ["day", String(warmup.day)],
                ["today", `${warmup.sentToday} / ${warmup.quota}`],
                ["inboxRate", placed ? `${Math.round((warmup.inbox / placed) * 100)}%` : "—"],
                ["spam", String(warmup.spam + warmup.missing)],
              ] as const
            ).map(([key, value]) => ({ key, label: t(`mailboxes.warmup.stats.${key}`), value: <span className="text-base tabular-nums">{value}</span> }))}
          />
        )}
        {warmup.enabled && placed > 0 && (
          <p className="text-xs text-muted-foreground">{t("mailboxes.warmup.week", { inbox: warmup.inbox, spam: warmup.spam, missing: warmup.missing })}</p>
        )}
        {warmup.enabled && warmup.pool < 2 && <StatusLine tone="stale" items={[t("mailboxes.warmup.pool")]} />}
        {warmup.starting && (
          <div role="status">
            <StatusLine tone="stale" items={[t("mailboxes.warmup.starting")]} />
          </div>
        )}
        {!warmup.enabled && !warmup.starting && warmup.error && (
          <StatusLine tone="stale" items={[t("mailboxes.warmup.startFailed", { reason: t(warmup.error === "mailbox_unavailable" ? "mailboxes.warmup.errors.mailbox_unavailable" : "mailboxes.warmup.errors.warmup_unverified") })]} />
        )}
        {warmup.starting && <AutoRefresh />}
        <WarmupForm id={mailbox.id} initial={{ enabled: warmup.enabled || warmup.starting, dailyMax: warmup.dailyMax, replyRate: warmup.replyRate }} />
      </section>
      <section aria-labelledby="settings-title" className="surface-panel grid gap-4 p-5">
        <h2 id="settings-title" className="text-base font-medium">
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
