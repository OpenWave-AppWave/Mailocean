import { createMember, expect, signIn, test } from "./fixtures";
import { decodedBody, header, inbox, returnsPoll, sql } from "./mail";

test("a newsletter goes to a list, a click counts, and the mail program's own button unsubscribes", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const member = createMember("newsletter");
  const run = Date.now().toString(36);
  const brand = `Harbour ${run}`;
  const domain = `news-${run}.example.test`;
  await signIn(page, member);
  await page.goto("/marketing/brands/new");
  for (const [label, value] of [["Brand name", brand], ["Company name", "Harbour Ltd"], ["Address", "1 Quay Street, Gdansk"]]) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/brands\/[0-9a-f-]{36}$/);
  const brandUrl = page.url();
  const card = page.getByRole("region", { name: "Newsletters" });
  for (const [label, value] of [["Sender name", "Harbour"], ["Sender address", `hello@${domain}`], ["SMTP server", "greenmail"], ["Port", "3465"], ["Login", "jan"], ["Server password", "greenmail-pass-123"], ["Your MailOcean password", member.password]]) await card.getByLabel(label).fill(value);
  await card.getByRole("button", { name: "Test and save" }).click();
  await expect(card.getByText("Working", { exact: true })).toBeVisible();
  // Without a mailbox for returns nobody would hear that a list is bad.
  await card.getByRole("button", { name: "Add a mailbox for returns" }).click();
  for (const [label, value] of [["IMAP server", "greenmail"], ["Port", "3993"], ["Login", "jan"], ["Mailbox password", "greenmail-pass-123"], ["Your MailOcean password", member.password]]) await card.getByLabel(label, { exact: true }).fill(value);
  await card.getByRole("button", { name: "Test and save" }).click();
  await expect(card.getByText("are read from greenmail:3993")).toBeVisible();
  await expect(card.getByText("Not read yet.")).toBeVisible();
  returnsPoll();
  await page.reload();
  await expect(card.getByText("Last read to the end:")).toBeVisible();

  await page.goto("/marketing/subscribers");
  await page.getByLabel("List name").fill(`News ${run}`);
  await page.getByLabel("Brand", { exact: true }).click();
  await page.getByRole("option", { name: brand }).click();
  await page.getByRole("button", { name: "Add list" }).click();
  await expect(page).toHaveURL(/subscribers\/[0-9a-f-]{36}$/);
  const people = [`ola.${run}@gmail.com`, `jan.${run}@gmail.com`];
  const add = page.getByRole("region", { name: "Add people" });
  await add.getByRole("radio", { name: "CSV file" }).click();
  await add.getByLabel("CSV file", { exact: true }).last().setInputFiles({ name: "people.csv", mimeType: "text/csv", buffer: Buffer.from(`E-mail;Imię\n${people[0]};Ola\n${people[1]};Jan\n`) });
  await add.getByLabel("Day of the consent").fill("2026-12-01");
  await add.getByLabel("What they agreed to, and where").fill("News, paper form at the counter");
  await add.getByLabel("I have these consents").check();
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(add.getByText("Added: 2.")).toBeVisible();

  // A template of this brand, then a newsletter from it.
  await page.goto("/marketing/templates");
  const chooser = page.getByLabel("Brand", { exact: true });
  if (await chooser.count()) {
    await chooser.click();
    await page.getByRole("option", { name: brand }).click();
  }
  await page.getByRole("button", { name: "Announcement" }).click();
  await expect(page).toHaveURL(/templates\/[0-9a-f-]{36}$/);
  await page.goto("/marketing/newsletters");
  await page.getByLabel("Name", { exact: true }).fill(`January ${run}`);
  await page.getByLabel("Template", { exact: true }).click();
  await page.getByRole("option", { name: new RegExp(brand) }).click();
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page).toHaveURL(/newsletters\/[0-9a-f-]{36}$/);
  const url = page.url();
  const start = page.getByRole("region", { name: "Sending" });
  // Nothing goes out from a domain that mail services cannot check.
  await expect(start.getByText("SPF, DKIM and DMARC")).toBeVisible();
  sql(`update sending_domain set dns_check = '{"spf":{"status":"ok"},"dkim":{"status":"ok"},"dmarc":{"status":"ok"}}' where name = '${domain}'`);
  await page.getByLabel("Subject", { exact: true }).fill("News for {{firstName|you}}");
  await expect(start.getByRole("button", { name: /Send to/ }).or(start.getByText("SPF, DKIM"))).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(start.getByText("2 people will get this newsletter").or(start.locator("p", { hasText: "2 people" }))).toBeVisible();
  await start.getByLabel("Your MailOcean password").fill("wrong-password-123");
  await start.getByRole("button", { name: "Send to 2 people" }).click();
  await expect(start.getByRole("alert")).toBeVisible();
  await start.getByLabel("Your MailOcean password").fill(member.password);
  await start.getByRole("button", { name: "Send to 2 people" }).click();
  await expect(page.getByRole("region", { name: "Results" })).toBeVisible();
  await expect(async () => {
    for (const email of people) expect(await inbox(email)).toHaveLength(1);
  }).toPass({ timeout: 20_000 });

  const [{ source }] = await inbox(people[0]);
  expect(header(source, "Subject")).toContain("News for Ola");
  expect(header(source, "List-Unsubscribe-Post")).toContain("List-Unsubscribe=One-Click");
  const click = /href="(http[^"]+\/c\/[\w-]+)"/.exec(decodedBody(source))?.[1] as string;
  const reader = await browser.newContext({ extraHTTPHeaders: { "X-Forwarded-For": `10.78.${Date.now() % 250}.7` } });
  // As if she read it a while later: right after the arrival it would count as a scanner.
  sql(`update outgoing_mail set accepted_at = now() - interval '1 hour' where to_email = '${people[0]}'`);
  const answer = await reader.request.get(click, { maxRedirects: 0 });
  expect(answer.status()).toBe(302);
  expect(answer.headers().location).toMatch(/^https:\/\//);
  expect(answer.headers()["set-cookie"]).toBeUndefined();
  const [{ source: other }] = await inbox(people[1]);
  const oneClick = /<(http[^>]+)>/.exec((header(other, "List-Unsubscribe") ?? "").replace(/\s+/g, ""))?.[1] as string;
  expect((await reader.request.post(oneClick, { form: { "List-Unsubscribe": "One-Click" } })).status()).toBe(200);
  await reader.close();

  await page.goto(url);
  const results = page.getByRole("region", { name: "Results" });
  const total = (name: string) => results.locator("dl > div").filter({ hasText: name }).locator("dd");
  await expect(total("Clicked")).toContainText("1");
  await expect(total("Unsubscribed")).toContainText("1");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download CSV" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^mailocean-newsletter-/);

  // The person is a contact now, but not one for sales.
  await page.goto(`/contacts?q=${encodeURIComponent(people[0])}`);
  await page.getByRole("row").filter({ hasText: people[0] }).getByRole("link").first().click();
  await expect(page.getByText("We know this person only from a newsletter sign-up")).toBeVisible();
  await page.getByRole("button", { name: "Allow in campaigns" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.getByText("We know this person only from a newsletter sign-up")).toBeHidden();

  // One button for everything the brand sends, and back.
  await page.goto(brandUrl);
  await page.getByRole("button", { name: "Stop all sending" }).click();
  await expect(page.getByText("All sending of this brand is stopped.")).toBeVisible();
  await page.getByRole("button", { name: "Resume sending" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Resume sending" }).click();
  await expect(page.getByText("All sending of this brand is stopped.")).toBeHidden();
});
