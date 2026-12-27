import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { createMember, expect, signIn, test } from "./fixtures";
import { sql } from "./mail";

// GreenMail (compose.dev.yaml): login "jan", implicit TLS on 3465 (SMTP) and 3993 (IMAP), self-signed.
const GREENMAIL = { username: "jan", password: "greenmail-pass-123", smtpHost: "greenmail", smtpPort: "3465", imapHost: "greenmail", imapPort: "3993" };
const address = () => `e2e.${randomBytes(4).toString("hex")}@mo-${randomBytes(3).toString("hex")}.example.test`;

async function startAdding(page: Page, email: string) {
  await page.goto("/mailboxes/new");
  await page.getByLabel("Mailbox address").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
}

async function fillSettings(page: Page, overrides: Partial<typeof GREENMAIL> = {}) {
  const s = { ...GREENMAIL, ...overrides };
  await page.getByLabel("Sender name").fill("E2E Sender");
  await page.getByLabel("Login").fill(s.username);
  await page.getByLabel("Password", { exact: true }).fill(s.password);
  await page.getByLabel("SMTP server").fill(s.smtpHost);
  await page.getByLabel("SMTP port").fill(s.smtpPort);
  await page.getByLabel("IMAP server").fill(s.imapHost);
  await page.getByLabel("IMAP port").fill(s.imapPort);
}

const formAlert = (page: Page) => page.locator("form").getByRole("alert");

test("a mailbox is stored only after both logins succeed", async ({ page }) => {
  await signIn(page, createMember("mailboxes"));
  const email = address();
  await startAdding(page, email);
  await expect(page.getByText("No servers could be detected")).toBeVisible();

  await fillSettings(page, { password: "wrong-password" });
  await page.getByRole("button", { name: "Test and save" }).click();
  await expect(formAlert(page)).toContainText("wrong login or password");

  await page.getByLabel("Password", { exact: true }).fill(GREENMAIL.password);
  await page.getByRole("button", { name: "Test and save" }).click();
  await expect(page).toHaveURL(/\/mailboxes$/);
  const row = page.getByRole("row", { name: new RegExp(email.replace(".", "\\.")) });
  await expect(row.getByText("Working")).toBeVisible();
  await expect(row.getByText("0 / 10")).toBeVisible();
});

