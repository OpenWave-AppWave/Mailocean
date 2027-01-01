import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CategoryBadge } from "@/components/category-badge";
import { Badge } from "@/components/ui/badge";
import { FormMessage } from "@/components/form-message";
import { handoverStates } from "@/lib/connect/handover";
import { withoutQueryValues } from "@/lib/db";
import { answerAddress } from "@/lib/member-reply";
import { getConversation } from "@/lib/replies";
import { requireMember } from "@/lib/session";
import { pendingValue } from "@/lib/value-message";
import { Handover } from "../../crm/handover";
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
  const handover = data.reply.kind === "reply" && data.contact.leadStatus ? (await handoverStates([data.contact.id]))?.get(data.contact.id) : null;
  const name = [data.contact.firstName, data.contact.lastName].filter(Boolean).join(" ");
  const answerTo = answerAddress(data.reply.fromEmail);
  const back = new URLSearchParams(Object.entries(query).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
  return (
    <InboxView query={query} selectedId={id}>
    <div key={id} className="grid min-w-0 grid-cols-1 gap-5">
      <Link href={back.size ? `/inbox?${back}` : "/inbox"} className="inline-flex items-center gap-1.5 justify-self-start text-sm text-text-secondary underline-offset-2 hover:underline lg:hidden">
        {t("back")}
      </Link>
      <section aria-labelledby="reply-title" className="surface-panel grid gap-3 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="reply-title" className="min-w-0 truncate text-base font-medium">
            {data.reply.subject || t("noSubject")}
          </h2>
          {data.reply.kind === "junk" && <Badge variant="warning">{t("fromJunk")}</Badge>}
          {data.reply.kind === "reply" || (data.reply.kind === "junk" && data.reply.category) ? <CategoryBadge category={data.reply.category} /> : data.reply.kind !== "junk" && <span className="text-sm text-text-secondary">{t(`kinds.${data.reply.kind}`)}</span>}
        </div>
        <p className="text-sm text-text-secondary">
          <Link href={`/contacts/${data.contact.id}`} className="underline underline-offset-2">
            {name || data.contact.email}
          </Link>
          {data.contact.company && `, ${data.contact.company}`}
          {data.campaign?.name && (
            <>
              {", "}
              <Link href={`/campaigns/${data.campaign.id}`} className="underline underline-offset-2">
                {data.campaign.name}
              </Link>
            </>
          )}
        </p>
        {data.reply.summary && (
          <div className="grid gap-1 text-sm">
            <p className="text-xs text-muted-foreground">
              {t("summary")}
              {data.reply.categorySetBy === "ai" && `, ${t("byAi")}`}
              {data.reply.categorySetBy === "rule" && `, ${t("byRule")}`}
            </p>
            <p className="max-w-[68ch]">{data.reply.summary}</p>
          </div>
        )}
        <ReplyControls
          replyId={data.reply.id}
          kind={data.reply.kind}
          category={data.reply.category ?? ""}
          handled={data.reply.handled}
          contactId={data.contact.id}
          leadStatus={data.contact.leadStatus ?? ""}
          managed={handover?.managed ?? false}
          blockable={data.reply.kind === "reply" && data.reply.category === "unsubscribe" && data.reply.categorySetBy !== "member" && !data.reply.verified}
        />
        {handover && <Handover contactId={data.contact.id} replyId={data.reply.id} name={name || data.contact.email} handover={handover} />}
      </section>

      <section aria-labelledby="thread-title" className="grid gap-3">
        <h2 id="thread-title" className="text-base font-medium">
          {t("conversation")}
        </h2>
        <ol className="grid grid-cols-1 gap-3">
          {data.thread.map((m) => (
            <li
              key={`${m.from}-${m.id}`}
              // Their words are the work unit (framed); our sent mail sits on the plane behind a rule.
              className={m.from === "us" ? "grid gap-2 py-2 pl-4 shadow-[inset_2px_0_0_var(--border)] sm:mr-12" : "surface-panel grid gap-2 p-4 sm:ml-12"}
            >
              <p className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-text-secondary">
                  {m.from === "us" ? (m.sentBy ? t("fromMember", { name: m.sentBy }) : t("fromUs")) : m.fromEmail}
                  {m.from === "them" && m.kind === "junk" && <span className="text-warning">, {t("fromJunk")}</span>}
                  {m.from === "them" && !m.verified && <span className="text-warning">, {t("unverified")}</span>}
                </span>
                <span className="tabular-nums">{format.dateTime(m.at, { dateStyle: "medium", timeStyle: "short" })}</span>
              </p>
              {m.from === "them" && m.fromEmail.toLowerCase() !== data.contact.email.toLowerCase() && (
                <p className="text-xs text-warning">{t("otherSender", { from: m.fromEmail, contact: data.contact.email })}</p>
              )}
              <p className="text-sm font-medium">{m.subject}</p>
              <div className="max-w-[68ch] text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body}</div>
            </li>
          ))}
        </ol>
      </section>

      {data.reply.kind === "reply" && !answerTo && <FormMessage error={t("composer.errors.recipient_unclear")} />}
      {data.reply.kind === "reply" && data.mailbox && answerTo && (
        <ReplyComposer replyId={data.reply.id} from={data.mailbox} to={answerTo} contactEmail={data.contact.email} value={value} />
      )}
    </div>
    </InboxView>
  );
}
