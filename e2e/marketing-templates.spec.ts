import { createMember, expect, saveChanges, signIn, test } from "./fixtures";
import { decodedBody, header, inbox } from "./mail";

test("a ready template is edited like a document, previewed, saved and arrives as a test in the brand's look", async ({ page }) => {
  test.setTimeout(90_000);
  const member = createMember("templates");
  const run = Date.now().toString(36);
  await signIn(page, member);
  await page.goto("/marketing/brands/new");
  await page.getByLabel("Brand name").fill(`Harbour ${run}`);
  await page.getByLabel("Buttons and links", { exact: true }).fill("#7a1fa2");
  await page.getByLabel("Company name").fill("Harbour Ltd");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/brands\/[0-9a-f-]{36}$/);
  const card = page.getByRole("region", { name: "Newsletters" });
  for (const [label, value] of [["Sender name", "Harbour"], ["Sender address", `news@news-${run}.example.test`], ["SMTP server", "greenmail"], ["Port", "3465"], ["Login", "jan"], ["Server password", "greenmail-pass-123"], ["Your MailOcean password", member.password]]) await card.getByLabel(label).fill(value);
  await card.getByRole("button", { name: "Test and save" }).click();
  await expect(card.getByText("Working", { exact: true })).toBeVisible();

  await page.goto("/marketing/templates");
  if (await page.getByLabel("Brand", { exact: true }).count()) {
    await page.getByLabel("Brand", { exact: true }).click();
    await page.getByRole("option", { name: `Harbour ${run}` }).click();
  }
  await page.getByRole("button", { name: "Announcement" }).click();
  await expect(page).toHaveURL(/templates\/[0-9a-f-]{36}$/);

  const text = page.getByRole("textbox", { name: "Content" });
  const preview = page.frameLocator('iframe[title="Preview of the message"]');
  await expect(preview.getByRole("link", { name: "See how it works" })).toBeVisible();
  // Opened and clicked, but not changed: nothing to save.
  await text.click();
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
  // Only up to the paid request.
  await page.getByRole("button", { name: "Write with AI" }).click();
  const ai = page.getByRole("group", { name: "Write the words with AI" });
  await expect(ai.getByRole("button", { name: "Write", exact: true })).toBeDisabled();
  await ai.getByLabel("What this message is about").fill("A new coffee");
  await expect(ai.getByRole("button", { name: "Write", exact: true })).toBeEnabled();
  await ai.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Subject").fill(`News ${run}`);
  // As in a document: type at the end, format with the keyboard, then insert a button.
  await text.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Hello ");
  await page.getByRole("button", { name: "Variable" }).click();
  await page.getByRole("menuitem", { name: "{{firstName}}" }).click();
  await page.keyboard.press("Control+b");
  await page.keyboard.type(" from the harbour");
  await expect(preview.getByText(`Hello ${member.name.split(" ")[0]} from the harbour`)).toBeVisible();
  await page.getByRole("button", { name: "Insert" }).click();
  await page.getByRole("menuitem", { name: "Button", exact: true }).click();
  const address = page.getByRole("group", { name: "Button" }).getByLabel("Where it leads");
  await address.fill("javascript:alert(1)");
  await expect(page.getByText("Enter an address that starts with https://")).toBeVisible();
  await address.fill("https://harbour.example.com/visit");
  await expect(page.getByText("Enter an address that starts with https://")).toHaveCount(0);
  await saveChanges(page);

  await page.getByRole("button", { name: "Send me a test" }).click();
  await expect(page.getByText(`Test sent to ${member.email}.`, { exact: true })).toBeVisible();
  await expect.poll(async () => (await inbox(member.email)).length).toBe(1);
  const [{ source }] = await inbox(member.email);
  expect(header(source, "Subject")).toBe(`[Test] News ${run}`);
  expect(header(source, "From")).toContain(`news@news-${run}.example.test`);
  const body = decodedBody(source);
  for (const part of ["#7a1fa2", "https://harbour.example.com/visit", "Harbour Ltd", "Unsubscribe"]) expect(body).toContain(part);
  expect(body).not.toContain("{{");

  // Saved as it was left, and gone once deleted.
  await page.reload();
  await expect(text.getByText("from the harbour")).toBeVisible();
  await page.getByRole("button", { name: "Delete template" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete template" }).click();
  await expect(page).toHaveURL(/marketing\/templates$/);
});
