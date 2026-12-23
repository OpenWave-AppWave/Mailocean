import { createMember, expect, signIn, test } from "./fixtures";
import { decodedBody, header, inbox } from "./mail";

test("somebody signs up on a site, confirms from the mail, and one unsubscribe ends it all", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const member = createMember("lists");
  const run = Date.now().toString(36);
  const brand = `Cafe ${run}`;
  await signIn(page, member);
  await page.goto("/marketing/brands/new");
  await page.getByLabel("Brand name").fill(brand);
  await page.getByLabel("Privacy policy").fill("https://cafe.example.com/privacy");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/brands\/[0-9a-f-]{36}$/);
  const card = page.getByRole("region", { name: "Transactional mail" });
  for (const [label, value] of [["Sender name", "Cafe"], ["Sender address", `hello@mail-${run}.example.test`], ["SMTP server", "greenmail"], ["Port", "3465"], ["Login", "jan"], ["Server password", "greenmail-pass-123"], ["Your MailOcean password", member.password]]) await card.getByLabel(label).fill(value);
  await card.getByRole("button", { name: "Test and save" }).click();
  await expect(card.getByText("Working", { exact: true })).toBeVisible();

  await page.goto("/marketing/subscribers");
  await page.getByLabel("List name").fill(`News ${run}`);
  await page.getByLabel("Brand", { exact: true }).click();
  await page.getByRole("option", { name: brand }).click();
  await page.getByRole("button", { name: "Add list" }).click();
  await expect(page).toHaveURL(/subscribers\/[0-9a-f-]{36}$/);
  const list = page.url().split("/").at(-1) as string;
  const form = page.getByRole("region", { name: "Sign-up form" });
  const words = "I want news from the cafe & its friends";
  await form.getByLabel("Words of the consent").fill(words);
  await form.getByLabel("The form is public").check();
  await form.getByRole("button", { name: "Save" }).click();
  const code = form.getByLabel("Code for your site");
  await expect(code).toHaveValue(/<form action="[^"]+\/join" method="post">/);

  // A reader without an account, on another site that carries the pasted code.
  const visitor = await browser.newContext({ extraHTTPHeaders: { "X-Forwarded-For": `10.77.${Date.now() % 250}.7` } });
  const site = await visitor.newPage();
  await site.route("https://cafe.example.com/", async (route) => route.fulfill({ contentType: "text/html", body: `<html lang="en"><title>Cafe</title>${await code.inputValue()}</html>` }));
  await site.goto("https://cafe.example.com/");
  const email = `ola.${run}@gmail.com`;
  await site.getByLabel("Email address").fill(email);
  await site.getByLabel("First name").fill("Ola");
  await site.getByLabel(words).check();
  await site.getByRole("button", { name: "Sign me up" }).click();
  await expect(site.getByRole("heading", { name: "Check your mailbox" })).toBeVisible();
  await expect(async () => expect(await inbox(email)).toHaveLength(1)).toPass({ timeout: 10_000 });
  const [{ source }] = await inbox(email);
  expect(header(source, "From")).toContain(`hello@mail-${run}.example.test`);
  const link = /href="(http[^"]+\/s\/confirm\/[\w-]+)"/.exec(decodedBody(source))?.[1] as string;

  // A program that opens links confirms nothing.
  await site.request.get(link);
  await page.reload();
  await expect(page.getByText("Nobody is here yet.")).toBeVisible();
  await site.goto(link);
  await expect(site.getByText(words)).toBeVisible();
  await site.getByRole("button", { name: "Confirm my sign-up" }).click();
  await expect(site.getByText("Done. You are on the list.")).toBeVisible();
  await site.reload();
  await expect(site.getByText("This link no longer works")).toBeVisible();
  await page.reload();
  const row = page.getByRole("row").filter({ hasText: email });
  await expect(row).toContainText("Gets newsletters");
  await expect(row).toContainText("Form, confirmed by email");
  await expect(row).toContainText(words);

  // Our own page says what is missing without scripts, and answers the same for an address we know.
  await site.goto(`/s/${list}`);
  await expect(site.getByRole("heading", { name: `News ${run}` })).toBeVisible();
  const answer = await site.request.post(`/s/${list}/join`, { form: { email: "nobody", consent: "yes" }, maxRedirects: 0 });
  expect([answer.status(), answer.headers().location]).toEqual([303, expect.stringContaining("error=email")]);
  await site.goto(`/s/${list}?error=email`);
  await expect(site.getByText("Enter a valid email address.")).toBeVisible();

  // A file: only with the statement; the one who is here already is not added twice.
  const add = page.getByRole("region", { name: "Add people" });
  await add.getByRole("radio", { name: "CSV file" }).click();
  await add.getByLabel("CSV file", { exact: true }).last().setInputFiles({ name: "people.csv", mimeType: "text/csv", buffer: Buffer.from(`E-mail;Imię\n${email};Ola\njan.${run}@gmail.com;Jan\n`) });
  await expect(add.getByText("2 people in the file")).toBeVisible();
  await add.getByLabel("Day of the consent").fill("2026-12-01");
  await add.getByLabel("What they agreed to, and where").fill("News, paper form at the counter");
  await add.getByLabel("I have these consents").check();
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(add.getByText("Added: 1. Already on the list: 1.")).toBeVisible();

  await row.getByRole("button", { name: `Unsubscribe ${email}` }).click();
  await expect(row).toContainText("Unsubscribed");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download CSV" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^mailocean-subscribers-/);
  await visitor.close();
});
