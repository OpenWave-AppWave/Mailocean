import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountEvent, mailbox, sendingDomain } from "@/db/schema";
import { db } from "@/lib/db";
import { navStats } from "@/lib/nav-stats";
import type { ConnectionResult, Credentials } from "@/lib/mail-connection";
import type { Discovery } from "@/lib/mail-discovery";
import {
  addMailbox,
  checkAllMailboxes,
  checkDomain,
  connectMailbox,
  deleteMailbox,
  getMailbox,
  listMailboxes,
  pauseMailboxes,
  resumeMailboxes,
  type MailboxSettings,
  updateMailbox,
} from "@/lib/mailboxes";
import { resumePlan } from "@/lib/resume-plan";
import { decryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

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
    const result = await connectMailbox(await signedIn(actor), { ...settings, email: address(), provider: "generic", password }, works);
    if (!result.ok) throw new Error(result.error);
    const [row] = await db.select().from(mailbox).where(eq(mailbox.id, result.id));
    expect(row.password).not.toContain(password);
    expect(decryptSecret(row.password ?? "", `mailbox:${row.id}:password`)).toBe(password);
    expect(() => decryptSecret(row.password ?? "", `mailbox:${result.domainId}:password`)).toThrow();
    const [domain] = await db.select().from(sendingDomain).where(eq(sendingDomain.id, result.domainId));
    expect(domain.dkimPrivateKey).toMatch(/^v1\./);
    expect(decryptSecret(domain.dkimPrivateKey, `domain:${domain.id}:dkim`)).toMatch(/BEGIN PRIVATE KEY/);
    const listed = (await listMailboxes()).find((m) => m.id === result.id);
    expect(listed && "password" in listed).toBe(false);
  });

  it("stores nothing when a login fails and names the failing side", async () => {
    const email = address();
    expect(await connectMailbox(await signedIn(actor), { ...settings, email, provider: "generic", password: "x" }, wrongPassword)).toEqual({ ok: false, error: "imap_wrong_password" });
    expect(await db.select().from(mailbox).where(eq(mailbox.email, email))).toEqual([]);
  });

  it("refuses an address that is already connected (case-insensitive) and shares the domain", async () => {
    const domain = `${randomBytes(3).toString("hex")}.example.test`;
    const email = address(domain);
    const first = await connectMailbox(await signedIn(actor), { ...settings, email, provider: "generic", password: "p" }, works);
    expect(await connectMailbox(await signedIn(actor), { ...settings, email: email.toUpperCase(), provider: "generic", password: "p" }, works)).toEqual({ ok: false, error: "already_connected" });
    const second = await connectMailbox(await signedIn(actor), { ...settings, email: address(domain), provider: "generic", password: "p" }, works);
    expect(first.ok && second.ok && first.domainId === second.domainId).toBe(true);
  });
});

describe("team history", () => {
  it("records adding a mailbox and its new domain, a credential change and the removal, but not a settings-only edit", async () => {
    const email = address();
    const created = await connectMailbox(await signedIn(actor), { ...settings, email, provider: "generic", password: "original-pass" }, works);
    if (!created.ok) throw new Error(created.error);
    await updateMailbox(await signedIn(actor), created.id, { ...settings, dailyLimit: 25, password: null }, works);
    await updateMailbox(await signedIn(actor), created.id, { ...settings, password: "new-pass" }, works);
    expect(await deleteMailbox(actor, created.id)).toEqual({ ok: true });
    const events = await db
      .select({ type: accountEvent.type, detail: accountEvent.detail })
      .from(accountEvent)
      .where(and(eq(accountEvent.actorId, actor), sql`${accountEvent.detail} in (${email}, ${email.split("@")[1]})`))
      .orderBy(accountEvent.createdAt);
    expect(events.map((e) => e.type)).toEqual(["domain_added", "mailbox_added", "mailbox_credentials_changed", "mailbox_removed"]);
  });
});

