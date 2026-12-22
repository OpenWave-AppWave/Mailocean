"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { LEAD_STATUSES } from "@/db/schema";
import { addNote, addTask, MAX_LEAD_VALUE, MAX_NOTE, MAX_TASK_TITLE, setLeadDetails, setLeadStage, setTaskDone } from "@/lib/crm";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";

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
  const result = await setLeadStage(contactId, parsed.data || null, user.id, condition);
  refresh();
  return result;
}

const details = z.object({
  ownerId: memberId.or(z.literal("")),
  value: z.literal("").or(z.coerce.number().int().min(0).max(MAX_LEAD_VALUE)),
});

export async function setLeadDetailsAction(contactId: string, input: z.input<typeof details>) {
  const { user } = await requireMember();
  const parsed = details.safeParse(input);
  if (!id.safeParse(contactId).success) return notFound;
  if (!parsed.success) return { ok: false, error: "invalid_value" } as const;
  const result = await setLeadDetails(contactId, { ownerId: parsed.data.ownerId || null, value: parsed.data.value === "" ? null : parsed.data.value }, user.id);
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
  const result = await setTaskDone(taskId, done === true);
  refresh();
  return result;
}
