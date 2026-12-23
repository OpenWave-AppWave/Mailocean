import { randomBytes } from "node:crypto";
import { chooseAudience, createCampaign, createMember, expect, launchCampaign, openCampaignPage, saveChanges, sendAnyTime, signIn, test } from "./fixtures";
import { addGreenMailMailbox, compose, deliver, header, inbox, replyPoll, sendTick, sql } from "./mail";

const rows = (query: string) => compose("exec", "-T", "db", "psql", "-U", "mailocean", "-d", "mailocean", "-Atc", query).trim();

test("messages with very long headers do not keep a mailbox from being read", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, createMember("reading"));
  const r = randomBytes(4).toString("hex");
  const [first, second] = [`ala.${r}@gmail.com`, `bob.${r}@gmail.com`];
  const sender = `ola.${r}@mo-${r}.example.test`;
  // GreenMail makes the account, with its address as the password, when something arrives.
  await deliver({ from: "start@example.com", to: sender, subject: "start", text: "x" });
  await page.goto("/contacts/lists");
  await page.getByLabel("New list").fill(`Czyt ${r}`);
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: `Czyt ${r}` })).toBeVisible();
  for (const address of [first, second]) {
    await page.goto("/contacts/new");
    await page.getByLabel("Email").fill(address);
    await page.getByLabel(`Czyt ${r}`).check();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { name: address })).toBeVisible();
  }
  await addGreenMailMailbox(page, sender, { login: sender, password: sender });
  await createCampaign(page, `Czyt ${r}`);
  await chooseAudience(page, [`Czyt ${r}`], [sender]);
  await sendAnyTime(page);
  await openCampaignPage(page, "sequence");
  await page.getByLabel("Subject — step 1, variant A").fill("Pytanie");
  await page.getByLabel("Body — step 1, variant A").fill("Dzień dobry?");
  await saveChanges(page);
  await launchCampaign(page);
  // One message a tick; both joined at the same moment, so either may be the first.
  for (let i = 0; i < 2; i++) {
    sql(`update mailbox set next_send_at = null where email = '${sender}'`);
    sendTick();
  }
  for (const address of [first, second]) await expect.poll(async () => (await inbox(address).catch(() => [])).length).toBe(1);
  const idOf = async (address: string) => header((await inbox(address))[0].source, "Message-ID") ?? "";
  replyPoll();

  // More than the client takes in one line (64 KB), and more recipients than it takes in one answer.
  const people = Array.from({ length: 3000 }, (_, i) => `u${i}@example.com`).join(",\r\n ");
  const stranger = (fields: string) => deliver({ envelope: { from: "obcy@example.com", to: sender }, raw: `From: obcy@example.com\r\n${fields}\r\nMessage-ID: <${randomBytes(8).toString("hex")}@example.com>\r\n\r\nhej\r\n` });
  await stranger(`Subject: ${"a".repeat(70_000)}`);
  await deliver({ from: first, to: sender, subject: "Re: Pytanie", inReplyTo: await idOf(first), text: "Proszę mnie wypisać." });
  await stranger(`To: ${people}\r\nSubject: lista`);
  await stranger(`To: ${sender}\r\nCc: ${people}\r\nSubject: lista`);
  // From a contact itself, so that the message is read whole.
  await deliver({ envelope: { from: second, to: sender }, raw: `To: ${people}, ${people}\r\nFrom: ${second}\r\nSubject: ${"b".repeat(70_000)}\r\nMessage-ID: <${r}@gmail.com>\r\n\r\nTak\r\n` });
  await deliver({ from: `MAILER-DAEMON@example.com`, to: sender, subject: "Undelivered", text: `Status: 5.1.1\n\nMessage-ID: ${await idOf(second)}` });

  await expect.poll(() => (replyPoll(), rows(`select string_agg(from_email || ' ' || kind, ',' order by from_email) from reply r join mailbox m on m.id = r.mailbox_id where m.email = '${sender}'`))).toBe(`${first} reply,${second} reply,mailer-daemon@example.com bounce`);
  // The bounce that came last had its effect.
  expect(rows(`select email_status from contact where email = '${second}'`)).toBe("invalid");
  expect(rows(`select replies_failures, (select count(*) from mailbox_skipped s where s.mailbox_id = m.id) from mailbox m where email = '${sender}'`)).toBe("0|0");

  // What the panel says when reading fails or something was left out.
  const id = rows(`select id from mailbox where email = '${sender}'`);
  sql(`update mailbox set replies_failures = 3 where id = '${id}'; insert into mailbox_skipped (mailbox_id, uid_validity, uid, reason) values ('${id}', '1', 9, 'x')`);
  await page.goto(`/mailboxes/${id}`);
  await expect(page.getByText("Answers not read")).toBeVisible();
  await expect(page.getByText(/^Answers in this mailbox could not be read since/)).toBeVisible();
  await expect(page.getByText("1 message could not be read in the last 30 days. Check the mailbox in your mail program.")).toBeVisible();
});
