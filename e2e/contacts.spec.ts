import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { createMember, expect, signIn, test } from "./fixtures";

// Polish Excel saves CSV as Windows-1250; Node has no encoder for it, so map the Polish letters by hand.
const CP1250: Record<string, number> = { ą: 0xb9, ć: 0xe6, ę: 0xea, ł: 0xb3, ń: 0xf1, ó: 0xf3, ś: 0x9c, ź: 0x9f, ż: 0xbf, Ł: 0xa3, Ż: 0xaf, Ś: 0x8c, Ó: 0xd3 };
const cp1250 = (text: string) => Buffer.from([...text].map((ch) => CP1250[ch] ?? ch.charCodeAt(0)));
const run = () => randomBytes(4).toString("hex");
const formAlert = (page: Page) => page.locator("main").getByRole("alert");

test("a Windows-1250 semicolon CSV is imported with mapping, merging, blocklist and summary", async ({ page }) => {
  await signIn(page, createMember("importer"));
  const r = run();
  await page.goto("/contacts/blocklist");
  await page.getByLabel("Addresses and domains").fill(`stop.${r}@gmail.com`);
  await page.getByRole("button", { name: "Block", exact: true }).click();
  await expect(page.getByText("Added: 1, already listed: 0.")).toBeVisible();

  const csv = [
    "Imię;Nazwisko;Adres e-mail;Firma;Miasto",
    `Zażółć;Gęślą;zz.${r}@gmail.com;"Firma; Sp. z o.o.";"Łódź\nBałuty"`,
    `Jan;Kowalski; JAN.${r}@GMAIL.COM ;Acme;Kraków`,
    `Jan;;jan.${r}@gmail.com;;Gdańsk`,
    "Ola;;to-nie-adres;;",
    `Ewa;;ewa.${r}@nomx-${r}.invalid;;`,
    `Stop;;stop.${r}@gmail.com;;`,
  ].join("\r\n");
  await page.goto("/contacts/import");
  await page.getByLabel("CSV file", { exact: true }).setInputFiles({ name: "targi.csv", mimeType: "text/csv", buffer: cp1250(csv) });
  await expect(page.getByLabel("Field for column Imię")).toHaveValue("std:firstName");
  await expect(page.getByLabel("Field for column Adres e-mail")).toHaveValue("std:email");
  await expect(page.getByLabel("Field for column Miasto")).toHaveValue("custom:city");
  await expect(page.getByText("Zażółć")).toBeVisible();
  await page.getByRole("radio", { name: "New list" }).check();
  await page.getByLabel("List name").fill(`Targi ${r}`);
  await page.getByRole("button", { name: "Import 6 rows" }).click();

  const summary = page.getByRole("region", { name: "Import summary" });
  await expect(summary.getByText("Added").locator("..")).toContainText("3");
  await expect(summary.getByText("Invalid address", { exact: true }).locator("..")).toContainText("1");
  await expect(summary.getByRole("row", { name: /^5 to-nie-adres not a valid email address$/ })).toBeVisible();
  await expect(summary.getByRole("row", { name: new RegExp(`^7 stop\\.${r}@gmail\\.com address or domain is blocklisted, or the person was erased on request$`) })).toBeVisible();

  await page.getByRole("link", { name: "Show the list's contacts" }).click();
  await expect(page.getByRole("heading", { name: "3 contacts" })).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(`ewa\\.${r}`) })).toContainText("Invalid address");
  await page.getByRole("link", { name: "Zażółć Gęślą" }).click();
  await expect(page.getByLabel("First name")).toHaveValue("Zażółć");
  await expect(page.getByLabel("Company")).toHaveValue("Firma; Sp. z o.o.");
  await expect(page.getByLabel("Field value 1")).toHaveValue("Łódź\nBałuty".replace("\n", ""));
});

test("contacts are added by hand, kept unique, moved between lists and erased with a block", async ({ page }) => {
  await signIn(page, createMember("contacts"));
  const r = run();
  await page.goto("/contacts/lists");
  for (const name of [`Alfa ${r}`, `Beta ${r}`]) {
    await page.getByLabel("New list").fill(name);
    await page.getByRole("button", { name: "Create list" }).click();
    await expect(page.getByRole("link", { name })).toBeVisible();
  }

  const email = `reczny.${r}@gmail.com`;
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("First name").fill("Ręczny");
  await page.getByLabel(`Alfa ${r}`).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: email })).toBeVisible();
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByLabel("Field name 1").fill("Branża");
  await page.getByLabel("Field value 1").fill("IT");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Field name 1")).toHaveValue("branza");

  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(email.toUpperCase());
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(formAlert(page)).toHaveText("A contact with this address already exists.");
  await expect(page.getByRole("link", { name: "Open the existing contact" })).toBeVisible();

  await page.goto("/contacts");
  await page.getByLabel("Search", { exact: true }).fill("Ręczny");
  await page.getByLabel("List", { exact: true }).selectOption({ label: `Alfa ${r}` });
  await expect(page.getByRole("heading", { name: "1 contact" })).toBeVisible();
  await page.getByLabel(`Select ${email}`).check();
  await page.getByLabel("Target list").selectOption({ label: `Beta ${r}` });
  await page.getByRole("button", { name: "Add to list" }).click();
  await expect(page.getByText("Added to the list: 1.")).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(email.replace(".", "\\.")) })).toContainText(`Alfa ${r}, Beta ${r}`);
  await page.getByLabel(`Select ${email}`).check();
  await page.getByRole("button", { name: "Remove from this list" }).click();
  await expect(page.getByRole("heading", { name: "0 contacts" })).toBeVisible();

  await page.goto("/contacts/lists");
  await page.getByRole("button", { name: `Rename list Beta ${r}` }).click();
  await page.getByRole("textbox", { name: `Rename list Beta ${r}` }).fill(`Gamma ${r}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("link", { name: `Gamma ${r}` })).toBeVisible();
  await page.getByRole("button", { name: `Delete list Gamma ${r}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("link", { name: `Gamma ${r}` })).toHaveCount(0);

  await page.goto("/contacts?q=" + encodeURIComponent(email));
  await page.getByRole("row", { name: new RegExp(email.replace(".", "\\.")) }).getByRole("link").click();
  await page.getByRole("button", { name: "Delete contact" }).click();
  await page.getByRole("alertdialog").getByLabel(/Also add the address to the blocklist/).check();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete contact" }).click();
  await expect(page).toHaveURL(/\/contacts$/);
  await page.goto(`/contacts/blocklist?q=${encodeURIComponent(email)}`);
  await expect(page.getByRole("cell", { name: email, exact: true })).toBeVisible();

  // Adding the blocked address again is refused, with who blocked it and a way to the entry.
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(formAlert(page)).toContainText(`The address ${email} is on the blocklist, so the contact was not added.`);
  await expect(formAlert(page)).toContainText(/ blocked it \(/);
  await page.getByRole("link", { name: "Open the blocklist" }).click();
  await expect(page.getByRole("cell", { name: email, exact: true })).toBeVisible();
});

