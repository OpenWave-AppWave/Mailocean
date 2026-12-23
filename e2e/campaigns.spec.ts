import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { chooseAudience, createCampaign, createMember, expect, openCampaignPage, saveChanges, signIn, test } from "./fixtures";
import { addGreenMailMailbox, sql } from "./mail";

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

  await createCampaign(page, `Kampania ${r}`, product);
  await chooseAudience(page, [list], [`a.${r}@mo-${r}.example.test`, `b.${r}@mo-${r}.example.test`]);
  await expect(page.getByRole("region", { name: "Recipients and mailboxes" }).getByText(/Total to email .*: 2$/)).toBeVisible();

  await page.getByRole("link", { name: "Next: Sequence" }).click();
  await expect(page).toHaveURL(/\/sequence$/);
  await page.getByLabel("Subject — step 1, variant A").fill("{{company|Twoja firma}}: audyt");
  await page.getByLabel("Body — step 1, variant A").fill("{Cześć|Cześć} {{firstName}}, sprawdzimy Twój sklep. {{nieznana}}");
  await expect(page.getByText("Unknown variable nieznana.")).toBeVisible();
  await page.getByLabel("Body — step 1, variant A").fill("{Cześć|Cześć} {{firstName}}, sprawdzimy Twój sklep.");
  // The live preview follows the step being edited, for the first recipient.
  const live = page.getByRole("complementary", { name: "Live preview" });
  await expect(live).toContainText("sprawdzimy Twój sklep.");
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
  // Keyboard-accessible reordering: step 3 up and back down.
  await page.getByRole("button", { name: "Move step 3 up" }).click();
  await expect(page.getByLabel("Body — step 2, variant A")).toHaveValue("Ostatnia wiadomość.");
  await page.getByRole("button", { name: "Move step 2 down" }).click();
  await expect(page.getByLabel("Body — step 3, variant A")).toHaveValue("Ostatnia wiadomość.");
  // Leaving with unsaved changes asks first; "Save and continue" saves the sequence.
  await page.getByRole("link", { name: "Next: Schedule" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Save and continue" }).click();
  await expect(page).toHaveURL(/\/schedule$/);

  await page.getByRole("link", { name: "Next: Review and launch" }).click();
  const readiness = page.getByRole("region", { name: "Readiness" });
  await expect(readiness.getByText("Ready to launch")).toBeVisible();
  await expect(readiness.getByText("No value for firstName and no fallback: 1 contact")).toBeVisible();
  await expect(readiness.getByText("Working mailboxes: 2 of 2")).toBeVisible();
  await expect(page.getByRole("button", { name: "Readiness 6/6" })).toBeVisible();

  await openCampaignPage(page, "sequence");
  await expect(page.getByLabel("Send after (days) — step 3")).toHaveValue("5");
  await expect(page.getByRole("tab", { name: "Variant B" })).toBeVisible();

  await openCampaignPage(page, "review");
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
  const member = createMember("picker");
  await signIn(page, member);
  const r = run();
  const domain = `pick-${r}.example.test`;
  const name = `Skrzynki ${r}`;
  await addGreenMailMailbox(page, `a.${r}@${domain}`);
  await addGreenMailMailbox(page, `b.${r}@${domain}`);
  await createCampaign(page, name);

  const audience = page.getByRole("region", { name: "Recipients and mailboxes" });
  await audience.getByLabel("Find mailboxes").fill(r);
  await audience.getByLabel(`Whole domain ${domain}`).check();
  await expect(audience.getByText(/^2 mailboxes selected, up to \d+ emails a day$/)).toBeVisible();
  await audience.getByLabel(`b.${r}@${domain}`).uncheck();
  await expect(audience.getByText(/^1 mailbox selected/)).toBeVisible();
  await expect(audience.getByLabel(`Whole domain ${domain}`)).not.toBeChecked();
  await audience.getByLabel("Find mailboxes").fill("no-such-mailbox");
  await expect(audience.getByText("No mailbox matches.")).toBeVisible();
  await saveChanges(page);

  await page.goto("/mailboxes");
  await page.getByRole("link", { name: `b.${r}@${domain}` }).click();
  const campaigns = page.getByRole("region", { name: "Campaigns" });
  await expect(campaigns.getByText("Not in any campaign yet.")).toBeVisible();
  await campaigns.getByLabel("Add to campaign").selectOption({ label: `${name} (Draft)` });
  await campaigns.getByRole("button", { name: "Add" }).click();
  await expect(campaigns.getByRole("link", { name })).toBeVisible();

  await campaigns.getByRole("link", { name }).click();
  await expect(page.getByRole("region", { name: "Recipients and mailboxes" }).getByLabel(`Whole domain ${domain}`)).toBeChecked();
  await page.goBack();
  await campaigns.getByRole("button", { name: `Remove from ${name}` }).click();
  await expect(campaigns.getByText("Not in any campaign yet.")).toBeVisible();

  // Once it sends, another mailbox takes the member's own password, here and in the campaign.
  sql(`update campaign set status = 'active' where name = '${name}'`);
  await page.reload();
  await campaigns.getByLabel("Add to campaign").selectOption({ label: `${name} (Active)` });
  await campaigns.getByLabel("Your MailOcean password").fill("not-the-right-one");
  await campaigns.getByRole("button", { name: "Add" }).click();
  await expect(campaigns.getByRole("alert")).toContainText("The current password is wrong.");
  await campaigns.getByLabel("Your MailOcean password").fill(member.password);
  await campaigns.getByRole("button", { name: "Add" }).click();
  await campaigns.getByRole("link", { name }).click();
  await expect(page).toHaveURL(/\/campaigns\/[0-9a-f-]{36}/);
  await openCampaignPage(page, "audience");
  const whole = audience.getByLabel(`Whole domain ${domain}`);
  await expect(whole).toBeChecked();
  // Taking them out needs nothing, putting them back does.
  await whole.uncheck();
  await expect(audience.getByLabel("Your MailOcean password")).toHaveCount(0);
  await saveChanges(page);
  await page.reload();
  await whole.check();
  await audience.getByLabel("Your MailOcean password").fill(member.password);
  await saveChanges(page);
  await page.reload();
  await expect(whole).toBeChecked();
});