describe("updateMailbox", () => {
  it("keeps the stored password unless a new one is given, and re-tests connection changes", async () => {
    const created = await connectMailbox(await signedIn(actor), { ...settings, email: address(), provider: "generic", password: "original-pass" }, works);
    if (!created.ok) throw new Error(created.error);
    expect(await updateMailbox(await signedIn(actor), created.id, { ...settings, dailyLimit: 40, signature: "Pozdrawiam", password: null }, wrongPassword)).toEqual({ ok: true });
    expect(await updateMailbox(await signedIn(actor), created.id, { ...settings, password: "new-pass" }, wrongPassword)).toEqual({ ok: false, error: "imap_wrong_password" });
    const [row] = await db.select().from(mailbox).where(eq(mailbox.id, created.id));
    expect(row.dailyLimit).toBe(40);
    expect(decryptSecret(row.password ?? "", `mailbox:${row.id}:password`)).toBe("original-pass");
  });

  it("never sends the stored password to a changed server", async () => {
    const created = await connectMailbox(await signedIn(actor), { ...settings, email: address(), provider: "generic", password: "original-pass" }, works);
    if (!created.ok) throw new Error(created.error);
    const seen: string[] = [];
    const spy = async (smtp: { host: string }, _imap: unknown, credentials: Credentials) => {
      seen.push(`${smtp.host}:${"password" in credentials ? credentials.password : credentials.accessToken}`);
      return { smtp: null, imap: null };
    };
    const moved = { ...settings, smtp: { host: "smtp.attacker.test", port: 465 } };
    expect(await updateMailbox(await signedIn(actor), created.id, { ...moved, password: null }, spy)).toEqual({ ok: false, error: "password_required" });
    expect(seen).toEqual([]);
    // Whoever runs another server accepts any password, so that alone proves nothing: a session is not enough.
    const ownOnly = { ok: false, error: "own_password_required" };
    for (const change of [{ smtp: moved.smtp }, { imap: { host: "imap.attacker.test", port: 993 } }, { smtp: { ...settings.smtp, port: 587 } }, { username: "ola2" }]) expect(await updateMailbox(await signedIn(actor), created.id, { ...settings, ...change, password: "typed" }, spy)).toEqual(ownOnly);
    expect(seen).toEqual([]);
    expect(await updateMailbox(await signedIn(actor), created.id, { ...settings, username: "ola2", password: null }, spy, async () => false)).toEqual({ ok: false, error: "unauthorized" });
    seen.length = 0;
    expect(await updateMailbox(await signedIn(actor), created.id, { ...settings, username: "ola2", password: null }, spy, async () => true)).toEqual({ ok: true });
    expect(seen).toEqual(["smtp.example.test:original-pass"]);
    const [row] = await db.select().from(mailbox).where(eq(mailbox.id, created.id));
    expect(row.smtpHost).toBe("smtp.example.test");
    expect(decryptSecret(row.password ?? "", `mailbox:${row.id}:password`)).toBe("original-pass");
  });
});

describe("health", () => {
  it("marks broken mailboxes, counts them for the badge and clears them after a fix", async () => {
    const created = await connectMailbox(await signedIn(actor), { ...settings, email: address(), provider: "gmail", password: "p" }, works);
    if (!created.ok) throw new Error(created.error);
    const others = await db.select({ id: mailbox.id }).from(mailbox).where(sql`${mailbox.id} <> ${created.id}`);
    await db.update(mailbox).set({ paused: true }).where(sql`${mailbox.id} <> ${created.id}`);
    try {
      await checkAllMailboxes(wrongPassword);
      expect(await getMailbox(created.id)).toMatchObject({ status: "auth_failed", statusDetail: "imap_wrong_password" });
      expect((await navStats()).broken).toBe(1);
      await checkAllMailboxes(unreachable);
      expect(await getMailbox(created.id)).toMatchObject({ status: "connection_failed", statusDetail: "smtp_timeout" });
      await updateMailbox(await signedIn(actor), created.id, { ...settings, password: "fixed" }, works);
      expect(await getMailbox(created.id)).toMatchObject({ status: "ok", statusDetail: null });
      expect((await navStats()).broken).toBe(0);
    } finally {
      for (const { id } of others) await db.update(mailbox).set({ paused: false }).where(eq(mailbox.id, id));
    }
  });
});

describe("checkDomain", () => {
  it("stores the DNS result for the domain", async () => {
    const created = await connectMailbox(await signedIn(actor), { ...settings, email: address(), provider: "generic", password: "p" }, works);
    if (!created.ok) throw new Error(created.error);
    const empty = Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    await checkDomain(created.domainId, { resolveTxt: () => Promise.reject(empty), resolve4: () => Promise.reject(empty) });
    const [domain] = await db.select().from(sendingDomain).where(eq(sendingDomain.id, created.domainId));
    expect(domain.dnsCheck).toMatchObject({ spf: { status: "missing" }, dkim: { status: "missing" }, blocklists: { surbl: "clean" } });
    expect(domain.dnsCheckedAt).not.toBeNull();
  });
});

