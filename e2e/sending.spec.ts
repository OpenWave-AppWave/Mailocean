import { randomBytes } from "node:crypto";
import { createMember, expect, signIn, test } from "./fixtures";
import { addGreenMailMailbox, decodedBody, header, inbox, sendTick, sql } from "./mail";

test("a launched campaign sends in a thread with unsubscribe links that stop further mail", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, createMember("sender"));
  const r = randomBytes(4).toString("hex");
  const recipient = `odbiorca.${r}@gmail.com`;
  const sender = `ola.${r}@mo-${r}.example.test`;

  await page.goto("/contacts/lists");
  await page.getByLabel("New list").fill(`Wysyłka ${r}`);
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: `Wysyłka ${r}` })).toBeVisible();
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(recipient);
  await page.getByLabel("First name").fill("Ewa");
  await page.getByLabel(`Wysyłka ${r}`).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: recipient })).toBeVisible();
  await addGreenMailMailbox(page, sender);

  await page.goto("/campaigns");
  await page.getByLabel("Campaign name").fill(`Wysyłka ${r}`);
  await page.getByRole("button", { name: "Create campaign" }).click();
  await expect(page.getByRole("heading", { name: `Wysyłka ${r}` })).toBeVisible();
  await page.getByLabel("Subject — step 1, variant A").fill("Pytanie do {{firstName}}");
  await page.getByLabel("Body — step 1, variant A").fill("Dzień dobry {{firstName}}, krótkie pytanie.");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Send after (days) — step 2").fill("0");
  await page.getByLabel("Body — step 2, variant A").fill("Wracam do pytania.");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Send after (days) — step 3").fill("0");
  await page.getByLabel("Body — step 3, variant A").fill("Ostatnia wiadomość.");
  await page.getByRole("button", { name: "Save sequence" }).click();
  await expect(page.getByRole("region", { name: "Sequence" }).getByText("Saved.")).toBeVisible();
  const audience = page.getByRole("region", { name: "Recipients and mailboxes" });
  await audience.getByLabel(`Wysyłka ${r}`).check();
  await audience.getByLabel(sender).check();
  await audience.getByRole("button", { name: "Save" }).click();
  await expect(audience.getByText("Saved.")).toBeVisible();
  const schedule = page.getByRole("region", { name: "Schedule" });
  await schedule.getByLabel("Saturday").check();
  await schedule.getByLabel("Sunday").check();
  await schedule.getByLabel("From", { exact: true }).fill("00:00");
  await schedule.getByLabel("Until", { exact: true }).fill("23:59");
  await schedule.getByRole("button", { name: "Save" }).click();
  await expect(schedule.getByText("Saved.")).toBeVisible();

  const preview = page.getByRole("region", { name: "Preview" });
  await preview.getByLabel("Contact from the recipients").fill(r);
  await preview.getByRole("button", { name: "Search" }).click();
  await preview.getByRole("button", { name: recipient }).click();
  await preview.getByRole("button", { name: "Send a test of step 1, variant A, to my address" }).click();
  await expect(preview.getByText("Test sent to your address.")).toBeVisible();

  await page.getByRole("button", { name: "Launch campaign" }).click();
  await expect(page.getByRole("region", { name: "Sending" }).getByText("Active", { exact: true })).toBeVisible();

  sendTick();
  await expect.poll(async () => (await inbox(recipient)).length).toBe(1);
  // The second step is due at once, but the mailbox waits for its minimum gap: release it for the test.
  sendTick();
  expect(await inbox(recipient)).toHaveLength(1);
  sql(`update mailbox set next_send_at = null where email = '${sender}'`);
  sendTick();
  await expect.poll(async () => (await inbox(recipient)).length).toBe(2);

  const [first, second] = await inbox(recipient);
  expect(first.subject).toBe("Pytanie do Ewa");
  expect(decodedBody(first.source)).toContain("Dzień dobry Ewa, krótkie pytanie.");
  expect(header(first.source, "List-Unsubscribe-Post")).toBe("List-Unsubscribe=One-Click");
  expect(header(first.source, "List-Unsubscribe")).toMatch(/^<http:\/\/localhost:3000\/api\/unsubscribe\/[\w-]+\.[\w-]+>$/);
  expect(second.subject).toBe("Re: Pytanie do Ewa");
  expect(header(second.source, "In-Reply-To")).toBe(header(first.source, "Message-ID"));

  // Footer link: opening it changes nothing; the button unsubscribes.
  const link = decodedBody(second.source).match(/http:\/\/localhost:3000\/u\/[\w-]+\.[\w-]+/)?.[0];
  expect(link).toBeTruthy();
  const visitor = await page.context().browser()?.newPage();
  if (!visitor || !link) throw new Error("no link");
  await visitor.goto(link);
  await expect(visitor.getByText(/Stop further messages to o\*+@gmail\.com\?/)).toBeVisible();
  await visitor.getByRole("button", { name: "Unsubscribe me" }).click();
  await expect(visitor.getByText("Done. We will not send any more messages to this address.")).toBeVisible();
  const oneClick = header(first.source, "List-Unsubscribe")?.slice(1, -1) ?? "";
  expect((await visitor.request.post(oneClick, { form: { "List-Unsubscribe": "One-Click" } })).status()).toBe(200);
  expect((await visitor.request.post(`${oneClick}x`)).status()).toBe(404);
  await visitor.close();

  // The third step is due, but the address is unsubscribed: nothing more goes out.
  sql(`update mailbox set next_send_at = null where email = '${sender}'`);
  sendTick();
  expect(await inbox(recipient)).toHaveLength(2);

  await page.goto(`/contacts/blocklist?q=${encodeURIComponent(recipient)}`);
  await expect(page.getByRole("cell", { name: recipient, exact: true })).toBeVisible();
  await page.goto("/campaigns");
  await page.getByRole("link", { name: `Wysyłka ${r}` }).click();
  const status = page.getByRole("region", { name: "Sending" });
  await expect(status.getByText("Unsubscribed").locator("..")).toContainText("1");
  await expect(status.getByText("Sent", { exact: true }).locator("..")).toContainText("2");

  await page.goto(`/contacts?q=${encodeURIComponent(recipient)}`);
  // The row links the contact's name; the address is under it.
  await page.getByRole("row", { name: new RegExp(recipient.replace(/\./g, "\\.")) }).getByRole("link").click();
  const history = page.getByRole("region", { name: "Sent messages" });
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await page.goto("/mailboxes");
  await expect(page.getByRole("row", { name: new RegExp(sender.replace(/\./g, "\\.")) })).toContainText("2 / 30");
});
