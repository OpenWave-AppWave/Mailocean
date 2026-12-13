import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { createMember, expect, signIn, test } from "./fixtures";

// GreenMail (compose.override.yaml): login "jan", implicit TLS on 3465 (SMTP) and 3993 (IMAP), self-signed.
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
  await page.getByLabel("Password").fill(s.password);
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

  await page.getByLabel("Password").fill(GREENMAIL.password);
  await page.getByRole("button", { name: "Test and save" }).click();
  await expect(page).toHaveURL(/\/mailboxes$/);
  const row = page.getByRole("row", { name: new RegExp(email.replace(".", "\\.")) });
  await expect(row.getByText("Working")).toBeVisible();
  await expect(row.getByText("0 / 30")).toBeVisible();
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

  await startAdding(page, "someone@hotmail.com");
  await expect(formAlert(page)).toContainText("Microsoft 365 and Outlook.com mailboxes need OAuth");
});

test("a mailbox can be edited, tested, paused and removed, and its domain shows the records", async ({ page }) => {
  await signIn(page, createMember("mailmanage"));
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
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(formAlert(page)).toContainText("required when adding a mailbox and when its SMTP or IMAP server changes");
  await page.reload();
  await expect(page.getByLabel("SMTP server")).toHaveValue("greenmail");

  await page.getByRole("button", { name: "Test now" }).click();
  await expect(page.getByText("Test finished.")).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("Paused")).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText("Working")).toBeVisible();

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
  await page.getByRole("link", { name: "Add many" }).click();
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
