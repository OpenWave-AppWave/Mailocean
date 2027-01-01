import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Figure, FigureRow } from "@/components/figure";
import { StatusLine } from "@/components/status-line";
import { Badge } from "@/components/ui/badge";
import { requireMember } from "@/lib/session";
import { removedMailboxConversations, waitingReminders } from "@/lib/reminders";
import { campaignStats } from "@/lib/sending";
import { ReadinessList } from "./campaign-nav";
import { loadCampaign, loadReadiness } from "./data";
import { EndConversations } from "./end-conversations";

/** A launched campaign's overview: sending status, key numbers, readiness. A draft opens its first step. */
export default async function CampaignOverviewPage({ params }: PageProps<"/campaigns/[id]">) {
  await requireMember();
  const { id } = await params;
  const data = await loadCampaign(id);
  if (!data) notFound();
  if (data.status === "draft") redirect(`/campaigns/${id}/audience`);
  const [readiness, stats, waiting, orphaned, t, format] = await Promise.all([loadReadiness(id), campaignStats(id), waitingReminders(id), removedMailboxConversations(id), getTranslations("campaigns"), getFormatter()]);

  return (
    <div className="grid gap-10">
      <section aria-labelledby="status" className="grid gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <h3 id="status" className="text-base font-medium">
            {t("launch.title")}
          </h3>
          <Badge variant={data.status === "active" ? "success" : data.status === "paused" ? "warning" : "neutral"}>{t(`status.${data.status}`)}</Badge>
        </div>
        {data.status === "paused" && data.autoPause && (
          <StatusLine tone="error" items={[t("launch.autoPaused", { sent: data.autoPause.sent, bounced: data.autoPause.bounced })]} />
        )}
        {waiting && (
          <StatusLine
            tone="error"
            items={[
              t("launch.waiting", { count: waiting.total }),
              ...waiting.mailboxes.map(({ id: box, email, since, partly, junk }) => {
                const name = box ? (
                  <Link href={`/mailboxes/${box}`} className="font-medium text-foreground underline decoration-1 underline-offset-2">
                    {email}
                  </Link>
                ) : (
                  <b>{email}</b>
                );
                if (!box) return email ? t.rich("launch.unreadRemoved", { mailbox: () => name }) : t("launch.unreadRemovedUnknown");
                if (junk) return t.rich("launch.unreadJunk", { mailbox: () => name });
                return since && !partly ? t.rich("launch.unreadSince", { mailbox: () => name, date: format.dateTime(since, { dateStyle: "medium", timeStyle: "short" }) }) : t.rich("launch.unread", { mailbox: () => name });
              }),
            ]}
          />
        )}
        {orphaned > 0 && <EndConversations campaignId={id} count={orphaned} />}
        <FigureRow>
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
            <Figure key={key} label={t(`launch.stats.${key}`)} value={value} />
          ))}
        </FigureRow>
        <Link href={`/campaigns/${id}/stats`} className="justify-self-start text-sm font-medium underline-offset-2 hover:underline">
          {t("abResults.seeStats")}
        </Link>
      </section>

      <section aria-labelledby="readiness" className="surface-panel grid gap-3 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h3 id="readiness" className="text-base font-medium">
            {t("readiness.title")}
          </h3>
          <Badge variant={readiness?.ready ? "success" : "neutral"}>{readiness?.ready ? t("readiness.ready") : t("readiness.notReady")}</Badge>
        </div>
        <ReadinessList items={readiness?.items ?? []} />
      </section>
    </div>
  );
}
