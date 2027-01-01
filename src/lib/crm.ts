import { and, asc, count, desc, eq, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { campaign, contact, contactNote, LEAD_STATUSES, leadChange, leadEvent, leadTask, memberMessage, reply, sentMessage, UNCONFIRMED, user } from "@/db/schema";
import { toStorable } from "@/lib/contact-import";
import { db, type Executor } from "@/lib/db";
import { isManaged, managedSql } from "@/lib/deals";
import { type Actor, memberOf, originOf, shownOrigin, type ShownOrigin } from "@/lib/origin";
import type { Result } from "@/lib/team";

export type LeadStage = (typeof LEAD_STATUSES)[number];
export const OPEN_STAGES: LeadStage[] = ["new", "in_progress", "meeting", "proposal"];
export const MAX_NOTE = 5000;
export const MAX_TASK_TITLE = 200;
export const MAX_LEAD_VALUE = 1_000_000_000;
const ZONE = "Europe/Warsaw";

/** Today's date in Warsaw as YYYY-MM-DD: task due days are calendar days, not instants. */
export const todayIn = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** A real calendar day within a sensible range (Date.parse would roll 2026-02-31 into March). */
export function validDueDay(day: string, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) return false;
  const year = Number(day.slice(0, 4));
  return year >= now.getUTCFullYear() - 1 && year <= now.getUTCFullYear() + 5;
}

/** Active members, for owner and assignee choices. */
export function activeMembers() {
  return db.select({ id: user.id, name: user.name }).from(user).where(isNull(user.deactivatedAt)).orderBy(asc(user.name));
}

async function isActiveMember(id: string, on: Executor) {
  const [row] = await on.select({ id: user.id }).from(user).where(and(eq(user.id, id), isNull(user.deactivatedAt)));
  return Boolean(row);
}

/** A lead sent to Hydrophone changes its stage and value only by what Hydrophone says. */
const fromConnection = (actor: Actor | null) => typeof actor === "object" && actor?.kind === "connection";

/**
 * Moves a lead to a stage, or out of the pipeline with null, and records the change in its history. With `expected`
 * (an Undo) the move applies only while the lead is still in `expected.stage` (null = out of the pipeline), else
 * `changed`; a lead brought back into the pipeline gets `expected.leadAt`, its pipeline age before the removal.
 */
export async function setLeadStage(
  contactId: string,
  stage: LeadStage | null,
  actor: Actor | null,
  expected?: { stage: LeadStage | null; leadAt?: Date | null },
  on: Executor = db,
): Promise<Result> {
  return on.transaction(async (tx) => {
    const [current] = await tx.select({ stage: contact.leadStatus }).from(contact).where(eq(contact.id, contactId)).for("update");
    if (!current) return { ok: false, error: "not_found" };
    if (expected && current.stage !== expected.stage) return { ok: false, error: "changed" };
    if (current.stage === stage) return { ok: true };
    if (!fromConnection(actor) && (await isManaged(tx, contactId))) return { ok: false, error: "managed_elsewhere" };
    // Encoded like the column (timestamp without time zone), not as a raw Date parameter.
    const since = expected?.leadAt ? sql.param(expected.leadAt, contact.leadAt) : sql`now()`;
    await tx
      .update(contact)
      .set({ leadStatus: stage, leadAt: stage ? sql`coalesce(${contact.leadAt}, ${since})` : null, updatedAt: new Date() })
      .where(eq(contact.id, contactId));
    await tx.insert(leadEvent).values({ contactId, actorId: memberOf(actor), ...originOf(actor), fromStage: current.stage, toStage: stage });
    return { ok: true };
  });
}

/**
 * An automatic move that only applies while the lead is still where the caller expects (`from`; null = not a
 * lead yet): AI categories make new leads, a first answer moves "new" on. A member's own choice always wins.
 * Says whether it moved the lead.
 */
