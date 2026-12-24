import { randomBytes } from "node:crypto";
import { and, desc, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountEvent, brandSender, mailbox, mediaAsset } from "@/db/schema";
import { db } from "@/lib/db";
import type { Credentials } from "@/lib/mail-connection";
import { connectMailbox, getDomain } from "@/lib/mailboxes";
import { deleteMedia } from "@/lib/media";
import { decryptSecret } from "@/lib/secrets";
import { createMember, deactivateMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";
import { DEFAULT_LOOK } from "./brand-look";
import { type BrandInput, checkSender, deleteBrand, deleteSender, getBrand, listBrands, saveBrand, saveSender, type SenderInput } from "./brands";

const tag = () => randomBytes(4).toString("hex");
const works = async () => null;
const own = async () => true;
let actor: string;

const input = (over: Partial<BrandInput> = {}): BrandInput => ({ name: `Brand ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: null, address: null, privacyUrl: null, linkDomains: [], ...over });
const sender = (domain: string, over: Partial<SenderInput> = {}): SenderInput => ({ fromName: "Shop", fromEmail: `News@${domain}`, replyTo: null, smtp: { host: "smtp.provider.example", port: 587 }, username: "login", password: "server-pass", perMinute: 40, dailyLimit: 2000, ...over });
const box = (email: string) => ({ email, displayName: "Ola", provider: "generic" as const, password: "p", smtp: { host: "s.example", port: 465 }, imap: { host: "i.example", port: 993 }, username: "ola", dailyLimit: 30, minIntervalMinutes: 5, signature: null });
async function newBrand(over: Partial<BrandInput> = {}) {
  const made = await saveBrand(actor, null, input(over));
  if (!made.ok) throw new Error(made.error);
  return made.id;
}
const row = async (brandId: string) => (await db.select().from(brandSender).where(eq(brandSender.brandId, brandId)))[0];

beforeAll(async () => {
  const created = await createMember(`brand-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});
afterAll(async () => {
  await db.$client.end();
});

describe("brands", () => {
  it("keeps names apart whatever their case, and lists each brand with its senders", async () => {
    const name = `Morze ${tag()}`;
    const id = await newBrand({ name });
    expect(await saveBrand(actor, null, input({ name: name.toUpperCase() }))).toEqual({ ok: false, error: "brand_exists" });
    expect(await saveBrand(actor, id, input({ name: `${name} 2` }))).toEqual({ ok: true, id });
    await saveSender(await signedIn(actor), id, "marketing", sender(`${tag()}.example.test`), works, own);
    expect((await listBrands()).find((b) => b.id === id)).toMatchObject({ name: `${name} 2`, senders: [{ stream: "marketing", status: "ok" }] });
  });

  it("adds a domain for links only with the member's own password, and writes it down", async () => {
    const id = await newBrand({ linkDomains: ["shop.example.com"] });
    const wider = input({ name: `Wider ${tag()}`, linkDomains: ["shop.example.com", "new.example.com"] });
    expect(await saveBrand(actor, id, wider)).toEqual({ ok: false, error: "own_password_required" });
    expect((await getBrand(id))?.linkDomains).toEqual(["shop.example.com"]);
    expect(await saveBrand(actor, id, wider, own, true)).toEqual({ ok: true, id });
    expect(await db.$count(accountEvent, and(eq(accountEvent.type, "brand_domains_changed"), eq(accountEvent.detail, `${wider.name}: new.example.com`)))).toBe(1);
    // So does another site behind the logo, unless it is one of those domains.
    expect(await saveBrand(actor, id, { ...wider, website: "https://else.example.com" })).toEqual({ ok: false, error: "own_password_required" });
    expect(await saveBrand(actor, id, { ...wider, website: "https://shop.example.com" })).toEqual({ ok: true, id });
    // Fewer domains, or the same ones, ask for nothing.
    expect(await saveBrand(actor, id, { ...wider, linkDomains: ["new.example.com"] })).toEqual({ ok: true, id });
  });

  it("takes only an image as the logo, which then cannot be deleted from the library", async () => {
    const file = { name: "f", size: 1, data: Buffer.from("x"), createdById: actor };
    const [[pdf], [image]] = await Promise.all([db.insert(mediaAsset).values({ ...file, kind: "pdf", contentType: "application/pdf" }).returning(), db.insert(mediaAsset).values({ ...file, kind: "image", alt: "Logo", contentType: "image/png" }).returning()]);
    expect(await saveBrand(actor, null, input({ logoId: pdf.id }))).toEqual({ ok: false, error: "logo_not_found" });
    const id = await newBrand({ logoId: image.id });
    expect(await deleteMedia(image.id)).toEqual({ ok: false, error: "media_in_use" });
    expect(await deleteBrand(actor, id)).toEqual({ ok: true });
    expect(await deleteMedia(image.id)).toEqual({ ok: true });
  });

  it("goes with its senders and is named in the history", async () => {
    const name = `Znika ${tag()}`;
    const id = await newBrand({ name });
    await saveSender(await signedIn(actor), id, "transactional", sender(`${tag()}.example.test`), works, own);
    expect(await deleteBrand(actor, id, async () => false)).toEqual({ ok: false, error: "unauthorized" });
    expect(await deleteBrand(actor, id)).toEqual({ ok: true });
    expect(await row(id)).toBeUndefined();
    expect(await db.$count(accountEvent, and(eq(accountEvent.type, "brand_removed"), eq(accountEvent.detail, name)))).toBe(1);
    expect(await deleteBrand(actor, id)).toEqual({ ok: false, error: "not_found" });
  });
});

describe("senders", () => {
  it("are saved only after the login worked, with the password encrypted for that row and never shown", async () => {
    const id = await newBrand();
    const domain = `${tag()}.example.test`;
    expect(await saveSender(await signedIn(actor), id, "marketing", sender(domain), async () => "wrong_password", own)).toEqual({ ok: false, error: "smtp_wrong_password" });
    expect(await row(id)).toBeUndefined();
    expect(await saveSender(await signedIn(actor), id, "marketing", sender(domain), works, own)).toEqual({ ok: true });
    const saved = await row(id);
    expect(saved.fromEmail).toBe(`news@${domain}`);
    expect(saved.password).not.toContain("server-pass");
    expect(decryptSecret(saved.password, `brand_sender:${saved.id}:password`)).toBe("server-pass");
    expect(JSON.stringify(await getBrand(id))).not.toContain(saved.password);
    const [event] = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, actor)).orderBy(desc(accountEvent.createdAt)).limit(1);
    expect(event).toEqual({ type: "brand_sender_saved", detail: expect.stringContaining("smtp.provider.example:587") });
    // Shown at its domain too, next to the mailboxes.
    expect((await getDomain(saved.domainId))?.senders).toEqual([{ brandId: id, brand: expect.any(String), email: saved.fromEmail }]);
  });

  it("never send the saved password elsewhere, and need the own password for another server, login or address", async () => {
    const id = await newBrand();
    const by = await signedIn(actor);
    const base = sender(`${tag()}.example.test`);
    const asked: string[] = [];
    const spy = async (server: { host: string }, credentials: Credentials) => {
      asked.push(`${server.host} ${"password" in credentials ? credentials.password : ""}`);
      return null;
    };
    expect(await saveSender(by, id, "marketing", base, spy)).toEqual({ ok: false, error: "own_password_required" });
    await saveSender(by, id, "marketing", base, spy, own);
    asked.length = 0;
    for (const change of [{ smtp: { host: "smtp.other.example", port: 587 } }, { smtp: { ...base.smtp, port: 465 } }, { username: "another" }]) {
      expect(await saveSender(by, id, "marketing", { ...base, ...change, password: null }, spy, own)).toEqual({ ok: false, error: "smtp_password_required" });
      expect(await saveSender(by, id, "marketing", { ...base, ...change }, spy)).toEqual({ ok: false, error: "own_password_required" });
    }
    for (const change of [{ replyTo: "someone@else.example" }, { fromEmail: `other@${base.fromEmail.split("@")[1]}` }]) expect(await saveSender(by, id, "marketing", { ...base, ...change, password: null }, spy)).toEqual({ ok: false, error: "own_password_required" });
    expect(asked).toEqual([]);
    for (const change of [{ perMinute: base.perMinute + 1 }, { dailyLimit: base.dailyLimit + 1 }]) expect(await saveSender(by, id, "marketing", { ...base, ...change, password: null }, spy)).toEqual({ ok: false, error: "own_password_required" });
    expect(await saveSender(by, id, "marketing", { ...base, dailyLimit: base.dailyLimit - 1, password: null }, spy)).toEqual({ ok: true });
    await saveSender(by, id, "marketing", { ...base, password: null }, spy, own);
    expect(asked).toEqual([]);
    // The name alone asks nobody; a new password for the same server is tried first.
    expect(await saveSender(by, id, "marketing", { ...base, fromName: "Shop 2", password: null }, spy)).toEqual({ ok: true });
    expect(asked).toEqual([]);
    expect(await saveSender(by, id, "marketing", { ...base, password: "newer" }, spy)).toEqual({ ok: true });
    expect(asked).toEqual(["smtp.provider.example newer"]);
    expect(await saveSender(by, id, "marketing", { ...base, password: null }, spy, async () => false)).toEqual({ ok: false, error: "unauthorized" });
  });

  it("do not share a domain with cold mailboxes, whichever comes first or both at once", async () => {
    const by = await signedIn(actor);
    const mail = async () => ({ smtp: null, imap: null });
    const [cold, warm] = [`${tag()}.example.test`, `${tag()}.example.test`];
    await connectMailbox(by, box(`ola@${cold}`), mail);
    const id = await newBrand();
    expect(await saveSender(by, id, "marketing", sender(cold), works, own)).toEqual({ ok: false, error: "sender_cold_domain" });
    expect(await saveSender(by, id, "marketing", sender("gmail.com"), works, own)).toEqual({ ok: false, error: "sender_free_mail" });
    // A subdomain is a domain of its own.
    expect(await saveSender(by, id, "marketing", sender(`news.${cold}`), works, own)).toEqual({ ok: true });
    await saveSender(by, id, "transactional", sender(warm), works, own);
    expect(await connectMailbox(by, box(`ola@${warm}`), mail)).toEqual({ ok: false, error: "brand_domain" });
    for (let i = 0; i < 5; i++) {
      const domain = `${tag()}.example.test`;
      const brandId = await newBrand();
      await Promise.all([saveSender(by, brandId, "marketing", sender(domain), works, own), connectMailbox(by, box(`ola@${domain}`), mail)]);
      const both = [await db.$count(brandSender, eq(brandSender.fromEmail, `news@${domain}`)), await db.$count(mailbox, eq(mailbox.email, `ola@${domain}`))];
      expect(both[0] + both[1]).toBe(1);
    }
  });

  it("remember how the last login went, and can be removed", async () => {
    const id = await newBrand();
    await saveSender(await signedIn(actor), id, "marketing", sender(`${tag()}.example.test`), works, own);
    expect(await checkSender(id, "marketing", async () => "wrong_password")).toEqual({ ok: false, error: "smtp_wrong_password" });
    expect(await row(id)).toMatchObject({ status: "auth_failed", statusDetail: "wrong_password" });
    expect(await checkSender(id, "marketing", async () => "timeout")).toEqual({ ok: false, error: "smtp_timeout" });
    expect(await row(id)).toMatchObject({ status: "connection_failed" });
    expect(await checkSender(id, "marketing", works)).toEqual({ ok: true });
    expect(await row(id)).toMatchObject({ status: "ok", statusDetail: null });
    expect(await deleteSender(actor, id, "marketing")).toEqual({ ok: true });
    expect(await checkSender(id, "marketing", works)).toEqual({ ok: false, error: "not_found" });
  });

  it("are named to the team when the member who saved them leaves", async () => {
    const leaving = await createMember(`leaving.${tag()}@db-test.example`, "Leaving", "db-test-password-1234");
    if (!leaving.ok) throw new Error(leaving.error);
    const domain = `${tag()}.example.test`;
    // It is enough to have changed where the answers go; retyping the password makes nobody else answer for that.
    const id = await newBrand();
    const base = sender(domain);
    await saveSender(await signedIn(actor), id, "marketing", base, works, own);
    await saveSender(await signedIn(leaving.userId), id, "marketing", { ...base, replyTo: "me@elsewhere.example", password: null }, works, own);
    await saveSender(await signedIn(actor), id, "marketing", { ...base, replyTo: "me@elsewhere.example" }, works);
    expect(await db.$count(accountEvent, and(eq(accountEvent.actorId, leaving.userId), like(accountEvent.detail, "%(me@elsewhere.example)%")))).toBe(1);
    await deactivateMember(actor, leaving.userId);
    const [event] = await db.select({ detail: accountEvent.detail }).from(accountEvent).where(and(eq(accountEvent.type, "integrations_to_check"), eq(accountEvent.targetUserId, leaving.userId)));
    expect(event.detail).toBe(`news@${domain}`);
  });
});
