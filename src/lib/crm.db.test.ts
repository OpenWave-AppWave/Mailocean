import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contact, contactNote, leadEvent, leadTask } from "@/db/schema";
import { createContact, getContact } from "@/lib/contacts";
import { addNote, addTask, advanceLead, dueTaskCount, leadBoard, leadDetails, setLeadDetails, setLeadStage, setTaskDone, stageTotals, todayIn, validDueDay } from "@/lib/crm";
import { db } from "@/lib/db";
import type { Origin } from "@/lib/origin";
import { createMember, deactivateMember } from "@/lib/team";

const tag = () => randomBytes(4).toString("hex");
// Due days relative to today: tasks accept days from last year to five years ahead.
const inDays = (n: number) => todayIn(new Date(Date.now() + n * 86_400_000));
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
let actor: string;
let other: string;

beforeAll(async () => {
  const a = await createMember(`crm-actor.${tag()}@db-test.example`, "Ala CRM", "db-test-password-1234");
  const b = await createMember(`crm-other.${tag()}@db-test.example`, "Bartek CRM", "db-test-password-1234");
  if (!a.ok || !b.ok) throw new Error("setup");
  actor = a.userId;
  other = b.userId;
});

afterAll(async () => {
  await db.$client.end();
});

async function person() {
  const created = await createContact(actor, { email: `lead.${tag()}@firma-${tag()}.example`, firstName: "Kamil", listIds: [] }, valid);
  if (!created.ok) throw new Error("setup");
  return created.id;
}

describe("pipeline", () => {
  it("moves leads through stages and records every change", async () => {
    const id = await person();
    expect(await setLeadStage(id, "new", actor)).toEqual({ ok: true });
    expect(await setLeadStage(id, "new", actor)).toEqual({ ok: true });
    expect(await setLeadStage(id, "meeting", actor)).toEqual({ ok: true });
    // An automatic move only applies while the lead is where it expects: the member's "meeting" stays.
    await advanceLead(id, "new", "in_progress", null);
    const events = await db.select({ from: leadEvent.fromStage, to: leadEvent.toStage }).from(leadEvent).where(eq(leadEvent.contactId, id)).orderBy(leadEvent.createdAt);
    expect(events).toEqual([
      { from: null, to: "new" },
      { from: "new", to: "meeting" },
    ]);
    expect(await setLeadStage(id, null, actor)).toEqual({ ok: true });
    const [row] = await db.select({ stage: contact.leadStatus, at: contact.leadAt }).from(contact).where(eq(contact.id, id));
    expect(row).toEqual({ stage: null, at: null });
    expect(await setLeadStage("00000000-0000-4000-8000-000000000000", "new", actor)).toEqual({ ok: false, error: "not_found" });
  });

  it("undoes a move only while the lead is where the member left it, keeping its pipeline age", async () => {
    const id = await person();
    await setLeadStage(id, "new", actor);
    const since = new Date(Date.UTC(2026, 0, 5, 9, 30));
    await db.update(contact).set({ leadAt: since }).where(eq(contact.id, id));
    const at = async () => (await db.select({ stage: contact.leadStatus, at: contact.leadAt }).from(contact).where(eq(contact.id, id)))[0];

    // Out of the pipeline, then back with Undo: the original start returns.
    await setLeadStage(id, null, actor);
    expect(await setLeadStage(id, "new", actor, { stage: null, leadAt: since })).toEqual({ ok: true });
    expect(await at()).toEqual({ stage: "new", at: since });

    // Someone moved it meanwhile: the Undo is refused and changes nothing.
    await setLeadStage(id, "meeting", actor);
    await setLeadStage(id, "proposal", other);
    expect(await setLeadStage(id, "new", actor, { stage: "meeting", leadAt: since })).toEqual({ ok: false, error: "changed" });
    expect(await at()).toEqual({ stage: "proposal", at: since });
    const undone = await setLeadStage(id, "meeting", other, { stage: "proposal", leadAt: new Date() });
    expect(undone).toEqual({ ok: true });
    // A lead still in the pipeline keeps its own start, whatever the Undo carries.
    expect(await at()).toEqual({ stage: "meeting", at: since });
  });

  it("keeps owner and value, filters the board by owner and shows the next open task", async () => {
    const id = await person();
    await setLeadStage(id, "proposal", actor);
    expect(await setLeadDetails(id, { ownerId: other, value: 12_000 }, actor)).toEqual({ ok: true });
    expect(await setLeadDetails(id, { ownerId: "no-such-member" }, actor)).toEqual({ ok: false, error: "not_found" });
    await addTask(id, actor, { title: "Później", dueOn: inDays(40), assigneeId: other });
    await addTask(id, actor, { title: "Najpierw", dueOn: inDays(30), assigneeId: other });
    const mine = await leadBoard(other);
    expect(mine.find((l) => l.id === id)).toMatchObject({ stage: "proposal", value: 12_000, owner: "Bartek CRM", nextDue: inDays(30) });
    expect((await leadBoard(actor)).some((l) => l.id === id)).toBe(false);
  });
});

