import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { campaign, contact } from "@/db/schema";
import { db } from "@/lib/db";
import { connectMailbox } from "@/lib/mailboxes";
import { createMember } from "@/lib/team";
import { searchAll, searchQuery } from "./search";
import { signedIn } from "@/test/signed-in";

const tag = randomBytes(4).toString("hex");
let ids: { contact: string; campaign: string; mailbox: string };

beforeAll(async () => {
  const member = await createMember(`search.${tag}@db-test.example`, "Searcher", "db-test-password-1234");
  if (!member.ok) throw new Error(member.error);
  const [c] = await db
    .insert(contact)
    .values({ email: `anna.${tag}@search.example.test`, firstName: "Anna", lastName: `Nowak${tag}`, createdById: member.userId })
    .returning({ id: contact.id });
  await db.insert(contact).values({ email: `other.${tag}@search.example.test`, firstName: "100%", lastName: `Sure${tag}`, createdById: member.userId });
  const [k] = await db.insert(campaign).values({ name: `Spring ${tag}`, createdById: member.userId }).returning({ id: campaign.id });
  const box = await connectMailbox(
    await signedIn(member.userId),
    {
      email: `sales.${tag}@${tag}.example.test`,
      provider: "generic",
      password: "app-password",
      displayName: "Sales",
      smtp: { host: "smtp.example.test", port: 465 },
      imap: { host: "imap.example.test", port: 993 },
      username: "sales",
      dailyLimit: 30,
      minIntervalMinutes: 5,
      signature: null,
    },
    async () => ({ smtp: null, imap: null }),
  );
  if (!box.ok) throw new Error(box.error);
  ids = { contact: c.id, campaign: k.id, mailbox: box.id };
});

afterAll(async () => {
  await db.$client.end();
});

describe("searchAll", () => {
  it("finds contacts by email or full name, campaigns by name and mailboxes by email", async () => {
    expect((await searchAll(`anna.${tag}`)).contacts).toEqual([{ id: ids.contact, email: `anna.${tag}@search.example.test`, name: `Anna Nowak${tag}` }]);
    expect((await searchAll(`anna nowak${tag.toUpperCase()}`)).contacts.map((c) => c.id)).toEqual([ids.contact]);
    expect((await searchAll(`spring ${tag}`)).campaigns).toEqual([{ id: ids.campaign, name: `Spring ${tag}` }]);
    const byTag = await searchAll(tag);
    expect(byTag.mailboxes).toEqual([{ id: ids.mailbox, email: `sales.${tag}@${tag}.example.test` }]);
    expect(byTag.contacts).toHaveLength(2);
  });

  it("matches wildcards literally and returns at most five per kind", async () => {
    expect((await searchAll(`100% sure${tag}`)).contacts.map((c) => c.name)).toEqual([`100% Sure${tag}`]);
    // As a wildcard, % would let "10%" match "100%".
    expect((await searchAll(`10% sure${tag}`)).contacts).toEqual([]);
    expect((await searchAll(`_${tag}`)).contacts).toEqual([]);
    expect((await searchAll("example")).contacts.length).toBeLessThanOrEqual(5);
  });
});

describe("searchQuery", () => {
  it("trims and bounds the query, dropping NUL", () => {
    expect(searchQuery.safeParse(" a ").success).toBe(false);
    expect(searchQuery.parse(" ab\u0000c ")).toBe("abc");
    expect(searchQuery.safeParse("x".repeat(101)).success).toBe(false);
  });
});
