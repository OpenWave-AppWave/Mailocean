import { execFileSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { type Browser, type BrowserContextOptions, test as base, expect, type Page } from "@playwright/test";

export { expect };

export type Member = { email: string; name: string; password: string };

// Locally there is no proxy, so each browser context gets its own client address for the sign-in rate limiter.
const clientIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

export const test = base.extend({
  context: async ({ context }, provide) => {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": clientIp() });
    await provide(context);
  },
});

export async function newUserPage(browser: Browser, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext({ ...options, extraHTTPHeaders: { "x-forwarded-for": clientIp(), ...options.extraHTTPHeaders } });
  return context.newPage();
}

export const uniqueEmail = (label: string) => `${label}.${Date.now()}.${randomBytes(3).toString("hex")}@example.com`;
export const newPassword = () => `e2e-${randomBytes(15).toString("base64url")}`;

/** Seeds a member through the same CLI an operator uses (password on stdin). */
export function createMember(label: string, name = `${label[0].toUpperCase()}${label.slice(1)} ${randomBytes(2).toString("hex")}`): Member {
  const member = { email: uniqueEmail(label), name, password: newPassword() };
  execFileSync(
    "docker",
    ["compose", "exec", "-T", "web", "node", "cli.mjs", "create-member", "--email", member.email, "--name", member.name, "--password-stdin"],
    { input: `${member.password}\n`, stdio: ["pipe", "ignore", "inherit"] },
  );
  return member;
}

/** Signs in and, unless a failure is expected, waits until the app has left the sign-in page. */
export async function signIn(page: Page, member: Pick<Member, "email" | "password">, { path = "/sign-in", expectSuccess = true } = {}) {
  await page.goto(path);
  // Language-independent selectors: the same helper serves Polish and English runs.
  await page.locator("#email").fill(member.email);
  await page.locator("#password").fill(member.password);
  await page.locator('form button[type="submit"]').click();
  if (expectSuccess) await expect(page).not.toHaveURL(/\/sign-in/);
}

/** The form's own message (Next.js also renders an empty role=alert route announcer). */
export const formAlert = (page: Page) => page.locator("form").getByRole("alert");

export async function signOut(page: Page) {
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
}

/** Campaign pages save every changed form through one bar at the bottom. */
export async function saveChanges(page: Page) {
  const bar = page.getByRole("region", { name: "Save changes" });
  await bar.getByRole("button", { name: "Save", exact: true }).click();
  await expect(bar.getByText("Saved.")).toBeVisible();
}

/** Opens a step (draft) or tab of the campaign that is open now: audience, sequence, schedule, review, settings or stats. */
export async function openCampaignPage(page: Page, step: string) {
  await page.goto(page.url().replace(/(\/campaigns\/[0-9a-f-]{36}).*$/, `$1/${step}`));
}

/** Creates a draft campaign from the campaigns page; it opens on its first step (audience). */
export async function createCampaign(page: Page, name: string, product?: string) {
  await page.goto("/campaigns");
  await page.getByLabel("Campaign name").fill(name);
  if (product) await page.getByLabel("Product").selectOption({ label: product });
  await page.getByRole("button", { name: "Create campaign" }).click();
  await expect(page).toHaveURL(/\/campaigns\/[0-9a-f-]{36}\/audience$/);
  await expect(page.getByRole("heading", { name })).toBeVisible();
}

/** Picks lists and mailboxes in the audience step and saves. */
export async function chooseAudience(page: Page, lists: string[], mailboxes: string[]) {
  await openCampaignPage(page, "audience");
  const audience = page.getByRole("region", { name: "Recipients and mailboxes" });
  for (const list of lists) await audience.getByLabel(list).check();
  for (const mailbox of mailboxes) await audience.getByLabel(mailbox).check();
  await saveChanges(page);
}

/** Sends every day, all day, so ticks in tests always fall inside the window. */
export async function sendAnyTime(page: Page) {
  await openCampaignPage(page, "schedule");
  const schedule = page.getByRole("region", { name: "Schedule" });
  await schedule.getByLabel("Saturday").check();
  await schedule.getByLabel("Sunday").check();
  await schedule.getByLabel("From", { exact: true }).fill("00:00");
  await schedule.getByLabel("Until", { exact: true }).fill("23:59");
  await saveChanges(page);
}

/** Launches from the review step; the campaign then opens on its overview. */
export async function launchCampaign(page: Page) {
  await openCampaignPage(page, "review");
  await page.getByRole("region", { name: "Launch" }).getByRole("button", { name: "Launch campaign" }).click();
  await expect(page.getByRole("region", { name: "Sending" }).getByText("Active", { exact: true })).toBeVisible();
}
