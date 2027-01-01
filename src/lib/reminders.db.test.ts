import { randomBytes } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import MailComposer from "nodemailer/lib/mail-composer";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { campaignContact, contact, mailbox, sentMessage, suppression } from "@/db/schema";
import { createCampaign, getCampaign, saveAudience, saveSchedule, saveSequence } from "@/lib/campaigns";
import { addToList, createContact, createList } from "@/lib/contacts";
import { leadDetails } from "@/lib/crm";
import { db } from "@/lib/db";
import { checkMailbox, connectMailbox, deleteMailbox, getMailbox, recheckMailboxes, updateMailbox } from "@/lib/mailboxes";
import { classifyPending, confirmFromJunk, type Fetcher, listReplies, pollMailbox } from "@/lib/replies";
import { endRemovedMailboxConversations, removedMailboxConversations, waitingReminders } from "@/lib/reminders";
import { campaignStats, launchCampaign, runSendTick, type Sender } from "@/lib/sending";
import { statsRange, statsReport } from "@/lib/stats";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

const tag = () => randomBytes(4).toString("hex");
const valid = async (domains: Iterable<string>) => new Map([...domains].map((d) => [d, true]));
const works = async () => ({ smtp: null, imap: null });
const wrongPassword = async () => ({ smtp: "wrong_password" as const, imap: "wrong_password" as const });
const MIN = 60_000;
let actor: string;

