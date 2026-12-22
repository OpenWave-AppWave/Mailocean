import { createMember, expect, signIn, test } from "./fixtures";

// Paid searches are never started here: Apollo has no key locally and the Maps search would spend Apify credit.
test("the lead finder explains Apollo setup and prices a Maps search before running it", async ({ page }) => {
  await signIn(page, createMember("prospector"));
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Lead finder" }).click();
  await expect(page.getByRole("heading", { name: "Lead finder", level: 1 })).toBeVisible();
  await expect(page.getByText(/art\. 398/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connect Apollo" })).toBeVisible();

  await page.getByRole("link", { name: "Google Maps (businesses)" }).click();
  const form = page.getByRole("form", { name: "Find businesses in Google Maps" });
  const setup = page.getByRole("heading", { name: "Connect Apify" });
  await expect(form.or(setup)).toBeVisible();
  // A clean test database has no Apify key: then the page says how to add one.
  if (await setup.isVisible()) return;
  await expect(form.getByText("Maximum cost: USD 0.50 (Apify)")).toBeVisible();
  await form.getByLabel("What to search").fill("biuro rachunkowe\nsoftware house");
  await form.getByLabel("Places per phrase (up to 200)").fill("200");
  // 2 phrases × 200 places × (place + contacts + 2 filters) × 1.5
  await expect(form.getByText("Maximum cost: USD 4.80 (Apify)")).toBeVisible();
  await form.getByLabel("Find emails on their websites").uncheck();
  await expect(form.getByText("Maximum cost: USD 3.60 (Apify)")).toBeVisible();
});
