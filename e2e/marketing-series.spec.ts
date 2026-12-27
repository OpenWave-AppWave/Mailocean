import { createMember, expect, signIn, test } from "./fixtures";
import { decodedBody, header, inbox, mailingTick, sql } from "./mail";

test("a welcome series is built, turned on, and its first message follows a sign-up", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const member = createMember("series");
  const run = Date.now().toString(36);
  const brand = `Pier ${run}`;
  const domain = `series-${run}.example.test`;
  await signIn(page, member);
  await page.goto("/marketing/brands/new");
  for (const [label, value] of [["Brand name", brand], ["Company name", "Pier Ltd"], ["Address", "1 Quay Street, Gdansk"], ["Privacy policy", "https://pier.example.com/privacy"]]) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/brands\/[0-9a-f-]{36}$/);
  const brandId = page.url().split("/").at(-1);
  for (const kind of ["Newsletters", "Transactional mail"]) {
    const card = page.getByRole("region", { name: kind });
    for (const [label, value] of [["Sender name", "Pier"], ["Sender address", `hello@${kind === "Newsletters" ? "" : "t-"}${domain}`], ["SMTP server", "greenmail"], ["Port", "3465"], ["Login", "jan"], ["Server password", "greenmail-pass-123"], ["Your MailOcean password", member.password]]) await card.getByLabel(label).fill(value);
    await card.getByRole("button", { name: "Test and save" }).click();
    await expect(card.getByText("Working", { exact: true })).toBeVisible();
  }
  const news = page.getByRole("region", { name: "Newsletters" });
  await news.getByRole("button", { name: "Add a mailbox for returns" }).click();
  for (const [label, value] of [["IMAP server", "greenmail"], ["Port", "3993"], ["Login", "jan"], ["Mailbox password", "greenmail-pass-123"], ["Your MailOcean password", member.password]]) await news.getByLabel(label, { exact: true }).fill(value);
  await news.getByRole("button", { name: "Test and save" }).click();
  await expect(news.getByText("are read from greenmail:3993")).toBeVisible();
  // The rest has tests of its own: DNS, the list with its form.
  sql(`update sending_domain set dns_check = '{"spf":{"status":"ok"},"dkim":{"status":"ok"},"dmarc":{"status":"ok"}}' where name = '${domain}'`);
  sql(`insert into mailing_list (brand_id, name, form_enabled, consent_text) values ('${brandId}', 'News ${run}', true, 'I want news')`);
  await page.goto("/marketing/templates");
  const chooser = page.getByLabel("Brand", { exact: true });
  if (await chooser.count()) {
    await chooser.click();
    await page.getByRole("option", { name: brand }).click();
  }
  await page.getByRole("button", { name: "Welcome" }).click();
  await expect(page).toHaveURL(/templates\/[0-9a-f-]{36}$/);

  await page.goto("/marketing/series");
  await page.getByLabel("Name", { exact: true }).fill(`Welcome ${run}`);
  if (await page.getByLabel("Brand", { exact: true }).count()) {
    await page.getByLabel("Brand", { exact: true }).click();
    await page.getByRole("option", { name: brand }).click();
  }
  await expect(page.getByLabel("List", { exact: true })).toContainText(`News ${run}`);
  await page.getByRole("button", { name: "Create series" }).click();
  await expect(page).toHaveURL(/series\/[0-9a-f-]{36}$/);
  const url = page.url();
  await expect(page.getByText("Add at least one message.")).toBeVisible();
  await page.getByRole("button", { name: "Add message" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "1." })).toBeVisible();
  // A second press adds nothing: the next message starts with a choice.
  await expect(page.getByRole("button", { name: "Add message" })).toBeDisabled();
  await page.getByLabel("Template", { exact: true }).click();
  await page.getByRole("option").first().click();
  await page.getByRole("button", { name: "Add message" }).dblclick();
  // Fails when there are two of them.
  await expect(page.getByLabel("After the one before")).toHaveValue("1");
  await page.getByLabel("After the one before").fill("3");
  await page.getByRole("button", { name: "Save time" }).click();
  await expect(page.getByText("Time saved.", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: /^Edit the message/ }).first().click();
  await page.getByLabel("Subject", { exact: true }).fill("Hello {{firstName|you}}");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // Not only on its way: the button says "Saving…" meanwhile.
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back to the series" }).click();
  await expect(page.getByText("Hello {{firstName|you}}")).toBeVisible();
  await page.getByLabel("Your MailOcean password").fill(member.password);
  await page.getByRole("button", { name: "Turn on the series" }).click();
  await expect(page.getByRole("heading", { name: "The series is on" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add message" })).toBeHidden();

  // Somebody signs up and confirms.
  const visitor = await browser.newContext({ extraHTTPHeaders: { "X-Forwarded-For": `10.79.${Date.now() % 250}.7` } });
  const site = await visitor.newPage();
  await page.goto("/marketing/subscribers");
  const list = (await page.getByRole("link", { name: `News ${run}` }).getAttribute("href"))?.split("/").at(-1);
  await site.goto(`/s/${list}`);
  const email = `ola.${run}@gmail.com`;
  await site.getByLabel("Email address").fill(email);
  await site.getByLabel("First name").fill("Ola");
  await site.getByLabel("I want news").check();
  await site.getByRole("button", { name: "Sign me up" }).click();
  await expect(async () => expect(await inbox(email)).toHaveLength(1)).toPass({ timeout: 15_000 });
  const link = /href="(http[^"]+\/s\/confirm\/[\w-]+)"/.exec(decodedBody((await inbox(email))[0].source))?.[1] as string;
  await site.goto(link);
  await site.getByRole("button", { name: "Confirm my sign-up" }).click();
  await expect(site.getByText("Done. You are on the list.")).toBeVisible();
  await visitor.close();
  mailingTick();
  await expect(async () => expect(await inbox(email)).toHaveLength(2)).toPass({ timeout: 15_000 });
  expect((await inbox(email)).map(({ source }) => header(source, "Subject"))).toContain("Hello Ola");

  await page.goto(url);
  await expect(page.locator("dl > div").filter({ hasText: "Under way" }).locator("dd")).toHaveText("1");
  await expect(page.getByText("Sent: 1.")).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("heading", { name: "Turn on the series" })).toBeVisible();
});