beforeAll(async () => {
  const created = await createMember(`reminders-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

const settings = {
  displayName: "Ola",
  smtp: { host: "smtp.example.test", port: 465 },
  imap: { host: "imap.example.test", port: 993 },
  username: "ola",
  dailyLimit: 100,
  minIntervalMinutes: 1,
  signature: null,
};
async function newMailbox(email = `ola.${tag()}@${tag()}.example`) {
  const made = await connectMailbox(await signedIn(actor), { ...settings, email, provider: "generic", password: "p" }, works, async () => true);
  if (!made.ok) throw new Error(made.error);
  return made.id;
}

/** A running campaign with a reminder a day later (`due` brings it forward); its audience can grow. */
async function campaignFor(emails: string[], box: string, stopOnCompanyReply = false) {
  const list = await createList(actor, `Prz ${tag()}`);
  if (!list.ok) throw new Error(list.error);
  const add = (email: string) => createContact(actor, { email, firstName: "Jan", listIds: [list.id] }, valid);
  for (const email of emails) await add(email);
  const made = await createCampaign(actor, `Przypomnienia ${tag()}`, null);
  if (!made.ok) throw new Error(made.error);
  const first = (await getCampaign(made.id))?.steps[0];
  await saveSequence(made.id, [
    { id: first?.id, delayDays: 0, variants: [{ id: first?.variants[0].id, subject: "Pytanie", body: "Dzień dobry" }] },
    { delayDays: 1, variants: [{ subject: "", body: "Przypominam się" }] },
  ]);
  await saveAudience(made.id, [list.id], [box]);
  await saveSchedule(made.id, { timeZone: "UTC", sendDays: [0, 1, 2, 3, 4, 5, 6], windowStart: 0, windowEnd: 1440, dailyNewLimit: 50, businessDays: false, stopOnCompanyReply });
  await launchCampaign(made.id, "pl");
  return { id: made.id, add, listId: list.id };
}

const outbox: { to: string; subject: string }[] = [];
const sender: Sender = async (mail) => {
  outbox.push({ to: mail.to.address, subject: mail.message.subject });
  return { ok: true };
};
/** One tick now, with no mailbox resting after its last message. */
async function tick() {
  await db.update(mailbox).set({ nextSendAt: null });
  await runSendTick(sender);
}
const due = (campaignId: string) => db.update(campaignContact).set({ nextSendAt: new Date() }).where(eq(campaignContact.campaignId, campaignId));
const sentTo = (email: string) => outbox.filter((m) => m.to === email).map((m) => m.subject);
const BOTH = ["Pytanie", "Re: Pytanie"];

/** An inbox with these answers; `false` at the end: there was more than one poll takes. */
const inboxOf = (answers: { from: string; text: string }[], complete = true): Fetcher => async (_box, _cursor, filter, handlers) => {
  for (const [i, { from, text }] of answers.entries()) {
    const source = await new MailComposer({ from, to: "ola@firma.example", subject: "Re: Pytanie", text, messageId: `<${tag()}@klient.example>` }).compile().build();
    if (filter({ from, subject: "Re: Pytanie", contentType: "", messageIds: [] })) await handlers.message({ uid: i + 1, uidValidity: "1", source, receivedAt: new Date(), truncated: false });
  }
  await handlers.progress("1", answers.length || null);
  return complete;
};
const nothingNew = inboxOf([]);
const down: Fetcher = async () => {
  throw Object.assign(new Error("x"), { code: "ETIMEDOUT" });
};

describe("reminders wait for the answers", { timeout: 60_000 }, () => {
  it("whoever said no while the mailbox did not work gets no reminder after it came back; the others do", async () => {
    const box = await newMailbox();
    const [no, silent] = [`nie@${tag()}.example`, `cisza@${tag()}.example`];
    const { id } = await campaignFor([no, silent], box);
    await tick();
    await tick();
    expect([sentTo(no), sentTo(silent)]).toEqual([["Pytanie"], ["Pytanie"]]);
    await pollMailbox(box, nothingNew);

    await checkMailbox(box, wrongPassword);
    await due(id);
    await tick();
    await checkMailbox(box, works);
    await tick();
    await tick();
    expect([sentTo(no), sentTo(silent)]).toEqual([["Pytanie"], ["Pytanie"]]);

    await pollMailbox(box, inboxOf([{ from: no, text: "Nie, dziękuję." }]));
    await tick();
    await tick();
    expect([sentTo(no), sentTo(silent)]).toEqual([["Pytanie"], BOTH]);
  });

  it("nobody gets a reminder while the answers cannot be read, though the login works; first messages go on", async () => {
    const box = await newMailbox();
    const [no, next] = [`nie@${tag()}.example`, `nowy@${tag()}.example`];
    const { id, add } = await campaignFor([no], box);
    await tick();
    await pollMailbox(box, nothingNew);
    await expect(pollMailbox(box, down)).rejects.toThrow();
    expect((await getMailbox(box))?.status).toBe("ok");
    await due(id);
    await tick();
    expect(sentTo(no)).toEqual(["Pytanie"]);
    await add(next);
    await tick();
    expect(sentTo(next)).toEqual(["Pytanie"]);

    await pollMailbox(box, inboxOf([{ from: no, text: "Nie, dziękuję." }]));
    await due(id);
    await tick();
    await tick();
    expect([sentTo(no), sentTo(next)]).toEqual([["Pytanie"], BOTH]);
  });

  it("only a poll that read everything, began after the mailbox came back and is not old counts", async () => {
    const box = await newMailbox();
    const email = `ktos@${tag()}.example`;
    const { id } = await campaignFor([email], box);
    await tick();
    await due(id);
    const readAt = async () => (await db.select({ at: mailbox.repliesReadAt }).from(mailbox).where(eq(mailbox.id, box)))[0].at;
    const waits = async () => {
      await tick();
      expect(sentTo(email)).toEqual(["Pytanie"]);
      return waitingReminders(id);
    };
    expect(await waits()).toMatchObject({ total: 1, mailboxes: [{ id: box, since: null }] });

    await pollMailbox(box, nothingNew);
    expect(await readAt()).not.toBeNull();
    await pollMailbox(box, inboxOf([], false));
    expect(await readAt()).toBeNull();
    expect(await waits()).toMatchObject({ total: 1, mailboxes: [{ id: box, since: expect.any(Date) }] });

    // It went down and came back while this one was under way.
    await pollMailbox(box, async (...args) => {
      await checkMailbox(box, wrongPassword);
      await checkMailbox(box, works);
      return nothingNew(...args);
    });
    expect(await readAt()).not.toBeNull();
    await waits();

    await db.update(mailbox).set({ upSince: null, repliesReadAt: new Date(Date.now() - 31 * MIN) }).where(eq(mailbox.id, box));
    await waits();
    await db.update(mailbox).set({ repliesReadAt: new Date(Date.now() - 29 * MIN) }).where(eq(mailbox.id, box));
    expect(await waitingReminders(id)).toBeNull();
    await tick();
    expect(sentTo(email)).toEqual(BOTH);
  });

  it("the answer may be in another mailbox: of another campaign, or to a colleague when one answer stops the company", async () => {
    const [broken, fine] = [await newMailbox(), await newMailbox()];
    const company = `${tag()}.example`;
    const [both, colleague, asked, other] = [`oba@${tag()}.example`, `kolega@${company}`, `pytany@${company}`, `inny@${tag()}.example`];
    await campaignFor([both], broken);
    await tick();
    const second = await campaignFor([asked, colleague, other], fine, true);
    await addToList(second.listId, (await db.select({ id: contact.id }).from(contact).where(eq(contact.email, both))).map((c) => c.id));
    for (let i = 0; i < 4; i++) await tick();
    await db.update(campaignContact).set({ nextSendAt: new Date() }).where(eq(campaignContact.campaignId, second.id));
    // Written to from the other mailbox, as after a change of the campaign's mailboxes.
    const { rowCount } = await db.execute(sql`update sent_message s set mailbox_id = ${broken} from contact c where c.id = s.contact_id and c.email = ${asked} and s.campaign_id = ${second.id}`);
    expect(rowCount).toBe(1);
    await pollMailbox(fine, nothingNew);
    await pollMailbox(broken, down).catch(() => {});
    for (let i = 0; i < 4; i++) await tick();
    expect([both, asked, colleague].map((email) => sentTo(email).includes("Re: Pytanie"))).toEqual([false, false, false]);
    expect(sentTo(other)).toEqual(BOTH);
    expect(await waitingReminders(second.id)).toMatchObject({ total: 3, mailboxes: [{ id: broken }] });

    await pollMailbox(broken, inboxOf([{ from: both, text: "Nie." }]));
    await pollMailbox(fine, nothingNew);
    for (let i = 0; i < 4; i++) await tick();
    expect([both, asked, colleague].map((email) => sentTo(email).includes("Re: Pytanie"))).toEqual([false, true, true]);
  });

  it("nobody knows what came to a removed mailbox: its reminders wait until it is connected again and read", async () => {
    const [box, spare] = [await newMailbox(), await newMailbox()];
    const email = `ktos@${tag()}.example`;
    const { id, listId } = await campaignFor([email], box);
    await tick();
    await pollMailbox(box, nothingNew);
    const address = (await getMailbox(box))?.email as string;
    await deleteMailbox(actor, box);
    expect(await saveAudience(id, [listId], [spare], async () => true)).toEqual({ ok: true });
    await due(id);
    await pollMailbox(spare, nothingNew);
    await tick();
    expect(sentTo(email)).toEqual(["Pytanie"]);
    expect(await waitingReminders(id)).toMatchObject({ total: 1, mailboxes: [{ id: null, email: address }] });
    const again = await newMailbox(address);
    await tick();
    expect(sentTo(email)).toEqual(["Pytanie"]);
    await pollMailbox(again, nothingNew);
    await tick();
    expect(sentTo(email)).toEqual(BOTH);
  });

  it("for a mailbox removed for good a member ends the conversations it began, and only those", async () => {
    const [box, spare] = [await newMailbox(), await newMailbox()];
    const [begun, next] = [`zaczety@${tag()}.example`, `nowy@${tag()}.example`];
    const { id, listId, add } = await campaignFor([begun], box);
    await tick();
    expect(await removedMailboxConversations(id)).toBe(0);
    await deleteMailbox(actor, box);
    await saveAudience(id, [listId], [spare], async () => true);
    await add(next);
    await tick();
    expect(await removedMailboxConversations(id)).toBe(1);
    expect(await endRemovedMailboxConversations(id, 2)).toEqual({ ok: false, error: "changed_meanwhile" });
    expect(await removedMailboxConversations(id)).toBe(1);
    expect(await endRemovedMailboxConversations(id, 1)).toEqual({ ok: true });
    await due(id);
    expect(await waitingReminders(id)).toMatchObject({ total: 1, mailboxes: [{ id: spare }] });
    await pollMailbox(spare, nothingNew);
    await tick();
    await tick();
    expect([sentTo(begun), sentTo(next)]).toEqual([["Pytanie"], BOTH]);
    expect((await campaignStats(id)).stopped).toEqual({ mailbox_removed: 1 });
  });

  it("a mailbox that does not work holds up nobody it never wrote to", async () => {
    const [broken, fine] = [await newMailbox(), await newMailbox()];
    const company = `${tag()}.example`;
    const [theirs, ours, alone] = [`a@${tag()}.example`, `b@${company}`, `c@${tag()}.example`];
    await campaignFor([theirs, `kolega@${company}`], broken);
    const option = await campaignFor([ours], fine, true);
    const plain = await campaignFor([alone], fine);
    for (let i = 0; i < 3; i++) await tick();
    await checkMailbox(broken, wrongPassword);
    await pollMailbox(fine, nothingNew);
    for (const { id } of [option, plain]) {
      await due(id);
      expect(await waitingReminders(id)).toBeNull();
    }
    await tick();
    await tick();
    expect([sentTo(ours), sentTo(alone)]).toEqual([BOTH, BOTH]);
  });

  it("what a contact wrote and nobody could read may be a no: they get nothing more, and nobody else is held up", async () => {
    const box = await newMailbox();
    const [unread, elsewhere, silent] = [`krzaki@${tag()}.example`, `inny.adres@${tag()}.example`, `cisza@${tag()}.example`];
    const { id } = await campaignFor([unread, elsewhere, silent], box);
    for (let i = 0; i < 3; i++) await tick();
    const [asked] = await db.select({ id: sentMessage.messageId }).from(sentMessage).innerJoin(contact, eq(contact.id, sentMessage.contactId)).where(eq(contact.email, elsewhere));
    await due(id);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await pollMailbox(box, async (_box, _cursor, filter, handlers) => {
      filter({ from: unread, subject: "Re: Pytanie", contentType: "", messageIds: [] });
      await handlers.skipped("1", 1, "unreadable");
      await handlers.progress("1", 1);
      // From another address of theirs, in the thread.
      filter({ from: "prywatny@example.org", subject: "Re: Pytanie", contentType: "", messageIds: [asked.id] });
      await handlers.skipped("1", 3, "unreadable");
      await handlers.progress("1", 3);
      // Not even its sender could be read.
      await handlers.skipped("1", 4, "header_too_long");
      await handlers.progress("1", 4);
    });
    vi.mocked(console.error).mockRestore();
    for (let i = 0; i < 3; i++) await tick();
    expect([unread, elsewhere, silent].map(sentTo)).toEqual([["Pytanie"], ["Pytanie"], BOTH]);
  });

  it("an answer without a thread is known in the mailbox that wrote first, also after another one went on", async () => {
    const [first, second] = [await newMailbox(), await newMailbox()];
    const email = `swiezy@${tag()}.example`;
    const { id, listId } = await campaignFor([email], first);
    const steps = (await getCampaign(id))?.steps ?? [];
    await saveSequence(id, [...steps.map((s) => ({ id: s.id, delayDays: s.delayDays, variants: s.variants.map((v) => ({ id: v.id, subject: v.subject, body: v.body })) })), { delayDays: 1, variants: [{ subject: "", body: "Ostatni raz" }] }]);
    await tick();
    await saveAudience(id, [listId], [second], async () => true);
    await pollMailbox(first, nothingNew);
    await due(id);
    await tick();
    expect(sentTo(email)).toEqual(BOTH);
    await pollMailbox(first, inboxOf([{ from: email, text: "Nie, dziękuję." }]));
    await pollMailbox(second, nothingNew);
    await due(id);
    await tick();
    expect(sentTo(email)).toEqual(BOTH);
  });

  it("an answer in spam stops the reminders to that person, waits marked for a member, and is an answer once it is confirmed or moved", async () => {
    const box = await newMailbox();
    const [no, moved, forged, asks, silent, away] = ["nie", "przeniesiony", "podrobiony", "wypis", "cisza", "urlop"].map((who) => `${who}@${tag()}.example`);
    const { id } = await campaignFor([no, moved, forged, asks, silent, away], box);
    for (let i = 0; i < 6; i++) await tick();
    const ours = new Map((await db.select({ email: contact.email, id: sentMessage.messageId }).from(sentMessage).innerJoin(contact, eq(contact.id, sentMessage.contactId)).where(eq(sentMessage.campaignId, id))).map((r) => [r.email, r.id]));
    type Mail = { from: string; text: string; id: string; thread?: string; headers?: Record<string, string> };
    const folder = (mails: Mail[]): Fetcher => async (_box, cursor, filter, handlers) => {
      for (const [i, m] of mails.entries()) {
        if (i + 1 <= (cursor.lastUid ?? 0)) continue;
        const source = await new MailComposer({ from: m.from, to: "ola@firma.example", subject: "Re: Pytanie", text: m.text, messageId: m.id, inReplyTo: m.thread, headers: m.headers }).compile().build();
        if (filter({ from: m.from, subject: "Re: Pytanie", contentType: "", messageIds: m.thread ? [m.thread] : [] })) await handlers.message({ uid: i + 1, uidValidity: "1", source, receivedAt: new Date(), truncated: false });
        await handlers.progress("1", i + 1);
      }
      return true;
    };
    const letter = (from: string, text: string, thread = true, headers?: Record<string, string>): Mail => ({ from, text, id: `<${tag()}@klient.example>`, ...(thread && { thread: ours.get(from) }), headers });
    const wentBack = letter(moved, "Nie, szukamy czegoś innego.");
    const spam = [
      letter(no, "Nie jestem zainteresowany."),
      wentBack,
      letter(forged, "Proszę mnie wypisać.", false),
      letter(asks, "Proszę mnie wypisać."),
      letter(away, "Jestem na urlopie.", true, { "Auto-Submitted": "auto-replied" }),
      letter("kasyno@example.org", "Wygrałeś!", false),
      { ...letter("mailer-daemon@example.org", "Status: 5.1.1", false), thread: ours.get(silent) },
    ];
    expect(await pollMailbox(box, folder([]), undefined, folder(spam))).toBe(4);
    expect(await pollMailbox(box, folder([]), undefined, folder(spam))).toBe(0);
    await due(id);
    for (let i = 0; i < 6; i++) await tick();
    expect([no, moved, forged, asks, silent, away].map((email) => sentTo(email).length)).toEqual([1, 1, 1, 1, 2, 2]);

    const listed = async () => new Map((await listReplies({ campaignId: id })).map((r) => [r.fromEmail, r]));
    const before = await listed();
    expect([...before.values()].map((r) => r.kind)).toEqual(["junk", "junk", "junk", "junk"]);
    // Only the one in our thread blocks the address: a From alone may be forged.
    const blocked = async (email: string) => (await db.select().from(suppression).where(eq(suppression.value, email))).length > 0;
    expect([await blocked(asks), await blocked(forged)]).toEqual([true, false]);
    // The AI does not read it, and it is in no statistics.
    const asked: string[] = [];
    await classifyPending(async ({ replyText }) => (asked.push(replyText), { ok: false, error: "ai_failed" }));
    expect(asked.filter((text) => /zainteresowany|szukamy/.test(text))).toEqual([]);
    const replied = async () => (await statsReport({ campaignId: id }, statsRange({ days: "7" }))).totals.replied;
    expect(await replied()).toBe(0);

    expect(await confirmFromJunk(before.get(no)?.id as string)).toEqual({ ok: true });
    expect(await confirmFromJunk(before.get(no)?.id as string)).toEqual({ ok: false, error: "not_found" });
    // Members see it with the contact, the apps do not.
    const [{ contactId }] = [...before.values()].filter((r) => r.fromEmail === moved);
    const kinds = async (withJunk: boolean) => (await leadDetails(contactId, { withJunk }))?.timeline.map((e) => e.kind).sort();
    expect([await kinds(true), await kinds(false)]).toEqual([["junk", "sent"], ["sent"]]);
    // The same message, moved to the inbox by somebody: it does not come twice.
    await pollMailbox(box, folder([wentBack]), undefined, folder(spam));
    const after = await listed();
    expect([after.size, after.get(no)?.kind, after.get(moved)?.kind, after.get(moved)?.id]).toEqual([4, "reply", "reply", before.get(moved)?.id]);
    expect(await replied()).toBe(2);
  });

  it("a spam folder that was read before and cannot be read now holds the reminders up; one that never could does not", async () => {
    const box = await newMailbox();
    const email = `ktos@${tag()}.example`;
    const { id } = await campaignFor([email], box);
    await tick();
    await due(id);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const state = async () => (await db.select({ at: mailbox.repliesReadAt, junk: mailbox.junkUidValidity, failed: mailbox.junkFailedSince, failures: mailbox.repliesFailures }).from(mailbox).where(eq(mailbox.id, box)))[0];
    await pollMailbox(box, nothingNew, undefined, down);
    expect(await state()).toEqual({ at: expect.any(Date), junk: null, failed: expect.any(Date), failures: 0 });
    const since = (await state()).failed;
    await pollMailbox(box, nothingNew, undefined, down);
    expect((await state()).failed).toEqual(since);
    expect(vi.mocked(console.error).mock.calls.flat()).toEqual([`reply-poll: spam folder of mailbox ${box} failed (timeout)`]);
    expect(await waitingReminders(id)).toBeNull();
    // No such folder.
    await pollMailbox(box, nothingNew, undefined, async () => null);
    expect(await state()).toMatchObject({ at: expect.any(Date), junk: null, failed: null });

    await pollMailbox(box, nothingNew, undefined, nothingNew);
    expect(await state()).toMatchObject({ at: expect.any(Date), junk: "1", failed: null });
    await pollMailbox(box, nothingNew, undefined, down);
    expect(await waitingReminders(id)).toMatchObject({ total: 1, mailboxes: [{ id: box, junk: true, partly: false }] });
    await tick();
    expect(sentTo(email)).toEqual(["Pytanie"]);
    await pollMailbox(box, nothingNew, undefined, inboxOf([], false));
    expect(await waitingReminders(id)).toMatchObject({ total: 1, mailboxes: [{ id: box, junk: false, partly: true }] });
    vi.mocked(console.error).mockRestore();
    await pollMailbox(box, nothingNew, undefined, nothingNew);
    await tick();
    expect(sentTo(email)).toEqual(BOTH);
  });

  it("a spam folder that is not there any more holds nothing up, is said at the mailbox, and is read anew when it comes back", async () => {
    const box = await newMailbox();
    const email = `ktos@${tag()}.example`;
    const { id } = await campaignFor([email], box);
    await tick();
    const gone: Fetcher = async () => null;
    await pollMailbox(box, nothingNew, undefined, gone);
    expect(await getMailbox(box)).toMatchObject({ junkOpened: false, junkGone: false });
    await pollMailbox(box, nothingNew, undefined, async (_box, _cursor, _filter, handlers) => void (await handlers.progress("7:Spam", 40)));
    await pollMailbox(box, nothingNew, undefined, gone);
    await pollMailbox(box, nothingNew, undefined, gone);
    expect(await getMailbox(box)).toMatchObject({ junkOpened: true, junkGone: true, junkFailedSince: null });
    await due(id);
    expect(await waitingReminders(id)).toBeNull();
    const cursors: unknown[] = [];
    await pollMailbox(box, nothingNew, undefined, async (_box, cursor, _filter, handlers) => (cursors.push(cursor.lastUid), void (await handlers.progress("7:Spam", 41))));
    expect(cursors).toEqual([null]);
    expect(await getMailbox(box)).toMatchObject({ junkOpened: true, junkGone: false });
  });

  it("a spam folder that broke off in the middle of its first reading is no folder that never let us in", async () => {
    const box = await newMailbox();
    const email = `ktos@${tag()}.example`;
    const { id } = await campaignFor([email], box);
    await tick();
    await due(id);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await pollMailbox(box, nothingNew, undefined, async (_box, _cursor, _filter, handlers) => {
      await handlers.progress("1", 50);
      throw Object.assign(new Error("x"), { code: "ETIMEDOUT" });
    });
    vi.mocked(console.error).mockRestore();
    expect(await waitingReminders(id)).toMatchObject({ total: 1, mailboxes: [{ id: box, junk: true }] });
  });

  it("what waited goes out one by one, as always", async () => {
    const box = await newMailbox();
    const emails = [1, 2, 3].map((i) => `fala${i}@${tag()}.example`);
    const { id } = await campaignFor(emails, box);
    for (let i = 0; i < emails.length; i++) await tick();
    await due(id);
    await checkMailbox(box, wrongPassword);
    await checkMailbox(box, works);
    const reminded = () => emails.filter((email) => sentTo(email).length === 2).length;
    await tick();
    expect(reminded()).toBe(0);
    await pollMailbox(box, nothingNew);
    await tick();
    expect(reminded()).toBe(1);
    await runSendTick(sender);
    expect(reminded()).toBe(1);
  });
});

describe("a mailbox that does not work", () => {
  it("is tried after 15 minutes, then more and more rarely down to once an hour, and leaves a trace", async () => {
    const box = await newMailbox();
    const others = await db.select({ id: mailbox.id, status: mailbox.status }).from(mailbox).where(and(ne(mailbox.id, box), ne(mailbox.status, "ok")));
    await db.update(mailbox).set({ status: "ok" }).where(ne(mailbox.id, box));
    // A paused one as well: what it wrote may hold reminders up.
    await db.update(mailbox).set({ paused: true }).where(eq(mailbox.id, box));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await recheckMailboxes(wrongPassword)).toBeNull();
      await checkMailbox(box, wrongPassword);
      const since = (await getMailbox(box))?.downSince as Date;
      // The job's own times, every five minutes for five hours, a little late each time.
      const tried: number[] = [];
      for (let minute = 5; minute <= 300; minute += 5) {
        const at = new Date(since.getTime() + minute * MIN + 3_000);
        if (!(await recheckMailboxes(wrongPassword, at))) continue;
        tried.push(minute);
        await db.update(mailbox).set({ checkedAt: at }).where(eq(mailbox.id, box));
      }
      expect(tried).toEqual([15, 30, 60, 120, 180, 240, 300]);
      expect(await recheckMailboxes(wrongPassword, new Date(since.getTime() + 400 * MIN))).toBe("checked 1, smtp_wrong_password 1");
      expect(await getMailbox(box)).toMatchObject({ status: "auth_failed", downSince: since, upSince: null });
      expect(await recheckMailboxes(works, new Date(since.getTime() + 500 * MIN))).toBe("checked 1");
      const back = await getMailbox(box);
      expect(back).toMatchObject({ status: "ok", downSince: since, upSince: expect.any(Date) });
      expect(log.mock.calls.flat()).toEqual([`mailbox-health: ${box} works again, did not since ${since.toISOString()}`]);
      // Works on: the trace stays as it is.
      await checkMailbox(box, works);
      expect((await getMailbox(box))?.upSince).toEqual(back?.upSince);
    } finally {
      log.mockRestore();
      for (const { id, status } of others) await db.update(mailbox).set({ status }).where(eq(mailbox.id, id));
    }
  });

  it("is not tried when the server refused the sender, and a test of the old password does not overrule a new one", async () => {
    const box = await newMailbox();
    await db.update(mailbox).set({ status: "connection_failed", statusDetail: "smtp_sender_refused", checkedAt: new Date(0) }).where(eq(mailbox.id, box));
    await recheckMailboxes(works);
    expect((await getMailbox(box))?.status).toBe("connection_failed");
    await checkMailbox(box, async () => {
      expect(await updateMailbox(await signedIn(actor), box, { ...settings, password: "nowe" }, works, async () => true)).toEqual({ ok: true });
      return wrongPassword();
    });
    expect(await getMailbox(box)).toMatchObject({ status: "ok", statusDetail: null });
  });
});