describe("addMailbox (form and bulk import)", () => {
  const generic = async (): Promise<Discovery> => ({ kind: "settings", provider: "generic", source: "mx", smtp: { host: "smtp.found.test", port: 465 }, imap: { host: "imap.found.test", port: 993 } });
  const gmail = async (): Promise<Discovery> => ({ kind: "settings", provider: "gmail", source: "mx", smtp: { host: "smtp.gmail.com", port: 465 }, imap: { host: "imap.gmail.com", port: 993 } });
  const unknown = async (): Promise<Discovery> => ({ kind: "settings", provider: "generic", source: "manual", smtp: null, imap: null });
  const microsoft = async (): Promise<Discovery> => ({ kind: "microsoft" });
  const base = { displayName: "Ola", username: "ola", password: "secret", dailyLimit: 30, minIntervalMinutes: 5, signature: null };

  it("refuses Microsoft, limits above the provider's cap and unknown servers before testing anything", async () => {
    let tests = 0;
    const tester = async () => {
      tests++;
      return { smtp: null, imap: null };
    };
    expect(await addMailbox(await signedIn(actor), { ...base, email: address() }, { discover: microsoft, tester })).toEqual({ ok: false, error: "microsoft_signin" });
    expect(await addMailbox(await signedIn(actor), { ...base, email: address(), dailyLimit: 600 }, { discover: gmail, tester })).toEqual({ ok: false, error: "limit_too_high" });
    expect(await addMailbox(await signedIn(actor), { ...base, email: address() }, { discover: unknown, tester })).toEqual({ ok: false, error: "servers_unknown" });
    const oddSrv = async (): Promise<Discovery> => ({ kind: "settings", provider: "generic", source: "srv", smtp: { host: "smtp host;rm", port: 465 }, imap: { host: "imap.ok.test", port: 993 } });
    expect(await addMailbox(await signedIn(actor), { ...base, email: address() }, { discover: oddSrv, tester })).toEqual({ ok: false, error: "servers_unknown" });
    expect(tests).toBe(0);
  });

  it("shows servers named only in DNS before the password goes there", async () => {
    const seen: string[] = [];
    const tester = async (smtp: { host: string }) => {
      seen.push(smtp.host);
      return { smtp: null, imap: null };
    };
    const named = async (): Promise<Discovery> => ({ ...(await generic()), source: "srv" }) as Discovery;
    const input = { ...base, email: address() };
    const answer = await addMailbox(await signedIn(actor), input, { discover: named, tester });
    expect(answer).toEqual({ ok: false, error: "confirm_servers", servers: { smtp: { host: "smtp.found.test", port: 465 }, imap: { host: "imap.found.test", port: 993 } } });
    expect(seen).toEqual([]);
    if (answer.ok) throw new Error("setup");
    expect(await addMailbox(await signedIn(actor), { ...input, ...answer.servers }, { discover: named, tester, checkDns: async () => {} })).toMatchObject({ ok: true });
    expect(seen).toEqual(["smtp.found.test"]);
  });

  it("fills missing servers from discovery, keeps given ones, and checks a shared domain's DNS once", async () => {
    const domain = `${randomBytes(3).toString("hex")}.example.test`;
    const checked: string[] = [];
    const checkDns = async (domainId: string) => {
      checked.push(domainId);
      await db.update(sendingDomain).set({ dnsCheckedAt: new Date() }).where(eq(sendingDomain.id, domainId));
    };
    const found = await addMailbox(await signedIn(actor), { ...base, email: address(domain) }, { discover: generic, tester: works, checkDns });
    if (!found.ok) throw new Error(found.error);
    expect(await getMailbox(found.id)).toMatchObject({ smtpHost: "smtp.found.test", imapHost: "imap.found.test", provider: "generic", status: "ok" });

    const given = await addMailbox(await signedIn(actor), { ...base, email: address(domain), smtp: { host: "smtp.own.test", port: 587 }, imap: { host: "imap.own.test", port: 143 } }, { discover: generic, tester: works, checkDns });
    if (!given.ok) throw new Error(given.error);
    expect(await getMailbox(given.id)).toMatchObject({ smtpHost: "smtp.own.test", smtpPort: 587, imapHost: "imap.own.test", imapPort: 143 });
    expect(checked).toEqual([found.domainId]);

    expect(await addMailbox(await signedIn(actor), { ...base, email: address(domain) }, { discover: generic, tester: wrongPassword, checkDns })).toEqual({ ok: false, error: "imap_wrong_password" });
  });
});

