import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { appConnection, type ConnectionSettings, contact, externalRef, oceanOutbox, reply, user } from "@/db/schema";
import { db } from "@/lib/db";
import { cut, type EventData, type EventResult, sameOrigin, toMinor } from "@/lib/ocean/contract";
import type { Result } from "@/lib/team";
import { ask, noteOutcome, openConnection, peerOf } from "./connections";
import type { Sender } from "./outbox";
import { client } from "./peer";

// "Wyślij do Hydrophone": a member sends a lead, with one reply, to the CRM. Nothing goes there by itself (contract §4).

export type Target = NonNullable<ConnectionSettings["target"]>;
export type Handed = { contactId: string; /** The reply the member saw in the window; null: none. */ replyId: string | null };
type Content = Omit<EventData<"record.send">, "target">;

/** One line, shortened at a space (K15). */
function line(value: string | null, max: number): string | null {
  const text = value?.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  if (!text) return null;
  if (text.length <= max) return text;
  const short = cut(text, max);
  return short.slice(0, short.lastIndexOf(" ") > max / 2 ? short.lastIndexOf(" ") : short.length);
}
/** Our mail reader keeps this much of a reply. */
const STORED_BODY = 20_000;

/** What leaves for one contact: the window shows this, and the event carries it. Null: no such lead any more. */
async function contentOf({ contactId, replyId }: Handed): Promise<Content | null> {
  const [[person], [mail]] = await Promise.all([
    db.select().from(contact).where(and(eq(contact.id, contactId), isNotNull(contact.leadStatus))),
    replyId ? db.select().from(reply).where(and(eq(reply.id, replyId), eq(reply.contactId, contactId))) : [],
  ]);
  if (!person || (replyId && !mail)) return null;
  const name = line([person.firstName, person.lastName].filter(Boolean).join(" "), 200);
  const company = line(person.company, 200);
  const amountMinor = person.leadValue === null ? null : toMinor(String(person.leadValue), "PLN");
  return {
    ref: { type: "contact", id: person.id },
    url: new URL(`/contacts/${person.id}`, process.env.BETTER_AUTH_URL ?? "http://localhost:3000").href,
    person: { name, email: person.email, phone: line(person.phone, 200), company, title: line(person.title, 200) },
    // Never from the mail's subject: a stranger wrote that.
    deal: { title: company ?? name ?? person.email.slice(0, 200), amountMinor, currency: amountMinor === null ? null : "PLN" },
    attribution: null,
    answers: [],
    email: mail
      ? {
          id: mail.id,
          subject: line(mail.subject, 500) ?? "",
          from: line(mail.fromName ? `${mail.fromName} <${mail.fromEmail}>` : mail.fromEmail, 500) ?? mail.fromEmail,
          receivedAt: mail.receivedAt.toISOString(),
          body: mail.body,
          truncated: mail.body.length >= STORED_BODY,
          verified: mail.verified,
        }
      : null,
  };
}

export const recordSend: Sender<"record.send"> = {
  async content(row) {
    const { target, replyId } = row.params as { target: Target; replyId: string | null };
    const content = await contentOf({ contactId: row.subjectId, replyId });
    return content ? { ok: true, data: { ...content, target } } : { ok: false, code: "lead_gone" };
  },
  async delivered(tx, row, baseUrl, result: EventResult<"record.send">) {
    for (const type of ["person", "deal"] as const) {
      const { id, url } = result[type];
      const link = { localType: "contact", localId: row.subjectId, url: leadsThere(url, baseUrl) ? url : null };
      await tx.insert(externalRef).values({ connectionId: row.connectionId, remoteType: type, remoteId: id, ...link }).onConflictDoUpdate({ target: [externalRef.connectionId, externalRef.remoteType, externalRef.remoteId], set: link, setWhere: isNull(externalRef.erasedAt) });
    }
    // Erased here while it was on its way: only the ids stay, so that nothing brings the person back.
    const [still] = await tx.select({ id: contact.id }).from(contact).where(eq(contact.id, row.subjectId)).for("key share");
    if (!still) await tx.update(externalRef).set({ erasedAt: new Date(), url: null }).where(and(eq(externalRef.connectionId, row.connectionId), eq(externalRef.localId, row.subjectId)));
  },
};
/** Members click these links: only to the app itself. In a test of two local apps the browser knows it as localhost. */
const leadsThere = (url: string, baseUrl: string) => sameOrigin(url, baseUrl) || (Boolean(client.testHosts?.length) && URL.canParse(url) && new URL(url).hostname === "localhost");

