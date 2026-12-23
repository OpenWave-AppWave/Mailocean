import { createMember, expect, signIn, test } from "./fixtures";

test("a brand gets its look and a sender that is checked before it is saved", async ({ page }) => {
  const member = createMember("brands");
  const run = Date.now().toString(36);
  await signIn(page, member);
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Brands" }).click();
  await page.getByRole("main").getByRole("link", { name: "Add brand" }).click();

  await page.getByLabel("Brand name").fill(`Shop ${run}`);
  await page.getByLabel("Website").fill("https://shop.example.com");
  // The sample warns before a reader has to squint.
  await page.getByLabel("Buttons and links", { exact: true }).fill("#ffe066");
  await expect(page.getByText("The text on buttons is hard to read.")).toBeVisible();
  await page.getByLabel("Buttons and links", { exact: true }).fill("#0f766e");
  await expect(page.getByText("The text on buttons is hard to read.")).toHaveCount(0);
  await page.getByLabel("Domains for links").fill("not a domain!");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Check this field: Domains for links.")).toBeVisible();
  await page.getByLabel("Domains for links").fill("https://shop.example.com/orders\nblog.example.com");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/marketing\/brands\/[0-9a-f-]{36}$/);
  await expect(page.getByLabel("Domains for links")).toHaveValue("shop.example.com\nblog.example.com");

  const card = page.getByRole("region", { name: "Transactional mail" });
  await expect(card.getByText("Not set up")).toBeVisible();
  await card.getByLabel("Sender name").fill("Shop");
  await card.getByLabel("Sender address").fill("orders@gmail.com");
  await card.getByLabel("SMTP server").fill("greenmail");
  await card.getByLabel("Port").fill("3465");
  await card.getByLabel("Login").fill("jan");
  await card.getByLabel("Server password").fill("greenmail-pass-123");
  await card.getByLabel("Your MailOcean password").fill(member.password);
  await card.getByRole("button", { name: "Test and save" }).click();
  await expect(card.getByRole("alert")).toContainText("Use an address on your own domain");

  await card.getByLabel("Sender address").fill(`orders@mail-${run}.example.test`);
  await card.getByLabel("Server password").fill("wrong");
  await card.getByLabel("Your MailOcean password").fill(member.password);
  await card.getByRole("button", { name: "Test and save" }).click();
  await expect(card.getByRole("alert")).toContainText("wrong login or password");

  await card.getByLabel("Server password").fill("greenmail-pass-123");
  await card.getByLabel("Your MailOcean password").fill(member.password);
  await card.getByRole("button", { name: "Test and save" }).click();
  await expect(card.getByText("Working", { exact: true })).toBeVisible();
  await expect(card.getByText(`orders@mail-${run}.example.test`)).toBeVisible();
  // Saved: no field, least of all the password.
  await expect(card.getByRole("textbox")).toHaveCount(0);
  await card.getByRole("button", { name: /^Test now/ }).click();
  await expect(page.getByText("Signed in, the server works.", { exact: true })).toBeVisible();

  // The name of the sender needs nothing more; another server asks who it is.
  await card.getByRole("button", { name: /^Change/ }).click();
  await expect(card.getByLabel("Your MailOcean password")).toHaveCount(0);
  await card.getByLabel("SMTP server").fill("smtp.other.example");
  await expect(card.getByLabel("Your MailOcean password")).toBeVisible();
  await card.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Delete brand" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete brand" }).click();
  await expect(page).toHaveURL(/\/marketing\/brands$/);
  await expect(page.getByRole("link", { name: `Shop ${run}` })).toHaveCount(0);
});