describe("mailbox list filters and bulk changes", () => {
  it("filters by text, state, warm-up, provider and domain, and pauses many at once", async () => {
    const domain = `${randomBytes(3).toString("hex")}.example.test`;
    const add = async (local: string) => {
      const created = await connectMailbox(await signedIn(actor), { ...settings, email: `${local}@${domain}`, password: "p", provider: "generic", displayName: local === "anna" ? "Anna 100%_x" : "Ola" }, works);
      if (!created.ok) throw new Error(created.error);
      return created.id;
    };
    const [anna, bartek, celina] = [await add("anna"), await add("bartek"), await add("celina")];
    const domainId = (await getMailbox(anna))!.domainId;
    await db.update(mailbox).set({ status: "auth_failed" }).where(eq(mailbox.id, bartek));
    await db.update(mailbox).set({ warmupEnabled: true }).where(eq(mailbox.id, celina));
    await db.update(mailbox).set({ warmupRequestedAt: new Date() }).where(eq(mailbox.id, anna));
    const ids = async (filters: Parameters<typeof listMailboxes>[0]) => (await listMailboxes({ domainId, ...filters })).map((m) => m.id).sort();

    expect(await ids({})).toEqual([anna, bartek, celina].sort());
    // LIKE wildcards in the search are literal.
    expect(await ids({ q: "100%_" })).toEqual([anna]);
    expect(await ids({ q: "a%n" })).toEqual([]);
    expect(await ids({ state: "broken" })).toEqual([bartek]);
    expect(await ids({ warmup: "on" })).toEqual([celina]);
    expect(await ids({ warmup: "starting" })).toEqual([anna]);
    expect(await ids({ warmup: "off" })).toEqual([bartek]);
    expect(await ids({ provider: "gmail" })).toEqual([]);

    expect(await pauseMailboxes([anna, bartek])).toBe(2);
    expect(await ids({ state: "paused" })).toEqual([anna, bartek].sort());
    expect(await ids({ state: "working" })).toEqual([celina]);

    // Resumed as they were seen, all or none; a pause again, also of a paused one, is a newer state.
    const seen = (await resumePlan({ kind: "mailboxes", ids: [anna, bartek, celina] }))?.seen ?? [];
    expect(seen.map((box) => box.id).sort()).toEqual([anna, bartek].sort());
    await new Promise((done) => setTimeout(done, 5));
    await pauseMailboxes([anna]);
    expect(await resumeMailboxes(seen)).toEqual({ ok: false, error: "changed_meanwhile" });
    expect(await ids({ state: "paused" })).toEqual([anna, bartek].sort());
    const now = (await resumePlan({ kind: "mailboxes", ids: [anna, bartek] }))?.seen ?? [];
    expect(await resumeMailboxes(now)).toEqual({ ok: true });
    // The same press again finds nothing to resume.
    expect(await resumeMailboxes(now)).toEqual({ ok: false, error: "changed_meanwhile" });
    expect(await resumePlan({ kind: "mailboxes", ids: [anna, bartek] })).toBeNull();
    await pauseMailboxes([anna, bartek]);

    // Another login must prove the address again: a queued warm-up start is dropped with the old login.
    await db.update(mailbox).set({ warmupRequestedAt: new Date() }).where(eq(mailbox.id, celina));
    expect(await updateMailbox(await signedIn(actor), celina, { ...settings, username: "someone-else", password: null }, works, async () => true)).toEqual({ ok: true });
    const [after] = await db.select({ enabled: mailbox.warmupEnabled, requested: mailbox.warmupRequestedAt }).from(mailbox).where(eq(mailbox.id, celina));
    expect(after).toEqual({ enabled: false, requested: null });
    await db.update(mailbox).set({ warmupEnabled: false, warmupRequestedAt: null }).where(eq(mailbox.domainId, domainId));
  });
});