// ---- The window

export type HandoverWindow = {
  pipelines: { id: string; name: string; stages: { id: string; name: string }[] }[];
  members: { id: string; name: string }[];
  target: Target | null;
  leads: { contactId: string; replyId: string | null; content: Content }[];
  /** Chosen, but no lead any more. */
  gone: number;
};
/** At most this many leads under one confirmation: the window shows each in full. */
export const MAX_LEADS = 25;

/** Asks Hydrophone where a lead can go and puts together what would leave. `replyId` undefined: the newest reply. */
export async function handoverWindow(memberId: string, leads: { contactId: string; replyId?: string }[]): Promise<Result<HandoverWindow>> {
  const connection = await openConnection("hydrophone");
  if (!connection) return { ok: false, error: "not_connected" };
  const outcome = await ask(peerOf(connection), "options.get", { kind: "deals" });
  const error = await noteOutcome(connection.id, outcome);
  if (outcome.kind !== "delivered" || outcome.result.kind !== "deals") return { ok: false, error: error ?? "bad_reply" };
  const { pipelines, members } = outcome.result;
  const newest = await db
    .selectDistinctOn([reply.contactId], { contactId: reply.contactId, id: reply.id })
    .from(reply)
    .where(and(inArray(reply.contactId, leads.map((l) => l.contactId)), eq(reply.kind, "reply")))
    .orderBy(reply.contactId, desc(reply.receivedAt));
  const chosen = leads.map(({ contactId, replyId }) => ({ contactId, replyId: replyId ?? newest.find((r) => r.contactId === contactId)?.id ?? null }));
  const contents = await Promise.all(chosen.map(async (lead) => ({ ...lead, content: await contentOf(lead) })));
  const shown = contents.flatMap(({ content, ...lead }) => (content ? [{ ...lead, content }] : []));
  // The saved place, while it is still there; else the first stage. The owner: the same person there, if there is one.
  const saved = connection.settings.target;
  const there = pipelines.find((p) => p.id === saved?.pipelineId && p.stages.some((st) => st.id === saved.stageId));
  const first = pipelines.find((p) => p.stages.length);
  const [me] = await db.select({ email: user.email }).from(user).where(eq(user.id, memberId));
  const owner = members.find((m) => m.id === saved?.ownerId) ?? members.find((m) => m.email.toLowerCase() === me?.email.toLowerCase());
  const place = there && saved ? { pipelineId: saved.pipelineId, stageId: saved.stageId } : first && { pipelineId: first.id, stageId: first.stages[0].id };
  return { ok: true, pipelines, members: members.map(({ id, name }) => ({ id, name })), target: place ? { ...place, ownerId: owner?.id ?? null } : null, leads: shown, gone: leads.length - shown.length };
}

/** Queues the confirmed leads. One that is on its way already is left alone. */
export async function sendLeads(memberId: string, leads: Handed[], target: Target): Promise<Result<{ ids: string[] }>> {
  const connection = await openConnection("hydrophone");
  if (!connection) return { ok: false, error: "not_connected" };
  return db.transaction(async (tx) => {
    // Held until the end: a connection that is being closed takes these along or stops them.
    const [open] = await tx.select({ state: appConnection.state }).from(appConnection).where(eq(appConnection.id, connection.id)).for("share");
    if (open?.state !== "active") return { ok: false, error: "not_connected" };
    const contactIds = leads.map((l) => l.contactId);
    const alive = new Set((await tx.select({ id: contact.id }).from(contact).where(and(inArray(contact.id, contactIds), isNotNull(contact.leadStatus)))).map((c) => c.id));
    const replyIds = leads.flatMap((l) => (l.replyId ? [l.replyId] : []));
    const replies = replyIds.length ? await tx.select({ id: reply.id, contactId: reply.contactId }).from(reply).where(inArray(reply.id, replyIds)) : [];
    const fit = leads.filter((l) => alive.has(l.contactId) && (!l.replyId || replies.some((r) => r.id === l.replyId && r.contactId === l.contactId)));
    if (!fit.length) return { ok: false, error: "lead_gone" };
    const now = new Date();
    const rows = await tx
      .insert(oceanOutbox)
      .values(fit.map(({ contactId, replyId }) => ({ connectionId: connection.id, type: "record.send", subjectType: "contact", subjectId: contactId, params: { target, replyId }, origin: "mailocean", actorId: memberId, occurredAt: now, nextAttemptAt: now })))
      .onConflictDoNothing()
      .returning({ id: oceanOutbox.id });
    return rows.length ? { ok: true, ids: rows.map((r) => r.id) } : { ok: false, error: "already_sending" };
  });
}

