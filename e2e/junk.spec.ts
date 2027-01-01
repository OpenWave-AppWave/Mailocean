import { randomBytes } from "node:crypto";
import { chooseAudience, createCampaign, createMember, expect, launchCampaign, openCampaignPage, saveChanges, sendAnyTime, signIn, test } from "./fixtures";
import { addGreenMailMailbox, deliver, deliverToSpam, firstMessages, folders, header, inbox, replyPoll, sql } from "./mail";

test("an answer in the spam folder stops the sequence, is marked, and becomes an answer when a member says so", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, createMember("junk"));
  const r = randomBytes(4).toString("hex");
  const sender = `ola.${r}@mo-${r}.example.test`;
  const recipient = `spam.${r}@gmail.com`;
  // The sender's account at the server begins with its first message.
  await deliver({ from: "hi@example.com", to: sender, subject: "hi", text: "hi" });
  await page.goto("/contacts/lists");
  await page.getByLabel("New list").fill(`Spam ${r}`);
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: `Spam ${r}` })).toBeVisible();
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(recipient);
  await page.getByLabel(`Spam ${r}`).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: recipient })).toBeVisible();
  await addGreenMailMailbox(page, sender, { login: sender, password: sender });
  await createCampaign(page, `Spam ${r}`);
  await chooseAudience(page, [`Spam ${r}`], [sender]);
  await openCampaignPage(page, "sequence");
  await page.getByLabel("Subject — step 1, variant A").fill("Pytanie");
  await page.getByLabel("Body — step 1, variant A").fill("Dzień dobry?");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Body — step 2, variant A").fill("Wracam do pytania.");
  await saveChanges(page);
  await sendAnyTime(page);
  await launchCampaign(page);
  const campaign = page.url().replace(/(\/campaigns\/[0-9a-f-]+).*/, "$1");
  await firstMessages(sender, [recipient]);

  const asked = header((await inbox(recipient))[0].source, "Message-ID");
  await deliverToSpam(sender, `From: ${recipient}\r\nTo: ${sender}\r\nSubject: Re: Pytanie\r\nMessage-ID: <${r}@gmail.com>\r\nIn-Reply-To: ${asked}\r\n\r\nNie, szukamy czegos innego.\r\n`);
  replyPoll();
  await page.goto(campaign);
  const replied = page.getByRole("region", { name: "Sending" }).getByText("Replied").locator("..");
  await expect(replied).toContainText("1");
  // Only looked at: it is where it was, and still new.
  expect((await folders(sender)).Spam).toBe(1);
  expect((await folders(sender, { unseen: true })).Spam).toBe(1);

  await page.goto("/inbox?kind=junk");
  const row = page.getByRole("link", { name: recipient });
  await expect(row).toContainText("From spam");
  await row.click();
  await expect(page.getByText("This message was found in the spam folder.")).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await page.getByRole("button", { name: "Not spam" }).click();
  await expect(page.getByText("This message was found in the spam folder.")).toHaveCount(0);
  await expect(page.getByLabel("Category").last()).toBeVisible();

  // A server that does not let us into the folder: said for good at the mailbox, and nothing waits for it.
  sql(`update mailbox set junk_read_at = null, junk_failed_since = now() - interval '2 hours' where email = '${sender}'`);
  await page.goto(`/mailboxes?q=${r}`);
  await page.getByRole("link", { name: sender }).click();
  await expect(page.getByText("The spam folder is not read, because the server does not allow it.")).toBeVisible();
});
