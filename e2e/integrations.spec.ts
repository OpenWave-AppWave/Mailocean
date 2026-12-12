import { createMember, expect, signIn, test } from "./fixtures";

test("the integrations page explains how to connect HubSpot when no key is set", async ({ page }) => {
  await signIn(page, createMember("integrator"));
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Integrations" }).click();
  await expect(page.getByRole("heading", { name: "Integrations", level: 1 })).toBeVisible();
  const hubspot = page.getByRole("region", { name: "HubSpot" });
  await expect(hubspot.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(hubspot.getByText(/set it as HUBSPOT_TOKEN on the server/)).toBeVisible();
  await expect(hubspot.getByRole("button", { name: "Sync now" })).toHaveCount(0);
});
