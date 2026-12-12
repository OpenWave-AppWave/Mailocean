import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contact, hubspotLink, integration, leadEvent } from "@/db/schema";
import { createContact } from "@/lib/contacts";
import { addNote, setLeadDetails, setLeadStage } from "@/lib/crm";
import { db } from "@/lib/db";
import { type HubSpot, HubspotError, type HubspotRecord } from "@/lib/hubspot";
import { runHubspotSync } from "@/lib/hubspot-sync";
import { createMember } from "@/lib/team";

const tag = () => randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
const STAGES = { new: "s1", in_progress: "s2", meeting: "s3", proposal: "s4", won: "sw", lost: "sl" };
let member: { id: string; email: string };

/** HubSpot in memory: records with properties and a modification time, the calls that changed them. */
function fakeHubspot(ownerEmail: string) {
  let clock = Date.now();
  const tick = () => new Date((clock += 1000)).toISOString();
  const contacts = new Map<string, HubspotRecord>();
  const deals = new Map<string, HubspotRecord & { contactId: string }>();
  const notes: { body: string; contactId: string }[] = [];
  const writes: string[] = [];
  let next = 1;
  // Ids unique across fakes: links from earlier tests stay in the database.
  const prefix = tag();
  const client: HubSpot = {
    async pipelines() {
      return [{ id: "p1", label: "Sales", stages: Object.values(STAGES).map((id, i) => ({ id, label: id, displayOrder: i, closed: id === "sw" || id === "sl", probability: null })) }];
    },
    async owners() {
      return [{ id: "o1", email: ownerEmail }];
    },
    async upsertContacts(inputs) {
      return inputs.map(({ email, properties }) => {
        const existing = [...contacts.values()].find((c) => c.properties.email === email);
        const id = existing?.id ?? `${prefix}c${next++}`;
        const rec = { id, properties: { ...existing?.properties, ...properties, email, lastmodifieddate: tick() } };
        contacts.set(id, rec);
        writes.push(`contact:${id}`);
        return rec;
      });
    },
    async updateContacts(inputs) {
      return inputs.map(({ id, properties }) => {
        const rec = { id, properties: { ...contacts.get(id)?.properties, ...properties, lastmodifieddate: tick() } };
        contacts.set(id, rec);
        writes.push(`contact:${id}`);
        return rec;
      });
    },
    async readContacts(ids) {
      return ids.flatMap((id) => (contacts.has(id) ? [contacts.get(id) as HubspotRecord] : []));
    },
    async createDeal(properties, contactId) {
      const id = `${prefix}d${next++}`;
      deals.set(id, { id, contactId, properties: { ...properties, hs_lastmodifieddate: tick() } });
      writes.push(`deal:${id}`);
      return id;
    },
    async updateDeal(id, properties) {
      const d = deals.get(id);
      if (d) deals.set(id, { ...d, properties: { ...d.properties, ...properties, hs_lastmodifieddate: tick() } });
      writes.push(`deal:${id}`);
    },
    async dealContacts(dealId) {
      return [deals.get(dealId)?.contactId ?? ""].filter(Boolean);
    },
    async searchDeals({ since, pipelineId }) {
      const results = [...deals.values()].filter((d) => d.properties.pipeline === pipelineId && Number(new Date(d.properties.hs_lastmodifieddate ?? 0)) >= since);
      return { results };
    },
    async createNote(body, _at, contactId) {
      notes.push({ body, contactId });
      return `${prefix}n${next++}`;
    },
  };
  /** A change made by someone in HubSpot. */
  const editDeal = (id: string, properties: Record<string, string>) => {
    const d = deals.get(id);
    if (d) deals.set(id, { ...d, properties: { ...d.properties, ...properties, hs_lastmodifieddate: tick() } });
  };
  const editContact = (id: string, properties: Record<string, string>) => {
    const c = contacts.get(id);
    if (c) contacts.set(id, { ...c, properties: { ...c.properties, ...properties, lastmodifieddate: tick() } });
  };
  return { client, contacts, deals, notes, writes, editDeal, editContact, later: () => (clock += 60_000) };
}

