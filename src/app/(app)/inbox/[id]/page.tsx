import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CategoryBadge } from "@/components/category-badge";
import { withoutQueryValues } from "@/lib/db";
import { getConversation } from "@/lib/replies";
import { requireMember } from "@/lib/session";
import { pendingValue } from "@/lib/value-message";
import { InboxView } from "../inbox-view";
import { ReplyComposer } from "./reply-composer";
import { ReplyControls } from "./reply-controls";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata(): Promise<Metadata> {
  await requireMember();
  return { title: (await getTranslations("inbox"))("conversation") };
}

export default async function ReplyPage({ params, searchParams }: PageProps<"/inbox/[id]">) {
  await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!UUID.test(id)) notFound();
  const [data, value, t, format] = await Promise.all([withoutQueryValues(getConversation(id)), pendingValue(id), getTranslations("inbox"), getFormatter()]);
  if (!data) notFound();
  const name = [data.contact.firstName, data.contact.lastName].filter(Boolean).join(" ");
  const back = new URLSearchParams(Object.entries(query).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
  return (
    <InboxView query={query} selectedId={id}>
    <div key={id} className="grid min-w-0 grid-cols-1 gap-5">
      <Link href={back.size ? `/inbox?${back}` : "/inbox"} className="inline-flex items-center gap-1.5 justify-self-start text-sm text-text-secondary underline-offset-2 hover:underline lg:hidden">
        <ArrowLeft aria-hidden="true" className="size-4" />
        {t("back")}
      </Link>
      <section aria-labelledby="reply-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="reply-title" className="min-w-0 truncate text-base font-semibold">
            {data.reply.subject || t("noSubject")}
          </h2>
          {data.reply.kind === "reply" ? <CategoryBadge category={data.reply.category} /> : <span className="text-sm text-text-secondary">{t(`kinds.${data.reply.kind}`)}</span>}
        </div>
        <p className="text-sm text-text-secondary">
          <Link href={`/contacts/${data.contact.id}`} className="underline underline-offset-2">
            {name || data.contact.email}
          </Link>
          {data.contact.company && ` · ${data.contact.company}`}
          {data.campaign?.name && (
            <>
              {" · "}
              <Link href={`/campaigns/${data.campaign.id}`} className="underline underline-offset-2">
                {data.campaign.name}
              </Link>
            </>
          )}
        </p>
        {data.reply.summary && (
          <p className="rounded-md bg-muted/60 p-3 text-sm">
            <span className="font-medium">{t("summary")}:</span> {data.reply.summary}
            {data.reply.categorySetBy === "ai" && <span className="text-text-secondary"> · {t("byAi")}</span>}
          </p>
        )}
        <ReplyControls
          replyId={data.reply.id}
          kind={data.reply.kind}
          category={data.reply.category ?? ""}
          handled={data.reply.handled}
          contactId={data.contact.id}
          leadStatus={data.contact.leadStatus ?? ""}
          blockable={data.reply.category === "unsubscribe" && data.reply.categorySetBy === "ai" && !data.reply.verified}
        />
      </section>

      <section aria-labelledby="thread-title" className="grid gap-3">
        <h2 id="thread-title" className="text-base font-semibold">
          {t("conversation")}
        </h2>
        <ol className="grid grid-cols-1 gap-3">
          {data.thread.map((m) => (
            <li
              key={`${m.from}-${m.id}`}
              className={m.from === "us" ? "glass-dense grid gap-2 rounded-lg p-4 sm:mr-12" : "grid gap-2 rounded-lg border border-brand-ink/30 bg-brand/10 p-4 sm:ml-12"}
            >
              <p className="flex flex-wrap justify-between gap-2 text-xs text-text-secondary">
                <span className="font-medium">
                  {m.from === "us" ? (m.sentBy ? t("fromMember", { name: m.sentBy }) : t("fromUs")) : m.fromEmail}
                  {m.from === "them" && !m.verified && <span className="text-warning"> · {t("unverified")}</span>}
                </span>
                <span className="tabular-nums">{format.dateTime(m.at, { dateStyle: "medium", timeStyle: "short" })}</span>
              </p>
              {m.from === "them" && m.fromEmail.toLowerCase() !== data.contact.email.toLowerCase() && (
                <p className="text-xs text-warning">{t("otherSender", { from: m.fromEmail, contact: data.contact.email })}</p>
              )}
              <p className="text-sm font-medium">{m.subject}</p>
              <div className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body}</div>
            </li>
          ))}
        </ol>
      </section>

      {data.reply.kind === "reply" && data.mailbox && (
        <ReplyComposer replyId={data.reply.id} from={data.mailbox} to={data.reply.fromEmail} contactEmail={data.contact.email} value={value} />
      )}
    </div>
    </InboxView>
  );
}
