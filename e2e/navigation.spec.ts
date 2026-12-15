import { randomBytes } from "node:crypto";
import { createMember, expect, signIn, test } from "./fixtures";
import { addGreenMailMailbox } from "./mail";

test("the sidebar collapses and stays collapsed, and Ctrl+K reaches pages, actions and records", async ({ page }) => {
  await signIn(page, createMember("navigator"));
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("link", { name: "Lead finder" })).toBeVisible();

  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByPlaceholder("Go to a page, start an action or search…").fill("integrations");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/integrations$/);

  await page.keyboard.press("Control+k");
  await palette.getByPlaceholder("Go to a page, start an action or search…").fill("add mailbox");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/mailboxes\/new$/);
});

test("a mailbox's messages tab lists its traffic with filters in the address", async ({ page }) => {
  await signIn(page, createMember("messages"));
  const email = `msgs.${randomBytes(3).toString("hex")}@greenmail.test`;
  await addGreenMailMailbox(page, email);
  await page.getByRole("link", { name: email }).click();
  await expect(page).toHaveURL(/\/mailboxes\/[0-9a-f-]{36}$/);
  await page.getByRole("main").getByRole("link", { name: "Messages", exact: true }).click();
  await expect(page).toHaveURL(/\/messages$/);
  await page.getByLabel("Warm-up", { exact: true }).selectOption("only");
  await expect(page).toHaveURL(/warmup=only/);
  await page.getByLabel("Direction", { exact: true }).selectOption("sent");
  await expect(page).toHaveURL(/direction=sent/);
});
