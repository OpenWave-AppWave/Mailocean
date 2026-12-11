import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DAILY_CAP } from "@/lib/mail-discovery";
import { getMailbox } from "@/lib/mailboxes";
import { requireMember } from "@/lib/session";
import { MailboxStatusBadge } from "../status-badge";
import { EditMailboxForm, MailboxControls } from "./mailbox-forms";

export async function generateMetadata({ params }: PageProps<"/mailboxes/[id]">): Promise<Metadata> {
  const { id } = await params;
  await requireMember();
  const mailbox = /^[0-9a-f-]{36}$/i.test(id) ? await getMailbox(id) : null;
  return { title: mailbox?.email ?? (await getTranslations("mailboxes"))("title") };
}

export default async function MailboxPage({ params }: PageProps<"/mailboxes/[id]">) {
  const { id } = await params;
  await requireMember();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [mailbox, t, format] = await Promise.all([getMailbox(id), getTranslations(), getFormatter()]);
  if (!mailbox) notFound();
  const detail = mailbox.statusDetail;
  return (
    <div className="grid max-w-3xl gap-6">
      <div className="grid gap-1">
        <h1 className="truncate text-xl font-semibold tracking-tight">{mailbox.email}</h1>
        <Link href={`/domains/${mailbox.domainId}`} className="text-sm text-text-secondary underline-offset-2 hover:underline">
          {t("mailboxes.detail.domainLink", { domain: mailbox.domain })}
        </Link>
      </div>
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
        <MailboxControls id={mailbox.id} email={mailbox.email} paused={mailbox.paused} />
      </section>
      <section aria-labelledby="settings-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <h2 id="settings-title" className="text-base font-semibold">
          {t("mailboxes.detail.settings")}
        </h2>
        <EditMailboxForm
          id={mailbox.id}
          cap={DAILY_CAP[mailbox.provider]}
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
