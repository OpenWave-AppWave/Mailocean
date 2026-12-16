import { randomBytes } from "node:crypto";
import { createMember, expect, signIn, test } from "./fixtures";
import { addGreenMailMailbox, compose, deliver, folders, sql, warmupTick } from "./mail";

test("two mailboxes warm each other up and file the messages away", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, createMember("warmup"));
  // Mailboxes from earlier runs would be warm-up partners whose GreenMail accounts no longer exist.
  sql("update mailbox set warmup_enabled = false");
  const r = randomBytes(4).toString("hex");
  const addresses = [`warm.a.${r}@wa-${r}.example.test`, `warm.b.${r}@wb-${r}.example.test`];
  // GreenMail creates an account (login and password = address) when it first receives mail for it.
  for (const address of addresses) await deliver({ from: "setup@example.test", to: address, subject: "Konto", text: "Start." });

  for (const address of addresses) await addGreenMailMailbox(page, address, { login: address, password: address });

  // Both at once from the list: the start is queued, and the worker proves each address before switching it on.
  await page.goto(`/mailboxes?q=${r}`);
  await page.getByLabel("Select all shown mailboxes").check();
  await page.getByRole("button", { name: "Turn warm-up on" }).click();
  await expect(page.getByText("Warm-up starts for 2 mailboxes in a minute or two.")).toBeVisible();
  await expect(page.getByRole("row", { name: /warm\.a\./ }).getByText("Starting…")).toBeVisible();
  expect(JSON.parse(compose("exec", "-T", "web", "node", "cli.mjs", "warmup-start").trim().split("\n").at(-1) ?? "{}").started).toBeGreaterThanOrEqual(2);
  await page.goto(`/mailboxes?q=${r}&warmup=on`);
  await expect(page.getByRole("region", { name: "Mailboxes" }).getByText("2 mailboxes", { exact: true })).toBeVisible();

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

  await page.getByRole("link", { name: addresses[0] }).click();
  const health = page.getByRole("region", { name: "Warm-up" });
  await expect(health.getByText("In inbox (7 days)").locator("..")).toContainText("100%");
  await expect(health.getByText("Sent today / quota").locator("..")).toContainText("/ 2");

  // One click per row turns it off again.
  await page.goto(`/mailboxes?q=${r}`);
  await page.getByRole("button", { name: `Turn off warm-up for ${addresses[1]}` }).click();
  await expect(page.getByText("Warm-up off for 1 mailbox.")).toBeVisible();
  await expect(page.getByRole("row", { name: /warm\.b\./ }).getByText("Off", { exact: true })).toBeVisible();
});
