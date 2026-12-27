import { randomBytes } from "node:crypto";
import { chooseAudience, createCampaign, createMember, expect, launchCampaign, openCampaignPage, saveChanges, sendAnyTime, signIn, test } from "./fixtures";
import { addGreenMailMailbox, compose, decodedBody, inbox, sendTick, sql } from "./mail";

const personalizeTick = () => JSON.parse(compose("exec", "-T", "web", "node", "cli.mjs", "personalize-tick").trim().split("\n").at(-1) ?? "{}");

test("AI lines are generated, reviewed, edited and sent; conditions and fallbacks render per contact", async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page, createMember("personalizer"));
  const r = randomBytes(4).toString("hex");
  // Neither contact has a reachable website (Anna's does not resolve, Bartek has none), so both lines fail with
  // "nothing found" and the fallback applies.
  const anna = `anna.${r}@gmail.com`;
  const bartek = `bartek.${r}@gmail.com`;
  const sender = `ola.${r}@mo-${r}.example.test`;

  await page.goto("/contacts/lists");
  await page.getByLabel("New list").fill(`Perso ${r}`);
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: `Perso ${r}` })).toBeVisible();
  for (const [email, firstName, company, website] of [
    [anna, "Anna", `Magazyny ${r}`, `firma-${r}.example.test`],
    [bartek, "Bartek", "", ""],
  ]) {
    await page.goto("/contacts/new");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("First name").fill(firstName);
    if (company) await page.getByLabel("Company").fill(company);
    if (website) await page.getByLabel("Website").fill(website);
    await page.getByLabel(`Perso ${r}`).check();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: email })).toBeVisible();
  }
  await addGreenMailMailbox(page, sender);

  await createCampaign(page, `Perso ${r}`);
  await chooseAudience(page, [`Perso ${r}`], [sender]);
  await sendAnyTime(page);
  await openCampaignPage(page, "sequence");
  await page.getByLabel("Subject — step 1, variant A").fill("Pytanie");
  await page
    .getByLabel("Body — step 1, variant A")
    .fill("Cześć {{firstName}}. {{aiLine|Piszę z krótkim pytaniem.}}\n{{#if company}}Pozdrowienia dla {{company}}.{{else}}Pozdrawiam.{{/if}}");
  await saveChanges(page);

  // Readiness asks for lines first; the header's list links to Personalization.
  await page.getByRole("button", { name: /^Readiness/ }).click();
  await page.getByRole("menuitem", { name: /2 recipients have no AI line yet/ }).click();

  const section = page.getByRole("region", { name: "Personalization" });
  await section.getByRole("button", { name: "Generate missing lines" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("heading", { name: "Generate lines for 2 contacts?" })).toBeVisible();
  await expect(dialog.getByText("Maximum cost")).toBeVisible();
  await dialog.getByRole("button", { name: "Generate" }).click();
  await expect(section.getByText("2 lines queued.")).toBeVisible();
  await expect(section.getByText("Waiting for sources and the AI…").first()).toBeVisible();

  personalizeTick();
  personalizeTick();
  await expect(section.getByText("Nothing found about this contact: the fallback is used.")).toHaveCount(2, { timeout: 15_000 });

  await section.getByRole("button", { name: "Edit the line for Anna" }).click();
  // The rows below come up when the form closes: a double click on "Cancel" must not press what is there then.
  const second = await section.getByRole("button", { name: "Cancel" }).evaluate(async (cancel) => {
    const { x, y } = cancel.getBoundingClientRect();
    const click = (detail: number) => new MouseEvent("click", { bubbles: true, cancelable: true, detail, clientX: x + 5, clientY: y + 5 });
    const row = cancel.closest("li");
    cancel.dispatchEvent(click(1));
    while (row?.querySelector("form")) await new Promise(requestAnimationFrame);
    return row?.querySelector("button")?.dispatchEvent(click(2));
  });
  expect(second).toBe(false);
  await section.getByRole("button", { name: "Edit the line for Anna" }).press("Enter");
  await section.getByLabel("Line for Anna").fill("Widziałam, że otwieracie nowy magazyn.");
  await section.getByRole("button", { name: "Save", exact: true }).click();
  // The open textarea matches the text too: wait for the saved line itself, or the filter click races the save's reload.
  await expect(section.getByLabel("Line for Anna", { exact: true })).toHaveCount(0);
  await expect(section.getByText("Widziałam, że otwieracie nowy magazyn.")).toBeVisible();
  // A line written by hand is replaced only after a question that shows it.
  const regenerate = section.getByRole("button", { name: "Regenerate the line for Anna" });
  const question = page.getByRole("alertdialog", { name: "Replace the line written by hand?" });
  await regenerate.click();
  await expect(question).toContainText("Widziałam, że otwieracie nowy magazyn.");
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question).toHaveCount(0);
  await expect(regenerate).toBeFocused();
  await regenerate.click();
  await question.getByRole("button", { name: "Replace" }).click();
  // Until the worker finds nothing about her again.
  await expect(section.getByText(/^(Waiting for sources and the AI…|Nothing found about this contact: the fallback is used.)$/)).toHaveCount(2);
  await section.getByRole("button", { name: "Edit the line for Anna" }).click();
  await section.getByLabel("Line for Anna").fill("Widziałam, że otwieracie nowy magazyn.");
  await section.getByRole("button", { name: "Save", exact: true }).click();
  await expect(section.getByLabel("Line for Anna", { exact: true })).toHaveCount(0);
  await expect(section.getByText("Widziałam, że otwieracie nowy magazyn.")).toBeVisible();
  await section.getByRole("button", { name: "Edited" }).click();
  await expect(section.getByText("Bartek")).toHaveCount(0);

  await launchCampaign(page);
  sendTick();
  sql(`update mailbox set next_send_at = null where email = '${sender}'`);
  sendTick();
  await expect.poll(async () => (await inbox(anna)).length + (await inbox(bartek)).length).toBe(2);

  const toAnna = decodedBody((await inbox(anna))[0].source);
  expect(toAnna).toContain("Cześć Anna. Widziałam, że otwieracie nowy magazyn.");
  expect(toAnna).toContain(`Pozdrowienia dla Magazyny ${r}.`);
  const toBartek = decodedBody((await inbox(bartek))[0].source);
  expect(toBartek).toContain("Cześć Bartek. Piszę z krótkim pytaniem.");
  expect(toBartek).toContain("Pozdrawiam.");
  expect(toBartek).not.toContain("{{");
});
