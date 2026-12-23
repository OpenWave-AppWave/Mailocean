import { createHash } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, or, sql } from "drizzle-orm";
import { appConnection, type ConnectionSettings, contact, externalRef, oceanOutbox, oceanProposal, reply, suppression, user } from "@/db/schema";
import { db } from "@/lib/db";
import { stopSequences } from "@/lib/deals";
import { cut, type EventData, type EventResult, sameOrigin, toMinor } from "@/lib/ocean/contract";
import { isFreeMailDomain } from "@/lib/reply-parse";
import { isUniqueViolation, type Result } from "@/lib/team";
import { ask, noteOutcome, openConnection, peerOf } from "./connections";
import { askToErase } from "./erased";
import { erasedThere } from "./links";
import type { Sender } from "./outbox";
import { client } from "./peer";
import type { DealStatus } from "./status";

// "Wyślij do Hydrophone": a member sends a lead, with one reply, to the CRM. Nothing goes there by itself (contract §4).

export type Target = NonNullable<ConnectionSettings["target"]>;
export type Handed = { contactId: string; /** The reply the member saw in the window; null: none. */ replyId: string | null };
/** `seen`: the print of the content the member confirmed. */
export type Confirmed = Handed & { seen: string };
type Content = Omit<EventData<"record.send">, "target">;

/** One line without invisible characters, shortened at a space (K15). */
function line(value: string | null, max: number): string | null {
  const text = value?.replace(/\p{Cf}/gu, "").replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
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
  const domain = person.email.slice(person.email.lastIndexOf("@") + 1);
  const amountMinor = person.leadValue === null ? null : toMinor(String(person.leadValue), "PLN");
  return {
    ref: { type: "contact", id: person.id },
    url: new URL(`/contacts/${person.id}`, process.env.BETTER_AUTH_URL ?? "http://localhost:3000").href,
    person: { name, email: person.email, phone: line(person.phone, 200), company, title: line(person.title, 200) },
    // Never from the mail's subject, which a stranger wrote, and never the address, which would outlive an erasure (K25).
    deal: { title: company ?? name ?? (isFreeMailDomain(domain) ? "Lead z MailOcean" : `Lead: ${domain}`), amountMinor, currency: amountMinor === null ? null : "PLN" },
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
    if (await erasedThere(db, row.connectionId, row.subjectId)) return { ok: false, code: "erased_here" };
    const { target, replyId, seen } = row.params as { target: Target; replyId: string | null; seen?: string };
    const content = await contentOf({ contactId: row.subjectId, replyId });
    if (!content) return { ok: false, code: "lead_gone" };
    // Changed after the member looked: only the window shows what leaves now. An event tried before may have arrived there
    // without an answer, so it goes on with what is here now (K29).
    if (seen && row.attempts <= 1 && seen !== printOf(content)) return { ok: false, code: "changed_since" };
    // Asked for no more contact after the member confirmed, while the event waited.
    if (await blocked([row.subjectId], row.occurredAt).then((ids) => ids.size)) return { ok: false, code: "blocked_since" };
    return { ok: true, data: { ...content, target } };
  },
  keep: ({ person, deal, created }) => ({ person: person.id, deal: deal.id, created }),
  async delivered(tx, row, baseUrl, result: EventResult<"record.send">) {
    // The contact first, like an erasure does; erased while this was on its way, it leaves only the ids.
    const [still] = await tx.select({ updatedAt: contact.updatedAt }).from(contact).where(eq(contact.id, row.subjectId)).for("no key update");
    let erasedAt = still ? null : new Date();
    // A trace of this contact's own erasure there, or of one that came before this answer (K37). The same person added
    // here anew is another contact: their link is live again.
    const trace = sql`case when ${externalRef.localId} in (excluded.local_id, '') then ${externalRef.erasedAt} end`;
    for (const type of ["person", "deal"] as const) {
      const { id, url } = result[type];
      const link = { localType: "contact", localId: row.subjectId, url: !erasedAt && leadsThere(url, baseUrl) ? url : null, erasedAt };
      const [kept] = await tx
        .insert(externalRef)
        .values({ connectionId: row.connectionId, remoteType: type, remoteId: id, ...link })
        .onConflictDoUpdate({
          target: [externalRef.connectionId, externalRef.remoteType, externalRef.remoteId],
          set: { localId: link.localId, url: sql`case when ${trace} is null then excluded.url end`, erasedAt: sql`coalesce(${trace}, excluded.erased_at)` },
        })
        .returning({ erasedAt: externalRef.erasedAt });
      // The person was deleted there since, and the deal with them: the answer to a repeated event is still the first one.
      erasedAt = kept.erasedAt;
      if (type === "person" && erasedAt && still) await askToErase(tx, { id: row.connectionId, app: "hydrophone" }, row.subjectId, still.updatedAt);
    }
    // From here on Hydrophone decides its stage, value and owner (K23), and cold mail stops.
    const waiting = and(eq(oceanProposal.subjectId, row.subjectId), eq(oceanProposal.kind, "lead"), eq(oceanProposal.state, "pending"));
    // In the order of ids, as everything that ends several proposals.
    await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(waiting).orderBy(oceanProposal.id).for("update");
    await tx.update(oceanProposal).set({ state: "rejected", errorCode: "managed_elsewhere", decidedAt: new Date() }).where(waiting);
    await stopSequences(tx, row.subjectId);
  },
};
/** Which of these contacts are on the blocklist, by address or domain; `since`: only through a block made after that. */
async function blocked(contactIds: string[], since?: Date): Promise<Set<string>> {
  if (!contactIds.length) return new Set();
  const rows = await db
    .selectDistinct({ id: contact.id })
    .from(contact)
    .innerJoin(suppression, or(and(eq(suppression.kind, "email"), eq(suppression.value, contact.email)), and(eq(suppression.kind, "domain"), eq(suppression.value, sql`split_part(${contact.email}, '@', 2)`))))
    .where(and(inArray(contact.id, contactIds), since && gt(suppression.createdAt, since)));
  return new Set(rows.map((r) => r.id));
}
/** Members click these links: only to the app itself. In a test of two local apps the browser knows it as localhost. */
export const leadsThere = (url: string, baseUrl: string) => sameOrigin(url, baseUrl) || (Boolean(client.testHosts?.length) && URL.canParse(url) && new URL(url).hostname === "localhost");

