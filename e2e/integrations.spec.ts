import { createMember, expect, signIn, test } from "./fixtures";

test("the integrations page opens from the navigation and shows the AI model in use", async ({ page }) => {
  await signIn(page, createMember("integrator"));
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Integrations" }).click();
  await expect(page.getByRole("heading", { name: "Integrations", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "AI model" }).getByText(/^In use: /)).toBeVisible();
});

test("an API key is checked, saved without being shown, and removed from the panel", async ({ page }) => {
  const member = createMember("keyholder");
  await signIn(page, member);
  await page.goto("/integrations");
  const keys = page.getByRole("main");
  // Spamhaus keys are checked by shape only, so no provider is called from the test.
  const card = keys.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Spamhaus DQS" }) });
  await expect(card.getByText("Not set")).toBeVisible();
  await card.getByLabel("New Spamhaus DQS key").fill("not-a-dqs-key!");
  await card.getByLabel("Your MailOcean password").fill(member.password);
  await card.getByRole("button", { name: "Save and verify" }).click();
  await expect(card.getByText("Spamhaus DQS refused this key.")).toBeVisible();

  const key = "e2ekeyabcdefghijklmnopwxyz"; // gitleaks:allow (made-up test key)
  await card.getByLabel("New Spamhaus DQS key").fill(key);
  await card.getByLabel("Your MailOcean password").fill(member.password);
  await card.getByRole("button", { name: "Save and verify" }).click();
  await expect(card.getByText("Saved in the panel: ••••wxyz")).toBeVisible();
  // Saved: no field at all, the member's own password included, until "Change"; the focus follows.
  await expect(card.getByRole("textbox")).toHaveCount(0);
  await expect(card.locator("input")).toHaveCount(0);
  await expect(page.getByText(key)).toHaveCount(0);
  const change = card.getByRole("button", { name: "Change: Spamhaus DQS" });
  await expect(change).toBeFocused();
  await change.press("Enter");
  const field = card.getByLabel("New Spamhaus DQS key");
  await expect(field).toBeFocused();
  await expect(card.getByLabel("Your MailOcean password")).toBeVisible();
  await field.fill("typed-and-not-saved");
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(change).toBeFocused();
  await change.click();
  await expect(field).toHaveValue("");
  await card.getByRole("button", { name: "Cancel" }).click();

  await card.getByRole("button", { name: "Remove: Spamhaus DQS" }).click();
  const question = page.getByRole("alertdialog");
  await expect(question).toContainText("Domain health no longer checks");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(card.getByText("Saved in the panel: ••••wxyz")).toBeVisible();
  await card.getByRole("button", { name: "Remove: Spamhaus DQS" }).click();
  await question.getByRole("button", { name: "Remove key" }).click();
  await expect(card.getByText("Not set")).toBeVisible();
  await expect(field).toBeVisible();
});