/** After a failed delivery the same event goes again; after a refusal a new one does, since that id is settled there. */
export async function retryHandover(memberId: string, contactId: string): Promise<Result<{ ids: string[] }>> {
  const connection = await openConnection("hydrophone");
  if (!connection) return { ok: false, error: "not_connected" };
  const [last] = await db.select().from(oceanOutbox).where(and(eq(oceanOutbox.connectionId, connection.id), eq(oceanOutbox.type, "record.send"), eq(oceanOutbox.subjectId, contactId))).orderBy(desc(oceanOutbox.occurredAt)).limit(1);
  if (!last || last.state === "delivered") return { ok: false, error: "not_found" };
  if (last.state === "pending") return { ok: false, error: "already_sending" };
  const { target, replyId } = last.params as { target: Target; replyId: string | null };
  if (last.state === "rejected") return sendLeads(memberId, [{ contactId, replyId }], target);
  const [again] = await db
    .update(oceanOutbox)
    .set({ state: "pending", attempts: 0, nextAttemptAt: new Date(), errorCode: null, finishedAt: null })
    .where(and(eq(oceanOutbox.id, last.id), eq(oceanOutbox.state, "dead")))
    .returning({ id: oceanOutbox.id });
  return again ? { ok: true, ids: [again.id] } : { ok: false, error: "already_sending" };
}

// ---- What a lead shows

export type HandoverState = { state: "none" | "sending" | "sent" | "failed"; /** In Hydrophone, once it is there. */ url: string | null; error: string | null };
/** For each contact how far it got; null when no Hydrophone is connected. */
export async function handoverStates(contactIds: string[]): Promise<Map<string, HandoverState> | null> {
  const connection = await openConnection("hydrophone");
  if (!connection) return null;
  const [events, deals] = contactIds.length
    ? await Promise.all([
        db
          .selectDistinctOn([oceanOutbox.subjectId], { contactId: oceanOutbox.subjectId, state: oceanOutbox.state, error: oceanOutbox.errorCode })
          .from(oceanOutbox)
          .where(and(eq(oceanOutbox.connectionId, connection.id), eq(oceanOutbox.type, "record.send"), inArray(oceanOutbox.subjectId, contactIds)))
          .orderBy(oceanOutbox.subjectId, desc(oceanOutbox.occurredAt)),
        db
          .selectDistinctOn([externalRef.localId], { contactId: externalRef.localId, url: externalRef.url })
          .from(externalRef)
          .where(and(eq(externalRef.connectionId, connection.id), eq(externalRef.remoteType, "deal"), eq(externalRef.localType, "contact"), inArray(externalRef.localId, contactIds), isNull(externalRef.erasedAt)))
          .orderBy(externalRef.localId, sql`${externalRef.createdAt} desc`),
      ])
    : [[], []];
  return new Map(
    contactIds.map((id) => {
      const [event, deal] = [events.find((e) => e.contactId === id), deals.find((d) => d.contactId === id)];
      const failed = event?.state === "rejected" || event?.state === "dead";
      return [id, { state: event?.state === "pending" ? "sending" : failed ? "failed" : deal ? "sent" : "none", url: deal?.url ?? null, error: failed ? event.error : null }];
    }),
  );
}