test("internal hosts, disallowed ports and Microsoft mailboxes are refused", async ({ page }) => {
  await signIn(page, createMember("mailguard"));
  await startAdding(page, address());
  await fillSettings(page, { smtpHost: "db", smtpPort: "465", imapHost: "127.0.0.1", imapPort: "993" });
  await page.getByRole("button", { name: "Test and save" }).click();
  await expect(formAlert(page)).toContainText("this server address is not allowed");

  await fillSettings(page, { smtpHost: "smtp.gmail.com", smtpPort: "25" });
  await page.getByRole("button", { name: "Test and save" }).click();
  await expect(formAlert(page)).toContainText("port not allowed");

  // Microsoft never gets a password form: either "Connect with Microsoft" or the one-time app setup note.
  await startAdding(page, "someone@hotmail.com");
  await expect(page.getByText("someone@hotmail.com", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
});

test("a mailbox can be edited, tested, paused and removed, and its domain shows the records", async ({ page }) => {
  const member = createMember("mailmanage");
  await signIn(page, member);
  const email = address();
  await startAdding(page, email);
  await fillSettings(page);
  await page.getByRole("button", { name: "Test and save" }).click();
  await page.getByRole("link", { name: email }).click();

  await page.getByLabel("Daily limit").fill("40");
  await page.getByLabel("Signature").fill("Best regards");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Daily limit")).toHaveValue("40");
  await expect(page.getByLabel(/New password/)).toHaveValue("");

  await page.getByLabel("SMTP server").fill("smtp.attacker.example");
  // Another server asks who it is first; an ordinary change does not (above).
  const settings = page.getByRole("region", { name: "Settings" });
  await settings.getByLabel("Your MailOcean password").fill("not-the-right-one");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(formAlert(page)).toContainText("The current password is wrong.");
  await settings.getByLabel("Your MailOcean password").fill(member.password);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(formAlert(page)).toContainText("required when adding a mailbox and when its SMTP or IMAP server changes");
  await page.reload();
  await expect(page.getByLabel("SMTP server")).toHaveValue("greenmail");

  await page.getByRole("button", { name: "Test now" }).click();
  await expect(page.getByText("Test finished.")).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("region", { name: "Status" }).getByText("Paused", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("region", { name: "Status" }).getByText("Working")).toBeVisible();

  const domain = email.split("@")[1];
  await page.getByRole("link", { name: `Authentication of ${domain}` }).click();
  await expect(page.getByRole("textbox", { name: "DKIM Name" })).toHaveValue(`mailocean._domainkey.${domain}`);
  await expect(page.getByRole("textbox", { name: "DKIM Value" })).toHaveValue(/^v=DKIM1; k=rsa; p=/);
  await page.getByRole("button", { name: "Check DNS" }).click();
  await expect(page.getByText(/^Checked /)).toBeVisible();

  await page.getByRole("link", { name: email }).click();
  await page.getByRole("button", { name: "Remove mailbox" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove mailbox" }).click();
  await expect(page).toHaveURL(/\/mailboxes$/);
  await expect(page.getByRole("link", { name: email })).toHaveCount(0);

  // With mail of its own left here, the address comes back only with the member's own password.
  sql(`insert into gone_message (message_id, email_hash, mailbox_email, sent_at) values ('<${email}>', '', '${email}', now())`);
  await startAdding(page, email);
  await fillSettings(page);
  await page.getByRole("button", { name: "Test and save" }).click();
  await expect(formAlert(page)).toContainText("This address was here before");
  await page.getByLabel("Password", { exact: true }).fill(GREENMAIL.password);
  await page.getByLabel("Your MailOcean password").fill(member.password);
  await page.getByRole("button", { name: "Test and save" }).click();
  await expect(page).toHaveURL(/\/mailboxes$/);
  await expect(page.getByRole("link", { name: email })).toBeVisible();
});

test("many mailboxes are added from pasted CSV rows, each tested, with per-row results and a retry", async ({ page }) => {
  await signIn(page, createMember("bulk-mailboxes"));
  const domain = `mo-${randomBytes(3).toString("hex")}.example.test`;
  const r = randomBytes(3).toString("hex");
  const [a, b, c] = ["a", "b", "c"].map((x) => `bulk.${x}.${r}@${domain}`);
  const g = GREENMAIL;
  const rows = [
    "email,password,login,name,smtp_host,smtp_port,imap_host,imap_port",
    `${a},${g.password},${g.username},Ola A,${g.smtpHost},${g.smtpPort},${g.imapHost},${g.imapPort}`,
    `${b},${g.password},${g.username},,${g.smtpHost},${g.smtpPort},${g.imapHost},${g.imapPort}`,
    `${c},wrong-password,${g.username},,${g.smtpHost},${g.smtpPort},${g.imapHost},${g.imapPort}`,
    `not-an-address,x,${g.username},,${g.smtpHost},${g.smtpPort},${g.imapHost},${g.imapPort}`,
  ].join("\n");

  await page.goto("/mailboxes");
  await page.getByRole("link", { name: "Add many", exact: true }).click();
  await page.getByLabel("Or paste the rows").fill(rows);
  await page.getByRole("button", { name: "Check rows" }).click();
  const preview = page.getByRole("region", { name: "4 mailboxes" });
  await expect(preview.getByRole("row", { name: /not-an-address/ })).toContainText("Not a valid address");
  // Servers given in a row are shown as they will be used.
  await expect(preview.getByRole("row", { name: new RegExp(b.replace(/\./g, "\\.")) })).toContainText("SMTP greenmail:3465");

  await preview.getByRole("button", { name: "Connect 3 mailboxes" }).click();
  await expect(preview.getByText("Connected: 2, failed: 1")).toBeVisible({ timeout: 90_000 });
  await expect(preview.getByRole("row", { name: new RegExp(a.replace(/\./g, "\\.")) })).toContainText("Connected");
  await expect(preview.getByRole("row", { name: new RegExp(c.replace(/\./g, "\\.")) })).toContainText("wrong login or password");
  await expect(preview.getByRole("button", { name: "Try 1 mailbox again" })).toBeVisible();

  await preview.getByRole("link", { name: "Go to mailboxes" }).click();
  await expect(page.getByRole("row", { name: new RegExp(a.replace(/\./g, "\\.")) })).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(b.replace(/\./g, "\\.")) })).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(c.replace(/\./g, "\\.")) })).toHaveCount(0);
});

