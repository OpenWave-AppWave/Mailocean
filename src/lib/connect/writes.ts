import { eq } from "drizzle-orm";
import { z } from "zod";
import { contact, LEAD_STATUSES } from "@/db/schema";
import { isValidEmail, MAX_CUSTOM_FIELDS, MAX_VALUE_LENGTH, normaliseEmail, toStorable } from "@/lib/contact-import";
import { addOrFillContact, addSuppressions } from "@/lib/contacts";
import { addNote, addTask, MAX_LEAD_VALUE, MAX_NOTE, MAX_TASK_TITLE, setLeadDetails, setLeadStage, todayIn } from "@/lib/crm";
import type { Tx } from "@/lib/db";
import { checkDomains } from "@/lib/email-check";
import type { Origin } from "@/lib/origin";
import { defineRoute, type Principal } from "@/lib/ocean/rest";
import { atomically, type Failure, once, type Outcome } from "./inbox";
import { keyStillWorks } from "./keys";
import { lookups } from "./turns";

// Changes through `/api/v1`: contacts, leads, notes, new tasks and single blocked addresses, through the functions the panel
// uses. No lists on purpose: every minute the lists of running campaigns are enrolled, and a draft's lists get mail once it
// starts, so a key that fills a list could send mail.

// Postgres refuses NUL in an id and would answer with an error.
const memberId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const byId = z.object({ id: z.uuid().toLowerCase() });
const origin = (key: Principal): Origin => ({ kind: "api_key", id: key.id, name: key.name });
const text = (max: number) => z.string().max(max).transform((s) => toStorable(s).trim());
// Contact fields go into the subject and text of mails: one line, no control characters.
const line = text(MAX_VALUE_LENGTH).transform((s) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim());
const optional = line.transform((s) => s || undefined).optional();
const address = z.string().max(254).transform((s) => normaliseEmail(toStorable(s))).refine(isValidEmail);

const NOT_FOUND: Failure = { ok: false, status: 404, code: "not_found", message: "No such record" };
const REFUSED: Record<string, string> = {
  blocked: "This address is on the blocklist",
  erased_before: "This person was erased here: only a member can add them again",
  in_campaign: "This contact is in a running sequence, whose mails use these fields: only a member can change them now",
  time_zone_set_by_members: "The time zone of a saved contact decides when mail goes out: only a member can set it",
  too_many_fields: `A contact can have at most ${MAX_CUSTOM_FIELDS} custom fields`,
  invalid_note: `A note needs 1 to ${MAX_NOTE} characters`,
  invalid_task: `A task needs a title and a due day (YYYY-MM-DD) from today to five years ahead`,
  member_not_active: "This member does not exist or is not active",
  value_invalid: "Send valueMinor and currency together: whole zlotys in PLN, or both null",
  managed_elsewhere: "This lead was sent to Hydrophone, which decides its stage, value and owner",
  not_a_lead: "This contact is not in the pipeline: send a stage to add it",
};
function refused(error: string): Failure {
  if (error === "not_found") return NOT_FOUND;
  if (error === "changed") return { ok: false, status: 409, code: "version_conflict", message: "The record changed meanwhile: read it again" };
  return { ok: false, status: 422, code: error, message: REFUSED[error] ?? "Refused" };
}

/** Asked again in the transaction: the turn of a request may come when its key is revoked already. */
const stillKey =
  <T>(key: Principal, work: (tx: Tx) => Promise<Outcome<T>>) =>
  async (tx: Tx): Promise<Outcome<T>> =>
    (await keyStillWorks(tx, key.id)) ? work(tx) : { ok: false, status: 409, code: "key_revoked", message: "This API key was revoked" };

