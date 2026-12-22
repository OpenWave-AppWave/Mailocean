import { and, count, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { contact, LEAD_STATUSES, oceanProposal, type PROPOSAL_KINDS } from "@/db/schema";
import { toStorable } from "@/lib/contact-import";
import { activeMembers, MAX_LEAD_VALUE, MAX_NOTE, MAX_TASK_TITLE, validDueDay } from "@/lib/crm";
import { db } from "@/lib/db";
import { personal } from "@/lib/ocean/mcp";
import type { Subject } from "@/lib/ocean/pii";
import type { Principal } from "@/lib/ocean/rest";
import { about, contactSubjects, teamSubjects, writersOf } from "./people";
import { peopleByIds } from "./reads";

// What an AI assistant may ask for. This file only stores the wish; `src/lib/decisions.ts` shows it to a member and, once
// approved, does it. Nothing under `connect/` may import that file.

export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
const contactId = z.uuid();
const member = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const said = (max: number) => personal(z.string().trim().min(1).max(max));
/** Checked with the values put back, when it is proposed and again when it is approved. */
export const PROPOSALS = {
  note: z.object({ contactId, text: said(MAX_NOTE) }),
  task: z.object({ contactId, title: said(MAX_TASK_TITLE), dueOn: z.iso.date(), assigneeId: member }),
  lead: z.object({ contactId, stage: z.enum(LEAD_STATUSES).optional(), valueMinor: z.number().int().min(0).max(MAX_LEAD_VALUE * 100).multipleOf(100).optional(), ownerId: member.optional() }),
} satisfies Record<ProposalKind, z.ZodObject>;
export type ProposalInput = { [K in ProposalKind]: z.output<(typeof PROPOSALS)[K]> };

const VALID_DAYS = 14;
const MAX_PENDING = 100;

/**
 * Everyone the texts of a proposal may be about, as the reading tools hide them (K18): a token that would come back in
 * the clear is refused. Null when the contact is gone, or has too many senders for its texts to be read at all.
 */
export async function proposalSubjects(id: string, values: Record<string, unknown>): Promise<Subject[] | null> {
  const [people, writers, team] = await Promise.all([peopleByIds([id]), writersOf([id]), teamSubjects()]);
  const [person, wrote] = [people.get(id), writers.get(id)];
  if (!person || !wrote) return null;
  return about(Object.values(values).filter((v) => typeof v === "string").join(" "), [...contactSubjects(person), ...wrote], team);
}

/** `raw` is what the assistant sent, tokens and all. The same wish twice is one proposal. */
export async function propose<K extends ProposalKind>(principal: Principal, kind: K, input: ProposalInput[K], raw: Record<string, unknown>): Promise<{ ok: true; id: string } | { ok: false; code: string }> {
  const wish = input as Partial<ProposalInput["task"] & ProposalInput["lead"]>;
  if (kind === "lead" && wish.stage === undefined && wish.valueMinor === undefined && wish.ownerId === undefined) return { ok: false, code: "nothing_to_change" };
  if (wish.dueOn !== undefined && !validDueDay(wish.dueOn)) return { ok: false, code: "invalid_due_day" };
  const chosen = wish.assigneeId ?? wish.ownerId;
  if (chosen !== undefined && !(await activeMembers()).some((m) => m.id === chosen)) return { ok: false, code: "member_not_active" };
  // Postgres refuses NUL in JSON.
  const params = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, typeof value === "string" ? toStorable(value) : value]));
  return db.transaction(async (tx) => {
    // Held until the end: erasing the contact waits and then ends this proposal too.
    const [person] = await tx.select({ updatedAt: contact.updatedAt, stage: contact.leadStatus }).from(contact).where(eq(contact.id, input.contactId)).for("share");
    if (!person) return { ok: false, code: "not_found" };
    if (kind === "lead" && !person.stage && !wish.stage) return { ok: false, code: "not_a_lead" };
    // One at a time per key, so that the count and the search for the same wish hold.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`proposal:${principal.id}`}))`);
    const waiting = and(eq(oceanProposal.sourceId, principal.id), eq(oceanProposal.state, "pending"), gt(oceanProposal.expiresAt, new Date()));
    const [same] = await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(and(waiting, eq(oceanProposal.kind, kind), eq(oceanProposal.subjectId, input.contactId), sql`${oceanProposal.params} = ${JSON.stringify(params)}::jsonb`));
    if (same) return { ok: true, id: same.id };
    const [{ n }] = await tx.select({ n: count() }).from(oceanProposal).where(waiting);
    if (n >= MAX_PENDING) return { ok: false, code: "too_many_pending" };
    const [row] = await tx
      .insert(oceanProposal)
      .values({ source: "mcp", sourceId: principal.id, sourceName: principal.name, kind, subjectType: "contact", subjectId: input.contactId, subjectVersion: person.updatedAt.toISOString(), params, expiresAt: new Date(Date.now() + VALID_DAYS * 86_400_000) })
      .returning({ id: oceanProposal.id });
    return { ok: true, id: row.id };
  });
}