test("a Microsoft 365 address connects through Microsoft sign-in, with clear errors and no password", async ({ page }) => {
  const member = createMember("microsoft");
  await signIn(page, member);
  const email = `e2e.${randomBytes(4).toString("hex")}@outlook.com`;
  const keys = page.getByRole("main");
  const card = (name: string) => keys.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });

  await page.goto("/integrations");
  await expect(page.getByRole("region", { name: "Microsoft 365 setup" }).getByLabel("Redirect URI")).toHaveValue(/\/api\/microsoft\/callback$/);
  await card("Microsoft app (client) ID").getByLabel("New Microsoft app (client) ID key").fill("not-a-guid");
  await card("Microsoft app (client) ID").getByLabel("Your MailOcean password").fill(member.password);
  await card("Microsoft app (client) ID").getByRole("button", { name: "Save and verify" }).click();
  await expect(card("Microsoft app (client) ID").getByText("Microsoft app (client) ID refused this key.")).toBeVisible();
  await card("Microsoft app (client) ID").getByLabel("New Microsoft app (client) ID key").fill("00000000-0000-4000-8000-00000000e2e0");
  await card("Microsoft app (client) ID").getByLabel("Your MailOcean password").fill(member.password);
  await card("Microsoft app (client) ID").getByRole("button", { name: "Save and verify" }).click();
  await expect(card("Microsoft app (client) ID").getByText("Saved in the panel: ••••e2e0")).toBeVisible();
  await card("Microsoft app secret").getByLabel("New Microsoft app secret key").fill("e2e-not-a-real-secret-value"); // gitleaks:allow (made-up)
  await card("Microsoft app secret").getByLabel("Your MailOcean password").fill(member.password);
  await card("Microsoft app secret").getByRole("button", { name: "Save and verify" }).click();
  await expect(card("Microsoft app secret").getByText("Saved in the panel: ••••alue")).toBeVisible();
  // Both saved: the steps are folded away, still there for the next time.
  const redirect = page.getByRole("region", { name: "Microsoft 365 setup" }).getByLabel("Redirect URI");
  await expect(redirect).toBeHidden();
  await page.getByText("How to register the app at Microsoft").click();
  await expect(redirect).toBeVisible();

  try {
    await page.goto("/mailboxes/new");
    await page.getByLabel("Mailbox address").fill(email);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("button", { name: "Connect with Microsoft" })).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
    await page.getByLabel("Daily limit").fill("25");
    // Never reach Microsoft from the test: stop at its sign-in page and read where we were sent.
    await page.route("https://login.microsoftonline.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Microsoft</title>" }));
    await page.getByRole("button", { name: "Connect with Microsoft" }).click();
    await page.waitForURL(/login\.microsoftonline\.com/);
    const url = new URL(page.url());
    expect(url.pathname).toBe("/common/oauth2/v2.0/authorize");
    expect(url.searchParams.get("client_id")).toBe("00000000-0000-4000-8000-00000000e2e0");
    expect(url.searchParams.get("login_hint")).toBe(email);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/microsoft\/callback$/);
    const state = url.searchParams.get("state") ?? "";

    // Microsoft sends the member back after "Cancel": the form explains, with the address kept.
    await page.goto(`/api/microsoft/callback?state=${state}&error=access_denied`);
    await expect(page).toHaveURL(/\/mailboxes\/new\?/);
    await expect(page.getByText(/cancelled or not allowed/)).toBeVisible();
    await expect(page.getByLabel("Mailbox address")).toHaveValue(email);
    // The same state cannot be used twice.
    await page.goto(`/api/microsoft/callback?state=${state}&code=forged`);
    await expect(page.getByText(/took too long or was started elsewhere/)).toBeVisible();
  } finally {
    await page.goto("/integrations");
    for (const name of ["Microsoft app (client) ID", "Microsoft app secret"]) {
      await card(name).getByRole("button", { name: `Remove: ${name}` }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Remove key" }).click();
      await expect(card(name).getByText("Not set")).toBeVisible();
    }
  }
});
