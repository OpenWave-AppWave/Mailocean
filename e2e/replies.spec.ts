import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createMember, expect, signIn, test } from "./fixtures";
import { addGreenMailMailbox, deliver, header, inbox, repliesFrom, sendTick } from "./mail";

test("a reply in the thread appears in the inbox, gets answered from MailOcean and stops the sequence", async ({ page }) => {
  test.setTimeout(240_000);
  const member = createMember("replies");
  await signIn(page, member);
  const r = randomBytes(4).toString("hex");
  const recipient = `klient.${r}@gmail.com`;
  const sender = `ola.${r}@mo-${r}.example.test`;

  await page.goto("/contacts/lists");
  await page.getByLabel("New list").fill(`Odp ${r}`);
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: `Odp ${r}` })).toBeVisible();
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(recipient);
  await page.getByLabel("First name").fill(`Kamil${r}`);
  await page.getByLabel("Company").fill("Klient sp. z o.o.");
  await page.getByLabel(`Odp ${r}`).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: recipient })).toBeVisible();
  await addGreenMailMailbox(page, sender);

  await page.goto("/campaigns");
  await page.getByLabel("Campaign name").fill(`Odp ${r}`);
  await page.getByRole("button", { name: "Create campaign" }).click();
  await expect(page.getByRole("heading", { name: `Odp ${r}` })).toBeVisible();
  await page.getByLabel("Subject — step 1, variant A").fill("Pytanie {{firstName}}");
  await page.getByLabel("Body — step 1, variant A").fill("Dzień dobry, czy rozmawiamy?");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Send after (days) — step 2").fill("0");
  await page.getByLabel("Body — step 2, variant A").fill("Przypominam się.");
  await page.getByRole("button", { name: "Save sequence" }).click();
  await expect(page.getByRole("region", { name: "Sequence" }).getByText("Saved.")).toBeVisible();
  const audience = page.getByRole("region", { name: "Recipients and mailboxes" });
  await audience.getByLabel(`Odp ${r}`).check();
  await audience.getByLabel(sender).check();
  await audience.getByRole("button", { name: "Save" }).click();
  await expect(audience.getByText("Saved.")).toBeVisible();
  const schedule = page.getByRole("region", { name: "Schedule" });
  await schedule.getByLabel("Saturday").check();
  await schedule.getByLabel("Sunday").check();
  await schedule.getByLabel("From", { exact: true }).fill("00:00");
  await schedule.getByLabel("Until", { exact: true }).fill("23:59");
  await schedule.getByRole("button", { name: "Save" }).click();
  await expect(schedule.getByText("Saved.")).toBeVisible();
  await page.getByRole("button", { name: "Launch campaign" }).click();
  await expect(page.getByRole("region", { name: "Sending" }).getByText("Active", { exact: true })).toBeVisible();

  sendTick();
  await expect.poll(async () => (await inbox(recipient)).length).toBe(1);
  const [first] = await inbox(recipient);
  const firstId = header(first.source, "Message-ID") ?? "";

  // The contact answers from their mail client; GreenMail delivers it to the mailbox's login account.
  await deliver({
    from: { name: `Kamil${r}`, address: recipient },
    to: "jan@example.test",
    subject: `Re: ${first.subject}`,
    inReplyTo: firstId,
    references: [firstId],
    text: `Tak, zadzwońmy w czwartek o 10.\n\nW dniu 11.12.2026 Ola Sprzedaż <${sender}> pisze:\n> Dzień dobry, czy rozmawiamy?`,
  });
  // The local database also holds DB-test mailboxes with unresolvable hosts, which make each poll slow.
  await expect.poll(() => repliesFrom(recipient), { timeout: 90_000 }).toBeGreaterThanOrEqual(1);

  await page.goto("/inbox");
  const row = page.getByRole("link", { name: new RegExp(`Kamil${r}`) });
  await expect(row).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: /Replies/ })).toContainText(/\d/);
  await row.click();
  await expect(page.getByRole("region", { name: "Conversation" }).getByRole("listitem")).toHaveCount(2);
  await expect(page.getByText("Tak, zadzwońmy w czwartek o 10.")).toBeVisible();

  await page.getByLabel("Category").selectOption("meeting");
  await expect(page.getByLabel("Lead status")).toHaveValue("new");

  // Answer from MailOcean: same mailbox, same thread; sending marks the reply handled.
  await expect(page.getByRole("region", { name: "Reply" })).toContainText(`From ${sender} to ${recipient}`);
  await page.getByLabel("Your answer").fill("Dziękuję! Zadzwonię w czwartek o 10.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("region", { name: "Reply" }).getByRole("status")).toContainText("Sent.");
  await expect(page.getByRole("button", { name: "Move back to unhandled" })).toBeVisible();
  await expect(page.getByLabel("Lead status")).toHaveValue("in_progress");
  const conversation = page.getByRole("region", { name: "Conversation" });
  await expect(conversation.getByRole("listitem")).toHaveCount(3);
  await expect(conversation.getByText(`Us · ${member.name}`)).toBeVisible();
  await expect.poll(async () => (await inbox(recipient)).length).toBe(2);
  const answer = (await inbox(recipient))[1];
  expect(answer.subject).toBe(`Re: ${first.subject}`);
  const answerId = header(answer.source, "Message-ID") ?? "";
  expect(header(answer.source, "References")).toContain(firstId);

  // The contact writes back to our answer: it joins the same conversation.
  await deliver({
    from: { name: `Kamil${r}`, address: recipient },
    to: "jan@example.test",
    subject: `Re: ${first.subject}`,
    inReplyTo: answerId,
    references: [firstId, answerId],
    text: "Super, do usłyszenia.",
  });
  await expect.poll(() => repliesFrom(recipient), { timeout: 90_000 }).toBeGreaterThanOrEqual(2);
  await page.reload();
  await expect(conversation.getByRole("listitem")).toHaveCount(4);
  await expect(conversation.getByText("Super, do usłyszenia.")).toBeVisible();

  // The answer moved the lead on: it sits in "In progress" on the pipeline.
  await page.goto("/crm");
  await expect(page.getByRole("region", { name: /^In progress/ }).getByRole("link", { name: `Kamil${r}` })).toBeVisible();

  // The sequence stopped: the follow-up never goes out.
  sendTick();
  sendTick();
  expect(await inbox(recipient)).toHaveLength(2);
  await page.goto("/campaigns");
  await page.getByRole("link", { name: `Odp ${r}` }).click();
  await expect(page.getByRole("region", { name: "Sending" }).getByText("Replied").locator("..")).toContainText("1");

  // Statistics: the campaign's tab (variant, funnel, CSV) and the dashboard's campaign table.
  const campaignId = page.url().split("/").at(-1) ?? "";
  await page.getByRole("link", { name: "Statistics", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/campaigns/${campaignId}/stats`));
  const results = page.getByRole("region", { name: "Steps and A/B variants" });
  await expect(results.getByRole("row", { name: /Step 1 · A/ })).toContainText("100%");
  const totals = page.getByRole("region", { name: "Period summary" });
  await expect(totals.getByText("Replies", { exact: true }).locator("..")).toContainText("1");
  await expect(totals.getByText("Positive", { exact: true }).locator("..")).toContainText("1");
  await expect(page.getByRole("region", { name: "Funnel" }).getByText("Replied").locator("..")).toContainText("1");
  const download = page.waitForEvent("download");
  await results.getByRole("link", { name: "CSV" }).click();
  const csv = await (await download).path();
  expect(readFileSync(csv, "utf8")).toMatch(/^\uFEFF"Step";"Variant";"Sent";"Replies";"Positive";"Winner"\r\n"1";"A";"1";"1";"1";"0"/);
  await page.goto("/");
  await page.getByLabel("Period", { exact: true }).selectOption("7");
  await expect(page).toHaveURL(/days=7/);
  await expect(page.getByRole("region", { name: "Campaigns" }).getByRole("row", { name: new RegExp(`Odp ${r}`) })).toContainText("100%");
});
