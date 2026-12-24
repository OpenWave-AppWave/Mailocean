import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { createMember, expect, newUserPage, signIn, test } from "./fixtures";

const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const VARIANTS = [
  { colorScheme: "light", locale: "en-US" },
  { colorScheme: "dark", locale: "en-US" },
  { colorScheme: "light", locale: "pl-PL" },
  { colorScheme: "dark", locale: "pl-PL" },
] as const;

async function audit(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${path}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

for (const variant of VARIANTS) {
  test(`pages have no WCAG 2.1 AA violations (${variant.colorScheme}, ${variant.locale})`, async ({ browser }) => {
    // Twenty pages per variant: far more than the default 30 s.
    test.setTimeout(240_000);
    const visitor = await newUserPage(browser, variant);
    await audit(visitor, "/sign-in");
    await audit(visitor, "/invite/not-a-real-token");
    await audit(visitor, "/forgot-password");
    await audit(visitor, "/reset-password/not-a-real-token");

    const member = createMember("a11y");
    const page = await newUserPage(browser, variant);
    await signIn(page, member);
    await expect(page).toHaveURL(/\/$/);
    for (const path of ["/", "/team", "/account", "/mailboxes", "/mailboxes/new", "/mailboxes/import", "/domains", "/contacts", "/contacts/new", "/contacts/import", "/contacts/lists", "/contacts/blocklist", "/campaigns", "/campaigns/products", "/campaigns/products/new", "/campaigns/templates", "/campaigns/media", "/inbox", "/crm", "/crm/tasks", "/decisions", "/marketing/newsletters", "/marketing/series", "/marketing/subscribers", "/marketing/templates", "/marketing/log", "/marketing/brands", "/marketing/brands/new", "/integrations", "/prospects", "/prospects/maps", "/?days=custom&from=2026-11-01&to=2026-12-01"]) await audit(page, path);
    for (const prefix of ["/domains/", "/contacts/", "/campaigns/", "/mailboxes/", "/marketing/newsletters/", "/marketing/series/", "/marketing/subscribers/", "/marketing/subscribers/segments/", "/marketing/templates/", "/marketing/brands/"]) {
      // Segments are listed with the subscribers.
      await page.goto(prefix.replace("/segments/", "/").slice(0, -1));
      const href = await page.locator(`main a[href^="${prefix}"]:not([href$="/new"]):not([href*="/lists"]):not([href*="/import"]):not([href*="/blocklist"]):not([href*="/export"]):not([href*="/products"]):not([href*="/media"]):not([href^="/campaigns/templates"])`).first().getAttribute("href", { timeout: 2_000 }).catch(() => null);
      if (href) {
        await audit(page, href);
        // Campaign and mailbox statistics tabs; every step of the campaign builder.
        if (prefix === "/campaigns/" || prefix === "/mailboxes/") await audit(page, `${href}/stats`);
        if (prefix === "/campaigns/") for (const step of ["audience", "sequence", "schedule", "review", "settings"]) await audit(page, `${href}/${step}`);
        if (prefix === "/mailboxes/") await audit(page, `${href}/messages`);
      }
    }
  });
}
