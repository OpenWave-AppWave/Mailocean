import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { contact, LEAD_STATUSES, oauthGrant, oceanProposal, type PROPOSAL_KINDS } from "@/db/schema";
import { activeMembers, MAX_LEAD_VALUE, MAX_NOTE, MAX_TASK_TITLE, todayIn, validDueDay } from "@/lib/crm";
import { db } from "@/lib/db";
import { isManaged } from "@/lib/deals";
import { type McpPrincipal, personal } from "@/lib/ocean/mcp";
import type { Subject } from "@/lib/ocean/pii";
import { about, contactSubjects, teamSubjects, writersOf } from "./people";
import { peopleByIds } from "./reads";

// What an AI assistant may ask for. This file only stores the wish; `src/lib/decisions.ts` shows it to a member and, once
// approved, does it. Nothing under `connect/` may import that file.

export type ProposalKind = Exclude<(typeof PROPOSAL_KINDS)[number], "erasure">;
// Lower case, as the database writes it: the id is compared as text.
const contactId = z.uuid().toLowerCase();
const member = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
// A member approves what they see, and the next assistant reads it: no invisible or direction-changing characters.
// U+200D holds emoji together.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u{e0100}-\u{e01ef}]/u;
const said = (max: number, lines: RegExp) => personal(z.string().trim().min(1).max(max).refine((v) => v.isWellFormed() && !UNSEEN.test(v.replace(lines, ""))));
const shapes = (noteChars: number, titleChars: number) =>
  ({
    note: z.object({ contactId, text: said(noteChars, /[\n\r\t\u200d]/g) }),
    task: z.object({ contactId, title: said(titleChars, /\u200d/g), dueOn: z.iso.date(), assigneeId: member }),
    lead: z.object({ contactId, stage: z.enum(LEAD_STATUSES).optional(), valueMinor: z.number().int().min(0).max(MAX_LEAD_VALUE * 100).multipleOf(100).optional(), ownerId: member.optional() }),
  }) satisfies Record<ProposalKind, z.ZodObject>;
/** What an assistant may send, with tokens. Shorter than what the app keeps: the values are longer than their tokens. */
export const PROPOSALS = shapes(2000, 120);
/** The same with the values back, checked before it is shown or done. */
export const DECODED = shapes(MAX_NOTE, MAX_TASK_TITLE);
export type ProposalInput = { [K in ProposalKind]: z.output<(typeof PROPOSALS)[K]> };

const VALID_DAYS = 14;
const MAX_PENDING = 100;

/**
 * Everyone the texts of a proposal may be about, as the reading tools hide them (K18): a value that would come back in the
 * clear may not be written. Null when the contact is gone.
 */
export async function proposalSubjects(id: string, texts: string[]): Promise<Subject[] | null> {
  const [people, writers, team] = await Promise.all([peopleByIds([id]), writersOf([id]), teamSubjects()]);
  const person = people.get(id);
  // With too many senders the reading tools leave this contact's texts out altogether.
  return person ? about(texts.join(" "), [...contactSubjects(person), ...(writers.get(id) ?? [])], team) : null;
}

/** `input` still has the assistant's tokens and is stored like that. The same wish twice is one proposal. */
export async function propose<K extends ProposalKind>(principal: McpPrincipal, kind: K, input: ProposalInput[K]): Promise<{ ok: true; id: string } | { ok: false; code: string }> {
  const wish = input as Partial<ProposalInput["task"] & ProposalInput["lead"]>;
  if (kind === "lead" && wish.stage === undefined && wish.valueMinor === undefined && wish.ownerId === undefined) return { ok: false, code: "nothing_to_change" };
  if (wish.dueOn !== undefined && (!validDueDay(wish.dueOn) || wish.dueOn < todayIn())) return { ok: false, code: "invalid_due_day" };
  const chosen = wish.assigneeId ?? wish.ownerId;
  if (chosen !== undefined && !(await activeMembers()).some((m) => m.id === chosen)) return { ok: false, code: "member_not_active" };
  const params: Record<string, unknown> = { ...input };
  return db.transaction(async (tx) => {
    // Orders proposals with disconnecting the assistant, which closes the waiting ones. Those of a revoked key are left out
    // when they are read (`decisions.ts`).
    if (principal.signedIn && !(await tx.select({ id: oauthGrant.id }).from(oauthGrant).where(and(eq(oauthGrant.id, principal.id), isNull(oauthGrant.revokedAt))).for("share")).length) return { ok: false, code: "unauthorized" };
    // Held until the end: erasing the contact waits and then ends this proposal too.
    const [person] = await tx.select({ updatedAt: contact.updatedAt, stage: contact.leadStatus }).from(contact).where(eq(contact.id, input.contactId)).for("share");
    if (!person) return { ok: false, code: "not_found" };
    if (kind === "lead" && (await isManaged(tx, input.contactId))) return { ok: false, code: "managed_elsewhere" };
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
