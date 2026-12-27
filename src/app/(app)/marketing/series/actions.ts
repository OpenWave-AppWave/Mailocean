"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { toStorable } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { addMessage, createSeries, deleteSeries, EVENT_NAME, pauseSeries, removeMessage, saveSeries, setDelay, startSeries } from "@/lib/mailing/series";
import { withOwnPassword } from "@/lib/own-password";
import { requireMember } from "@/lib/session";
import { type Allowed, stillSignedIn } from "@/lib/team";

const id = z.uuid();
const notFound = { ok: false, error: "not_found" } as const;
const name = z.string().transform(toStorable).pipe(z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]*$/u));
const trigger = z.discriminatedUnion("trigger", [z.object({ trigger: z.literal("subscribed"), listId: id }), z.object({ trigger: z.literal("event"), event: z.string().trim().regex(EVENT_NAME) })]);
/** Up to 90 days, in minutes. */
const delay = z.int().min(0).max(129_600);
export type TriggerInput = z.input<typeof trigger>;

/** Signed in, and all input as it should be; then `act`, and the pages of marketing are read again. */
async function act<Input extends z.ZodType, Out extends { ok: boolean }>(input: Input, given: unknown, run: (by: { id: string; allowed: Allowed }, values: z.output<Input>) => Promise<Out>) {
  const { user, session } = await requireMember();
  const parsed = input.safeParse(given);
  if (!parsed.success) return { ok: false, error: { name: "series_name_invalid", on: "series_trigger_invalid", delay: "series_delay_invalid" }[String(parsed.error.issues[0]?.path[0])] ?? "not_found" } as const;
  const result = await withoutQueryValues(run({ id: user.id, allowed: (tx) => stillSignedIn(tx, user.id, session.id) }, parsed.data));
  revalidatePath("/marketing", "layout");
  return result;
}

export async function createSeriesAction(brandId: string, given: string, on: TriggerInput) {
  return act(z.object({ brandId: id, name, on: trigger }), { brandId, name: given, on }, (by, v) => createSeries(by.id, v.brandId, v.name, v.on, by.allowed));
}
export async function saveSeriesAction(seriesId: string, given: string, on: TriggerInput) {
  return act(z.object({ id, name, on: trigger }), { id: seriesId, name: given, on }, (by, v) => saveSeries(v.id, v.name, v.on, by.allowed));
}
export async function deleteSeriesAction(seriesId: string) {
  return act(z.object({ id }), { id: seriesId }, (by, v) => deleteSeries(v.id, by.allowed));
}
export async function addMessageAction(seriesId: string, templateId: string, minutes: number, after: number) {
  return act(z.object({ id, templateId: id, delay, after: z.int().min(0) }), { id: seriesId, templateId, delay: minutes, after }, (by, v) => addMessage(by.id, v.id, v.templateId, v.delay, v.after, by.allowed));
}
export async function setDelayAction(seriesId: string, messageId: string, minutes: number) {
  return act(z.object({ id, messageId: id, delay }), { id: seriesId, messageId, delay: minutes }, (by, v) => setDelay(v.id, v.messageId, v.delay, by.allowed));
}
export async function removeMessageAction(seriesId: string, messageId: string) {
  return act(z.object({ id, messageId: id }), { id: seriesId, messageId }, (by, v) => removeMessage(v.id, v.messageId, by.allowed));
}
export async function pauseSeriesAction(seriesId: string) {
  return act(z.object({ id }), { id: seriesId }, (by, v) => pauseSeries(by.id, v.id, by.allowed));
}

/** From then on people get mail without anybody pressing a button: takes the member's own password. */
export async function startSeriesAction(seriesId: string, savedAt: Date, ownPassword: string) {
  await requireMember();
  const parsed = z.object({ id, savedAt: z.date() }).safeParse({ id: seriesId, savedAt });
  if (!parsed.success) return notFound;
  const result = await withOwnPassword(ownPassword, (by, allowed) => startSeries(by.id, parsed.data.id, parsed.data.savedAt, allowed));
  revalidatePath("/marketing", "layout");
  return result;
}