test("export downloads semicolon CSV with neutralised formulas", async ({ page }) => {
  await signIn(page, createMember("exporter"));
  const r = run();
  await page.goto("/contacts/lists");
  await page.getByLabel("New list").fill(`Eksport ${r}`);
  await page.getByRole("button", { name: "Create list" }).click();
  // Navigating away before the action finishes would cancel it.
  await expect(page.getByRole("link", { name: `Eksport ${r}` })).toBeVisible();
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(`formula.${r}@gmail.com`);
  await page.getByLabel("First name").fill("=HYPERLINK(\"http://evil.example\")");
  await page.getByLabel(`Eksport ${r}`).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: `formula.${r}@gmail.com` })).toBeVisible();

  await page.goto("/contacts");
  await page.getByLabel("List", { exact: true }).selectOption({ label: `Eksport ${r}` });
  await expect(page).toHaveURL(/list=/);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export these" }).click()]);
  const content = await readFile(await download.path(), "utf8");
  expect(content.startsWith("\uFEFF\"email\";\"first_name\"")).toBe(true);
  expect(content).toContain(`"formula.${r}@gmail.com";"'=HYPERLINK(""http://evil.example"")"`);
});

test("the contact list filters as you type, sorts by column, clears from chips and saves a selection to a new list", async ({ page }) => {
  await signIn(page, createMember("filters"));
  const r = run();
  for (const [first, company] of [
    ["Ada", `Beta ${r}`],
    ["Ewa", `Alfa ${r}`],
    ["Iza", `Gamma ${r}`],
  ]) {
    await page.goto("/contacts/new");
    await page.getByLabel("Email").fill(`${first.toLowerCase()}.${r}@gmail.com`);
    await page.getByLabel("First name").fill(first);
    await page.getByLabel("Company").fill(company);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: `${first.toLowerCase()}.${r}@gmail.com` })).toBeVisible();
  }

  await page.goto("/contacts");
  await page.getByLabel("Search", { exact: true }).fill(r);
  await expect(page).toHaveURL(new RegExp(`q=${r}`));
  await expect(page.getByRole("heading", { name: "3 contacts" })).toBeVisible();
  const companies = page.locator("tbody tr td:nth-child(3)");
  await page.getByRole("link", { name: "Company" }).click();
  await expect(page.getByRole("columnheader", { name: "Company" })).toHaveAttribute("aria-sort", "ascending");
  await expect(companies).toHaveText([`Alfa ${r}`, `Beta ${r}`, `Gamma ${r}`]);
  await page.getByRole("link", { name: "Company" }).click();
  await expect(page.getByRole("columnheader", { name: "Company" })).toHaveAttribute("aria-sort", "descending");
  await expect(companies).toHaveText([`Gamma ${r}`, `Beta ${r}`, `Alfa ${r}`]);

  await page.getByLabel("Lead stage", { exact: true }).selectOption("Any lead");
  await expect(page.getByRole("heading", { name: "0 contacts" })).toBeVisible();
  await page.getByRole("link", { name: "Remove filter Lead stage: Any lead" }).click();
  await expect(page.getByLabel("Lead stage", { exact: true })).toHaveValue("");
  await expect(page.getByRole("heading", { name: "3 contacts" })).toBeVisible();
  // The search box keeps the text; sort survives a filter change.
  await expect(page.getByLabel("Search", { exact: true })).toHaveValue(r);
  await expect(page).toHaveURL(/sort=company&dir=desc/);

  await page.getByLabel("Select all on this page").check();
  await page.getByLabel("Target list").selectOption("New list…");
  await page.getByLabel("New list name").fill(`Nowa ${r}`);
  await page.getByRole("button", { name: "Add to list" }).click();
  await expect(page.getByText("Added to the list: 3.")).toBeVisible();
  await page.getByLabel("List", { exact: true }).selectOption({ label: `Nowa ${r}` });
  await expect(page.getByRole("link", { name: `Remove filter List: Nowa ${r}` })).toBeVisible();

  await page.getByRole("link", { name: "Added today" }).click();
  await expect(page.getByRole("link", { name: "Added today" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByLabel("Search", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("List", { exact: true })).toHaveValue("");
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page.getByRole("link", { name: "All", exact: true })).toHaveAttribute("aria-current", "page");
});
