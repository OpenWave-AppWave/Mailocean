import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { campaignContact, reply, sentMessage } from "@/db/schema";
import { createCampaign, deleteProduct, getCampaign, getProduct, saveProduct, saveSequence } from "@/lib/campaigns";
import { createContact } from "@/lib/contacts";
import { db } from "@/lib/db";
import { bestVariants } from "@/lib/draft-examples";
import { addMedia, deleteMedia, describeMedia, mediaOptions } from "@/lib/media";
import { createMember } from "@/lib/team";
import { samplePng } from "@/test/media-samples";

const tag = () => randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
let actor: string;

beforeAll(async () => {
  const created = await createMember(`ai-draft-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

describe("product offer and proof", () => {
  it("saves the lead magnet and proof with the product and clears them when emptied", async () => {
    const fields = { name: `Audyt ${tag()}`, description: "Audyt SEO", url: null, benefits: null };
    const saved = await saveProduct(actor, null, { ...fields, leadMagnet: "Darmowa lista 10 błędów", proof: "Sklep X: +40% ruchu" });
    if (!saved.ok) throw new Error(saved.error);
    expect(await getProduct(saved.id)).toMatchObject({ leadMagnet: "Darmowa lista 10 błędów", proof: "Sklep X: +40% ruchu" });
    expect(await saveProduct(actor, saved.id, { ...fields, leadMagnet: null, proof: null })).toEqual({ ok: true, id: saved.id });
    expect(await getProduct(saved.id)).toMatchObject({ leadMagnet: null, proof: null });
    await deleteProduct(saved.id);
  });
});

describe("describeMedia", () => {
  it("stores the vision model's description of an image, never sends a PDF and changes nothing without a key", async () => {
    const image = await addMedia(actor, { name: "kot.png", alt: "Kot patrzący w kalendarz", bytes: samplePng(4, 4) });
    const pdf = await addMedia(actor, { name: "poradnik.pdf", alt: "", bytes: Buffer.from("%PDF-1.4\n%%EOF\n") });
    if (!image.ok || !pdf.ok) throw new Error("setup");
    const description = "Kot wpatrzony w kalendarz. Pasuje do przypomnienia.";
    const fake = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ description }) }] }] }),
    }));
    const options = { apiKey: "k", model: "m", fetch: fake as unknown as typeof fetch };

    expect(await describeMedia(pdf.id, "pl", options)).toEqual({ ok: false, error: "not_found" });
    expect(fake).not.toHaveBeenCalled();
    expect(await describeMedia(image.id, "pl", { apiKey: "" })).toEqual({ ok: false, error: "ai_not_configured" });
    expect(await describeMedia(image.id, "pl", options)).toEqual({ ok: true, description });
    expect(fake).toHaveBeenCalledTimes(1);
    const media = await mediaOptions();
    expect(media.images.find((m) => m.id === image.id)).toMatchObject({ aiDescription: description });
    expect(media.pdfs.find((m) => m.id === pdf.id)).toMatchObject({ aiDescription: null });

    await deleteMedia(image.id);
    await deleteMedia(pdf.id);
  });
});

describe("bestVariants", () => {
  it("ranks variants of other campaigns with at least 30 sends by replies, positive ones counting most", async () => {
    const created = await createCampaign(actor, `Examples ${tag()}`, null);
    if (!created.ok) throw new Error("setup");
    const marker = tag();
    await saveSequence(created.id, [
      { delayDays: 0, variants: [{ subject: "x", body: `Wariant X ${marker}` }] },
      { delayDays: 3, variants: [{ subject: "", body: `Wariant Y ${marker}` }] },
      { delayDays: 3, variants: [{ subject: "", body: `Wariant Z ${marker}` }] },
    ]);
    const [x, y, z] = ((await getCampaign(created.id))?.steps ?? []).map((s) => s.variants[0].id);

    const sends = { x: [] as string[], y: [] as string[], z: [] as string[] };
    const people: (typeof campaignContact.$inferSelect)[] = [];
    for (let i = 0; i < 30; i++) {
      const added = await createContact(actor, { email: `ex${i}.${tag()}@klient-${marker}.example` }, valid);
      if (!added.ok) throw new Error("setup");
      const [enrolment] = await db.insert(campaignContact).values({ campaignId: created.id, contactId: added.id }).returning();
      people.push(enrolment);
      const plan: ["x" | "y" | "z", string, number][] = [
        ["x", x, 0],
        ["y", y, 1],
      ];
      // Z has only 29 sends: too few to count, however well it did.
      if (i < 29) plan.push(["z", z, 2]);
      for (const [key, variantId, stepIndex] of plan) {
        const [sent] = await db
          .insert(sentMessage)
          .values({ campaignContactId: enrolment.id, campaignId: created.id, contactId: added.id, variantId, stepIndex, messageId: `<${randomUUID()}@ex.example>`, subject: "s", body: "b", status: "sent" })
          .returning({ id: sentMessage.id });
        sends[key].push(sent.id);
      }
    }
    const answer = (i: number, sentMessageId: string, category: "interested" | "not_now") =>
      db.insert(reply).values({
        contactId: people[i].contactId,
        campaignId: created.id,
        campaignContactId: people[i].id,
        sentMessageId,
        messageId: `<${randomUUID()}@klient.example>`,
        fromEmail: "x@klient.example",
        kind: "reply",
        category,
        receivedAt: new Date(),
      });
    // X: 3 replies, 2 positive; Y: 1 reply; Z: 6 positive replies on 29 sends.
    await answer(0, sends.x[0], "interested");
    await answer(1, sends.x[1], "interested");
    await answer(2, sends.x[2], "not_now");
    await answer(3, sends.y[3], "not_now");
    for (let i = 4; i < 10; i++) await answer(i, sends.z[i], "interested");

    const ours = (await bestVariants(randomUUID(), 1000)).filter((e) => e.body.endsWith(marker));
    expect(ours).toEqual([
      { step: 1, subject: "x", body: `Wariant X ${marker}`, replyRate: 10, positiveRate: 6.7 },
      { step: 2, subject: "", body: `Wariant Y ${marker}`, replyRate: 3.3, positiveRate: 0 },
    ]);
    // The campaign being drafted never learns from itself.
    expect((await bestVariants(created.id, 1000)).filter((e) => e.body.endsWith(marker))).toEqual([]);
  });
});