test("a sequence is saved as a template and reused, the campaign is duplicated, and the template deleted", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, createMember("templates"));
  const r = run();
  await createCampaign(page, `Wzór ${r}`);
  await openCampaignPage(page, "sequence");
  await page.getByLabel("Subject — step 1, variant A").fill("Szablonowy temat");
  await page.getByLabel("Body — step 1, variant A").fill("Szablonowa treść.");
  await page.getByRole("button", { name: "Save as template" }).click();
  await page.getByLabel("Template name").fill(`Szablon ${r}`);
  await page.getByRole("alertdialog").getByRole("button", { name: "Save template" }).click();
  await expect(page.getByText("Template saved.")).toBeVisible();
  await saveChanges(page);

  await openCampaignPage(page, "settings");
  const original = page.url();
  await page.getByRole("button", { name: "Duplicate campaign" }).click();
  await expect(page.getByRole("heading", { name: `Wzór ${r} (copy)` })).toBeVisible();
  expect(page.url()).not.toBe(original);
  await openCampaignPage(page, "sequence");
  await expect(page.getByLabel("Body — step 1, variant A")).toHaveValue("Szablonowa treść.");

  await createCampaign(page, `Z szablonu ${r}`);
  await openCampaignPage(page, "sequence");
  await page.getByLabel("Template", { exact: true }).selectOption({ label: `Szablon ${r}` });
  await page.getByRole("button", { name: "Use template" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Use template" }).click();
  await expect(page.getByLabel("Subject — step 1, variant A")).toHaveValue("Szablonowy temat");
  await saveChanges(page);

  await page.goto("/campaigns/templates");
  await page.getByRole("button", { name: `Delete template Szablon ${r}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("cell", { name: `Szablon ${r}` })).toHaveCount(0);
});
