import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { createMember, expect, signIn, test } from "./fixtures";
import { addGreenMailMailbox } from "./mail";

const run = () => randomBytes(4).toString("hex");

async function addContact(page: Page, email: string, list: string, fields: { firstName?: string; company?: string }) {
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(email);
  if (fields.firstName) await page.getByLabel("First name").fill(fields.firstName);
  if (fields.company) await page.getByLabel("Company").fill(fields.company);
  await page.getByLabel(list).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: email })).toBeVisible();
}

test("a campaign is built for a product with three steps, a list, two mailboxes and a per-contact preview", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, createMember("campaigns"));
  const r = run();
  const product = `Audyt ${r}`;
  const list = `Odbiorcy ${r}`;

  await page.goto("/campaigns/products/new");
  await page.getByLabel("Name").fill(product);
  await page.getByLabel("Description").fill("Techniczny audyt SEO sklepu.");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("link", { name: product })).toBeVisible();

  await page.goto("/contacts/lists");
  await page.getByLabel("New list").fill(list);
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: list })).toBeVisible();
  await addContact(page, `ola.${r}@gmail.com`, list, { firstName: "Ola", company: "Acme" });
  await addContact(page, `anon.${r}@gmail.com`, list, {});
  await addGreenMailMailbox(page, `a.${r}@mo-${r}.example.test`);
  await addGreenMailMailbox(page, `b.${r}@mo-${r}.example.test`);

  await page.goto("/campaigns");
  await page.getByLabel("Campaign name").fill(`Kampania ${r}`);
  await page.getByLabel("Product").selectOption({ label: product });
  await page.getByRole("button", { name: "Create campaign" }).click();
  await expect(page.getByRole("heading", { name: `Kampania ${r}` })).toBeVisible();

  await page.getByLabel("Subject — step 1, variant A").fill("{{company|Twoja firma}}: audyt");
  await page.getByLabel("Body — step 1, variant A").fill("{Cześć|Cześć} {{firstName}}, sprawdzimy Twój sklep. {{nieznana}}");
  await expect(page.getByText("Unknown variable nieznana.")).toBeVisible();
  await page.getByLabel("Body — step 1, variant A").fill("{Cześć|Cześć} {{firstName}}, sprawdzimy Twój sklep.");
  await page.getByRole("button", { name: "Add variant" }).click();
  await page.getByLabel("Subject — step 1, variant B").fill("Pytanie do {{company|Ciebie}}");
  for (const [number, delay, body] of [
    [2, "3", "Wracam z pytaniem, {{firstName|Dzień dobry}}."],
    [3, "5", "Ostatnia wiadomość."],
  ] as const) {
    await page.getByRole("button", { name: "Add step" }).click();
    await page.getByLabel(`Send after (days) — step ${number}`).fill(delay);
    await page.getByLabel(`Body — step ${number}, variant A`).fill(body);
  }
  await page.getByRole("button", { name: "Save sequence" }).click();
  await expect(page.getByRole("region", { name: "Sequence" }).getByText("Saved.")).toBeVisible();

  const audience = page.getByRole("region", { name: "Recipients and mailboxes" });
  await audience.getByLabel(list).check();
  await audience.getByLabel(`a.${r}@mo-${r}.example.test`).check();
  await audience.getByLabel(`b.${r}@mo-${r}.example.test`).check();
  await audience.getByRole("button", { name: "Save" }).click();
  await expect(audience.getByText("Saved.")).toBeVisible();
  await expect(audience.getByText(/Total to email .*: 2$/)).toBeVisible();

  const readiness = page.getByRole("region", { name: "Readiness" });
  await expect(readiness.getByText("Ready to launch")).toBeVisible();
  await expect(readiness.getByText("No value for firstName and no fallback: 1 contact")).toBeVisible();
  await expect(readiness.getByText("Working mailboxes: 2 of 2")).toBeVisible();

  await page.reload();
  await expect(page.getByLabel("Send after (days) — step 3")).toHaveValue("5");
  await expect(page.getByRole("button", { name: "Variant B" })).toBeVisible();

  const preview = page.getByRole("region", { name: "Preview" });
  await preview.getByLabel("Contact from the recipients").fill(r);
  await preview.getByRole("button", { name: "Search" }).click();
  await preview.getByRole("button", { name: `ola.${r}@gmail.com` }).click();
  const first = preview.getByRole("article").first();
  await expect(first).toContainText("Subject: Acme: audyt");
  await expect(first).toContainText("Cześć Ola, sprawdzimy Twój sklep.");
  await expect(first).toContainText("Subject: Pytanie do Acme");
  await expect(preview.getByRole("article").nth(1)).toContainText("Subject: Re: Acme: audyt");
  await expect(preview.getByRole("article").nth(1)).toContainText("3 days after the previous step");

  await preview.getByRole("button", { name: `anon.${r}@gmail.com` }).click();
  await expect(first.locator("mark")).toHaveText(["{{firstName}}", "{{firstName}}"]);
  await expect(first).toContainText("Missing values: firstName");
  await expect(first).toContainText("Subject: Twoja firma: audyt");

  await page.goto("/campaigns/products");
  await page.getByRole("link", { name: product }).click();
  await page.getByRole("button", { name: "Delete product" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete product" }).click();
  await expect(page).toHaveURL(/\/campaigns\/products$/);
  await page.goto("/campaigns");
  const row = page.getByRole("row", { name: new RegExp(`Kampania ${r}`) });
  await expect(row).toContainText("—");
  await expect(row).toContainText("Draft");
});

