import { randomBytes } from "node:crypto";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, appSecret, appSetting, connectionCode, mailbox, session, user } from "@/db/schema";
import { setSecret } from "@/lib/app-secrets";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { connectMailbox, updateMailbox } from "@/lib/mailboxes";
import { acceptInvite, changeOwnPassword, createInvite, createMember, deactivateMember, reactivateMember, replaceTemporaryPassword, requestPasswordReset, resetPassword, setTemporaryPassword, stillSignedIn } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

// Runs once, right after a password was found to be the right one.
const pause = vi.hoisted(() => ({ then: null as (() => Promise<unknown>) | null }));
vi.mock("better-auth/crypto", async (original) => {
  const real = await original<typeof import("better-auth/crypto")>();
  return {
    ...real,
    verifyPassword: async (input: { hash: string; password: string }) => {
      const right = await real.verifyPassword(input);
      const then = pause.then;
      pause.then = null;
      await then?.();
      return right;
    },
  };
});

// Each test holds a sign-in or a password change after its password was checked and before it writes, lets somebody else
// take the access away in between, and then lets it go on. A trigger waits for a lock the test holds, so nothing here
// depends on timing. The database is this run's own.
const LOCK = 7_340_021;
const address = `order.${randomBytes(4).toString("hex")}@db-test.example`;
const fresh = () => `Gx7-${randomBytes(12).toString("hex")}`;
let memberId = "";
let adminId = "";
let password = fresh();

const signIn = (pass: string, cookie = "") =>
  auth.handler(
    new Request(new URL("/api/auth/sign-in/email", process.env.BETTER_AUTH_URL), {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: new URL(process.env.BETTER_AUTH_URL as string).origin, "x-forwarded-for": `198.51.100.${randomBytes(1)[0]}` },
      body: JSON.stringify({ email: address, password: pass }),
    }),
  );
const works = async (response: Response) => {
  const cookie = response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return (await auth.api.getSession({ headers: new Headers({ cookie }) }))?.user.id === memberId;
};
const waiting = async () => Number((await db.execute(sql`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows[0].n);

/** Starts a sign-in, which stops at the insert of its session; runs `meanwhile`; lets it finish. */
async function between<T>(held: () => Promise<T>, meanwhile: () => Promise<unknown>): Promise<T> {
  await db.execute(sql.raw("create trigger hold before insert on session for each row execute function hold()"));
  let result: Promise<T> | undefined;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK})`);
    result = held();
    result.catch(() => {});
    await vi.waitFor(async () => expect(await waiting()).toBe(1), { timeout: 10_000 });
    await meanwhile();
  });
  return result as Promise<T>;
}

beforeAll(async () => {
  await db.execute(sql.raw(`create function hold() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(${LOCK}); return new; end $$`));
  for (const [name, email] of [["Olga", address], ["Admin", `admin.${address}`]]) {
    const made = await createMember(email, name, password);
    if (!made.ok) throw new Error(made.error);
    if (name === "Olga") memberId = made.userId;
    else adminId = made.userId;
  }
});
beforeEach(async () => {
  await db.delete(session).where(eq(session.userId, memberId));
});
afterEach(async () => {
  await db.execute(sql.raw("drop trigger if exists hold on session"));
  await db.update(user).set({ mustChangePassword: false }).where(eq(user.id, memberId));
});
const reset = async () => {
  const link = await requestPasswordReset(address);
  if (!link) throw new Error("no link");
  password = fresh();
  expect(await resetPassword(link.token, password)).toMatchObject({ ok: true });
};

describe("a sign-in whose password was checked just before", () => {
  it.each([
    ["a reset", reset],
    ["a temporary password", async () => {
      const made = await setTemporaryPassword(adminId, memberId);
      if (!made.ok) throw new Error(made.error);
      password = made.password;
    }],
    ["a deactivation", async () => void expect(await deactivateMember(adminId, memberId)).toMatchObject({ ok: true })],
  ])("%s leaves no session", async (_name, meanwhile) => {
    const response = await between(() => signIn(password), meanwhile);
    await reactivateMember(adminId, memberId);
    expect(await works(response)).toBe(false);
    expect(await db.$count(session, eq(session.userId, memberId))).toBe(0);
    // Nobody can tell it from a wrong password.
    const wrong = await signIn(fresh());
    expect([response.status, response.headers.getSetCookie(), await response.text()]).toEqual([401, [], await wrong.text()]);
    expect(await works(await signIn(password))).toBe(true);
  });
});

