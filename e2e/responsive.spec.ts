import { execFileSync } from "node:child_process";
import { createMember, expect, signIn, test } from "./fixtures";

// The page never scrolls sideways (DESIGN.md, Layout): every main page at six widths. Scroll boxes inside it (tables, tab
// rows, the CRM board) may; the document may not. Detail pages use whatever records the local database holds; a page whose
// record is missing is left out rather than failing.
const WIDTHS = [320, 390, 768, 1024, 1440, 1920];

const one = (statement: string) =>
  execFileSync("docker", ["compose", "exec", "-T", "db", "psql", "-U", "mailocean", "-d", "mailocean", "-tAc", statement], { encoding: "utf8" }).trim().split("\n")[0] || null;

function pages() {
  const detail = (path: string, id: string | null) => (id ? [path.replace(":id", id)] : []);
  const draft = one("select id from campaign where status = 'draft' order by created_at desc limit 1");
  const launched = one("select id from campaign where status <> 'draft' order by created_at desc limit 1");
  const mailbox = one("select id from mailbox order by created_at desc limit 1");
  return [
    "/",
    "/campaigns",
    ...["audience", "sequence", "schedule", "review", "settings"].flatMap((step) => detail(`/campaigns/:id/${step}`, draft)),
    ...detail("/campaigns/:id", launched),
    ...detail("/campaigns/:id/stats", launched),
    "/campaigns/products",
    "/campaigns/products/new",
    ...detail("/campaigns/products/:id", one("select id from product order by created_at desc limit 1")),
    "/campaigns/templates",
    "/campaigns/media",
    "/contacts",
    ...detail("/contacts/:id", one("select id from contact order by created_at desc limit 1")),
    "/contacts/new",
    "/contacts/lists",
    "/contacts/import",
    "/contacts/blocklist",
    "/prospects",
    "/prospects/maps",
    "/mailboxes",
    "/mailboxes/new",
    "/mailboxes/import",
    ...["", "/stats", "/messages"].flatMap((tab) => detail(`/mailboxes/:id${tab}`, mailbox)),
    "/domains",
    ...detail("/domains/:id", one("select id from sending_domain order by created_at desc limit 1")),
    "/inbox",
    ...detail("/inbox/:id", one("select id from reply order by received_at desc limit 1")),
    "/crm",
    "/crm/tasks",
    "/decisions",
    "/marketing/newsletters",
    ...detail("/marketing/newsletters/:id", one("select id from newsletter order by created_at desc limit 1")),
    "/marketing/series",
    ...detail("/marketing/series/:id", one("select id from series order by created_at desc limit 1")),
    "/marketing/subscribers",
    ...detail("/marketing/subscribers/:id", one("select id from mailing_list order by created_at desc limit 1")),
    ...detail("/marketing/subscribers/segments/:id", one("select id from segment order by created_at desc limit 1")),
    "/marketing/templates",
    "/marketing/log",
    ...detail("/marketing/templates/:id", one("select id from mail_template order by created_at desc limit 1")),
    "/marketing/brands",
    "/marketing/brands/new",
    ...detail("/marketing/brands/:id", one("select id from brand order by created_at desc limit 1")),
    "/integrations",
    "/team",
    "/account",
  ];
}

test("no page scrolls sideways at any width", async ({ page, browser }) => {
  test.setTimeout(15 * 60_000);
  await signIn(page, createMember("responsive"));
  const wide: string[] = [];
  const check = async (target: typeof page, path: string) => {
    for (const width of WIDTHS) {
      await target.setViewportSize({ width, height: width < 768 ? 844 : 900 });
      await target.goto(path);
      await target.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
      const over = await target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) wide.push(`${path} @${width}px: ${over}px wider`);
    }
  };
  for (const path of pages()) await check(page, path);
  const signedOut = await browser.newPage();
  for (const path of ["/sign-in", "/forgot-password"]) await check(signedOut, path);
  await signedOut.close();
  expect(wide).toEqual([]);
});