test("sending mailboxes are picked by domain and search, and assigned from the mailbox page", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, createMember("picker"));
  const r = run();
  const domain = `pick-${r}.example.test`;
  const name = `Skrzynki ${r}`;
  await addGreenMailMailbox(page, `a.${r}@${domain}`);
  await addGreenMailMailbox(page, `b.${r}@${domain}`);
  await page.goto("/campaigns");
  await page.getByLabel("Campaign name").fill(name);
  await page.getByRole("button", { name: "Create campaign" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();

  const audience = page.getByRole("region", { name: "Recipients and mailboxes" });
  await audience.getByLabel("Find mailboxes").fill(r);
  await audience.getByLabel(`Whole domain ${domain}`).check();
  await expect(audience.getByText(/^2 mailboxes selected · up to \d+ emails a day$/)).toBeVisible();
  await audience.getByLabel(`b.${r}@${domain}`).uncheck();
  await expect(audience.getByText(/^1 mailbox selected/)).toBeVisible();
  await expect(audience.getByLabel(`Whole domain ${domain}`)).not.toBeChecked();
  await audience.getByLabel("Find mailboxes").fill("no-such-mailbox");
  await expect(audience.getByText("No mailbox matches.")).toBeVisible();
  await audience.getByRole("button", { name: "Save" }).click();
  await expect(audience.getByText("Saved.")).toBeVisible();

  await page.goto("/mailboxes");
  await page.getByRole("link", { name: `b.${r}@${domain}` }).click();
  const campaigns = page.getByRole("region", { name: "Campaigns" });
  await expect(campaigns.getByText("Not in any campaign yet.")).toBeVisible();
  await campaigns.getByLabel("Add to campaign").selectOption({ label: `${name} · Draft` });
  await campaigns.getByRole("button", { name: "Add" }).click();
  await expect(campaigns.getByRole("link", { name })).toBeVisible();

  await campaigns.getByRole("link", { name }).click();
  await expect(page.getByRole("region", { name: "Recipients and mailboxes" }).getByLabel(`Whole domain ${domain}`)).toBeChecked();
  await page.goBack();
  await campaigns.getByRole("button", { name: `Remove from ${name}` }).click();
  await expect(campaigns.getByText("Not in any campaign yet.")).toBeVisible();
});