export async function advanceLead(contactId: string, from: LeadStage | null, to: LeadStage, actor: Actor | null, on: Executor = db) {
  // A member whose latest decision took the contact out of the pipeline said it is not a lead: automation leaves it alone.
  const removedByMember = sql`coalesce((select e.to_stage is null from ${leadEvent} e where e.contact_id = "contact"."id" and e.actor_id is not null order by e.created_at desc limit 1), false)`;
  return on.transaction(async (tx) => {
    const [moved] = await tx
      .update(contact)
      .set({ leadStatus: to, leadAt: sql`coalesce(${contact.leadAt}, now())`, updatedAt: new Date() })
      .where(and(eq(contact.id, contactId), sql`not ${managedSql}`, from ? eq(contact.leadStatus, from) : and(isNull(contact.leadStatus), sql`not ${removedByMember}`)))
      .returning({ id: contact.id });
    if (moved) await tx.insert(leadEvent).values({ contactId, actorId: memberOf(actor), ...originOf(actor), fromStage: from, toStage: to });
    return Boolean(moved);
  });
}

/** Owner and value of a lead; `undefined` leaves a field as it is. Each one that changed goes to the history. */
export async function setLeadDetails(contactId: string, details: { ownerId?: string | null; value?: number | null }, actor: Actor | null, on: Executor = db): Promise<Result> {
  return on.transaction(async (tx) => {
    const [current] = await tx.select({ ownerId: contact.leadOwnerId, value: contact.leadValue }).from(contact).where(eq(contact.id, contactId)).for("update");
    if (!current) return { ok: false, error: "not_found" };
    const changes = { value: details.value !== undefined && details.value !== current.value, owner: details.ownerId !== undefined && details.ownerId !== current.ownerId };
    // Members may still hand a sent lead to a colleague; an API key or an assistant may not touch it (K23).
    if (!fromConnection(actor) && (changes.value || (changes.owner && typeof actor !== "string")) && (await isManaged(tx, contactId))) return { ok: false, error: "managed_elsewhere" };
    // Only a new owner must be active: a lead kept by a since-deactivated member stays editable.
    if (details.ownerId && details.ownerId !== current.ownerId && !(await isActiveMember(details.ownerId, tx))) return { ok: false, error: "not_found" };
    await tx
      .update(contact)
      .set({
        ...(details.ownerId !== undefined && { leadOwnerId: details.ownerId }),
        ...(details.value !== undefined && { leadValue: details.value }),
        updatedAt: new Date(),
      })
      .where(eq(contact.id, contactId));
    const by = { contactId, actorId: memberOf(actor), ...originOf(actor) };
    if (changes.value) await tx.insert(leadChange).values({ ...by, field: "value", fromValue: current.value, toValue: details.value });
    if (changes.owner) await tx.insert(leadChange).values({ ...by, field: "owner", fromOwnerId: current.ownerId, toOwnerId: details.ownerId });
    return { ok: true };
  });
}

export async function addNote(contactId: string, author: Actor, body: string, on: Executor = db): Promise<Result> {
  const text = toStorable(body).trim();
  if (!text || text.length > MAX_NOTE) return { ok: false, error: "invalid_note" };
  const [person] = await on.select({ id: contact.id }).from(contact).where(eq(contact.id, contactId));
  if (!person) return { ok: false, error: "not_found" };
  await on.insert(contactNote).values({ contactId, authorId: memberOf(author), ...originOf(author), body: text });
  return { ok: true };
}

export async function addTask(contactId: string, creator: Actor, input: { title: string; dueOn: string; assigneeId: string }, on: Executor = db): Promise<Result<{ id: string }>> {
  const title = toStorable(input.title).trim();
  if (!title || title.length > MAX_TASK_TITLE) return { ok: false, error: "invalid_task" };
  if (!validDueDay(input.dueOn)) return { ok: false, error: "invalid_task" };
  if (!(await isActiveMember(input.assigneeId, on))) return { ok: false, error: "not_found" };
  const [person] = await on.select({ id: contact.id }).from(contact).where(eq(contact.id, contactId));
  if (!person) return { ok: false, error: "not_found" };
  const [row] = await on
    .insert(leadTask)
    .values({ contactId, createdById: memberOf(creator), ...originOf(creator), assigneeId: input.assigneeId, title, dueOn: input.dueOn })
    .returning({ id: leadTask.id });
  return { ok: true, id: row.id };
}