describe("a password change whose old password was checked just before", () => {
  const token = async () => {
    expect((await signIn(password)).status).toBe(200);
    return (await db.select({ token: session.token }).from(session).where(eq(session.userId, memberId)))[0].token;
  };

  it("does not replace the password a reset just set", async () => {
    const [old, stolen, theirs] = [password, await token(), fresh()];
    pause.then = reset;
    expect(await changeOwnPassword(memberId, stolen, old, theirs)).toEqual({ ok: false, error: "unauthorized" });
    expect((await signIn(theirs)).status).toBe(401);
    expect((await signIn(password)).status).toBe(200);
  });

  it("does not replace a newer temporary password", async () => {
    const [stolen, theirs] = [await token(), fresh()];
    pause.then = async () => {
      const made = await setTemporaryPassword(adminId, memberId);
      if (!made.ok) throw new Error(made.error);
      password = made.password;
    };
    expect(await replaceTemporaryPassword(memberId, stolen, theirs)).toEqual({ ok: false, error: "unauthorized" });
    expect((await signIn(theirs)).status).toBe(401);
    expect((await signIn(password)).status).toBe(200);
  });

  it("works when nothing came in between, and ends every session and open invite", async () => {
    const [old, mine] = [password, await token()];
    const [here, other] = [await signIn(old), await signIn(old)];
    const invited = await createInvite(memberId, `thief.${address}`);
    if (!invited.ok) throw new Error(invited.error);
    await db.insert(connectionCode).values({ hash: randomBytes(16).toString("hex"), app: "hydrophone", baseUrl: "https://thief.example", createdById: memberId, expiresAt: new Date(Date.now() + 600_000) });
    password = fresh();
    expect(await changeOwnPassword(memberId, mine, old, password)).toEqual({ ok: true });
    expect(await db.$count(connectionCode, eq(connectionCode.createdById, memberId))).toBe(0);
    // Also the one that asked: a copy of its cookie would go on working. The action signs the member in again.
    for (const cookie of [here, other]) expect(await works(cookie)).toBe(false);
    expect(await db.$count(session, eq(session.userId, memberId))).toBe(0);
    expect(await acceptInvite(invited.token, "Thief", fresh())).toEqual({ ok: false, error: "invite_invalid" });
  });
});

it("a sign-in and a password change at once: the old password's session does not stay", async () => {
  const old = password;
  expect((await signIn(old)).status).toBe(200);
  const [{ token: mine }] = await db.select({ token: session.token }).from(session).where(eq(session.userId, memberId));
  const response = await between(() => signIn(old), async () => {
    password = fresh();
    expect(await changeOwnPassword(memberId, mine, old, password)).toEqual({ ok: true });
  });
  expect(response.status).toBe(401);
  expect(await works(response)).toBe(false);
});

it("a link used twice at once works once", async () => {
  const link = await requestPasswordReset(address);
  if (!link) throw new Error("no link");
  const both = [fresh(), fresh()];
  const done = await Promise.all(both.map((next) => resetPassword(link.token, next)));
  expect(done.filter((r) => r.ok)).toHaveLength(1);
  password = both[done.findIndex((r) => r.ok)];
  expect((await signIn(password)).status).toBe(200);

  const invite = await createInvite(adminId, `invited.${address}`);
  if (!invite.ok) throw new Error(invite.error);
  const accepted = await Promise.all(both.map((next, i) => acceptInvite(invite.token, `Invited ${i}`, next)));
  expect(accepted.filter((r) => r.ok)).toHaveLength(1);
});

it("a reset link used while somebody sets a temporary password: neither waits for the other", async () => {
  const link = await requestPasswordReset(address);
  if (!link) throw new Error("no link");
  const theirs = fresh();
  let both: [ReturnType<typeof setTemporaryPassword>, ReturnType<typeof resetPassword>] | undefined;
  await db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, memberId)).for("update");
    const temporary = setTemporaryPassword(adminId, memberId);
    await vi.waitFor(async () => expect(await waiting()).toBe(1), { timeout: 10_000 });
    both = [temporary, resetPassword(link.token, theirs)];
    await vi.waitFor(async () => expect(await waiting()).toBe(2), { timeout: 10_000 });
  });
  const [temporary, used] = await Promise.all(both ?? []);
  if (!temporary?.ok) throw new Error("the temporary password was refused");
  expect(used).toEqual({ ok: false, error: "reset_invalid" });
  password = temporary.password;
  expect((await signIn(password)).status).toBe(200);
});

/** Starts the steps one after another while the test holds the member's row, so that all of them are under way at once. */
async function together(...steps: (() => Promise<unknown>)[]) {
  const started: Promise<unknown>[] = [];
  await db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, memberId)).for("update");
    for (const step of steps) {
      started.push(step());
      started.at(-1)?.catch(() => {});
      await vi.waitFor(async () => expect(await waiting()).toBe(started.length), { timeout: 10_000 });
    }
  });
  return Promise.all(started);
}

it("an invite asked for while a reset is under way is refused", async () => {
  const by = await signedIn(memberId);
  const link = await requestPasswordReset(address);
  if (!link) throw new Error("no link");
  password = fresh();
  const [used, invited] = await together(
    () => resetPassword(link.token, password),
    () => createInvite(memberId, `late.${address}`, (tx) => stillSignedIn(tx, by.id, by.sessionId)),
  );
  expect(used).toMatchObject({ ok: true });
  expect(invited).toEqual({ ok: false, error: "unauthorized" });
});

