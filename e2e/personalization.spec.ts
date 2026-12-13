import { randomBytes } from "node:crypto";
import { createMember, expect, signIn, test } from "./fixtures";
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

  await page.goto("/campaigns");
  await page.getByLabel("Campaign name").fill(`Perso ${r}`);
  await page.getByRole("button", { name: "Create campaign" }).click();
  await expect(page.getByRole("heading", { name: `Perso ${r}` })).toBeVisible();
  await page.getByLabel("Subject — step 1, variant A").fill("Pytanie");
  await page
    .getByLabel("Body — step 1, variant A")
    .fill("Cześć {{firstName}}. {{aiLine|Piszę z krótkim pytaniem.}}\n{{#if company}}Pozdrowienia dla {{company}}.{{else}}Pozdrawiam.{{/if}}");
  await page.getByRole("button", { name: "Save sequence" }).click();
  await expect(page.getByRole("region", { name: "Sequence" }).getByText("Saved.")).toBeVisible();
  const audience = page.getByRole("region", { name: "Recipients and mailboxes" });
  await audience.getByLabel(`Perso ${r}`).check();
  await audience.getByLabel(sender).check();
  await audience.getByRole("button", { name: "Save" }).click();
  await expect(audience.getByText("Saved.")).toBeVisible();
  const schedule = page.getByRole("region", { name: "Schedule" });
  for (const day of ["Saturday", "Sunday"]) await schedule.getByLabel(day).check();
  await schedule.getByLabel("From", { exact: true }).fill("00:00");
  await schedule.getByLabel("Until", { exact: true }).fill("23:59");
  await schedule.getByRole("button", { name: "Save" }).click();
  await expect(schedule.getByText("Saved.")).toBeVisible();

  // Readiness asks for lines first.
  await expect(page.getByRole("region", { name: "Readiness" }).getByText("2 recipients have no AI line yet")).toBeVisible();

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
  await section.getByLabel("Line for Anna").fill("Widziałam, że otwieracie nowy magazyn.");
  await section.getByRole("button", { name: "Save", exact: true }).click();
  await expect(section.getByText("Widziałam, że otwieracie nowy magazyn.")).toBeVisible();
  await section.getByRole("button", { name: "Edited" }).click();
  await expect(section.getByText("Bartek")).toHaveCount(0);

  await page.reload();
  await page.getByRole("button", { name: "Launch campaign" }).click();
  await expect(page.getByRole("region", { name: "Sending" }).getByText("Active", { exact: true })).toBeVisible();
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
