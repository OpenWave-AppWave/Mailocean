import { randomUUID } from "node:crypto";
import { createMember, expect, saveChanges, signIn, test } from "./fixtures";
import { decodedBody, deliver, header, inbox, returnsPoll } from "./mail";

test("a site sends an order confirmation with its key, and the team sees it in the log", async ({ page, request }) => {
  test.setTimeout(150_000);
  const member = createMember("shopkeeper");
  const run = Date.now().toString(36);
  const brand = `Shop ${run}`;
  const returns = `returns.${run}@example.test`;
  await signIn(page, member);
  await page.goto("/marketing/brands/new");
  await page.getByLabel("Brand name").fill(brand);
  await page.getByLabel("Domains for links").fill("shop.example.com");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/brands\/[0-9a-f-]{36}$/);
  const card = page.getByRole("region", { name: "Transactional mail" });
  for (const [label, value] of [["Sender name", "Shop"], ["Sender address", `orders@mail-${run}.example.test`], ["SMTP server", "greenmail"], ["Port", "3465"], ["Login", "jan"], ["Server password", "greenmail-pass-123"], ["Your MailOcean password", member.password]]) await card.getByLabel(label).fill(value);
  await card.getByRole("button", { name: "Test and save" }).click();
  await expect(card.getByText("Working", { exact: true })).toBeVisible();

  // Another domain for links needs the member's own password; the form asks for it by itself.
  await page.getByLabel("Domains for links").fill("shop.example.com\nnew.example.com");
  await page.locator("#brand-own-password").fill(member.password);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Brand saved.")).toBeVisible();

  await page.goto("/marketing/templates");
  if (await page.getByLabel("Brand", { exact: true }).count()) {
    await page.getByLabel("Brand", { exact: true }).click();
    await page.getByRole("option", { name: brand }).click();
  }
  await page.getByRole("button", { name: "Order confirmation" }).click();
  await expect(page).toHaveURL(/templates\/[0-9a-f-]{36}$/);
  // Its mail is live, so a link to somewhere new takes the password as well.
  await page.getByRole("textbox", { name: "Content" }).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Help: https://help.example.net/orders today");
  const bar = page.getByRole("region", { name: "Save changes" });
  await bar.getByRole("button", { name: "Save", exact: true }).click();
  await page.locator("#template-own-password").fill(member.password);
  await saveChanges(page);
  await expect(page.locator("#template-own-password")).toHaveCount(0);

  await page.goto("/integrations#api");
  const section = page.getByRole("region", { name: "API and MCP", exact: true });
  await section.getByLabel("Name").fill(brand);
  await section.getByRole("radio", { name: "For sending transactional mail" }).check();
  await expect(section.getByLabel("Personal data")).toHaveCount(0);
  await section.getByLabel("Brand", { exact: true }).click();
  await page.getByRole("option", { name: brand }).click();
  await section.getByLabel("Your MailOcean password").fill(member.password);
  await section.getByRole("button", { name: "Create key" }).click();
  const field = section.getByLabel("New API key");
  await expect(field).toHaveValue(/^ocn_mailocean_/);
  const headers = { Authorization: `Bearer ${await field.inputValue()}` };
  await expect(section.getByText(`Send the brand's templates: ${brand}`)).toBeVisible();

  const customer = `anna.${run}@klient.example.test`;
  const data = { template: "order-confirmation", to: { email: customer, name: "Anna" }, values: { orderNumber: `A-${run}`, orderUrl: "https://new.example.com/o/17", items: "Winter jacket", total: "59" } };
  const send = (idempotencyKey: string, over = {}) => request.post("/api/v1/mail", { headers: { ...headers, "Idempotency-Key": idempotencyKey }, data: { ...data, ...over } });
  const id = randomUUID();
  const started = Date.now();
  const answer = await send(id);
  expect(answer.status()).toBe(201);
  // The account of the address appears with its first message.
  await expect(async () => expect(await inbox(customer)).toHaveLength(1)).toPass({ timeout: 10_000 });
  expect(Date.now() - started).toBeLessThan(10_000);
  const [{ source }] = await inbox(customer);
  expect(header(source, "Subject")).toContain(`A-${run}`);
  expect(header(source, "From")).toContain(`orders@mail-${run}.example.test`);
  expect(decodedBody(source)).toContain("https://new.example.com/o/17");
  expect(decodedBody(source)).not.toContain("Unsubscribe");

  // The same request again is the same message.
  const mail = (await answer.json()) as { id: string };
  expect(await (await send(id)).json()).toEqual(await answer.json());
  await expect.poll(async () => (await (await request.get(`/api/v1/mail/${mail.id}`, { headers })).json()).status).toBe("sent");
  expect(await inbox(customer)).toHaveLength(1);
  expect((await send(randomUUID(), { values: { ...data.values, orderUrl: "https://evil.example.com/" } })).status()).toBe(422);
  expect((await request.get("/api/v1/contacts", { headers })).status()).toBe(401);

  await page.goto("/marketing/log");
  await page.getByLabel("Brand", { exact: true }).selectOption({ label: brand });
  const row = page.getByRole("row").filter({ hasText: "Order confirmation" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("a…@klient.example.test");
  await expect(row).toContainText("Sent");

  // The customer's server sends it back later: the site and the team see it, and nothing more goes to that address.
  await deliver({ from: "a@example.test", to: returns, subject: "Hello", text: "Makes the account." });
  await page.goto("/marketing/brands");
  await page.getByRole("link", { name: brand }).click();
  await card.getByRole("button", { name: "Add a mailbox for returns" }).click();
  for (const [label, value] of [["IMAP server", "greenmail"], ["Port", "3993"], ["Login", returns], ["Mailbox password", returns], ["Address for returns", returns], ["Your MailOcean password", member.password]]) await card.getByLabel(label, { exact: true }).fill(value);
  await card.getByRole("button", { name: "Test and save" }).click();
  await expect(card.getByText(`Returns to ${returns} are read from greenmail:3993`)).toBeVisible();
  const mark = `X-MailOcean-Ref: ${header(source, "X-MailOcean-Ref")}`;
  await deliver({
    envelope: { from: "mailer-daemon@mx.example.test", to: returns },
    raw: ["From: MAILER-DAEMON@mx.example.test", `To: ${returns}`, "Subject: Undelivered Mail", 'Content-Type: multipart/report; report-type=delivery-status; boundary="b"', "", "--b", "", "It does not exist.", "--b", "Content-Type: message/delivery-status", "", `Final-Recipient: rfc822; ${customer}`, "Action: failed", "Status: 5.1.1", "", "--b", "Content-Type: message/rfc822", "", mark, "Subject: Order", "", "Text", "--b--", ""].join("\r\n"),
  });
  returnsPoll();
  expect(await (await request.get(`/api/v1/mail/${mail.id}`, { headers })).json()).toMatchObject({ status: "sent", bounce: "hard" });
  expect((await send(randomUUID())).status()).toBe(422);
  await page.goto("/marketing/log");
  await page.getByLabel("Brand", { exact: true }).selectOption({ label: brand });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("there is no such address");
  await row.getByRole("button", { name: "Send to a…@klient.example.test again" }).click();
  await expect(page.getByText("The next messages to this address will go out.", { exact: true })).toBeVisible();

  await page.getByLabel("Email address").fill(customer);
  await page.getByRole("button", { name: "Remove address" }).click();
  await expect(page.getByText("Address removed from 1 entry.", { exact: true })).toBeVisible();
  await expect(row).toContainText("Address removed");
});
