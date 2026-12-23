import { and, asc, count, eq, exists, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { apiKey, contact, type LEAD_STATUSES, oauthGrant, oceanProposal, piiToken } from "@/db/schema";
import { DECODED, type ProposalInput, type ProposalKind, proposalSubjects } from "@/lib/connect/proposals";
import { peopleByIds } from "@/lib/connect/reads";
import { tokens } from "@/lib/connect/tokens";
import { activeMembers, addNote, addTask, setLeadDetails, setLeadStage, todayIn } from "@/lib/crm";
import { deleteContacts } from "@/lib/contacts";
import { db } from "@/lib/db";
import { findTokens, unmask, unmaskFor } from "@/lib/ocean/pii";
import type { Origin } from "@/lib/origin";
import type { Result } from "@/lib/team";

// Do potwierdzenia: what AI assistants proposed, and people erased in a connected app, for a signed-in member to approve or reject. Only the panel uses this.

type Row = typeof oceanProposal.$inferSelect;
type Wish = { [K in ProposalKind]: { kind: K; input: ProposalInput[K] } }[ProposalKind] | { kind: "erasure" };
/** A proposal made with a key or a sign-in that was revoked since then waits for nobody: it may have been stolen. */
const keyWorks = () =>
  or(
    ne(oceanProposal.source, "mcp"),
    exists(db.select({ id: apiKey.id }).from(apiKey).where(and(sql`${apiKey.id}::text = ${oceanProposal.sourceId}`, isNull(apiKey.revokedAt)))),
    exists(db.select({ id: oauthGrant.id }).from(oauthGrant).where(and(sql`${oauthGrant.id}::text = ${oceanProposal.sourceId}`, isNull(oauthGrant.revokedAt)))),
  );
const stillHere = sql`exists (select 1 from ${contact} c where c.id::text = "ocean_proposal"."subject_id")`;
// An erasure nobody answered in time still holds the mail to that contact, so it goes on asking.
const waiting = () => and(or(and(eq(oceanProposal.state, "pending"), gt(oceanProposal.expiresAt, new Date())), and(eq(oceanProposal.kind, "erasure"), inArray(oceanProposal.state, ["pending", "expired"]), stillHere)), keyWorks());

/** The proposal with its values back; null when a person behind a token was erased or is no longer part of the contact. */
async function wishOf(row: Pick<Row, "kind" | "params" | "subjectId">): Promise<Wish | null> {
  if (row.kind === "erasure") return { kind: "erasure" };
  const used = findTokens(JSON.stringify(row.params));
  const own = used.length ? await tokens.store.linked(used, [row.subjectId]) : new Set();
  if (used.some((token) => !own.has(token))) return null;
  const plain = await unmask(row.params, tokens.store);
  // Before the search for people below: a contact's own long fields would make it slow.
  if (!plain.ok || !DECODED[row.kind].safeParse(plain.value).success) return null;
  const { text, title } = plain.value as { text?: string; title?: string };
  const subjects = await proposalSubjects(row.subjectId, [text ?? title ?? ""]);
  const fits = subjects && (await unmaskFor(row.params, subjects, tokens.store));
  if (!fits?.ok) return null;
  const input = DECODED[row.kind].safeParse(fits.value);
  return input.success && input.data.contactId === row.subjectId ? ({ kind: row.kind, input: input.data } as Wish) : null;
}

export type Decision = {
  id: string;
  from: string;
  at: Date;
  expiresAt: Date;
  contact: { id: string; name: string; stage: (typeof LEAD_STATUSES)[number] | null; value: number | null; owner: string | null };
  /** The contact as shown here; an approval against another one is refused. */
  version: string;
  changed: boolean;
  /** Null: can only be rejected. */
  wish: Wish | null;
};

const PAGE = 25;
/** The oldest proposals that wait, and how many there are. Erasures last: they wait a year, what an assistant proposed two weeks. */
export async function listDecisions(): Promise<{ items: Decision[]; total: number; members: Map<string, string> }> {
  const [rows, [{ total }], members] = await Promise.all([
    db.select().from(oceanProposal).where(waiting()).orderBy(eq(oceanProposal.kind, "erasure"), asc(oceanProposal.createdAt), asc(oceanProposal.id)).limit(PAGE),
    db.select({ total: count() }).from(oceanProposal).where(waiting()),
    activeMembers(),
  ]);
  const people = await peopleByIds([...new Set(rows.map((r) => r.subjectId))]);
  const items: Decision[] = [];
  for (const row of rows) {
    const p = people.get(row.subjectId);
    if (!p) continue;
    const version = p.updatedAt.toISOString();
    items.push({
      id: row.id,
      from: row.sourceName,
      at: row.createdAt,
      expiresAt: row.expiresAt,
      contact: { id: p.id, name: [p.firstName, p.lastName].filter(Boolean).join(" ") || p.email, stage: p.stage, value: p.value, owner: p.ownerName },
      version,
      changed: row.kind === "lead" && row.subjectVersion !== version,
      wish: await wishOf(row),
    });
  }
  return { items, total, members: new Map(members.map((m) => [m.id, m.name])) };
}

export async function decisionCount(): Promise<number> {
  const [{ n }] = await db.select({ n: count() }).from(oceanProposal).where(waiting());
  return n;
}

/** Does what was proposed, as the member's own change. `version` is the contact the member was looking at. */
export async function approveProposal(memberId: string, id: string, version: string): Promise<Result> {
  const [row] = await db.select().from(oceanProposal).where(and(eq(oceanProposal.id, id), waiting()));
  if (!row) return { ok: false, error: "already_decided" };
  const wish = await wishOf(row);
  if (!wish) return { ok: false, error: "proposal_outdated" };
  return db.transaction(async (tx) => {
    // The contact first, like an erasure does.
    const [person] = await tx.select({ updatedAt: contact.updatedAt, stage: contact.leadStatus }).from(contact).where(eq(contact.id, row.subjectId)).for("update");
    const [still] = await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(and(eq(oceanProposal.id, id), waiting())).for("update");
    if (!person || !still) return { ok: false, error: "already_decided" };
    // As the member saw it, also for a note: a new name could make the old one in the text visible.
    if (person.updatedAt.toISOString() !== version) return { ok: false, error: "proposal_changed" };
    // Whoever the text mentions may have been erased since it was read.
    const used = findTokens(JSON.stringify(row.params));
    const alive = used.length ? await tx.select({ token: piiToken.token }).from(piiToken).where(inArray(piiToken.token, used)).orderBy(piiToken.token).for("key share") : [];
    if (alive.length !== used.length) return { ok: false, error: "proposal_outdated" };
    const by: Origin = { kind: row.source, id: row.sourceId, name: row.sourceName, approvedBy: memberId };
    let done: Result = { ok: true };
    if (wish.kind === "erasure") await deleteContacts(memberId, [row.subjectId], false, tx, true);
    else if (wish.kind === "note") done = await addNote(row.subjectId, by, wish.input.text, tx);
    else if (wish.kind === "task") done = wish.input.dueOn < todayIn() ? { ok: false, error: "invalid_task" } : await addTask(row.subjectId, by, wish.input, tx);
    else {
      const { stage, valueMinor, ownerId } = wish.input;
      if (!person.stage && !stage) return { ok: false, error: "proposal_changed" };
      // First what can be refused: a member who left meanwhile.
      if (valueMinor !== undefined || ownerId !== undefined) done = await setLeadDetails(row.subjectId, { value: valueMinor === undefined ? undefined : valueMinor / 100, ownerId }, by, tx);
      if (done.ok && stage) done = await setLeadStage(row.subjectId, stage, by, undefined, tx);
    }
    if (!done.ok) return { ok: false, error: done.error === "invalid_task" ? "proposal_day_passed" : done.error === "managed_elsewhere" ? done.error : "proposal_outdated" };
    await tx.update(oceanProposal).set({ state: "approved", decidedById: memberId, decidedAt: new Date() }).where(eq(oceanProposal.id, id));
    return { ok: true };
  });
}

export async function rejectProposal(memberId: string, id: string): Promise<Result> {
  const [row] = await db
    .update(oceanProposal)
    .set({ state: "rejected", decidedById: memberId, decidedAt: new Date() })
    .where(and(eq(oceanProposal.id, id), waiting()))
    .returning({ id: oceanProposal.id });
  return row ? { ok: true } : { ok: false, error: "already_decided" };
}

/** Daily: what nobody decided in time ends, and decided proposals are kept 90 days. */
export async function purgeProposals() {
  // Skipping rows an erasure holds: it ends them itself.
  const late = db.select({ id: oceanProposal.id }).from(oceanProposal).where(and(eq(oceanProposal.state, "pending"), lt(oceanProposal.expiresAt, new Date()))).for("update", { skipLocked: true });
  await db.update(oceanProposal).set({ state: "expired" }).where(inArray(oceanProposal.id, late));
  // A question about an erasure that nobody answered goes on holding the mail to that contact.
  const holds = sql`(${oceanProposal.kind} = 'erasure' and ${oceanProposal.state} = 'expired' and ${stillHere})`;
  await db.delete(oceanProposal).where(and(ne(oceanProposal.state, "pending"), sql`not ${holds}`, lt(sql`coalesce(${oceanProposal.decidedAt}, ${oceanProposal.expiresAt})`, sql.param(new Date(Date.now() - 90 * 86_400_000), oceanProposal.expiresAt))));
}
