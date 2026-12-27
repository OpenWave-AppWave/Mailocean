import { createMember, expect, signIn, test } from "./fixtures";
import { sql } from "./mail";

test("a segment counts while its conditions change, and a newsletter tests two subjects on it", async ({ page }) => {
  test.setTimeout(120_000);
  const member = createMember("segments");
  const run = Date.now().toString(36);
  const brand = `Lagoon ${run}`;
  await signIn(page, member);
  await page.goto("/marketing/brands/new");
  await page.getByLabel("Brand name").fill(brand);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/brands\/[0-9a-f-]{36}$/);
  const brandId = page.url().split("/").at(-1);
  // Three subscribers of a list; the form and the file have tests of their own.
  sql(`with l as (insert into mailing_list (brand_id, name) values ('${brandId}', 'News ${run}') returning id), c as (insert into contact (email, company, email_status, newsletter_only) select 'p' || n || '.${run}@example.com', case when n = 1 then 'Harbour' end, 'valid', true from generate_series(1, 3) n returning id) insert into subscription (list_id, contact_id, source, consent_at, consent_text) select l.id, c.id, 'import', now(), 'News' from l, c`);

  await page.goto("/marketing/subscribers");
  await page.getByRole("link", { name: `New segment: ${brand}` }).click();
  const count = page.getByRole("status").filter({ hasText: "Matches now" });
  await expect(count).toContainText("0 people");
  await page.getByLabel("Condition 1: kind").click();
  await page.getByRole("option", { name: "Contact field" }).click();
  await page.getByLabel("Condition 1: field").click();
  await page.getByRole("option", { name: "Company" }).click();
  await expect(count).toContainText("2 people");
  await page.getByLabel("Condition 1: value").fill("harbour");
  await expect(count).toContainText("1 person");
  // A worn mouse button clicks twice at once: only the one condition goes, not the next that takes its place right away.
  for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Add condition" }).click();
  const removes = page.getByRole("button", { name: /^Remove condition/ });
  await expect(removes).toHaveCount(3);
  const pressed = await removes.nth(1).evaluate(async (button) => {
    const { x, y, width, height } = button.getBoundingClientRect();
    const at = { clientX: x + width / 2, clientY: y + height / 2 };
    const names: (string | null | undefined)[] = [];
    for (let i = 0; i < 2; i++) {
      const target = document.elementFromPoint(at.clientX, at.clientY)?.closest("button");
      names.push(target?.ariaLabel);
      target?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: i + 1, ...at }));
      await new Promise((done) => setTimeout(done));
    }
    return names;
  });
  expect(pressed[1]).toBe(pressed[0]);
  await expect(removes).toHaveCount(2);
  // Two presses of Enter are one as well: the next condition does not get the button that is in focus.
  await page.getByRole("button", { name: "Add condition" }).click();
  await expect(removes).toHaveCount(3);
  await removes.nth(1).press("Enter");
  await page.keyboard.press("Enter");
  await expect(removes).toHaveCount(2);
  await removes.nth(1).press("Enter");
  await expect(removes).toHaveCount(1);
  await expect(count).toContainText("1 person");
  await page.getByLabel("Name", { exact: true }).fill(`Harbour ${run}`);
  await page.getByRole("button", { name: "Save segment" }).click();
  await expect(page).toHaveURL(/\/marketing\/subscribers$/);
  await expect(page.getByRole("link", { name: `Harbour ${run}` })).toBeVisible();

  await page.goto("/marketing/templates");
  const chooser = page.getByLabel("Brand", { exact: true });
  if (await chooser.count()) {
    await chooser.click();
    await page.getByRole("option", { name: brand }).click();
  }
  await page.getByRole("button", { name: "Announcement" }).click();
  await expect(page).toHaveURL(/templates\/[0-9a-f-]{36}$/);
  await page.goto("/marketing/newsletters");
  await page.getByLabel("Name", { exact: true }).fill(`Two subjects ${run}`);
  await page.getByLabel("Template", { exact: true }).click();
  await page.getByRole("option", { name: new RegExp(brand) }).click();
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page).toHaveURL(/newsletters\/[0-9a-f-]{36}$/);
  await page.getByLabel("Segment").click();
  await page.getByRole("option", { name: `Harbour ${run}` }).click();
  await page.getByLabel("Test two subjects").check();
  await page.getByLabel("Second subject").fill("Look, {{nobody}}");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // The second subject is checked like the first.
  await expect(page.getByText("The message uses a variable that has no value.").first()).toBeVisible();
  await page.getByLabel("Second subject").fill("Look, {{firstName|you}}");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // Not only on its way: the button says "Saving…" meanwhile.
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Second subject")).toHaveValue("Look, {{firstName|you}}");
  await expect(page.getByLabel("Segment")).toContainText(`Harbour ${run}`);

  // A draft uses it, so it stays.
  await page.goto("/marketing/subscribers");
  await page.getByRole("link", { name: `Harbour ${run}` }).click();
  await page.getByRole("button", { name: "Delete segment" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete segment" }).click();
  await expect(page.getByText("A newsletter uses it")).toBeVisible();
});