beforeAll(async () => {
  const email = `hub-actor.${tag()}@db-test.example`;
  const created = await createMember(email, "Hub Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  member = { id: created.userId, email };
  await db
    .insert(integration)
    .values({ id: "hubspot", enabled: true, config: { pipelineId: "p1", stageMap: STAGES }, configuredById: member.id })
    .onConflictDoUpdate({ target: integration.id, set: { enabled: true, config: { pipelineId: "p1", stageMap: STAGES }, configuredById: member.id, cursors: {} } });
});

afterAll(async () => {
  await db.update(integration).set({ enabled: false }).where(eq(integration.id, "hubspot"));
  await db.$client.end();
});

async function lead(firstName: string) {
  const created = await createContact(member.id, { email: `${firstName.toLowerCase()}.${tag()}@klient-${tag()}.example`, firstName, company: "Acme" }, valid);
  if (!created.ok) throw new Error("setup");
  await setLeadStage(created.id, "new", member.id);
  await setLeadDetails(created.id, { value: 1000, ownerId: member.id });
  return created.id;
}

const linkOf = async (kind: "contact" | "deal", contactId: string) =>
  (await db.select().from(hubspotLink).where(and(eq(hubspotLink.kind, kind), eq(hubspotLink.localId, contactId))))[0];
const row = async (id: string) => (await db.select().from(contact).where(eq(contact.id, id)))[0];

describe("HubSpot sync", { timeout: 60_000 }, () => {
  it("pushes leads only, pulls deal and contact changes, ignores echoes and keeps unmapped stages", async () => {
    const hub = fakeHubspot(member.email);
    const anna = await lead("Anna");
    const cold = await createContact(member.id, { email: `cold.${tag()}@klient-${tag()}.example` }, valid);
    if (!cold.ok) throw new Error("setup");
    await addNote(anna, member.id, "Dzwonić <po> 10");

    await runHubspotSync(hub.client);
    const dealLink = await linkOf("deal", anna);
    const contactLink = await linkOf("contact", anna);
    expect(hub.deals.get(dealLink.hubspotId)?.properties).toMatchObject({ dealstage: "s1", amount: "1000", hubspot_owner_id: "o1", pipeline: "p1", dealname: "Acme (Anna)" });
    expect(hub.contacts.get(contactLink.hubspotId)?.properties).toMatchObject({ firstname: "Anna", company: "Acme" });
    expect(await linkOf("contact", cold.id)).toBeUndefined();
    expect(hub.notes.find((n) => n.contactId === contactLink.hubspotId)?.body).toContain("Dzwonić &lt;po&gt; 10");

    // Nothing changed: nothing is written again.
    const writes = hub.writes.length;
    const notes = hub.notes.length;
    await runHubspotSync(hub.client);
    expect(hub.writes.length).toBe(writes);
    expect(hub.notes.length).toBe(notes);

    // Changed in HubSpot: comes back as an automatic move.
    hub.later();
    hub.editDeal(dealLink.hubspotId, { dealstage: "s3", amount: "2500.40" });
    hub.editContact(contactLink.hubspotId, { firstname: "Anna-Maria", jobtitle: "CEO" });
    await runHubspotSync(hub.client);
    expect(await row(anna)).toMatchObject({ leadStatus: "meeting", leadValue: 2500, firstName: "Anna-Maria", title: "CEO" });
    const [event] = await db.select().from(leadEvent).where(and(eq(leadEvent.contactId, anna), eq(leadEvent.toStage, "meeting")));
    expect(event.actorId).toBeNull();
    expect(hub.writes.length).toBe(writes);

    // Changed in MailOcean: goes to HubSpot.
    await setLeadStage(anna, "proposal", member.id);
    await runHubspotSync(hub.client);
    expect(hub.deals.get(dealLink.hubspotId)?.properties.dealstage).toBe("s4");

    // A HubSpot stage MailOcean does not map: the lead keeps its stage and HubSpot is not overwritten.
    hub.later();
    hub.editDeal(dealLink.hubspotId, { dealstage: "s-extra" });
    await runHubspotSync(hub.client);
    await runHubspotSync(hub.client);
    expect((await row(anna)).leadStatus).toBe("proposal");
    expect(hub.deals.get(dealLink.hubspotId)?.properties.dealstage).toBe("s-extra");

    // Erased in MailOcean: a later HubSpot edit does not bring the person back.
    await db.delete(contact).where(eq(contact.id, anna));
    hub.later();
    hub.editDeal(dealLink.hubspotId, { dealstage: "s2" });
    await runHubspotSync(hub.client);
    expect(await db.select().from(contact).where(eq(contact.email, (hub.contacts.get(contactLink.hubspotId)?.properties.email ?? "")))).toHaveLength(0);
  });

  it("does not clear HubSpot fields when linking and survives records HubSpot refuses", async () => {
    const hub = fakeHubspot(member.email);
    const ewa = await lead("Ewa");
    await db.update(contact).set({ company: null }).where(eq(contact.id, ewa));
    const [email] = (await db.select({ email: contact.email }).from(contact).where(eq(contact.id, ewa))).map((r) => r.email);
    await hub.client.upsertContacts([{ email, properties: { company: "Znana Firma", phone: "+48 600 000 000" } }]);
    // The deal update for Ewa fails as if the deal were deleted in HubSpot.
    const update = hub.client.updateDeal;
    hub.client.updateDeal = async (id, properties) => {
      if (id === (await linkOf("deal", ewa))?.hubspotId) throw new HubspotError(404);
      return update(id, properties);
    };
    await runHubspotSync(hub.client);
    const contactLink = await linkOf("contact", ewa);
    expect(hub.contacts.get(contactLink.hubspotId)?.properties).toMatchObject({ company: "Znana Firma", phone: "+48 600 000 000", firstname: "Ewa" });
    // The next pull brings HubSpot's values into MailOcean.
    await runHubspotSync(hub.client);
    expect(await row(ewa)).toMatchObject({ company: "Znana Firma", phone: "+48 600 000 000" });

    await setLeadStage(ewa, "won", member.id);
    const summary = await runHubspotSync(hub.client);
    expect(summary?.error).toBeUndefined();
    expect(summary?.skipped).toBe(1);
  });

  it("lets the newer side win a conflict and imports deals created in HubSpot", async () => {
    const hub = fakeHubspot(member.email);
    const bartek = await lead("Bartek");
    await runHubspotSync(hub.client);
    const dealLink = await linkOf("deal", bartek);

    // HubSpot changes first, MailOcean later: MailOcean wins.
    hub.editDeal(dealLink.hubspotId, { amount: "5000" });
    await setLeadDetails(bartek, { value: 7000 });
    // The fake HubSpot clock runs ahead of the database: put the MailOcean change clearly later.
    await db.update(contact).set({ updatedAt: new Date(Date.now() + 10 * 60_000) }).where(eq(contact.id, bartek));
    await runHubspotSync(hub.client);
    expect((await row(bartek)).leadValue).toBe(7000);
    expect(hub.deals.get(dealLink.hubspotId)?.properties.amount).toBe("7000");

    // A deal made in HubSpot for a new person.
    const email = `nowy.${tag()}@gmail.com`;
    const [person] = await hub.client.upsertContacts([{ email, properties: { firstname: "Nowy", company: "Beta" } }]);
    const dealId = await hub.client.createDeal({ dealname: "Beta", pipeline: "p1", dealstage: "s2", amount: "900", hubspot_owner_id: "o1" }, person.id);
    hub.later();
    hub.editDeal(dealId, {});
    await runHubspotSync(hub.client);
    const [created] = await db.select().from(contact).where(eq(contact.email, email));
    expect(created).toMatchObject({ firstName: "Nowy", company: "Beta", leadStatus: "in_progress", leadValue: 900, leadOwnerId: member.id });
    expect((await linkOf("deal", created.id)).hubspotId).toBe(dealId);
  });
});
