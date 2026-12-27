import { randomBytes } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { campaign, contact, enrichment, personalization, suppression } from "@/db/schema";
import type { ApifyClient } from "@/lib/apify";
import { createCampaign, getCampaign, getReadiness, previewCampaign, saveAudience, saveSchedule, saveSequence } from "@/lib/campaigns";
import { createContact, createList } from "@/lib/contacts";
import { db } from "@/lib/db";
import { ensureEnrichment, purgeEnrichment } from "@/lib/enrichment";
import { connectMailbox } from "@/lib/mailboxes";
import { estimate, listLines, personalizeTick, requestLines, saveSettings, setLine, type Writer } from "@/lib/personalization";
import { launchCampaign, type OutgoingMail, runSendTick, type Sender } from "@/lib/sending";
import { createMember } from "@/lib/team";
import type { fetchPage } from "@/lib/web-fetch";
import { signedIn } from "@/test/signed-in";

const tag = () => randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
const LONG = "Budujemy magazyny wysokiego składowania w Poznaniu. ".repeat(10);
let actor: string;

beforeAll(async () => {
  const created = await createMember(`perso-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

/** Pages by host: long text, short text (goes to the browser crawler) or a refusal. */
function fakeFetch(pages: Record<string, string | null>) {
  const calls: string[] = [];
  const fetcher: typeof fetchPage = async (url) => {
    calls.push(url);
    const text = pages[new URL(url).hostname];
    return text === null || text === undefined ? { ok: false, error: "http_error" } : { ok: true, page: { url, title: "T", description: "", text } };
  };
  return { calls, fetcher };
}

/** Runs finish at once; items come from the actor's input like the real actors would answer. */
function fakeApify() {
  const runs = new Map<string, { actor: string; input: Record<string, unknown> }>();
  const client: ApifyClient = {
    async startRun(actor, input) {
      const id = `run-${tag()}`;
      runs.set(id, { actor, input: input as Record<string, unknown> });
      return { id, status: "READY", datasetId: id, costUsd: null };
    },
    async getRun(id) {
      return { id, status: "SUCCEEDED", datasetId: id, costUsd: 0.01 };
    },
    async deleteDataset() {},
    async datasetItems(id) {
      const run = runs.get(id);
      if (!run) return [];
      const input = run.input;
      if (run.actor === "apify/website-content-crawler") return (input.startUrls as { url: string }[]).map(({ url }) => ({ url, text: `Rendered ${LONG}` }));
      if (run.actor === "harvestapi/linkedin-profile-scraper")
        return (input.queries as string[]).map((q) => ({ query: { publicIdentifier: q.split("/in/")[1] }, headline: "CEO w Magazyny", about: "Logistyka" }));
      if (run.actor === "harvestapi/linkedin-profile-posts")
        return (input.targetUrls as string[]).filter((u) => u.includes("/in/")).map((u) => ({ author: { publicIdentifier: u.split("/in/")[1].replace("/", "") }, content: "Otworzyliśmy nowy magazyn w Poznaniu" }));
      return [];
    },
  };
  return { runs, client };
}

const writer: Writer = async (input) => ({ ok: true, value: `Line from ${Object.keys(input.sources).sort().join("+")}` });

async function newMailbox() {
  const result = await connectMailbox(
    await signedIn(actor),
    {
      email: `perso.${tag()}@${tag()}.example`,
      provider: "generic",
      password: "p",
      displayName: "Ola",
      smtp: { host: "smtp.example.test", port: 465 },
      imap: { host: "imap.example.test", port: 993 },
      username: "ola",
      dailyLimit: 30,
      minIntervalMinutes: 1,
      signature: null,
    },
    async () => ({ smtp: null, imap: null }),
  );
  if (!result.ok) throw new Error(result.error);
  return result.id;
}

/** A campaign whose contacts: A has a fetchable site and a LinkedIn URL, B a JS-only site, C only free mail. */
async function setup(body: string) {
  const t = tag();
  const list = await createList(actor, `Perso ${t}`);
  if (!list.ok) throw new Error(list.error);
  const people = {
    a: { email: `a@a-${t}.example`, firstName: "Anna", company: "Magazyny", custom: { LinkedIn: `https://www.linkedin.com/in/anna-${t}/` } },
    b: { email: `b@b-${t}.example`, firstName: "Bartek", company: "Beta" },
    c: { email: `c.${t}@gmail.com`, firstName: "Celina" },
  };
  const ids: Record<string, string> = {};
  for (const [key, person] of Object.entries(people)) {
    const created = await createContact(actor, { ...person, listIds: [list.id] }, valid);
    if (!created.ok) throw new Error("setup");
    ids[key] = created.id;
  }
  const created = await createCampaign(actor, `Perso ${t}`, null);
  if (!created.ok) throw new Error(created.error);
  const first = (await getCampaign(created.id))?.steps[0];
  await saveSequence(created.id, [{ id: first?.id, delayDays: 0, variants: [{ id: first?.variants[0].id, subject: "Pytanie", body }] }]);
  await saveAudience(created.id, [list.id], [await newMailbox()]);
  await saveSchedule(created.id, { timeZone: "UTC", sendDays: [0, 1, 2, 3, 4, 5, 6], windowStart: 0, windowEnd: 1440, dailyNewLimit: 50, businessDays: false, stopOnCompanyReply: false });
  return { id: created.id, ids, t, hosts: { a: `a-${t}.example`, b: `b-${t}.example` }, emails: Object.values(people).map((p) => p.email) };
}

async function settle(deps: Parameters<typeof personalizeTick>[0], campaignId: string) {
  for (let i = 0; i < 10; i++) {
    await personalizeTick(deps);
    const [{ pending }] = await db
      .select({ pending: sql<number>`count(*)::int` })
      .from(personalization)
      .where(and(eq(personalization.campaignId, campaignId), eq(personalization.status, "pending")));
    if (pending === 0) return;
  }
  throw new Error("lines did not settle");
}

const lineOf = async (campaignId: string, contactId: string) =>
  (await db.select().from(personalization).where(and(eq(personalization.campaignId, campaignId), eq(personalization.contactId, contactId))))[0];

describe("personalization", { timeout: 60_000 }, () => {
  it("estimates, queues once, enriches from the website, the browser crawler and LinkedIn, and reuses fresh data", async () => {
    const s = await setup("Dzień dobry {{firstName}}, {{aiLine}}");
    await saveSettings(s.id, { prompt: null, sources: ["website", "linkedin_person"] });

    const before = await estimate(s.id, "missing");
    expect(before?.contacts).toBe(3);
    // A and B have sites (C is free mail), only A has a LinkedIn profile and so posts.
    expect(before?.lookups).toEqual({ website: 2, linkedin_person: 1, linkedin_posts: 1 });
    expect(before?.maxUsd).toBeGreaterThan(0);

    if (!before) throw new Error("no estimate");
    // Only what the member saw is agreed to.
    expect(await requestLines(s.id, "missing", { ...before, contacts: 2 })).toEqual({ ok: false, error: "estimate_changed" });
    expect(await requestLines(s.id, "missing", { ...before, maxUsd: before.maxUsd - 0.01 })).toEqual({ ok: false, error: "estimate_changed" });
    expect(await requestLines(s.id, "missing", before)).toEqual({ ok: true, queued: 3 });
    expect(await requestLines(s.id, "missing")).toEqual({ ok: true, queued: 0 });

    const web = fakeFetch({ [s.hosts.a]: LONG, [s.hosts.b]: "Loading…" });
    const apify = fakeApify();
    await settle({ fetch: web.fetcher, apify: apify.client, write: writer }, s.id);

    expect((await lineOf(s.id, s.ids.a)).line).toBe("Line from linkedin_person+linkedin_posts+website");
    expect((await lineOf(s.id, s.ids.b)).line).toBe("Line from website");
    expect(await lineOf(s.id, s.ids.c)).toMatchObject({ status: "failed", error: "no_data" });
    const browser = [...apify.runs.values()].filter((r) => r.actor === "apify/website-content-crawler");
    expect(browser.flatMap((r) => (r.input.startUrls as { url: string }[]).map((u) => u.url))).toContain(`https://${s.hosts.b}/`);
    expect(browser.flatMap((r) => (r.input.startUrls as { url: string }[]).map((u) => u.url))).not.toContain(`https://${s.hosts.a}/`);

    const page = await listLines(s.id, "all", 0);
    expect(page.counts).toEqual({ ready: 2, failed: 1 });
    expect(page.rows.find((r) => r.contactId === s.ids.a)?.sources.sort()).toEqual(["linkedin_person", "linkedin_posts", "website"]);

    // Regenerating everything reuses what the sources said within 30 days.
    const fetchedBefore = web.calls.length;
    expect((await estimate(s.id, "all"))?.lookups).toEqual({});
    await requestLines(s.id, "all");
    await settle({ fetch: web.fetcher, apify: apify.client, write: writer }, s.id);
    expect(web.calls.length).toBe(fetchedBefore);
    expect((await lineOf(s.id, s.ids.a)).status).toBe("ready");

    // A lookup that failed is paid for again after a day, and posts whenever the profile they belong to is looked up again.
    await db.update(enrichment).set({ status: "failed", fetchedAt: new Date(Date.now() - 25 * 3_600_000) }).where(and(eq(enrichment.contactId, s.ids.a), inArray(enrichment.source, ["website", "linkedin_person"])));
    expect((await estimate(s.id, "all"))?.lookups).toEqual({ website: 1, linkedin_person: 1, linkedin_posts: 1 });
  });

  it("keeps a member's line, retries AI failures three times, and sends only settled lines", async () => {
    const s = await setup("Dzień dobry {{firstName}}, {{aiLine}}");
    await saveSettings(s.id, { prompt: "Nawiąż do strony", sources: ["website"] });
    expect((await getReadiness(s.id))?.items.find((i) => i.key === "personalization")).toMatchObject({ ok: false, params: { count: 3 } });
    await requestLines(s.id, "missing");
    expect((await getReadiness(s.id))?.items.find((i) => i.key === "personalization")?.ok).toBe(true);

    expect(await setLine(s.id, s.ids.a, "  Widziałam Wasz\nnowy magazyn.  ")).toEqual({ ok: true });
    expect(await setLine(s.id, s.ids.a, "x".repeat(301))).toEqual({ ok: false, error: "invalid_input" });
    let calls = 0;
    const failing: Writer = async () => {
      calls++;
      return { ok: false, error: "ai_failed" };
    };
    await settle({ fetch: fakeFetch({ [s.hosts.b]: LONG }).fetcher, apify: null, write: failing }, s.id);
    expect(calls).toBe(3);
    expect(await lineOf(s.id, s.ids.a)).toMatchObject({ status: "ready", setBy: "member", line: "Widziałam Wasz nowy magazyn." });
    expect(await lineOf(s.id, s.ids.b)).toMatchObject({ status: "failed", error: "ai_failed" });
    expect((await getReadiness(s.id))?.items.find((i) => i.key === "personalizationFailed")).toMatchObject({ params: { count: 2 } });

    // "All" leaves the member's line alone; one contact's regenerate replaces it when asked to.
    await requestLines(s.id, "all");
    expect((await lineOf(s.id, s.ids.a)).setBy).toBe("member");
    await settle({ fetch: fakeFetch({ [s.hosts.b]: LONG }).fetcher, apify: null, write: writer }, s.id);
    expect((await lineOf(s.id, s.ids.b)).line).toBe("Line from website");

    const preview = await previewCampaign(s.id, s.ids.a, null);
    expect(preview?.steps[0].variants[0].body).toContain("Widziałam Wasz nowy magazyn.");

    // Send gate: no fallback, so C (no data, failed) waits; A and B go out with their lines.
    const sent: OutgoingMail[] = [];
    const sender: Sender = async (mail) => {
      sent.push(mail);
      return { ok: true };
    };
    expect(await launchCampaign(s.id, "pl")).toEqual({ ok: true });
    for (let i = 0; i < 4; i++) await runSendTick(sender, new Date(Date.now() + (i + 1) * 3 * 60_000));
    const ours = sent.filter((m) => s.emails.includes(m.to.address));
    expect(ours.map((m) => m.to.address).sort()).toEqual(s.emails.slice(0, 2).sort());
    expect(ours.find((m) => m.to.address === s.emails[0])?.message.text).toContain("Dzień dobry Anna, Widziałam Wasz nowy magazyn.");

    // Written by hand, it goes only when the member was asked about this very line.
    for (const replaces of [undefined, "", "Another line."]) expect(await requestLines(s.id, { contactId: s.ids.a, replaces })).toEqual({ ok: false, error: "own_line" });
    expect(await lineOf(s.id, s.ids.a)).toMatchObject({ status: "ready", setBy: "member", line: "Widziałam Wasz nowy magazyn." });
    expect(await requestLines(s.id, { contactId: s.ids.a, replaces: "Widziałam Wasz nowy magazyn." })).toEqual({ ok: true, queued: 1 });
    expect(await lineOf(s.id, s.ids.a)).toMatchObject({ status: "pending", setBy: null });
    // Asked for twice, it is one order: the tries it has used stay used.
    await db.update(personalization).set({ attempts: 2 }).where(and(eq(personalization.campaignId, s.id), eq(personalization.contactId, s.ids.a)));
    await requestLines(s.id, { contactId: s.ids.a });
    expect(await lineOf(s.id, s.ids.a)).toMatchObject({ status: "pending", attempts: 2 });
  });

  it("sends the fallback for a failed line once the line is settled", async () => {
    const s = await setup("Cześć {{firstName}}. {{aiLine|Piszę z krótkim pytaniem.}}");
    await saveSettings(s.id, { prompt: null, sources: ["website"] });
    await requestLines(s.id, "missing");
    const sent: OutgoingMail[] = [];
    const sender: Sender = async (mail) => {
      sent.push(mail);
      return { ok: true };
    };
    await launchCampaign(s.id, "pl");
    await runSendTick(sender, new Date(Date.now() + 60_000));
    expect(sent.filter((m) => s.emails.includes(m.to.address))).toHaveLength(0);

    await settle({ fetch: fakeFetch({}).fetcher, apify: null, write: writer }, s.id);
    for (let i = 0; i < 4; i++) await runSendTick(sender, new Date(Date.now() + (i + 2) * 3 * 60_000));
    const ours = sent.filter((m) => s.emails.includes(m.to.address));
    expect(ours).toHaveLength(3);
    expect(ours.every((m) => m.message.text.includes("Piszę z krótkim pytaniem."))).toBe(true);
  });

  it("queues joined contacts only after a confirmed generation and drops lines of blocked contacts", async () => {
    const s = await setup("{{aiLine|Dzień dobry.}}");
    await saveSettings(s.id, { prompt: null, sources: ["website"] });
    const sender: Sender = async () => ({ ok: true });
    // Launched without lines (fallback everywhere): nothing is queued until a member confirms a generation.
    await db.insert(personalization).values({ campaignId: s.id, contactId: s.ids.a, status: "ready", line: "x", setBy: "member" });
    await db.insert(personalization).values({ campaignId: s.id, contactId: s.ids.b, status: "ready", line: "y", setBy: "member" });
    await db.insert(personalization).values({ campaignId: s.id, contactId: s.ids.c, status: "ready", line: "z", setBy: "member" });
    expect(await launchCampaign(s.id, "pl")).toEqual({ ok: true });
    await runSendTick(sender, new Date(Date.now() + 60_000));
    await db.delete(personalization).where(eq(personalization.campaignId, s.id));
    await personalizeTick({ fetch: fakeFetch({}).fetcher, apify: null, write: writer });
    expect(await db.select().from(personalization).where(eq(personalization.campaignId, s.id))).toHaveLength(0);
    expect((await db.select({ at: campaign.personalizationConfirmedAt }).from(campaign).where(eq(campaign.id, s.id)))[0].at).toBeNull();

    await requestLines(s.id, "missing");
    expect((await db.select({ at: campaign.personalizationConfirmedAt }).from(campaign).where(eq(campaign.id, s.id)))[0].at).not.toBeNull();
    await db.insert(suppression).values({ kind: "email", value: s.emails[1] });
    await personalizeTick({ fetch: fakeFetch({}).fetcher, apify: null, write: writer });
    expect(await lineOf(s.id, s.ids.b)).toBeUndefined();
    expect(await lineOf(s.id, s.ids.a)).toBeDefined();
  });

  it("deletes source data after 30 days", async () => {
    const s = await setup("{{aiLine|x}}");
    await saveSettings(s.id, { prompt: null, sources: ["website"] });
    await requestLines(s.id, "missing");
    await settle({ fetch: fakeFetch({ [s.hosts.a]: LONG }).fetcher, apify: null, write: writer }, s.id);
    const mine = inArray(enrichment.contactId, Object.values(s.ids));
    expect((await db.select().from(enrichment).where(mine)).length).toBe(3);
    await db.update(enrichment).set({ fetchedAt: new Date(Date.now() - 31 * 86_400_000) }).where(mine);
    await purgeEnrichment();
    expect(await db.select().from(enrichment).where(mine)).toHaveLength(0);
  });
});

it("campaigns with different LinkedIn sources want the same posts, and none takes away a lookup on its way", async () => {
  const email = `li.${tag()}@${tag()}.example`;
  await createContact(actor, { email, custom: { osoba: "linkedin.com/in/anna", firma: "linkedin.com/company/acme" }, listIds: [] }, valid);
  const [person] = await db.select().from(contact).where(eq(contact.email, email));
  const row = async (source: "linkedin_person" | "linkedin_company" | "linkedin_posts", set?: Partial<typeof enrichment.$inferInsert>) => {
    const where = and(eq(enrichment.contactId, person.id), eq(enrichment.source, source));
    if (set) await db.update(enrichment).set(set).where(where);
    return (await db.select({ status: enrichment.status, target: enrichment.target, mark: enrichment.error }).from(enrichment).where(where))[0];
  };
  const both = async () => {
    await ensureEnrichment([person], ["linkedin_person"]);
    await ensureEnrichment([person], ["linkedin_company"]);
  };
  await ensureEnrichment([person], ["linkedin_person"]);
  await row("linkedin_person", { status: "ok" });
  await ensureEnrichment([person], ["linkedin_person"]);
  expect(await row("linkedin_posts", { status: "running", error: "paid" })).toMatchObject({ target: "in/anna" });
  await both();
  await row("linkedin_company", { status: "ok", data: { universalName: "acme" } });
  await both();
  expect(await row("linkedin_posts")).toEqual({ status: "running", target: "in/anna", mark: "paid" });
  // Once it is here, one lookup covers what both want, and it stays.
  await row("linkedin_posts", { status: "ok" });
  await both();
  expect(await row("linkedin_posts", { status: "running", error: "second" })).toMatchObject({ target: "in/anna company/acme" });
  await row("linkedin_posts", { status: "ok" });
  await both();
  expect(await row("linkedin_posts")).toEqual({ status: "ok", target: "in/anna company/acme", mark: "second" });
});