/** Of what leaves, so that a member's confirmation is for that and nothing else. */
const printOf = (content: Content) => createHash("sha256").update(JSON.stringify(content)).digest("base64url");

/** The print of what would leave now, or null when nothing would. */
export async function printNow(lead: Handed): Promise<string | null> {
  const content = await contentOf(lead);
  return content && printOf(content);
}

// ---- The window

export type HandoverWindow = {
  /** The confirmation is for this Hydrophone and no other. */
  connectionId: string;
  pipelines: { id: string; name: string; stages: { id: string; name: string }[] }[];
  members: { id: string; name: string }[];
  target: Target | null;
  /** What the stages stand for here, from the card. */
  stages: NonNullable<ConnectionSettings["stages"]>;
  leads: { contactId: string; replyId: string | null; content: Content; /** Prints of the content with the reply and without it. */ seen: string; seenAlone: string; /** On the blocklist: MailOcean no longer writes to them. */ blocked: boolean }[];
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
  const refused = await blocked(leads.map((l) => l.contactId));
  const shown = contents.flatMap(({ content, ...lead }) => (content ? [{ ...lead, content, seen: printOf(content), seenAlone: printOf({ ...content, email: null }), blocked: refused.has(lead.contactId) }] : []));
  // The saved place, while it is still there; else the first stage. The owner: the same person there, if there is one.
  const saved = connection.settings.target;
  const there = pipelines.find((p) => p.id === saved?.pipelineId && p.stages.some((st) => st.id === saved.stageId));
  const first = pipelines.find((p) => p.stages.length);
  const [me] = await db.select({ email: user.email }).from(user).where(eq(user.id, memberId));
  const owner = members.find((m) => m.id === saved?.ownerId) ?? members.find((m) => m.email.toLowerCase() === me?.email.toLowerCase());
  const place = there && saved ? { pipelineId: saved.pipelineId, stageId: saved.stageId } : first && { pipelineId: first.id, stageId: first.stages[0].id };
  return { ok: true, connectionId: connection.id, stages: connection.settings.stages ?? {}, pipelines, members: members.map(({ id, name }) => ({ id, name })), target: place ? { ...place, ownerId: owner?.id ?? null } : null, leads: shown, gone: leads.length - shown.length };
}

