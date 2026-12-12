import { randomBytes } from "node:crypto";
import { createMember, expect, signIn, test } from "./fixtures";
import { addGreenMailMailbox, deliver, folders, sql, warmupTick } from "./mail";

test("two mailboxes warm each other up and file the messages away", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, createMember("warmup"));
  // Mailboxes from earlier runs would be warm-up partners whose GreenMail accounts no longer exist.
  sql("update mailbox set warmup_enabled = false");
  const r = randomBytes(4).toString("hex");
  const addresses = [`warm.a.${r}@wa-${r}.example.test`, `warm.b.${r}@wb-${r}.example.test`];
  // GreenMail creates an account (login and password = address) when it first receives mail for it.
  for (const address of addresses) await deliver({ from: "setup@example.test", to: address, subject: "Konto", text: "Start." });

  for (const address of addresses) {
    await addGreenMailMailbox(page, address, { login: address, password: address });
    await page.getByRole("link", { name: address }).click();
    const warmup = page.getByRole("region", { name: "Warm-up" });
    await warmup.getByLabel("Turn warm-up on").check();
    await warmup.getByRole("button", { name: "Save warm-up" }).click();
    await expect(warmup.getByText("Saved.")).toBeVisible();
  }

  // First run: each mailbox writes to the other. Later runs find the arrivals and file them.
  expect(warmupTick().sent).toBeGreaterThanOrEqual(2);
  const filed = async () => {
    warmupTick();
    return Math.min(...(await Promise.all(addresses.map(async (a) => (await folders(a))["MailOcean Warmup"] ?? 0))));
  };
  await expect.poll(filed, { timeout: 60_000, intervals: [2_000] }).toBeGreaterThanOrEqual(1);
  // Once today's quota is used and the answers are checked, only the setup message stays in each inbox.
  await expect
    .poll(
      async () => {
        warmupTick();
        return Math.max(...(await Promise.all(addresses.map(async (a) => (await folders(a)).INBOX ?? 0))));
      },
      { timeout: 60_000, intervals: [2_000] },
    )
    .toBe(1);

  await page.reload();
  const health = page.getByRole("region", { name: "Warm-up" });
  await expect(health.getByText("In inbox (7 days)").locator("..")).toContainText("100%");
  await expect(health.getByText("Sent today / quota").locator("..")).toContainText("/ 2");
});
