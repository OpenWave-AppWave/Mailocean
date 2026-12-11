import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mailbox, sendingDomain } from "@/db/schema";
import { db } from "@/lib/db";
import type { ConnectionResult } from "@/lib/mail-connection";
import {
  attentionCount,
  checkAllMailboxes,
  checkDomain,
  connectMailbox,
  getMailbox,
  listMailboxes,
  type MailboxSettings,
  updateMailbox,
} from "@/lib/mailboxes";
import { decryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

const works = async (): Promise<ConnectionResult> => ({ smtp: null, imap: null });
const wrongPassword = async (): Promise<ConnectionResult> => ({ smtp: null, imap: "wrong_password" });
const unreachable = async (): Promise<ConnectionResult> => ({ smtp: "timeout", imap: "timeout" });

const settings: MailboxSettings = {
  displayName: "Ola",
  smtp: { host: "smtp.example.test", port: 465 },
  imap: { host: "imap.example.test", port: 993 },
  username: "ola",
  dailyLimit: 30,
  minIntervalMinutes: 5,
  signature: null,
};
const address = (domain = `${randomBytes(3).toString("hex")}.example.test`) => `ola.${randomBytes(3).toString("hex")}@${domain}`;
let actor: string;

beforeAll(async () => {
  const created = await createMember(`mailbox-actor.${randomBytes(4).toString("hex")}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

describe("connectMailbox", () => {
  it("stores only an encrypted password bound to the mailbox, and an encrypted DKIM key", async () => {
    const password = `app-${randomBytes(8).toString("hex")}`;
    const result = await connectMailbox(actor, { ...settings, email: address(), provider: "generic", password }, works);
    if (!result.ok) throw new Error(result.error);
    const [row] = await db.select().from(mailbox).where(eq(mailbox.id, result.id));
    expect(row.password).not.toContain(password);
    expect(decryptSecret(row.password, `mailbox:${row.id}:password`)).toBe(password);
    expect(() => decryptSecret(row.password, `mailbox:${result.domainId}:password`)).toThrow();
    const [domain] = await db.select().from(sendingDomain).where(eq(sendingDomain.id, result.domainId));
    expect(domain.dkimPrivateKey).toMatch(/^v1\./);
    expect(decryptSecret(domain.dkimPrivateKey, `domain:${domain.id}:dkim`)).toMatch(/BEGIN PRIVATE KEY/);
    const listed = (await listMailboxes()).find((m) => m.id === result.id);
    expect(listed && "password" in listed).toBe(false);
  });

  it("stores nothing when a login fails and names the failing side", async () => {
    const email = address();
    expect(await connectMailbox(actor, { ...settings, email, provider: "generic", password: "x" }, wrongPassword)).toEqual({ ok: false, error: "imap_wrong_password" });
    expect(await db.select().from(mailbox).where(eq(mailbox.email, email))).toEqual([]);
  });

  it("refuses an address that is already connected (case-insensitive) and shares the domain", async () => {
    const domain = `${randomBytes(3).toString("hex")}.example.test`;
    const email = address(domain);
    const first = await connectMailbox(actor, { ...settings, email, provider: "generic", password: "p" }, works);
    expect(await connectMailbox(actor, { ...settings, email: email.toUpperCase(), provider: "generic", password: "p" }, works)).toEqual({ ok: false, error: "already_connected" });
    const second = await connectMailbox(actor, { ...settings, email: address(domain), provider: "generic", password: "p" }, works);
    expect(first.ok && second.ok && first.domainId === second.domainId).toBe(true);
  });
});

describe("updateMailbox", () => {
  it("keeps the stored password unless a new one is given, and re-tests connection changes", async () => {
    const created = await connectMailbox(actor, { ...settings, email: address(), provider: "generic", password: "original-pass" }, works);
    if (!created.ok) throw new Error(created.error);
    expect(await updateMailbox(created.id, { ...settings, dailyLimit: 40, signature: "Pozdrawiam", password: null }, wrongPassword)).toEqual({ ok: true });
    expect(await updateMailbox(created.id, { ...settings, password: "new-pass" }, wrongPassword)).toEqual({ ok: false, error: "imap_wrong_password" });
    const [row] = await db.select().from(mailbox).where(eq(mailbox.id, created.id));
    expect(row.dailyLimit).toBe(40);
    expect(decryptSecret(row.password, `mailbox:${row.id}:password`)).toBe("original-pass");
  });

  it("never sends the stored password to a changed server", async () => {
    const created = await connectMailbox(actor, { ...settings, email: address(), provider: "generic", password: "original-pass" }, works);
    if (!created.ok) throw new Error(created.error);
    const seen: string[] = [];
    const spy = async (smtp: { host: string }, _imap: unknown, credentials: { password: string }) => {
      seen.push(`${smtp.host}:${credentials.password}`);
      return { smtp: null, imap: null };
    };
    const moved = { ...settings, smtp: { host: "smtp.attacker.test", port: 465 } };
    expect(await updateMailbox(created.id, { ...moved, password: null }, spy)).toEqual({ ok: false, error: "password_required" });
    expect(seen).toEqual([]);
    expect(await updateMailbox(created.id, { ...settings, username: "ola2", password: null }, spy)).toEqual({ ok: true });
    expect(seen).toEqual(["smtp.example.test:original-pass"]);
    const [row] = await db.select().from(mailbox).where(eq(mailbox.id, created.id));
    expect(row.smtpHost).toBe("smtp.example.test");
    expect(decryptSecret(row.password, `mailbox:${row.id}:password`)).toBe("original-pass");
  });
});

describe("health", () => {
  it("marks broken mailboxes, counts them for the badge and clears them after a fix", async () => {
    const created = await connectMailbox(actor, { ...settings, email: address(), provider: "gmail", password: "p" }, works);
    if (!created.ok) throw new Error(created.error);
    const others = await db.select({ id: mailbox.id }).from(mailbox).where(sql`${mailbox.id} <> ${created.id}`);
    await db.update(mailbox).set({ paused: true }).where(sql`${mailbox.id} <> ${created.id}`);
    try {
      await checkAllMailboxes(wrongPassword);
      expect(await getMailbox(created.id)).toMatchObject({ status: "auth_failed", statusDetail: "imap_wrong_password" });
      expect(await attentionCount()).toBe(1);
      await checkAllMailboxes(unreachable);
      expect(await getMailbox(created.id)).toMatchObject({ status: "connection_failed", statusDetail: "smtp_timeout" });
      await updateMailbox(created.id, { ...settings, password: "fixed" }, works);
      expect(await getMailbox(created.id)).toMatchObject({ status: "ok", statusDetail: null });
      expect(await attentionCount()).toBe(0);
    } finally {
      for (const { id } of others) await db.update(mailbox).set({ paused: false }).where(eq(mailbox.id, id));
    }
  });
});

describe("checkDomain", () => {
  it("stores the DNS result for the domain", async () => {
    const created = await connectMailbox(actor, { ...settings, email: address(), provider: "generic", password: "p" }, works);
    if (!created.ok) throw new Error(created.error);
    const empty = Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    await checkDomain(created.domainId, { resolveTxt: () => Promise.reject(empty), resolve4: () => Promise.reject(empty) });
    const [domain] = await db.select().from(sendingDomain).where(eq(sendingDomain.id, created.domainId));
    expect(domain.dnsCheck).toMatchObject({ spf: { status: "missing" }, dkim: { status: "missing" }, blocklists: { surbl: "clean" } });
    expect(domain.dnsCheckedAt).not.toBeNull();
  });
});
