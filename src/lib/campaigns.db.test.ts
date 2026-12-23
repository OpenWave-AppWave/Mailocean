import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { campaign, campaignContact, campaignStep, sentMessage } from "@/db/schema";
import {
  audienceSize,
  begunByMailbox,
  campaignSends,
  createCampaign,
  deleteCampaign,
  deleteProduct,
  deleteSequenceTemplate,
  duplicateCampaign,
  getCampaign,
  getReadiness,
  listCampaigns,
  getSequenceTemplate,
  listSequenceTemplates,
  mailboxCampaigns,
  previewCampaign,
  saveAudience,
  saveProduct,
  saveSchedule,
  saveSequence,
  saveSequenceTemplate,
  saveValueMessage,
  searchAudience,
  setCampaignMailbox,
} from "@/lib/campaigns";
import { addSuppressions, createContact, createList, deleteList } from "@/lib/contacts";
import { db } from "@/lib/db";
import { connectMailbox, setMailboxPaused } from "@/lib/mailboxes";
import { addMedia, deleteMedia } from "@/lib/media";
import { samplePng } from "@/test/media-samples";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

const tag = () => randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, !d.startsWith("nomx")]));
const works = async () => ({ smtp: null, imap: null });
let actor: string;

beforeAll(async () => {
  const created = await createMember(`campaign-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

async function newMailbox(signature: string | null = null) {
  const result = await connectMailbox(
    await signedIn(actor),
    {
      email: `sender.${tag()}@${tag()}.example`,
      provider: "generic",
      password: "p",
      displayName: "Ola Sprzedaż",
      smtp: { host: "smtp.example.test", port: 465 },
      imap: { host: "imap.example.test", port: 993 },
      username: "ola",
      dailyLimit: 30,
      minIntervalMinutes: 5,
      signature,
    },
    works,
  );
  if (!result.ok) throw new Error(result.error);
  return result.id;
}

async function newCampaign() {
  const created = await createCampaign(actor, `Kampania ${tag()}`, null);
  if (!created.ok) throw new Error(created.error);
  return created.id;
}

describe("products", () => {
  it("keeps names unique and leaves campaigns without a product when deleted", async () => {
    const name = `Audyt ${tag()}`;
    const saved = await saveProduct(actor, null, { name, description: "Opis", url: null, benefits: null, leadMagnet: null, proof: null });
    if (!saved.ok) throw new Error(saved.error);
    expect(await saveProduct(actor, null, { name: name.toUpperCase(), description: "", url: null, benefits: null, leadMagnet: null, proof: null })).toEqual({ ok: false, error: "product_exists" });
    const created = await createCampaign(actor, `Z produktem ${tag()}`, saved.id);
    if (!created.ok) throw new Error(created.error);
    await deleteProduct(saved.id);
    const [row] = await db.select().from(campaign).where(eq(campaign.id, created.id));
    expect(row.productId).toBeNull();
  });
});

describe("saveSequence", () => {
  it("keeps ids of surviving steps and variants, inserts new ones and deletes removed ones", async () => {
    const id = await newCampaign();
    const initial = (await getCampaign(id))?.steps ?? [];
    expect(initial).toHaveLength(1);
    const [first] = initial;
    expect(
      await saveSequence(id, [
        { id: first.id, delayDays: 5, variants: [{ id: first.variants[0].id, subject: "A", body: "Body A" }, { subject: "B", body: "Body B" }] },
        { delayDays: 3, variants: [{ subject: "", body: "Follow-up" }] },
        { delayDays: 4, variants: [{ subject: "", body: "Last" }] },
      ]),
    ).toEqual({ ok: true });
    const saved = (await getCampaign(id))?.steps ?? [];
    expect(saved.map((s) => [s.delayDays, s.variants.map((v) => v.body)])).toEqual([
      [0, ["Body A", "Body B"]],
      [3, ["Follow-up"]],
      [4, ["Last"]],
    ]);
    expect(saved[0].id).toBe(first.id);
    expect(saved[0].variants[0].id).toBe(first.variants[0].id);

    // Reorder: last becomes second, the middle one and variant B are dropped.
    expect(
      await saveSequence(id, [
        { id: saved[0].id, delayDays: 0, variants: [{ id: saved[0].variants[0].id, subject: "A2", body: "Body A2" }] },
        { id: saved[2].id, delayDays: 2, variants: [{ id: saved[2].variants[0].id, subject: "", body: "Last" }] },
      ]),
    ).toEqual({ ok: true });
    const reordered = (await getCampaign(id))?.steps ?? [];
    expect(reordered.map((s) => s.id)).toEqual([saved[0].id, saved[2].id]);
    expect(await db.select().from(campaignStep).where(eq(campaignStep.id, saved[1].id))).toEqual([]);
  });

  it("refuses step or variant ids from another campaign", async () => {
    const mine = await newCampaign();
    const other = (await getCampaign(await newCampaign()))?.steps[0];
    if (!other) throw new Error("setup");
    expect(await saveSequence(mine, [{ id: other.id, delayDays: 0, variants: [{ subject: "x", body: "y" }] }])).toEqual({ ok: false, error: "invalid_sequence" });
    expect(await saveSequence(mine, [{ delayDays: 0, variants: [{ id: other.variants[0].id, subject: "hijack", body: "hijack" }] }])).toEqual({
      ok: false,
      error: "invalid_sequence",
    });
    const own = (await getCampaign(mine))?.steps[0];
    expect(
      await saveSequence(mine, [
        { id: own?.id, delayDays: 0, variants: [{ id: own?.variants[0].id, subject: "x", body: "y" }] },
        { id: own?.id, delayDays: 1, variants: [{ subject: "x", body: "y" }] },
      ]),
    ).toEqual({ ok: false, error: "invalid_sequence" });
    expect(await saveSequence(mine, [{ id: own?.id, delayDays: 0, variants: [{ id: other.variants[0].id, subject: "x", body: "y" }] }])).toEqual({
      ok: false,
      error: "invalid_sequence",
    });
  });
});

describe("audience, readiness and preview", () => {
  it("counts sendable contacts once, reports readiness and renders the preview", async () => {
    const d = `${tag()}.example`;
    const listA = await createList(actor, `A ${tag()}`);
    const listB = await createList(actor, `B ${tag()}`);
    if (!listA.ok || !listB.ok) throw new Error("setup");
    const ola = await createContact(actor, { email: `ola@${d}`, firstName: "Ola", company: "Acme", custom: { miasto: "Łódź" }, listIds: [listA.id, listB.id] }, valid);
    await createContact(actor, { email: `bez@${d}`, listIds: [listA.id] }, valid);
    await createContact(actor, { email: `x@nomx-${d}`, listIds: [listA.id] }, valid);
    await createContact(actor, { email: `stop@${d}`, listIds: [listB.id] }, valid);
    await addSuppressions(actor, [{ kind: "email", value: `stop@${d}` }]);
    if (!ola.ok) throw new Error("setup");

    const id = await newCampaign();
    const box = await newMailbox("Ola\nMailOcean");
    const paused = await newMailbox();
    await setMailboxPaused(paused, true);
    expect(await saveAudience(id, [listA.id, listB.id], [box, paused])).toEqual({ ok: true });
    expect(await audienceSize(id)).toBe(2);
    expect((await searchAudience(id, "ola")).map((c) => c.email)).toEqual([`ola@${d}`]);

    let readiness = await getReadiness(id);
    expect(readiness?.ready).toBe(false);
    expect(readiness?.items.filter((i) => !i.ok).map((i) => i.key)).toEqual(["firstSubject", "bodies", "product", "brokenMailboxes"]);

    const steps = (await getCampaign(id))?.steps ?? [];
    await saveSequence(id, [
      { id: steps[0].id, delayDays: 0, variants: [{ id: steps[0].variants[0].id, subject: "{{company}}: audyt\nBcc: x", body: "{Cześć|Cześć} {{firstName}} z {{miasto}}, {{senderName}}" }] },
      { delayDays: 3, variants: [{ subject: "", body: "Follow-up {{firstName|tam}}" }] },
    ]);
    readiness = await getReadiness(id);
    expect(readiness?.ready).toBe(true);
    // The campaigns page counts every audience in one query; it must agree with the per-campaign count.
    expect((await listCampaigns()).find((c) => c.id === id)).toMatchObject({ audience: 2, ready: true });
    expect(readiness?.items.filter((i) => i.key === "missingValues").map((i) => i.params)).toEqual([
      { name: "company", count: 1 },
      { name: "firstName", count: 1 },
      { name: "miasto", count: 1 },
    ]);

    const preview = await previewCampaign(id, ola.id, box);
    expect(preview?.steps.map((s) => s.variants[0])).toEqual([
      { id: expect.any(String), subject: "Acme: audyt Bcc: x", body: "Cześć Ola z Łódź, Ola Sprzedaż", signature: "Ola\nMailOcean", image: null, missing: [] },
      { id: expect.any(String), subject: "Re: Acme: audyt Bcc: x", body: "Follow-up Ola", signature: "Ola\nMailOcean", image: null, missing: [] },
    ]);

    await saveSequence(id, [{ id: steps[0].id, delayDays: 0, variants: [{ id: steps[0].variants[0].id, subject: "Hi", body: "{{nieznane}} {Hi|" }] }]);
    expect((await getReadiness(id))?.items.find((i) => i.key === "templates")).toMatchObject({ ok: false, params: { count: 2 } });

    await deleteList(listB.id);
    const row = await getCampaign(id);
    expect(row?.listIds).toEqual([listA.id]);
  });
});

describe("assigning a mailbox from its page", () => {
  it("adds it to and takes it out of a campaign, the same as the campaign's checkbox", async () => {
    const id = await newCampaign();
    const other = await newMailbox();
    const box = await newMailbox();
    await saveAudience(id, [], [other]);
    const assigned = async () => (await mailboxCampaigns(box)).find((c) => c.id === id)?.assigned;

    expect(await assigned()).toBe(false);
    expect(await setCampaignMailbox(id, box, true)).toEqual({ ok: true });
    expect(await setCampaignMailbox(id, box, true)).toEqual({ ok: true });
    expect(await assigned()).toBe(true);
    expect((await getCampaign(id))?.mailboxIds.sort()).toEqual([box, other].sort());
    // Conversations it has begun, for the note about who takes them over.
    for (const [n, nextStep] of [0, 1].entries()) {
      const person = await createContact(actor, { email: `rozmowa${n}.${tag()}@example.com`, listIds: [] }, valid);
      if (!person.ok) throw new Error(person.error);
      await db.insert(campaignContact).values({ campaignId: id, contactId: person.id, mailboxId: box, nextStep });
    }
    expect(await begunByMailbox(id)).toEqual({ [box]: 1, [other]: 0 });
    expect((await mailboxCampaigns(box)).find((c) => c.id === id)?.begun).toBe(1);
    expect(await setCampaignMailbox(id, box, false)).toEqual({ ok: true });
    expect((await getCampaign(id))?.mailboxIds).toEqual([other]);
    expect(await setCampaignMailbox(id, "00000000-0000-4000-8000-000000000000", true)).toEqual({ ok: false, error: "not_found" });
  });

  it("asks for the own password once the campaign sends, also when it is paused after that", async () => {
    const id = await newCampaign();
    const [first, second] = [await newMailbox(), await newMailbox()];
    await saveAudience(id, [], [first]);
    const refused = { ok: false, error: "own_password_required" };
    const both = async () => [await setCampaignMailbox(id, second, true), await saveAudience(id, [], [first, second])];
    // Paused before anything went out: like a draft.
    await db.update(campaign).set({ status: "paused" }).where(eq(campaign.id, id));
    expect(await campaignSends(id)).toBe(false);
    await db.update(campaign).set({ status: "active" }).where(eq(campaign.id, id));
    expect(await both()).toEqual([refused, refused]);
    const person = await createContact(actor, { email: `wysyla.${tag()}@example.com`, listIds: [] }, valid);
    if (!person.ok) throw new Error(person.error);
    const [{ id: enrolment }] = await db.insert(campaignContact).values({ campaignId: id, contactId: person.id }).returning({ id: campaignContact.id });
    await db.insert(sentMessage).values({ campaignId: id, contactId: person.id, campaignContactId: enrolment, stepIndex: 0, messageId: `<${tag()}@mo.example>`, subject: "s", body: "b", status: "sent" });
    await db.update(campaign).set({ status: "paused" }).where(eq(campaign.id, id));
    expect([await campaignSends(id), ...(await both())]).toEqual([true, refused, refused]);
    // Taking one out, and lists, need nothing; nothing was saved by the refusals.
    expect((await getCampaign(id))?.mailboxIds).toEqual([first]);
    expect(await saveAudience(id, [], [first, second], async () => false)).toEqual({ ok: false, error: "unauthorized" });
    expect(await saveAudience(id, [], [first, second], async () => true)).toEqual({ ok: true });
    expect(await saveAudience(id, [], [first, second])).toEqual({ ok: true });
    expect(await setCampaignMailbox(id, first, false)).toEqual({ ok: true });
  });
});

describe("duplicating a campaign", () => {
  it("copies settings, sequence with memes, value message, personalisation, schedule and mailboxes, but no lists", async () => {
    const image = await addMedia(actor, { name: `kot-${tag()}.png`, alt: "Kot", bytes: samplePng(4, 4) });
    if (!image.ok) throw new Error(image.error);
    const id = await newCampaign();
    const box = await newMailbox();
    const list = await createList(actor, `Lista ${tag()}`);
    if (!list.ok) throw new Error(list.error);
    await saveAudience(id, [list.id], [box]);
    await saveSequence(id, [
      { delayDays: 0, variants: [{ subject: "A", body: "Body A" }, { subject: "B", body: "Body B" }] },
      { delayDays: 3, variants: [{ subject: "", body: "Follow-up", imageId: image.id }] },
    ]);
    await saveSchedule(id, { timeZone: "Europe/London", sendDays: [1, 3], windowStart: 480, windowEnd: 960, dailyNewLimit: 20, businessDays: true, stopOnCompanyReply: true });
    await saveValueMessage(id, { body: "Poradnik", imageId: image.id, attachmentId: null });
    await db.update(campaign).set({ status: "active", personalizationPrompt: "Krótko", personalizationSources: ["website", "linkedin"] }).where(eq(campaign.id, id));

    const copy = await duplicateCampaign(actor, id, " (copy)");
    if (!copy.ok) throw new Error(copy.error);
    const [original, duplicate] = await Promise.all([getCampaign(id), getCampaign(copy.id)]);
    if (!original || !duplicate) throw new Error("missing");
    expect(duplicate.name).toBe(`${original.name} (copy)`);
    expect(duplicate.status).toBe("draft");
    expect(duplicate.listIds).toEqual([]);
    expect(duplicate.mailboxIds).toEqual([box]);
    expect(await db.select().from(campaignContact).where(eq(campaignContact.campaignId, copy.id))).toEqual([]);
    const shape = (c: typeof original) => c.steps.map((s) => [s.delayDays, s.variants.map((v) => [v.subject, v.body, v.imageId])]);
    expect(shape(duplicate)).toEqual(shape(original));
    expect(duplicate.steps[0].id).not.toBe(original.steps[0].id);
    for (const key of ["timeZone", "sendDays", "windowStart", "windowEnd", "dailyNewLimit", "businessDays", "stopOnCompanyReply", "valueBody", "valueImageId", "personalizationPrompt", "personalizationSources"] as const) {
      expect(duplicate[key]).toEqual(original[key]);
    }
    expect(await duplicateCampaign(actor, "00000000-0000-4000-8000-000000000000", " (copy)")).toEqual({ ok: false, error: "not_found" });

    await deleteCampaign(id);
    await deleteCampaign(copy.id);
    await deleteList(list.id);
    await deleteMedia(image.id);
  });
});

describe("sequence templates", () => {
  it("saves under a unique name, lists and deletes, and refuses a meme in the first step", async () => {
    const image = await addMedia(actor, { name: `mem-${tag()}.png`, alt: "Mem", bytes: samplePng(4, 4) });
    if (!image.ok) throw new Error(image.error);
    const name = `Szablon ${tag()}`;
    const steps = [
      { delayDays: 5, variants: [{ subject: "Hej", body: "Treść", imageId: null }] },
      { delayDays: 2, variants: [{ subject: "", body: "Przypomnienie", imageId: image.id }] },
    ];
    const saved = await saveSequenceTemplate(actor, name, steps);
    if (!saved.ok) throw new Error(saved.error);
    expect(await saveSequenceTemplate(actor, name.toUpperCase(), steps)).toEqual({ ok: false, error: "template_exists" });
    expect(await saveSequenceTemplate(actor, `Mem ${tag()}`, [{ delayDays: 0, variants: [{ subject: "x", body: "y", imageId: image.id }] }])).toEqual({
      ok: false,
      error: "meme_first_step",
    });
    expect(await saveSequenceTemplate(actor, `Brak ${tag()}`, [steps[0], { delayDays: 1, variants: [{ subject: "", body: "z", imageId: "00000000-0000-4000-8000-000000000000" }] }])).toEqual({
      ok: false,
      error: "invalid_media",
    });

    const listed = (await listSequenceTemplates()).find((t) => t.id === saved.id);
    expect(listed?.name).toBe(name);
    expect(listed?.createdBy).toBe("Actor");
    // The first step always starts at launch.
    expect(listed?.steps).toBe(2);
    expect((await getSequenceTemplate(saved.id))?.steps).toEqual([{ ...steps[0], delayDays: 0 }, steps[1]]);

    expect(await deleteSequenceTemplate(saved.id)).toEqual({ ok: true });
    expect(await deleteSequenceTemplate(saved.id)).toEqual({ ok: false, error: "not_found" });
    expect((await listSequenceTemplates()).some((t) => t.id === saved.id)).toBe(false);
    await deleteMedia(image.id);
  });
});