export async function setTaskDone(taskId: string, done: boolean, on: Executor = db): Promise<Result> {
  const [row] = await on
    .update(leadTask)
    .set({ doneAt: done ? new Date() : null })
    .where(eq(leadTask.id, taskId))
    .returning({ id: leadTask.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

// ---- Queries

const owner = alias(user, "owner");

/** Every lead for the board, optionally one member's, with the next open task's day. */
export function leadBoard(ownerId?: string) {
  const nextDue = sql<string | null>`(select min(t.due_on) from ${leadTask} t where t.contact_id = "contact"."id" and t.done_at is null)`;
  return db
    .select({
      id: contact.id,
      email: contact.email,
      firstName: contact.firstName,
      lastName: contact.lastName,
      company: contact.company,
      stage: contact.leadStatus,
      value: contact.leadValue,
      owner: owner.name,
      nextDue,
      leadAt: contact.leadAt,
    })
    .from(contact)
    .leftJoin(owner, eq(owner.id, contact.leadOwnerId))
    .where(and(isNotNull(contact.leadStatus), ownerId ? eq(contact.leadOwnerId, ownerId) : undefined))
    .orderBy(desc(contact.leadAt))
    .limit(BOARD_LIMIT);
}

/** Open tasks, oldest due first; one member's or everyone's. */
export function openTasks(assigneeId?: string) {
  const assignee = alias(user, "assignee");
  return db
    .select({
      id: leadTask.id,
      title: leadTask.title,
      dueOn: leadTask.dueOn,
      assignee: assignee.name,
      contactId: contact.id,
      email: contact.email,
      firstName: contact.firstName,
      lastName: contact.lastName,
      company: contact.company,
    })
    .from(leadTask)
    .innerJoin(contact, eq(contact.id, leadTask.contactId))
    .leftJoin(assignee, eq(assignee.id, leadTask.assigneeId))
    .where(and(isNull(leadTask.doneAt), assigneeId ? eq(leadTask.assigneeId, assigneeId) : undefined))
    .orderBy(asc(leadTask.dueOn), asc(leadTask.createdAt))
    .limit(500);
}

/** A member's open tasks due today or earlier: the nav badge. */
export async function dueTaskCount(memberId: string, now = new Date()) {
  const [row] = await db
    .select({ total: count() })
    .from(leadTask)
    .where(and(eq(leadTask.assigneeId, memberId), isNull(leadTask.doneAt), lte(leadTask.dueOn, todayIn(now))));
  return row?.total ?? 0;
}

export type TimelineEntry = {
  id: string;
  at: Date;
  kind: "sent" | "answer" | "reply" | "auto_reply" | "bounce" | "junk" | "note" | "task" | "task_done" | "stage" | "value" | "owner";
  /** For a stage, value or owner: the new one, empty when it was cleared. */
  title: string;
  detail: string | null;
  actor: string | null;
  /** A send whose outcome nobody knows; it is not repeated. */
  unconfirmed?: boolean;
  /** Set when the change came from outside the panel. */
  origin?: ShownOrigin | null;
};

/** The lead's owner, value, notes, tasks and everything that happened with the contact, newest first. `withJunk`: for members only. */
export async function leadDetails(contactId: string, { withJunk = false } = {}) {
  const author = alias(user, "author");
  const assignee = alias(user, "assignee");
  const newOwner = alias(user, "new_owner");
  const [[lead], notes, tasks, sent, answers, replies, events, changes] = await Promise.all([
    db
      .select({ stage: contact.leadStatus, ownerId: contact.leadOwnerId, value: contact.leadValue })
      .from(contact)
      .where(eq(contact.id, contactId)),
    db
      .select({ id: contactNote.id, body: contactNote.body, at: contactNote.createdAt, author: author.name, originKind: contactNote.originKind, originName: contactNote.originName })
      .from(contactNote)
      .leftJoin(author, eq(author.id, contactNote.authorId))
      .where(eq(contactNote.contactId, contactId))
      .orderBy(desc(contactNote.createdAt))
      .limit(100),
    db
      .select({ id: leadTask.id, title: leadTask.title, dueOn: leadTask.dueOn, doneAt: leadTask.doneAt, at: leadTask.createdAt, assignee: assignee.name, originKind: leadTask.originKind, originName: leadTask.originName })
      .from(leadTask)
      .leftJoin(assignee, eq(assignee.id, leadTask.assigneeId))
      .where(eq(leadTask.contactId, contactId))
      .orderBy(asc(leadTask.dueOn))
      .limit(100),
    db
      .select({ id: sentMessage.id, at: sentMessage.sentAt, subject: sentMessage.subject, campaign: campaign.name, error: sentMessage.error })
      .from(sentMessage)
      .innerJoin(campaign, eq(campaign.id, sentMessage.campaignId))
      .where(and(eq(sentMessage.contactId, contactId), eq(sentMessage.status, "sent")))
      .orderBy(desc(sentMessage.sentAt))
      .limit(50),
    db
      .select({ id: memberMessage.id, at: memberMessage.sentAt, subject: memberMessage.subject, actor: author.name })
      .from(memberMessage)
      .leftJoin(author, eq(author.id, memberMessage.sentById))
      .where(and(eq(memberMessage.contactId, contactId), eq(memberMessage.status, "sent")))
      .orderBy(desc(memberMessage.sentAt))
      .limit(50),
    db
      .select({ id: reply.id, at: reply.receivedAt, kind: reply.kind, subject: reply.subject, summary: reply.summary })
      .from(reply)
      .where(and(eq(reply.contactId, contactId), withJunk ? undefined : ne(reply.kind, "junk")))
      .orderBy(desc(reply.receivedAt))
      .limit(50),
    db
      .select({ id: leadEvent.id, at: leadEvent.createdAt, from: leadEvent.fromStage, to: leadEvent.toStage, actor: author.name, originKind: leadEvent.originKind, originName: leadEvent.originName })
      .from(leadEvent)
      .leftJoin(author, eq(author.id, leadEvent.actorId))
      .where(eq(leadEvent.contactId, contactId))
      .orderBy(desc(leadEvent.createdAt))
      .limit(50),
    db
      .select({ id: leadChange.id, at: leadChange.createdAt, field: leadChange.field, value: leadChange.toValue, owner: newOwner.name, actor: author.name, originKind: leadChange.originKind, originName: leadChange.originName })
      .from(leadChange)
      .leftJoin(author, eq(author.id, leadChange.actorId))
      .leftJoin(newOwner, eq(newOwner.id, leadChange.toOwnerId))
      .where(eq(leadChange.contactId, contactId))
      .orderBy(desc(leadChange.createdAt))
      .limit(50),
  ]);
  const timeline: TimelineEntry[] = [
    ...sent.map((m) => ({ id: m.id, at: m.at, kind: "sent" as const, title: m.subject, detail: m.campaign, actor: null, unconfirmed: m.error === UNCONFIRMED })),
    ...answers.map((m) => ({ id: m.id, at: m.at, kind: "answer" as const, title: m.subject, detail: null, actor: m.actor })),
    ...replies.map((r) => ({ id: r.id, at: r.at, kind: r.kind, title: r.subject, detail: r.summary, actor: null })),
    ...notes.map((n) => ({ id: n.id, at: n.at, kind: "note" as const, title: n.body, detail: null, actor: n.author, origin: shownOrigin(n) })),
    ...tasks.map((t) => ({ id: t.id, at: t.at, kind: "task" as const, title: t.title, detail: t.dueOn, actor: t.assignee, origin: shownOrigin(t) })),
    ...tasks.flatMap((t) => (t.doneAt ? [{ id: `${t.id}-done`, at: t.doneAt, kind: "task_done" as const, title: t.title, detail: null, actor: t.assignee }] : [])),
    ...events.map((e) => ({ id: e.id, at: e.at, kind: "stage" as const, title: e.to ?? "", detail: e.from, actor: e.actor, origin: shownOrigin(e) })),
    ...changes.map((c) => ({ id: c.id, at: c.at, kind: c.field, title: c.field === "value" ? String(c.value ?? "") : (c.owner ?? ""), detail: null, actor: c.actor, origin: shownOrigin(c) })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 100);
  return lead ? { ...lead, notes: notes.map((n) => ({ ...n, origin: shownOrigin(n) })), tasks, timeline } : null;
}

export const BOARD_LIMIT = 1000;

/** Counts and value per stage over all leads (not just the cards on the board), optionally one owner's. */
export async function stageTotals(ownerId?: string) {
  const rows = await db
    .select({ stage: contact.leadStatus, count: count(), value: sql<number>`coalesce(sum(${contact.leadValue}), 0)`.mapWith(Number) })
    .from(contact)
    .where(and(isNotNull(contact.leadStatus), ownerId ? eq(contact.leadOwnerId, ownerId) : undefined))
    .groupBy(contact.leadStatus);
  return LEAD_STATUSES.map((stage) => rows.find((r) => r.stage === stage) ?? { stage, count: 0, value: 0 });
}
