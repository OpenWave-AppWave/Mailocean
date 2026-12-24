"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { MAX_VALUE_LENGTH, toStorable } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { addSubscribers, createMailingList, deleteMailingList, MAX_ADD, removeSubscriber, saveMailingList } from "@/lib/mailing/subscribers";
import { LINK_IN_TEXT } from "@/lib/mailing/queue";
import { deleteSegment, MAX_RULES, saveSegment, segmentSize } from "@/lib/mailing/segments";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { stillSignedIn, type Allowed } from "@/lib/team";

const refresh = () => revalidatePath("/marketing/subscribers", "layout");
const id = z.uuid();
const text = (max: number) => z.string().transform((s) => toStorable(s).replace(/\r\n?/g, "\n").trim()).pipe(z.string().max(max).regex(/^[^\p{Cc}]*(?:\n[^\p{Cc}]*)*$/u));
const line = (max: number) => z.string().transform((s) => toStorable(s).replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim()).pipe(z.string().max(max));
const orNull = (schema: z.ZodType<string, string>) => schema.transform((s) => s || null);
/** A list's name stands in the mail that asks people to confirm: no links. */
const name = line(80).pipe(z.string().min(1).refine((s) => !LINK_IN_TEXT.test(s)));

async function member() {
  const { user, session } = await requireMember();
  return { id: user.id, allowed: ((tx) => stillSignedIn(tx, user.id, session.id)) satisfies Allowed };
}

export async function createListAction(brandId: string, given: string) {
  const by = await member();
  const parsed = z.object({ brandId: id, name }).safeParse({ brandId, name: given });
  if (!parsed.success) return { ok: false, error: "list_name_invalid" } as const;
  const result = await withoutQueryValues(createMailingList(by.id, parsed.data.brandId, parsed.data.name, by.allowed));
  refresh();
  return result;
}

const listInput = z.object({ name, formEnabled: z.boolean(), formTitle: orNull(line(120)), formText: orNull(text(1000)), consentText: orNull(text(800)) });
export type ListFormInput = z.input<typeof listInput>;
export async function saveListAction(listId: string, input: ListFormInput) {
  const by = await member();
  const target = id.safeParse(listId);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const parsed = listInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.path[0] === "name" ? "list_name_invalid" : "list_invalid" } as const;
  const result = await withoutQueryValues(saveMailingList(target.data, parsed.data, by.allowed));
  refresh();
  return result;
}

export async function deleteListAction(listId: string) {
  const by = await member();
  const target = id.safeParse(listId);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(deleteMailingList(by.id, target.data, by.allowed));
  refresh();
  return result;
}

export async function removeSubscriberAction(listId: string, contactId: string) {
  const by = await member();
  const target = z.tuple([id, id]).safeParse([listId, contactId]);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(removeSubscriber(...target.data, by.allowed));
  refresh();
  return result;
}

const addInput = z.object({
  people: z.array(z.object({ email: z.string().max(320).transform(toStorable), firstName: orNull(line(MAX_VALUE_LENGTH)), lastName: orNull(line(MAX_VALUE_LENGTH)) })).min(1).max(MAX_ADD),
  source: z.enum(["member", "import"]),
  /** A day in the member's calendar; consents of tomorrow do not exist. */
  consentOn: z.iso.date().refine((day) => day >= "2000-01-01" && Date.parse(day) <= Date.now() + 14 * 3_600_000),
  consentText: text(1000).pipe(z.string().min(1)),
  /** "I have these consents and can show them." */
  stated: z.literal(true),
});
export type AddInput = z.input<typeof addInput>;
/** Looks the domains up, so it is called through `runLong`; a file comes in parts. */
export async function addSubscribersAction(listId: string, input: AddInput) {
  const by = await member();
  const target = id.safeParse(listId);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const parsed = addInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: { consentOn: "consent_day_invalid", consentText: "consent_text_needed", stated: "consent_not_stated" }[String(parsed.error.issues[0]?.path[0])] ?? "people_invalid" } as const;
  if (!allow(`subscribers-add:${by.id}`, 120, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const { people, source, consentOn, consentText } = parsed.data;
  const result = await withoutQueryValues(addSubscribers(by.id, target.data, source, people, { at: new Date(Math.min(Date.parse(`${consentOn}T12:00:00Z`), Date.now())), text: consentText }, by.allowed));
  refresh();
  return result;
}

const rule = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("list"), listId: id }),
  z.object({ kind: z.literal("joined"), when: z.enum(["before", "after"]), day: z.iso.date().refine((day) => day >= "2000-01-01" && day <= "2100-01-01") }),
  z.object({ kind: z.literal("clicked"), did: z.boolean(), days: z.coerce.number().int().min(1).max(365) }),
  // An empty value means that the field is empty.
  z.object({ kind: z.literal("field"), name: line(100).pipe(z.string().min(1)), value: line(200) }),
]);
// "Clicked" and "did not click" once each: every one of them reads the brand's clicks.
const rules = z.array(rule).min(1).max(MAX_RULES).refine((all) => all.filter((one) => one.kind === "clicked").length <= 2);
const segmentInput = z.object({ name, rules });
export type SegmentFormInput = z.input<typeof segmentInput>;

export async function saveSegmentAction(target: { id: string } | { brandId: string }, input: SegmentFormInput) {
  const by = await member();
  const to = z.union([z.object({ id }), z.object({ brandId: id })]).safeParse(target);
  if (!to.success) return { ok: false, error: "not_found" } as const;
  const parsed = segmentInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.path[0] === "name" ? "segment_name_invalid" : "segment_invalid" } as const;
  const result = await withoutQueryValues(saveSegment(by.id, to.data, parsed.data, by.allowed));
  refresh();
  return result;
}

/** How many people the conditions on the screen mean, before they are saved. */
export async function segmentSizeAction(brandId: string, given: SegmentFormInput["rules"]) {
  const by = await member();
  const parsed = z.object({ brandId: id, rules }).safeParse({ brandId, rules: given });
  if (!parsed.success) return { ok: false, error: "segment_invalid" } as const;
  if (!allow(`segment-size:${by.id}`, 60, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const people = await withoutQueryValues(segmentSize(parsed.data.brandId, parsed.data.rules));
  return people === null ? ({ ok: false, error: "segment_slow" } as const) : ({ ok: true, people } as const);
}

export async function deleteSegmentAction(segmentId: string) {
  const by = await member();
  const target = id.safeParse(segmentId);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(deleteSegment(target.data, by.allowed));
  refresh();
  return result;
}
