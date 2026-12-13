import { randomBytes } from "node:crypto";
import { createMember, expect, signIn, test } from "./fixtures";

test("a lead moves through the pipeline with an owner, value, task, note and history", async ({ page }) => {
  const member = createMember("crm");
  await signIn(page, member);
  const r = randomBytes(4).toString("hex");
  const email = `lead.${r}@firma-${r}.example`;
  const name = `Lead${r}`;

  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("First name").fill(name);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: email })).toBeVisible();

  const lead = page.getByRole("region", { name: "Lead", exact: true });
  await lead.getByLabel("Stage").selectOption("new");
  await lead.getByLabel("Owner").selectOption({ label: member.name });
  await lead.getByLabel("Value (PLN)").fill("15000");
  await lead.getByRole("button", { name: "Save lead" }).click();
  await expect(lead.getByText("Saved.")).toBeVisible();

  await lead.getByLabel("New task").fill("Zadzwonić z ofertą");
  await lead.getByRole("button", { name: "Add task" }).click();
  await expect(lead.getByRole("checkbox", { name: "Done: Zadzwonić z ofertą" })).toBeVisible();
  await lead.getByLabel("New note", { exact: true }).fill("Interesuje ich pakiet roczny.");
  await lead.getByRole("button", { name: "Add note" }).click();
  await expect(lead.getByText("Interesuje ich pakiet roczny.")).toBeVisible();

  // A task due today shows on the CRM nav item.
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("link", { name: /CRM/ })).toContainText(/\d/);

  await page.goto("/crm?owner=me");
  const newColumn = page.getByRole("region", { name: /^New/ });
  const card = newColumn.getByRole("listitem").filter({ hasText: name });
  await expect(card).toContainText("15,000");
  await card.dragTo(page.getByRole("region", { name: /^Meeting/ }));
  const meeting = page.getByRole("region", { name: /^Meeting/ });
  await expect(meeting.getByRole("link", { name })).toBeVisible();
  // The move shows at once (optimistic); reload until the server has it too.
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("region", { name: /^Meeting/ }).getByRole("link", { name })).toBeVisible({ timeout: 1000 });
  }).toPass();
  // The keyboard path: the card's own stage select.
  await page.getByRole("region", { name: /^Meeting/ }).getByLabel(`Stage: ${name}`).selectOption("proposal");
  await expect(page.getByRole("region", { name: /^Proposal/ }).getByRole("link", { name })).toBeVisible();

  await page.goto("/crm/tasks");
  const todayGroup = page.getByRole("region", { name: /^Today/ });
  await todayGroup.getByRole("checkbox", { name: "Done: Zadzwonić z ofertą" }).check();
  await expect(page.getByText("Zadzwonić z ofertą")).toHaveCount(0);

  await page.getByRole("link", { name: "Pipeline" }).click();
  await page.getByRole("link", { name }).click();
  const activity = page.getByRole("region", { name: "Activity" });
  await expect(activity.getByText("Stage: Proposal")).toBeVisible();
  await expect(activity.getByText("Stage: Meeting")).toBeVisible();
  await expect(activity.getByText("Task done", { exact: false })).toBeVisible();
});
