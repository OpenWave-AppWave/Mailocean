import { createMember, expect, signIn, test } from "./fixtures";

test("a member makes an API key, uses it, and revokes it", async ({ page, request }) => {
  await signIn(page, createMember("keymaker"));
  await page.goto("/integrations#api");
  const section = page.getByRole("region", { name: "API", exact: true });
  const name = `Report ${Date.now()}`;
  await section.getByLabel("Name").fill(name);
  // A reply's text is personal data: choosing it brings the personal data permission, dropping that one removes it.
  await section.getByLabel("Text of replies").check();
  await expect(section.getByLabel("Personal data")).toBeChecked();
  await section.getByLabel("Personal data").uncheck();
  await expect(section.getByLabel("Text of replies")).not.toBeChecked();
  await section.getByRole("button", { name: "Create key" }).click();
  const field = section.getByLabel("New API key");
  await expect(field).toHaveValue(/^ocn_mailocean_/);
  const headers = { Authorization: `Bearer ${await field.inputValue()}` };

  const answer = await request.get("/api/v1/members", { headers });
  expect(answer.status()).toBe(200);
  expect(JSON.stringify(await answer.json())).not.toContain("Keymaker");
  expect((await request.get("/api/v1/members")).status()).toBe(401);

  await page.reload();
  await expect(section.getByText(name)).toBeVisible();
  await expect(page.getByText("ocn_mailocean_")).toHaveCount(0);
  await page.goto("/account");
  await expect(page.getByText("Working API keys you made: 1.")).toBeVisible();
  await page.getByRole("link", { name: "Check the keys" }).click();

  await section.getByRole("button", { name: `Revoke key ${name}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke key" }).click();
  await expect(section.getByText(name)).toHaveCount(0);
  expect((await request.get("/api/v1/members", { headers })).status()).toBe(401);
});
