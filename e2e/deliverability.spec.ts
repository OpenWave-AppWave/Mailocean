import { randomBytes } from "node:crypto";
import { createMember, expect, signIn, test } from "./fixtures";
import { addGreenMailMailbox } from "./mail";

const run = () => randomBytes(4).toString("hex");

test("contact time zones, the mailbox ramp, DMARC setup and the verification key", async ({ page }) => {
  const r = run();
  await signIn(page, createMember("deliverability"));

  // A country gives the time zone; a zone chosen by hand wins.
  const email = `strefa.${r}@gmail.com`;
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByLabel("Field name 1").fill("country");
  await page.getByLabel("Field value 1").fill("Germany");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: email })).toBeVisible();
  await expect(page.getByText(/Time zone Europe\/Berlin \(from the country\)/)).toBeVisible();
  await page.getByLabel("Time zone").selectOption("Asia/Tokyo");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Time zone Asia\/Tokyo \(set by hand\)/)).toBeVisible();
  await expect(page.getByLabel("Time zone")).toHaveValue("Asia/Tokyo");
  // The zone is not shown again among the free fields.
  await expect(page.getByLabel("Field value 2")).toHaveCount(0);

  // A new mailbox starts its ramp at 10 a day.
  const mailboxEmail = `ramp.${r}@greenmail.test`;
  await addGreenMailMailbox(page, mailboxEmail);
  await page.getByRole("link", { name: mailboxEmail }).click();
  await expect(page.getByText(/Today 0 of 10 sent: day 1 of the ramp/)).toBeVisible();

  // Its domain explains where DMARC reports must go.
  await page.getByRole("link", { name: /greenmail\.test/ }).first().click();
  const dmarc = page.getByRole("region", { name: "DMARC reports (30 days)" });
  await expect(dmarc).toContainText("Set the DMARC report address to one of your connected mailboxes");

  // The verification service has its own key in Integrations.
  await page.goto("/integrations");
  await expect(page.getByRole("heading", { name: "MillionVerifier" })).toBeVisible();
});
