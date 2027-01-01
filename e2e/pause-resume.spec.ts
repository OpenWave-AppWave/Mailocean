import { randomBytes } from "node:crypto";
import { chooseAudience, createCampaign, createMember, expect, launchCampaign, openCampaignPage, saveChanges, sendAnyTime, signIn, test } from "./fixtures";
import { addGreenMailMailbox, inbox, sendTick, sql } from "./mail";

test("a pause stays a pause: neither a second click, a second Enter nor another tab sets the sending going again", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, createMember("pauser"));
  const r = randomBytes(4).toString("hex");
  const recipient = `stop.${r}@gmail.com`;
  const sender = `ola.${r}@mo-${r}.example.test`;
  await page.goto("/contacts/lists");
  await page.getByLabel("New list").fill(`Pause ${r}`);
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: `Pause ${r}` })).toBeVisible();
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(recipient);
  await page.getByLabel(`Pause ${r}`).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: recipient })).toBeVisible();
  await addGreenMailMailbox(page, sender);
  await createCampaign(page, `Pause ${r}`);
  await chooseAudience(page, [`Pause ${r}`], [sender]);
  await openCampaignPage(page, "sequence");
  await page.getByLabel("Subject — step 1, variant A").fill("A question");
  await page.getByLabel("Body — step 1, variant A").fill("Hello.");
  await saveChanges(page);
  await sendAnyTime(page);
  await launchCampaign(page);

  // The recipient's account appears with the first message, so what did not go is counted here.
  const sentToThem = () => sql(`select id from sent_message where contact_id = (select id from contact where email = '${recipient}')`);
  const header = page.locator("[data-campaign-header]");
  const [pause, resume] = [header.getByRole("button", { name: "Pause", exact: true }), header.getByRole("button", { name: "Resume", exact: true })];
  const question = page.getByRole("alertdialog");
  const confirm = question.getByRole("button", { name: "Resume" });
  const resumed = async () => {
    await resume.click();
    await confirm.click();
    await expect(resume).toHaveCount(0);
    await expect(header.getByText("Active", { exact: true })).toBeVisible();
  };

  // Twice at once, and once more in the same place when the answer is there.
  const box = (await pause.boundingBox()) as { x: number; y: number; width: number; height: number };
  const spot = [box.x + box.width / 2, box.y + box.height / 2] as const;
  await page.mouse.dblclick(...spot);
  await expect(resume).toBeVisible();
  await page.mouse.click(...spot);
  await expect(question).toHaveCount(0);
  await expect(header.getByText("Paused", { exact: true })).toBeVisible();
  sendTick();
  expect(sentToThem()).toContain("(0 rows)");

  // The question says who waits and from when, and Enter answers it with "no".
  await resume.click();
  await expect(question).toContainText(`Resume the campaign “Pause ${r}”?`);
  await expect(question).toContainText("1 person is waiting for a message. The first messages leave at once.");
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question).toHaveCount(0);
  await expect(header.getByText("Paused", { exact: true })).toBeVisible();
  // While it is resumed for a moment, a tick of another test must not send from here.
  sql(`update mailbox set next_send_at = now() + interval '1 hour' where email = '${sender}'`);
  await resumed();

  // Enter twice on "Pause", then a third one on what is there after the answer.
  await pause.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(resume).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(question).toHaveCount(0);
  await expect(header.getByText("Paused", { exact: true })).toBeVisible();

  // Two tabs: this one asks, the other one still shows a running campaign and pauses it.
  await resumed();
  const other = await page.context().newPage();
  await other.goto(page.url());
  await pause.click();
  await resume.click();
  await expect(question).toContainText("1 person is waiting");
  await other.locator("[data-campaign-header]").getByRole("button", { name: "Pause", exact: true }).click();
  await expect(other.locator("[data-campaign-header]").getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  await confirm.click();
  await expect(question.getByRole("alert")).toContainText("Somebody changed this meanwhile");
  await expect(confirm).toBeDisabled();
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(header.getByText("Paused", { exact: true })).toBeVisible();
  sql(`update mailbox set next_send_at = null where email = '${sender}'`);
  sendTick();
  expect(sentToThem()).toContain("(0 rows)");

  // Asked again it knows the newest pause.
  await resumed();
  sendTick();
  await expect.poll(async () => (await inbox(recipient)).length).toBe(1);
});