export const writeRoutes = [
  defineRoute({
    method: "POST",
    path: "/contacts",
    scope: "write",
    summary: "Add a contact, or complete the one with this address: only its empty fields are filled, and not while it is in a running sequence. It joins no list and no campaign. The answer says whether the address was saved already",
    body: z.strictObject({
      email: address,
      firstName: optional,
      lastName: optional,
      company: optional,
      title: optional,
      website: optional,
      phone: optional,
      customFields: z
        .record(z.string().regex(/^[a-z0-9][a-z0-9_]{0,39}$/), line.pipe(z.string().min(1)))
        .refine((r) => Object.keys(r).length <= MAX_CUSTOM_FIELDS)
        .optional(),
    }),
    response: z.object({ id: z.string(), created: z.boolean() }),
    run: async ({ principal, body, idempotencyKey }) => {
      const { customFields, ...fields } = body;
      const domain = fields.email.slice(fields.email.lastIndexOf("@") + 1);
      // Before the transaction: it must not wait for DNS.
      // Asked here again: many requests may have come in while their bodies were still on the way.
      if (lookups.full(principal.id)) return { ok: false, status: 409, code: "busy", message: "Too many addresses are being checked: try again in a few seconds" };
      const mailable = (await lookups.run(principal.id, () => checkDomains([domain]))).get(domain) !== false;
      return once(principal.id, idempotencyKey as string, "contact.add", body, stillKey(principal, async (tx) => {
        const saved = await addOrFillContact(origin(principal), { ...fields, custom: customFields }, mailable, tx);
        return saved.ok ? { ok: true, status: saved.created ? 201 : 200, value: { id: saved.id, created: saved.created } } : refused(saved.error);
      }));
    },
  }),
  defineRoute({
    method: "PATCH",
    path: "/leads/{id}",
    scope: "write",
    summary: "Change a lead's stage, value or owner, all of it or nothing. A stage also adds a contact to the pipeline. version is the one you read",
    params: byId,
    body: z.strictObject({
      version: z.iso.datetime(),
      stage: z.enum(LEAD_STATUSES).optional(),
      valueMinor: z.number().int().min(0).nullable().optional(),
      currency: z.literal("PLN").nullable().optional(),
      ownerId: memberId.nullable().optional(),
    }),
    response: z.object({ id: z.string(), version: z.string() }),
    run: async ({ principal, params, body }) => {
      const { version, stage, valueMinor, currency, ownerId } = body;
      // The pipeline keeps whole zlotys.
      const value = typeof valueMinor === "number" ? valueMinor / 100 : valueMinor;
      if ((valueMinor === undefined) !== (currency === undefined) || (valueMinor === null) !== (currency === null) || (typeof value === "number" && (!Number.isInteger(value) || value > MAX_LEAD_VALUE))) return refused("value_invalid");
      return atomically(principal.id, stillKey(principal, async (tx) => {
        const read = () => tx.select({ stage: contact.leadStatus, updatedAt: contact.updatedAt }).from(contact).where(eq(contact.id, params.id)).for("update");
        const [current] = await read();
        if (!current) return NOT_FOUND;
        // Read and compared as JavaScript dates, so both sides are cut to milliseconds.
        if (current.updatedAt.getTime() !== Date.parse(version)) return refused("changed");
        if (!current.stage && !stage) return refused("not_a_lead");
        if (stage) {
          const moved = await setLeadStage(params.id, stage, origin(principal), undefined, tx);
          if (!moved.ok) return refused(moved.error);
        }
        if (value !== undefined || ownerId !== undefined) {
          const set = await setLeadDetails(params.id, { value, ownerId }, origin(principal), tx);
          if (!set.ok) return refused(set.error === "managed_elsewhere" ? set.error : "member_not_active");
        }
        const [after] = await read();
        return { ok: true, value: { id: params.id, version: after.updatedAt.toISOString() } };
      }));
    },
  }),
  defineRoute({
    method: "POST",
    path: "/contacts/{id}/notes",
    scope: "write",
    summary: "Add a note to a contact",
    params: byId,
    body: z.strictObject({ text: text(MAX_NOTE).pipe(z.string().min(1)) }),
    response: z.object({ contactId: z.string() }),
    run: ({ principal, params, body, idempotencyKey }) =>
      once(principal.id, idempotencyKey as string, "contact.note", [params.id, body], stillKey(principal, async (tx) => {
        const added = await addNote(params.id, origin(principal), body.text, tx);
        return added.ok ? { ok: true, status: 201, value: { contactId: params.id } } : refused(added.error);
      })),
  }),
  defineRoute({
    method: "POST",
    path: "/contacts/{id}/tasks",
    scope: "write",
    summary: "Add a task for a member. dueOn is a calendar day in Europe/Warsaw, today or later",
    params: byId,
    body: z.strictObject({ title: text(MAX_TASK_TITLE).pipe(z.string().min(1)), dueOn: z.iso.date(), assigneeId: memberId }),
    response: z.object({ id: z.string() }),
    run: ({ principal, params, body, idempotencyKey }) =>
      once(principal.id, idempotencyKey as string, "contact.task", [params.id, body], stillKey(principal, async (tx) => {
        if (body.dueOn < todayIn()) return refused("invalid_task");
        const [person] = await tx.select({ id: contact.id }).from(contact).where(eq(contact.id, params.id));
        if (!person) return NOT_FOUND;
        const added = await addTask(params.id, origin(principal), body, tx);
        return added.ok ? { ok: true, status: 201, value: { id: added.id } } : refused(added.error === "not_found" ? "member_not_active" : added.error);
      })),
  }),
  defineRoute({
    method: "POST",
    path: "/blocklist",
    scope: "write",
    summary: "Block one address: no campaign mail goes to it any more. Only a member can lift a block",
    body: z.strictObject({ email: address }),
    response: z.object({ blocked: z.boolean() }),
    run: ({ principal, body, idempotencyKey }) =>
      once(principal.id, idempotencyKey as string, "blocklist.add", body, stillKey(principal, async (tx) => {
        await addSuppressions(origin(principal), [{ kind: "email", value: body.email }], tx);
        return { ok: true, status: 201, value: { blocked: true } };
      })),
  }),
];