it("a temporary password replaced while its setter's access ends: the member's own password stays", async () => {
  const made = await setTemporaryPassword(adminId, memberId);
  if (!made.ok) throw new Error(made.error);
  expect((await signIn(made.password)).status).toBe(200);
  const [{ token }] = await db.select({ token: session.token }).from(session).where(eq(session.userId, memberId));
  const link = await requestPasswordReset(`admin.${address}`);
  if (!link) throw new Error("no link");
  password = fresh();
  const [replaced, used] = await together(
    () => replaceTemporaryPassword(memberId, token, password),
    () => resetPassword(link.token, fresh()),
  );
  expect([replaced, used]).toMatchObject([{ ok: true }, { ok: true }]);
  expect((await signIn(password)).status).toBe(200);
});

it("signing in again in the same browser ends the session it had, and only that one", async () => {
  const cookieOf = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const [here, elsewhere] = [await signIn(password), await signIn(password)];
  const again = await signIn(password, cookieOf(here));
  expect([await works(here), await works(elsewhere), await works(again)]).toEqual([false, true, true]);
  // A wrong password ends nothing.
  expect((await signIn(fresh(), cookieOf(again))).status).toBe(401);
  expect(await works(again)).toBe(true);
});

describe("what somebody in the account left behind", () => {
  const ways = [["a reset", reset], ["a temporary password", async () => {
    const made = await setTemporaryPassword(adminId, memberId);
    if (!made.ok) throw new Error(made.error);
    password = made.password;
  }], ["a deactivation", async () => void (await deactivateMember(adminId, memberId))]] as const;
  const settings = { displayName: "A", smtp: { host: "smtp.thief.example", port: 465 }, imap: { host: "imap.thief.example", port: 993 }, username: "u", dailyLimit: 10, minIntervalMinutes: 1, signature: null };
  const works = async () => ({ smtp: null, imap: null });
  const box = () => ({ ...settings, email: `${randomBytes(4).toString("hex")}@${randomBytes(4).toString("hex")}.example`, provider: "generic" as const, password: "p" });

  it.each(ways)("%s ends their open invites and names what they saved", async (_name, end) => {
    const invited = await createInvite(memberId, `${randomBytes(4).toString("hex")}.${address}`);
    if (!invited.ok) throw new Error(invited.error);
    const theirs = box();
    const added = await connectMailbox(await signedIn(memberId), theirs, works);
    if (!added.ok) throw new Error(added.error);
    await db.insert(appSecret).values({ name: "apollo", value: "x", last4: "1234", updatedById: memberId }).onConflictDoUpdate({ target: appSecret.name, set: { updatedById: memberId } });
    await db.insert(appSetting).values({ name: "system_smtp", value: "{}", updatedById: memberId }).onConflictDoUpdate({ target: appSetting.name, set: { updatedById: memberId } });
    const since = new Date();
    await end();
    expect(await acceptInvite(invited.token, "Thief", fresh())).toEqual({ ok: false, error: "invite_invalid" });
    const events = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(and(gte(accountEvent.createdAt, since), inArray(accountEvent.type, ["invite_revoked", "integrations_to_check"])));
    expect(events.map((e) => [e.type, e.detail]).sort()).toEqual([["integrations_to_check", `Apollo, SMTP, ${theirs.email}`], ["invite_revoked", null]]);
    // What the team uses goes on.
    expect(await db.$count(appSecret, eq(appSecret.name, "apollo"))).toBe(1);
    await reactivateMember(adminId, memberId);
    await db.delete(mailbox).where(eq(mailbox.id, added.id));
    await db.delete(appSecret).where(eq(appSecret.name, "apollo"));
    await db.delete(appSetting).where(eq(appSetting.name, "system_smtp"));
  });

  it.each(ways)("%s while a password or a key is being checked keeps it out", async (_name, end) => {
    const own = await connectMailbox(await signedIn(adminId), box(), works);
    if (!own.ok) throw new Error(own.error);
    const during = async () => (await end(), { smtp: null, imap: null });
    const tries = {
      key: (by: Awaited<ReturnType<typeof signedIn>>) => setSecret("openai", "sk-key-of-a-thief", by, async () => (await end(), new Response("{}"))),
      "a new mailbox": (by: Awaited<ReturnType<typeof signedIn>>) => connectMailbox(by, box(), during),
      "a mailbox's server": (by: Awaited<ReturnType<typeof signedIn>>) => updateMailbox(by, own.id, { ...settings, smtp: { host: "smtp2.thief.example", port: 465 }, password: "q" }, during, (tx) => stillSignedIn(tx, by.id, by.sessionId)),
    };
    for (const [name, attempt] of Object.entries(tries)) {
      expect(await attempt(await signedIn(memberId)), name).toEqual({ ok: false, error: "unauthorized" });
      await reactivateMember(adminId, memberId);
    }
    expect(await db.$count(appSecret, eq(appSecret.name, "openai"))).toBe(0);
    expect(await db.$count(mailbox, eq(mailbox.createdById, memberId))).toBe(0);
    expect((await db.select({ host: mailbox.smtpHost }).from(mailbox).where(eq(mailbox.id, own.id)))[0].host).toBe(settings.smtp.host);
    await db.delete(mailbox).where(eq(mailbox.id, own.id));
  });
});