describe("tasks and notes", () => {
  it("validates input, counts due tasks per member and builds the timeline", async () => {
    const id = await person();
    const today = todayIn();
    expect(await addTask(id, actor, { title: " ", dueOn: today, assigneeId: actor })).toEqual({ ok: false, error: "invalid_task" });
    expect(await addTask(id, actor, { title: "Zadzwonić", dueOn: "2026-13-45", assigneeId: actor })).toEqual({ ok: false, error: "invalid_task" });
    expect(await addNote(id, actor, "\u0000 ")).toEqual({ ok: false, error: "invalid_note" });

    const before = await dueTaskCount(actor);
    await addTask(id, actor, { title: "Zadzwonić", dueOn: today, assigneeId: actor });
    await addTask(id, actor, { title: "Zaległe", dueOn: inDays(-3), assigneeId: actor });
    await addTask(id, actor, { title: "Kiedyś", dueOn: inDays(60), assigneeId: actor });
    expect(await dueTaskCount(actor)).toBe(before + 2);
    const [overdue] = await db.select({ id: leadTask.id }).from(leadTask).where(and(eq(leadTask.contactId, id), eq(leadTask.title, "Zaległe")));
    expect(await setTaskDone(overdue.id, true)).toEqual({ ok: true });
    expect(await dueTaskCount(actor)).toBe(before + 1);

    expect(await addNote(id, actor, "Prosi o ofertę do piątku.")).toEqual({ ok: true });
    await setLeadStage(id, "in_progress", actor);
    const details = await leadDetails(id);
    expect(details?.notes[0]).toMatchObject({ body: "Prosi o ofertę do piątku.", author: "Ala CRM" });
    const kinds = details?.timeline.map((e) => e.kind) ?? [];
    expect(kinds).toEqual(expect.arrayContaining(["note", "task", "task_done", "stage"]));
    const times = details?.timeline.map((e) => e.at.getTime()) ?? [];
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it("refuses tasks for deactivated members and removes everything with the contact", async () => {
    const id = await person();
    const gone = await createMember(`crm-gone.${tag()}@db-test.example`, "Gone", "db-test-password-1234");
    if (!gone.ok) throw new Error("setup");
    await deactivateMember(actor, gone.userId);
    expect(await addTask(id, actor, { title: "X", dueOn: todayIn(), assigneeId: gone.userId })).toEqual({ ok: false, error: "not_found" });

    await addNote(id, actor, "Notatka");
    await addTask(id, actor, { title: "Zadanie", dueOn: todayIn(), assigneeId: actor });
    await setLeadStage(id, "new", actor);
    await db.delete(contact).where(eq(contact.id, id));
    for (const table of [contactNote, leadTask, leadEvent]) expect(await db.select().from(table).where(eq(table.contactId, id))).toEqual([]);
  });
});

describe("changes from outside the panel", () => {
  const zapier: Origin = { kind: "api_key", id: randomUUID(), name: "Zapier" };

  it("names the source instead of a member and does not count as a member's decision", async () => {
    const created = await createContact(zapier, { email: `api.${tag()}@firma-${tag()}.example` }, valid);
    if (!created.ok) throw new Error("setup");
    const id = created.id;
    expect(await getContact(id)).toMatchObject({ createdBy: null, originKind: "api_key", originName: "Zapier" });

    expect(await setLeadStage(id, "new", zapier)).toEqual({ ok: true });
    await addNote(id, zapier, "Z formularza");
    await addTask(id, zapier, { title: "Zadzwonić", dueOn: todayIn(), assigneeId: other });
    const lead = await leadDetails(id);
    const origin = { kind: "api_key", name: "Zapier" };
    expect(lead?.notes).toMatchObject([{ author: null, origin }]);
    for (const kind of ["stage", "note", "task"]) expect(lead?.timeline.find((e) => e.kind === kind)).toMatchObject({ origin });
    expect(lead?.timeline.find((e) => e.kind === "stage")).toMatchObject({ actor: null });

    // Value and owner leave a trace too, only when they change, and are no decision about the pipeline.
    await setLeadDetails(id, { value: 900, ownerId: other }, zapier);
    await setLeadDetails(id, { value: 900, ownerId: other }, actor);
    const changes = (await leadDetails(id))?.timeline.filter((e) => e.kind === "value" || e.kind === "owner") ?? [];
    expect(changes).toHaveLength(2);
    expect(changes).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "value", title: "900", actor: null, origin }), expect.objectContaining({ kind: "owner", title: "Bartek CRM", origin })]));

    // Taken out from outside: automation may bring the lead back, unlike after a member's removal.
    await setLeadStage(id, null, zapier);
    expect(await advanceLead(id, null, "new", null)).toBe(true);
    expect(await advanceLead(id, null, "new", null)).toBe(false);
  });

  it("joins the caller's transaction and leaves nothing behind when that fails", async () => {
    const id = await person();
    await expect(
      db.transaction(async (tx) => {
        await setLeadStage(id, "new", zapier, undefined, tx);
        await setLeadDetails(id, { value: 500 }, zapier, tx);
        await addNote(id, zapier, "Cofnięta", tx);
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");
    expect(await leadDetails(id)).toMatchObject({ stage: null, value: null, notes: [], timeline: [] });
  });
});

describe("edge cases", () => {
  it("rejects impossible or far-off days", () => {
    const now = new Date("2026-12-11T10:00:00Z");
    expect(validDueDay("2026-12-31", now)).toBe(true);
    expect(validDueDay("2026-02-31", now)).toBe(false);
    expect(validDueDay("0001-01-01", now)).toBe(false);
    expect(validDueDay("2026-1-01", now)).toBe(false);
  });

  it("never brings back a lead a member took out, keeps a deactivated owner editable and totals every lead", async () => {
    const id = await person();
    await advanceLead(id, null, "new", null);
    expect(await setLeadStage(id, null, actor)).toEqual({ ok: true });
    await advanceLead(id, null, "new", null);
    const [row] = await db.select({ stage: contact.leadStatus }).from(contact).where(eq(contact.id, id));
    expect(row.stage).toBeNull();
    // The latest member decision wins: once a member puts it back, automation may move it again.
    await setLeadStage(id, "new", actor);
    await setLeadStage(id, null, null);
    await advanceLead(id, null, "new", null);
    const [back] = await db.select({ stage: contact.leadStatus }).from(contact).where(eq(contact.id, id));
    expect(back.stage).toBe("new");

    const owner = await createMember(`crm-owner.${tag()}@db-test.example`, "Owner", "db-test-password-1234");
    if (!owner.ok) throw new Error("setup");
    await setLeadStage(id, "won", actor);
    await setLeadDetails(id, { ownerId: owner.userId, value: 500 }, actor);
    await deactivateMember(actor, owner.userId);
    expect(await setLeadDetails(id, { ownerId: owner.userId, value: 700 }, actor)).toEqual({ ok: true });
    const won = (await stageTotals(owner.userId)).find((s) => s.stage === "won");
    expect(won).toEqual({ stage: "won", count: 1, value: 700 });
  });
});
