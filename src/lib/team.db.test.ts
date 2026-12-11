import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { accountEvent, invite, session, user } from "@/db/schema";
import { db } from "@/lib/db";
import {
  acceptInvite,
  createInvite,
  createMember,
  deactivateMember,
  findOpenInvite,
  reactivateMember,
  revokeInvite,
  setTemporaryPassword,
} from "@/lib/team";

const email = (label: string) => `${label}.${randomBytes(4).toString("hex")}@db-test.example`;
const password = () => `db-test-${randomBytes(12).toString("hex")}`;

async function member(label: string) {
  const result = await createMember(email(label), label, password());
  if (!result.ok) throw new Error(result.error);
  return result.userId;
}

const isActive = async (id: string) => !(await db.select().from(user).where(eq(user.id, id)))[0].deactivatedAt;

afterAll(async () => {
  await db.$client.end();
});

describe("deactivation", () => {
  it("refuses self-deactivation", async () => {
    const a = await member("self");
    expect(await deactivateMember(a, a)).toEqual({ ok: false, error: "self" });
  });

  it("never leaves zero active members when two members deactivate each other at once", async () => {
    const a = await member("mutual-a");
    const b = await member("mutual-b");
    const results = await Promise.all([deactivateMember(a, b), deactivateMember(b, a)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: "unauthorized" }]);
    expect([await isActive(a), await isActive(b)].filter(Boolean)).toHaveLength(1);
  });

  it("ends the target's sessions and revokes their open invites with an event each", async () => {
    const actor = await member("deact-actor");
    const target = await member("deact-target");
    await db.insert(session).values({ id: randomBytes(8).toString("hex"), token: randomBytes(16).toString("hex"), userId: target, expiresAt: new Date(Date.now() + 60_000), updatedAt: new Date() });
    const invited = email("deact-invitee");
    expect((await createInvite(target, invited)).ok).toBe(true);

    expect(await deactivateMember(actor, target)).toEqual({ ok: true });
    expect(await db.select().from(session).where(eq(session.userId, target))).toEqual([]);
    const [open] = await db.select().from(invite).where(eq(invite.email, invited));
    expect(open.revokedAt).not.toBeNull();
    const events = await db.select().from(accountEvent).where(eq(accountEvent.email, invited));
    expect(events.map((e) => e.type).sort()).toEqual(["invite_created", "invite_revoked"]);
  });

  it("stops a deactivated member from acting", async () => {
    const actor = await member("gone-actor");
    const other = await member("gone-other");
    const third = await member("gone-third");
    await deactivateMember(other, actor);
    const unauthorized = { ok: false, error: "unauthorized" };
    expect(await createInvite(actor, email("late"))).toEqual(unauthorized);
    expect(await setTemporaryPassword(actor, third)).toEqual(unauthorized);
    expect(await reactivateMember(actor, actor)).toEqual(unauthorized);
    expect(await deactivateMember(actor, third)).toEqual(unauthorized);
  });

  it("serialises members acting on each other instead of deadlocking", async () => {
    const a = await member("cross-a");
    const b = await member("cross-b");
    const results = await Promise.all([setTemporaryPassword(a, b), deactivateMember(b, a)]);
    expect(results.every((r) => r.ok || r.error === "unauthorized")).toBe(true);
  });

  it("does not hand out temporary passwords for deactivated members", async () => {
    const actor = await member("temp-actor");
    const target = await member("temp-target");
    await deactivateMember(actor, target);
    expect(await setTemporaryPassword(actor, target)).toEqual({ ok: false, error: "inactive" });
  });
});

describe("invites", () => {
  it("lets exactly one of two concurrent accepts succeed", async () => {
    const actor = await member("race-accept");
    const created = await createInvite(actor, email("race-invitee"));
    if (!created.ok) throw new Error(created.error);
    const results = await Promise.all([acceptInvite(created.token, "One", password()), acceptInvite(created.token, "Two", password())]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, error: "invite_invalid" });
  });

  it("gives accept-versus-revoke exactly one winner", async () => {
    const actor = await member("race-revoke");
    const invitee = email("race-revoked");
    const created = await createInvite(actor, invitee);
    if (!created.ok) throw new Error(created.error);
    const [row] = await db.select().from(invite).where(eq(invite.email, invitee));
    const [accepted, revoked] = await Promise.all([acceptInvite(created.token, "Racer", password()), revokeInvite(actor, row.id)]);
    expect([accepted.ok, revoked.ok].filter(Boolean)).toHaveLength(1);
    const members = await db.select().from(user).where(eq(user.email, invitee));
    expect(members).toHaveLength(accepted.ok ? 1 : 0);
  });

  it("refuses expired invites and allows a fresh one for the same email", async () => {
    const actor = await member("expiry");
    const invitee = email("expired");
    const first = await createInvite(actor, invitee);
    if (!first.ok) throw new Error(first.error);
    await db.update(invite).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invite.email, invitee));
    expect(await findOpenInvite(first.token)).toBeNull();
    expect(await acceptInvite(first.token, "Late", password())).toEqual({ ok: false, error: "invite_invalid" });
    expect((await createInvite(actor, invitee)).ok).toBe(true);
  });

  it("binds the account to the invited email, case-insensitively", async () => {
    const actor = await member("binding");
    const invitee = email("Bound").replace("bound", "BOUND");
    const created = await createInvite(actor, invitee);
    if (!created.ok) throw new Error(created.error);
    expect(await acceptInvite(created.token, "Bound", password())).toEqual({ ok: true, email: invitee.toLowerCase() });
    expect(await createInvite(actor, invitee.toUpperCase())).toEqual({ ok: false, error: "already_member" });
  });
});