/** Queues the confirmed leads for the Hydrophone the member saw. One that is on its way already is left alone. */
export async function sendLeads(memberId: string, connectionId: string, leads: Confirmed[], target: Target): Promise<Result<{ ids: string[] }>> {
  const connection = await openConnection("hydrophone");
  if (connection?.id !== connectionId) return { ok: false, error: "not_connected" };
  return db.transaction(async (tx) => {
    // Held until the end: a connection that is being closed takes these along or stops them.
    const [open] = await tx.select({ state: appConnection.state }).from(appConnection).where(eq(appConnection.id, connection.id)).for("share");
    if (open?.state !== "active") return { ok: false, error: "not_connected" };
    const contactIds = leads.map((l) => l.contactId);
    // An erasure waits for this, and then tells Hydrophone about these too.
    const alive = new Set((await tx.select({ id: contact.id }).from(contact).where(and(inArray(contact.id, contactIds), isNotNull(contact.leadStatus))).orderBy(contact.id).for("key share")).map((c) => c.id));
    const replyIds = leads.flatMap((l) => (l.replyId ? [l.replyId] : []));
    const replies = replyIds.length ? await tx.select({ id: reply.id, contactId: reply.contactId }).from(reply).where(inArray(reply.id, replyIds)) : [];
    const fit = leads.filter((l) => alive.has(l.contactId) && (!l.replyId || replies.some((r) => r.id === l.replyId && r.contactId === l.contactId)));
    // In one order, so that two members sending the same leads cannot wait for each other.
    fit.sort((a, b) => a.contactId.localeCompare(b.contactId));
    if (!fit.length) return { ok: false, error: "lead_gone" };
    const now = new Date();
    const rows = await tx
      .insert(oceanOutbox)
      .values(fit.map(({ contactId, replyId, seen }) => ({ connectionId: connection.id, type: "record.send", subjectType: "contact", subjectId: contactId, params: { target, replyId, seen }, origin: "mailocean", actorId: memberId, occurredAt: now, nextAttemptAt: now })))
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
  const { target, replyId, seen } = last.params as { target: Target; replyId: string | null; seen?: string };
  // Blocked since the member last saw the lead: only the window says so, so it has to go from there.
  if (last.state === "rejected" && (await blocked([contactId], last.occurredAt)).size) return { ok: false, error: "blocked_since" };
  if (last.state === "rejected" && (last.errorCode === "changed_since" || !seen)) return { ok: false, error: "changed_since" };
  if (last.state === "rejected") return sendLeads(memberId, connection.id, [{ contactId, replyId, seen: seen as string }], target);
  try {
    const [again] = await db
      .update(oceanOutbox)
      .set({ params: sql`${oceanOutbox.params} - 'seen'`, state: "pending", attempts: 0, nextAttemptAt: new Date(), errorCode: null, finishedAt: null })
      .where(and(eq(oceanOutbox.id, last.id), eq(oceanOutbox.state, "dead")))
      .returning({ id: oceanOutbox.id });
    return again ? { ok: true, ids: [again.id] } : { ok: false, error: "already_sending" };
  } catch (error) {
    // Another member has just sent the lead anew.
    if (isUniqueViolation(error)) return { ok: false, error: "already_sending" };
    throw error;
  }
}

// ---- What a lead shows

export type HandoverState = { /** Its stage and value are Hydrophone's to change. */ managed: boolean; state: "none" | "sending" | "sent" | "failed"; /** In Hydrophone, once it is there. */ url: string | null; error: string | null; /** What Hydrophone last said about it; null before its first word. */ deal: DealStatus | null; /** Its deal was deleted there. */ gone: boolean };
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
          .selectDistinctOn([externalRef.localId], { contactId: externalRef.localId, url: externalRef.url, status: externalRef.status, erasedAt: externalRef.erasedAt })
          .from(externalRef)
          .where(and(eq(externalRef.connectionId, connection.id), eq(externalRef.remoteType, "deal"), eq(externalRef.localType, "contact"), inArray(externalRef.localId, contactIds)))
          // One that is still there before the deleted ones.
          .orderBy(externalRef.localId, sql`${externalRef.erasedAt} is not null`, sql`${externalRef.createdAt} desc`),
      ])
    : [[], []];
  return new Map(
    contactIds.map((id) => {
      const [event, last] = [events.find((e) => e.contactId === id), deals.find((d) => d.contactId === id)];
      const deal = last?.erasedAt ? undefined : last;
      const failed = event?.state === "rejected" || event?.state === "dead";
      return [id, { state: event?.state === "pending" ? "sending" : failed ? "failed" : deal ? "sent" : "none", url: deal?.url ?? null, error: failed ? event.error : null, managed: Boolean(deal), deal: (deal?.status ?? null) as DealStatus | null, gone: Boolean(last?.erasedAt) }];
    }),
  );
}
