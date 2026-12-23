import type { Page } from "@playwright/test";
import { createMember, expect, newPassword, newUserPage, signIn, test, uniqueEmail } from "./fixtures";
import { decodedBody, inbox, sql } from "./mail";

// GreenMail (compose.dev.yaml) stands in for the transactional SMTP service; INSECURE_MAIL_TEST_HOSTS lets
// its private address, port 3465 and self-signed certificate through.
test("a member who forgot the password gets a one-time link over the system SMTP server", async ({ page, browser }) => {
  sql("delete from app_setting where name = 'system_smtp'");
  const admin = createMember("smtp-admin");
  await signIn(page, admin);
  await page.goto("/integrations");
  const smtp = page.getByRole("region", { name: "System mail (SMTP)" });
  await smtp.getByLabel("SMTP server").fill("greenmail");
  await smtp.getByLabel("Port").fill("3465");
  await smtp.getByLabel("Login").fill("jan");
  await smtp.getByLabel("Password", { exact: true }).fill("wrong-password-123");
  await smtp.getByLabel("Your MailOcean password").fill(admin.password);
  await smtp.getByLabel("Sender address").fill("no-reply@mailocean.test");
  await smtp.getByRole("button", { name: "Test and save" }).click();
  await expect(smtp.getByText(/^Not saved: wrong login or password/)).toBeVisible();
  await smtp.getByLabel("Password", { exact: true }).fill("greenmail-pass-123");
  await smtp.getByLabel("Your MailOcean password").fill(admin.password);
  await smtp.getByRole("button", { name: "Test and save" }).click();
  await expect(smtp.getByText("Set up", { exact: true })).toBeVisible();
  await expect(smtp.getByText("greenmail:3465")).toBeVisible();
  await expect(smtp.locator("input")).toHaveCount(0);

  // With system mail set up, invites go out by email too.
  const invitee = `invitee.${Date.now()}@example.com`;
  await page.goto("/team");
  await page.getByLabel("Email").fill(invitee);
  await page.getByLabel("Your MailOcean password").fill(admin.password);
  await page.getByRole("button", { name: "Send invite" }).click();
  await expect(page.getByText(`Invite emailed to ${invitee}.`)).toBeVisible();
  const inviteMail = async () => (await inbox(invitee).catch(() => [])).find((m) => /invited you to MailOcean$/.test(m.subject));
  await expect.poll(async () => Boolean(await inviteMail()), { timeout: 30_000 }).toBe(true);
  const invited = decodedBody((await inviteMail())!.source).match(/\/invite\/[A-Za-z0-9_-]{40,}/)?.[0];
  expect(invited).toBeTruthy();
  expect((await inviteMail())!.source).toMatch(/Content-Type: text\/html/i);
  const guest = await newUserPage(browser);
  await guest.goto(invited!);
  await expect(guest.getByRole("heading", { name: "Join MailOcean" })).toBeVisible();

  const forgetful = createMember("forgetful");
  const visitor = await newUserPage(browser);
  await visitor.goto("/sign-in");
  await visitor.getByRole("link", { name: "Forgot your password?" }).click();
  await expect(visitor.getByRole("heading", { name: "Reset password" })).toBeVisible();

  // An unknown address gets the same answer and no mail.
  const stranger = `stranger.${Date.now()}@example.com`;
  await visitor.getByLabel("Email").fill(stranger);
  await visitor.getByRole("button", { name: "Send link" }).click();
  const sent = visitor.getByText(/If this address belongs to a MailOcean account, a link is on its way/);
  await expect(sent).toBeVisible();

  await visitor.goto("/forgot-password");
  await visitor.getByLabel("Email").fill(forgetful.email.toUpperCase());
  await visitor.getByRole("button", { name: "Send link" }).click();
  await expect(sent).toBeVisible();

  // GreenMail creates the recipient's account on delivery; until then the IMAP login fails.
  const resetMail = async () => (await inbox(forgetful.email).catch(() => [])).find((m) => m.subject === "Reset your MailOcean password");
  await expect.poll(async () => Boolean(await resetMail()), { timeout: 30_000 }).toBe(true);
  const mail = (await resetMail())!;
  expect(mail.source).toMatch(/^From: MailOcean <no-reply@mailocean\.test>/im);
  const link = decodedBody(mail.source).match(/\/reset-password\/[A-Za-z0-9_-]{40,}/)?.[0];
  expect(link).toBeTruthy();
  expect(await inbox(stranger).catch(() => [])).toEqual([]);

  await visitor.goto(link!);
  await expect(visitor.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  await expect(visitor.getByLabel("Email")).toHaveValue(forgetful.email);
  const fresh = newPassword();
  await visitor.getByLabel("New password", { exact: true }).fill(fresh);
  await visitor.getByLabel("Repeat new password").fill(`${fresh}x`);
  await visitor.getByRole("button", { name: "Save and sign in" }).click();
  await expect(visitor.locator("form").getByRole("alert")).toHaveText("The passwords do not match.");
  await visitor.getByLabel("Repeat new password").fill(fresh);
  await visitor.getByRole("button", { name: "Save and sign in" }).click();
  await expect(visitor).not.toHaveURL(/reset-password|sign-in/);

  // The link works once; the old password no longer does.
  await visitor.goto(link!);
  await expect(visitor.getByRole("heading", { name: "Link no longer valid" })).toBeVisible();
  const other = await newUserPage(browser);
  await signIn(other, forgetful, { expectSuccess: false });
  await expect(other.locator("form").getByRole("alert")).toHaveText("Invalid email or password.");
  await signIn(other, { email: forgetful.email, password: fresh });
});

// In this file, because the application has one such server: the tests of a file run one after another.
test("the mail server stops with the password of whoever set it, until somebody confirms it", async ({ page, browser }) => {
  test.setTimeout(90_000);
  sql("delete from app_setting where name = 'system_smtp'");
  const [setter, other] = [createMember("setter"), createMember("other")];
  await signIn(page, setter);
  await page.goto("/integrations");
  const smtp = page.getByRole("region", { name: "System mail (SMTP)" });
  const save = async (from: string) => {
    const change = smtp.getByRole("button", { name: "Change: System mail (SMTP)" });
    if (await change.isVisible()) await change.click();
    await smtp.getByLabel("SMTP server").fill("greenmail");
    await smtp.getByLabel("Port").fill("3465");
    await smtp.getByLabel("Login").fill("jan");
    await smtp.getByLabel("Password", { exact: true }).fill("greenmail-pass-123");
    await smtp.getByLabel("Sender address").fill(from);
    await smtp.getByLabel("Your MailOcean password").fill(setter.password);
    await smtp.getByRole("button", { name: "Test and save" }).click();
    await expect(smtp.getByText(`<${from}>`)).toBeVisible({ timeout: 40_000 });
    await expect(change).toBeVisible();
  };
  await save("no-reply@mailocean.test");
  await expect(smtp.getByText("Set up", { exact: true })).toBeVisible();
  // Another sender: the team hears of it through the server it had, in Polish until a member chooses a language.
  await save("elsewhere@mailocean.test");
  await expect.poll(async () => (await inbox(other.email).catch(() => [])).map((m) => m.subject), { timeout: 30_000 }).toContain("MailOcean: zmienił się serwer poczty systemowej");
  await save("no-reply@mailocean.test");

  await page.goto("/account");
  const chosen = newPassword();
  await page.getByLabel("Current password").fill(setter.password);
  await page.getByLabel("New password", { exact: true }).fill(chosen);
  await page.getByLabel("Repeat new password").fill(chosen);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Password changed. Your other sessions and open invites have ended.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Confirm it in Integrations" })).toBeVisible();

  const visitor = await newUserPage(browser);
  await visitor.goto("/sign-in");
  await expect(visitor.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Forgot your password?" })).toHaveCount(0);

  const teammate = await newUserPage(browser);
  await signIn(teammate, other);
  await teammate.goto("/");
  await teammate.getByRole("link", { name: "System mail is stopped: confirm the server" }).click();
  const theirs = teammate.getByRole("region", { name: "System mail (SMTP)" });
  await expect(theirs.getByText("To confirm", { exact: true })).toBeVisible();
  const own = theirs.getByLabel("Your MailOcean password").first();
  await own.fill("not-the-right-one");
  await theirs.getByRole("button", { name: "Confirm the server" }).click();
  await expect(theirs.getByText("The current password is wrong.")).toBeVisible();
  await own.fill(other.password);
  await theirs.getByRole("button", { name: "Confirm the server" }).click();
  await expect(theirs.getByText("Set up", { exact: true })).toBeVisible();

  await visitor.goto("/sign-in");
  await expect(visitor.getByRole("link", { name: "Forgot your password?" })).toBeVisible();
});

// Here, so that they never run next to the tests above: another mail server ends every open invite.
async function createInvite(page: Page, email: string, password: string) {
  await page.goto("/team");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Your MailOcean password").fill(password);
  await page.getByRole("button", { name: /^(Create link|Send invite)$/ }).click();
  const link = page.getByRole("textbox", { name: `Invite link for ${email}` });
  await expect(link).toBeVisible();
  return link.inputValue();
}

test("an invite creates exactly one account and signs the invitee in", async ({ page, browser }) => {
  const owner = createMember("inviter");
  await signIn(page, owner);
  const email = uniqueEmail("invitee");
  const link = await createInvite(page, email, owner.password);

  const invitee = await newUserPage(browser);
  await invitee.goto(link);
  await expect(invitee.getByLabel("Email")).toHaveValue(email);
  await invitee.getByLabel("Full name").fill("Jan Invitee");
  await invitee.getByLabel("Password", { exact: true }).fill(newPassword());
  await invitee.getByRole("button", { name: "Create account" }).click();
  await expect(invitee.getByRole("heading", { name: "Hi, Jan Invitee" })).toBeVisible();

  const stranger = await newUserPage(browser);
  await stranger.goto(link);
  await expect(stranger.getByRole("heading", { name: "Invite no longer valid" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("cell", { name: "Invite accepted" }).first()).toBeVisible();
});

test("duplicate and existing-member invites are refused", async ({ page }) => {
  const owner = createMember("dupinviter");
  await signIn(page, owner);
  const email = uniqueEmail("dup");
  await createInvite(page, email, owner.password);
  await page.getByLabel("Email").fill(uniqueEmail("wrong"));
  await page.getByLabel("Your MailOcean password").fill("not-the-right-one");
  await page.getByRole("button", { name: /^(Create link|Send invite)$/ }).click();
  await expect(page.getByText("The current password is wrong.")).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Your MailOcean password").fill(owner.password);
  await page.getByRole("button", { name: /^(Create link|Send invite)$/ }).click();
  await expect(page.getByText("There is already an open invite for this address.")).toBeVisible();

  await page.getByLabel("Email").fill(owner.email);
  await page.getByLabel("Your MailOcean password").fill(owner.password);
  await page.getByRole("button", { name: /^(Create link|Send invite)$/ }).click();
  await expect(page.getByText("This person already has an account.")).toBeVisible();
});

test("a revoked invite no longer works", async ({ page, browser }) => {
  const owner = createMember("revoker");
  await signIn(page, owner);
  const email = uniqueEmail("revoked");
  const link = await createInvite(page, email, owner.password);
  await page.reload();
  await page.getByRole("button", { name: `Revoke invite for ${email}` }).click();
  await expect(page.getByRole("button", { name: `Revoke invite for ${email}` })).toHaveCount(0);

  const invitee = await newUserPage(browser);
  await invitee.goto(link);
  await expect(invitee.getByRole("heading", { name: "Invite no longer valid" })).toBeVisible();
});
