"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { LEAD_STATUSES } from "@/db/schema";
import { saveSettings } from "@/lib/connect/connections";
import { deliverEvents } from "@/lib/connect/deliver";
import { handoverWindow, MAX_LEADS, retryHandover, sendLeads } from "@/lib/connect/handover";
import { addNote, addTask, MAX_LEAD_VALUE, MAX_NOTE, MAX_TASK_TITLE, setLeadDetails, setLeadStage, setTaskDone } from "@/lib/crm";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { stillSignedIn } from "@/lib/team";

const id = z.uuid();
// better-auth user ids are opaque strings.
const memberId = z.string().min(1).max(100);
const refresh = () => revalidatePath("/", "layout");
const notFound = { ok: false, error: "not_found" } as const;

const stageInput = z.enum(LEAD_STATUSES).or(z.literal(""));
// Undo: the stage the member last saw ("" = out of the pipeline) and the pipeline start it had, never in the future.
const expectedInput = z
  .object({ stage: stageInput, leadAt: z.iso.datetime().nullable().optional() })
  .refine((e) => !e.leadAt || Date.parse(e.leadAt) <= Date.now())
  .optional();

export async function setStageAction(contactId: string, stage: string, expected?: { stage: string; leadAt?: string | null }) {
  const { user } = await requireMember();
  const parsed = stageInput.safeParse(stage);
  const guard = expectedInput.safeParse(expected);
  if (!id.safeParse(contactId).success || !parsed.success || !guard.success) return notFound;
  const condition = guard.data && { stage: guard.data.stage || null, leadAt: guard.data.leadAt ? new Date(guard.data.leadAt) : null };
  const result = await withoutQueryValues(setLeadStage(contactId, parsed.data || null, user.id, condition));
  refresh();
  return result;
}

const details = z.object({
  ownerId: memberId.or(z.literal("")),
  /** Left out: stays as it is. */
  value: z.literal("").or(z.coerce.number().int().min(0).max(MAX_LEAD_VALUE)).optional(),
});

export async function setLeadDetailsAction(contactId: string, input: z.input<typeof details>) {
  const { user } = await requireMember();
  const parsed = details.safeParse(input);
  if (!id.safeParse(contactId).success) return notFound;
  if (!parsed.success) return { ok: false, error: "invalid_value" } as const;
  const result = await withoutQueryValues(setLeadDetails(contactId, { ownerId: parsed.data.ownerId || null, value: parsed.data.value === "" ? null : parsed.data.value }, user.id));
  refresh();
  return result;
}

export async function addNoteAction(contactId: string, body: string) {
  const { user } = await requireMember();
  const parsed = z.string().min(1).max(MAX_NOTE).safeParse(body);
  if (!id.safeParse(contactId).success) return notFound;
  if (!parsed.success) return { ok: false, error: "invalid_note" } as const;
  const result = await withoutQueryValues(addNote(contactId, user.id, parsed.data));
  refresh();
  return result;
}

const task = z.object({ title: z.string().min(1).max(MAX_TASK_TITLE), dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), assigneeId: memberId });

export async function addTaskAction(contactId: string, input: z.input<typeof task>) {
  const { user } = await requireMember();
  const parsed = task.safeParse(input);
  if (!id.safeParse(contactId).success) return notFound;
  if (!parsed.success) return { ok: false, error: "invalid_task" } as const;
  const result = await withoutQueryValues(addTask(contactId, user.id, parsed.data));
  refresh();
  return result;
}

export async function setTaskDoneAction(taskId: string, done: boolean) {
  await requireMember();
  if (!id.safeParse(taskId).success) return notFound;
  const result = await withoutQueryValues(setTaskDone(taskId, done === true));
  refresh();
  return result;
}

// ---- To Hydrophone

const chosen = z.array(z.object({ contactId: id, replyId: id.optional() })).max(MAX_LEADS);
/** What can be chosen in Hydrophone and exactly what would leave for these leads. Asks the other app. */
export async function handoverWindowAction(leads: z.input<typeof chosen>) {
  const { user } = await requireMember();
  const parsed = chosen.safeParse(leads);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  if (!allow(`handover:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(handoverWindow(user.id, parsed.data));
}

const remoteId = z.string().min(1).max(200);
const target = z.object({ pipelineId: remoteId, stageId: remoteId, ownerId: remoteId.nullable() });
const confirmed = z.array(z.object({ contactId: id, replyId: id.nullable(), seen: z.string().length(43) })).min(1).max(MAX_LEADS);
export async function sendLeadsAction(connectionId: string, leads: z.input<typeof confirmed>, to: z.input<typeof target>) {
  const { user } = await requireMember();
  const [parsed, place] = [confirmed.safeParse(leads), target.safeParse(to)];
  if (!parsed.success || !place.success || !id.safeParse(connectionId).success) return { ok: false, error: "invalid" } as const;
  const result = await withoutQueryValues(sendLeads(user.id, connectionId, parsed.data, place.data));
  return started(result);
}

export async function retryHandoverAction(contactId: string) {
  const { user } = await requireMember();
  if (!id.safeParse(contactId).success) return notFound;
  return started(await withoutQueryValues(retryHandover(user.id, contactId)));
}

/** Sends at once, without the member waiting; what fails is the worker's. */
function started(result: Awaited<ReturnType<typeof sendLeads>>) {
  if (!result.ok) return result;
  after(async () => {
    await withoutQueryValues(deliverEvents(result.ids)).catch(() => console.error("handover: left to the worker"));
  });
  refresh();
  return { ok: true, count: result.ids.length } as const;
}

const settings = z.object({ target, stages: z.record(remoteId, z.enum(LEAD_STATUSES).exclude(["won", "lost"])).refine((s) => Object.keys(s).length <= 200) });
export async function saveHydrophoneAction(connectionId: string, input: z.input<typeof settings>) {
  const { user, session } = await requireMember();
  const parsed = settings.safeParse(input);
  if (!id.safeParse(connectionId).success || !parsed.success) return { ok: false, error: "invalid" } as const;
  const result = await withoutQueryValues(saveSettings(user.id, connectionId, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  refresh();
  return result;
}
