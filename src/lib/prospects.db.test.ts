import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contact, contactListMember, mapsSearch, suppression } from "@/db/schema";
import type { Apollo } from "@/lib/apollo";
import { type ApifyClient, ApifyError } from "@/lib/apify";
import { createContact, createList } from "@/lib/contacts";
import { db } from "@/lib/db";
import { areasGeolocation } from "@/lib/maps-areas";
import { addApolloPeople, addMapsPlaces, collectMapsSearches, MAX_RUNNING_MAPS, purgeMapsSearches, refreshMapsSearch, searchApollo, startMapsSearch, takeOrder } from "@/lib/prospects";
import { createMember } from "@/lib/team";

const tag = () => randomBytes(4).toString("hex");
let actor: string;

beforeAll(async () => {
  const created = await createMember(`prospect-actor.${tag()}@db-test.example`, "Prospector", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

const newList = async () => {
  const list = await createList(actor, `Leady ${tag()}`);
  if (!list.ok) throw new Error(list.error);
  return list.id;
};
const onList = async (listId: string) =>
  db.select({ email: contact.email, firstName: contact.firstName, company: contact.company, website: contact.website, custom: contact.customFields }).from(contact).innerJoin(contactListMember, eq(contactListMember.contactId, contact.id)).where(eq(contactListMember.listId, listId));

describe("lead finder", { timeout: 60_000 }, () => {
  it("reveals only chosen Apollo people, saves those with an email and marks them as saved", async () => {
    const t = tag();
    const ids = [`${t}aaaaaaaaaaaaaaaa`, `${t}bbbbbbbbbbbbbbbb`, `${t}cccccccccccccccc`, `${t}dddddddddddddddd`, `${t}eeeeeeeeeeeeeeee`];
    const blocked = `blok.${t}@gmail.com`;
    const existing = `stara.${t}@gmail.com`;
    await db.insert(suppression).values({ kind: "email", value: blocked });
    const old = await createContact(actor, { email: existing }, async (d) => new Map([...d].map((x) => [x, true])));
    if (!old.ok) throw new Error("setup");
    const revealed: string[][] = [];
    const apollo: Apollo = {
      async searchPeople() {
        return { total: 2, people: [{ id: ids[0], firstName: "Anna", lastName: "K.", title: "CEO", company: "Acme", hasEmail: true }, { id: `${t}zzzzzzzzzzzzzzzz`, firstName: "Z", lastName: "Z.", title: null, company: null, hasEmail: false }] };
      },
      async revealPeople(chunk) {
        revealed.push(chunk);
        const emails: Record<string, string | null> = { [ids[0]]: `anna.${t}@gmail.com`, [ids[1]]: null, [ids[2]]: blocked, [ids[3]]: existing, [ids[4]]: "email_not_unlocked@domain.com" };
        return {
          credits: chunk.length,
          matches: chunk.map((id) => ({ id, firstName: "Anna", lastName: "Kowalska", title: "CEO", email: emails[id] ?? null, emailStatus: "verified", linkedinUrl: "https://www.linkedin.com/in/anna", city: "Kraków", state: null, country: "Poland", company: "Acme\u0000", website: "javascript:alert(1)", industry: "logistics", employees: 40 })),
        };
      },
    };
    const listId = await newList();
    const summary = await addApolloPeople(actor, ids, listId, apollo);
    expect(summary).toEqual({ added: 1, existing: 1, noEmail: 2, blocked: 1, failed: 0, credits: 5 });
    expect(revealed).toEqual([ids]);
    // Saved people are never revealed again, including the one that already existed (it learned its Apollo id).
    const again = await addApolloPeople(actor, [ids[0], ids[3]], listId, apollo);
    expect(again).toMatchObject({ existing: 2, credits: 0 });
    expect(revealed).toHaveLength(1);
    const saved = await onList(listId);
    expect(saved.map((c) => c.email).sort()).toEqual([`anna.${t}@gmail.com`, existing].sort());
    const anna = saved.find((c) => c.email.startsWith("anna."));
    expect(anna).toMatchObject({ firstName: "Anna", company: "Acme", website: null });
    expect(anna?.custom).toMatchObject({ apollo_id: ids[0], linkedin: "https://www.linkedin.com/in/anna", city: "Kraków", employees: "40", source: "Apollo" });

    const page = await searchApollo({ titles: [], similarTitles: true, seniorities: [], personLocations: [], companyLocations: [], employeeRanges: [], revenueMin: null, revenueMax: null, industries: [], keywords: "", technologies: [], domains: [], excludeDomains: [], emailStatuses: [] }, 1, apollo);
    expect(page.people.map((p) => p.saved)).toEqual([true, false]);
  });

  it("runs one Maps search per member at a time, collects places and saves businesses with an email", async () => {
    const t = tag();
    const started: object[] = [];
    const deleted: string[] = [];
    let status = "RUNNING";
    const apify: ApifyClient = {
      async startRun(_actor, input, caps) {
        started.push({ input, caps });
        return { id: `run-${t}`, status: "READY", datasetId: `ds-${t}`, costUsd: null };
      },
      async getRun(id) {
        return { id, status, datasetId: `ds-${t}`, costUsd: 0.12 };
      },
      async deleteDataset(id) {
        deleted.push(id);
      },
      async datasetItems() {
        return [
          { placeId: `a-${t}`, title: "Biuro Rachunkowe Acme", categoryName: "Accountant", totalScore: 4.8, reviewsCount: 31, city: "Kraków", website: "https://www.wp.pl/", emails: [`info.${t}@gmail.com`, `biuro.${t}@wp.pl`], url: "https://maps.google.com/?cid=1" },
          { placeId: `b-${t}`, title: "Bez maila", emails: [] },
        ];
      },
    };
    const input = { terms: ["biuro rachunkowe"], location: "Kraków", perTerm: 20, minStars: "four", withWebsite: true, skipClosed: true, emails: true };
    const first = await startMapsSearch(actor, input, apify);
    if (!first.ok) throw new Error(first.error);
    expect(started[0]).toMatchObject({ input: { searchStringsArray: ["biuro rachunkowe"], locationQuery: "Kraków", placeMinimumStars: "four", website: "withWebsite", scrapeContacts: true }, caps: { maxUsd: 0.5 } });
    // Several searches may run at once, up to the cap; the second one searches only map areas.
    const areas = [
      { lat: 50.06, lng: 19.94, radiusKm: 10 },
      { lat: 52.23, lng: 21.01, radiusKm: 5 },
    ];
    const more = [];
    // The same press again, or a repeat after a lost answer, is not paid for: it is the search that runs.
    expect(await startMapsSearch(actor, input, apify)).toEqual(first);
    for (let i = 1; i < MAX_RUNNING_MAPS; i++) more.push(await startMapsSearch(actor, i === 1 ? { ...input, location: "", areas } : { ...input, location: `Gdynia ${i}` }, apify));
    expect(more.every((r) => r.ok)).toBe(true);
    // Both circles in one run, each with its own share of places (and of the price cap).
    expect(started[1]).toMatchObject({ input: { maxCrawledPlacesPerSearch: 40, customGeolocation: areasGeolocation(areas) }, caps: { maxUsd: 0.54 } });
    expect(started[1]).not.toHaveProperty("input.locationQuery");
    expect(await startMapsSearch(actor, { ...input, location: "Sopot" }, apify)).toEqual({ ok: false, error: "maps_running" });

    expect((await refreshMapsSearch(first.id, apify))?.status).toBe("running");
    status = "SUCCEEDED";
    const done = await refreshMapsSearch(first.id, apify);
    expect(done?.status).toBe("done");
    expect((await db.select({ cost: mapsSearch.costUsd }).from(mapsSearch).where(eq(mapsSearch.id, first.id)))[0].cost).toBe(0.12);
    expect(done?.results.map((p) => p.placeId)).toEqual([`a-${t}`, `b-${t}`]);
    expect(done).not.toHaveProperty("datasetId");
    expect(deleted).toEqual([`ds-${t}`]);

    const listId = await newList();
    const summary = await addMapsPlaces(actor, first.id, [`a-${t}`, `b-${t}`], listId);
    expect(summary).toMatchObject({ added: 1, noEmail: 1 });
    // The business's own-domain address wins over another one.
    const [saved] = await onList(listId);
    expect(saved).toMatchObject({ email: `biuro.${t}@wp.pl`, company: "Biuro Rachunkowe Acme" });
    expect(saved.custom).toMatchObject({ city: "Kraków", category: "Accountant", rating: "4.8", source: "Google Maps" });

    await db.update(mapsSearch).set({ createdAt: new Date(Date.now() - 31 * 86_400_000) }).where(inArray(mapsSearch.id, [first.id]));
    await purgeMapsSearches(null);
    expect(await db.select().from(mapsSearch).where(eq(mapsSearch.id, first.id))).toHaveLength(0);

    // Refused, nothing runs; without an answer it may, so its place stays taken.
    const other = await createMember(`maps.${tag()}@db-test.example`, "Maps", "db-test-password-1234");
    if (!other.ok) throw new Error(other.error);
    const going = () => db.$count(mapsSearch, and(eq(mapsSearch.createdById, other.userId), eq(mapsSearch.status, "running")));
    const failing = (error: Error): ApifyClient => ({ ...apify, startRun: () => Promise.reject(error) });
    expect(await startMapsSearch(other.userId, input, failing(new ApifyError(400)))).toEqual({ ok: false, error: "maps_failed" });
    expect(await going()).toBe(0);
    expect(await startMapsSearch(other.userId, input, failing(new DOMException("timed out", "TimeoutError")))).toEqual({ ok: false, error: "maps_unclear" });
    expect(await going()).toBe(1);
    // The next moment it is as unclear as before; later the member may have looked at Apify, and starts it again.
    expect(await startMapsSearch(other.userId, input, apify)).toEqual({ ok: false, error: "maps_unclear" });
    await db.update(mapsSearch).set({ createdAt: new Date(Date.now() - 180_000) }).where(eq(mapsSearch.createdById, other.userId));
    expect(await startMapsSearch(other.userId, input, apify)).toMatchObject({ ok: true });
    expect(await going()).toBe(2);
    await db.update(mapsSearch).set({ createdAt: new Date(Date.now() - 3_600_000) }).where(eq(mapsSearch.createdById, other.userId));
    await collectMapsSearches(apify);
    expect(await going()).toBe(0);
  });
});

it("takes an order once, also when two requests carry it at the same moment", async () => {
  const order = randomUUID();
  expect((await Promise.all([takeOrder(order), takeOrder(order), takeOrder(order)])).filter(Boolean)).toHaveLength(1);
  expect(await takeOrder(randomUUID())).toBe(true);
});
