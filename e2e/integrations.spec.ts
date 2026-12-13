import { createMember, expect, signIn, test } from "./fixtures";

test("the integrations page explains how to connect HubSpot when no key is set", async ({ page }) => {
  await signIn(page, createMember("integrator"));
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Integrations" }).click();
  await expect(page.getByRole("heading", { name: "Integrations", level: 1 })).toBeVisible();
  const hubspot = page.getByRole("region", { name: "HubSpot" });
  await expect(hubspot.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(hubspot.getByText(/add it above under API keys/)).toBeVisible();
  await expect(hubspot.getByRole("button", { name: "Sync now" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "AI model" }).getByText(/^In use: /)).toBeVisible();
});

test("an API key is checked, saved without being shown, and removed from the panel", async ({ page }) => {
  await signIn(page, createMember("keyholder"));
  await page.goto("/integrations");
  const keys = page.getByRole("region", { name: "API keys" });
  // Spamhaus keys are checked by shape only, so no provider is called from the test.
  const card = keys.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Spamhaus DQS" }) });
  await expect(card.getByText("Not set")).toBeVisible();
  await card.getByLabel("New Spamhaus DQS key").fill("not-a-dqs-key!");
  await card.getByRole("button", { name: "Save and verify" }).click();
  await expect(card.getByText("Spamhaus DQS refused this key.")).toBeVisible();

  const key = "e2ekeyabcdefghijklmnopwxyz"; // gitleaks:allow (made-up test key)
  await card.getByLabel("New Spamhaus DQS key").fill(key);
  await card.getByRole("button", { name: "Save and verify" }).click();
  await expect(card.getByText("Saved and verified.")).toBeVisible();
  await expect(card.getByText("Saved in the panel: ••••wxyz")).toBeVisible();
  await expect(card.getByLabel("New Spamhaus DQS key")).toHaveValue("");
  await expect(page.getByText(key)).toHaveCount(0);

  await card.getByRole("button", { name: "Remove from the panel" }).click();
  await expect(card.getByText("Not set")).toBeVisible();
});
