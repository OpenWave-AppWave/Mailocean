import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { createMember, expect, signIn, test } from "./fixtures";

test("what an assistant proposes waits for a member", async ({ page, request }) => {
  const member = createMember("decider");
  await signIn(page, member);
  const r = randomBytes(4).toString("hex");
  const name = `Propo${r}`;
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(`p.${r}@firma-${r}.example`);
  await page.getByLabel("First name").fill(name);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: `p.${r}@firma-${r}.example` })).toBeVisible();
  const contactId = new URL(page.url()).pathname.split("/").pop();

  await page.goto("/integrations#api");
  const section = page.getByRole("region", { name: "API and MCP", exact: true });
  await section.getByLabel("Name").fill(`Assistant ${r}`);
  await section.getByRole("radio", { name: "An AI assistant (MCP)" }).check();
  await section.getByLabel("Propose changes").check();
  await section.getByLabel("Your MailOcean password").fill(member.password);
  await section.getByRole("button", { name: "Create key" }).click();
  const field = section.getByLabel("New API key");
  await expect(field).toHaveValue(/^ocn_mailocean_/);
  const headers = { Authorization: `Bearer ${await field.inputValue()}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" };
  const propose = async (tool: string, args: object) => {
    const answer = await request.post("/api/mcp", { headers, data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: { contactId, ...args } } } });
    expect(await answer.text()).toContain("pending");
  };
  await propose("propose_note", { text: `Note ${r} from the assistant` });
  await propose("propose_lead_change", { stage: "meeting", valueMinor: 1_500_000 });

  await page.goto("/decisions");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("link", { name: /To approve/ })).toContainText(/\d/);
  const item = (kind: string) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: `${kind}: ${name}` }) });
  await expect(item("Lead change")).toContainText("none → Meeting");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  // A double click where the cards have other heights: the next card's "Approve" comes to where "Reject" was, and must not
  // take the second press. The two stand side by side, so their edges are a few pixels apart.
  const reject = item("Note").getByRole("button", { name: `Reject: ${name}` });
  await reject.scrollIntoViewIfNeeded();
  const was = (await reject.boundingBox()) as { x: number; y: number; width: number; height: number };
  const spot = { x: was.x + 2, y: was.y + was.height / 2 };
  await page.mouse.click(spot.x, spot.y);
  await expect(item("Note")).toHaveCount(0);
  const approve = item("Lead change").getByRole("button", { name: `Approve: ${name}` });
  const now = (await approve.boundingBox()) as { x: number; y: number; width: number; height: number };
  const edge = { x: now.x + now.width - 2, y: now.y + now.height / 2 };
  expect(Math.abs(edge.x - spot.x)).toBeLessThan(24);
  await item("Lead change").evaluate((card, dy) => (card.style.transform = `translateY(${dy}px)`), spot.y - edge.y);
  expect(await approve.evaluate((button, at) => button.contains(document.elementFromPoint(at.x, at.y)), { x: edge.x, y: spot.y })).toBe(true);
  for (let i = 0; i < 2; i++) await page.mouse.click(edge.x, spot.y);
  await item("Lead change").evaluate((card) => (card.style.transform = ""));
  await page.reload();
  await expect(item("Lead change")).toBeVisible();
  await item("Lead change").getByRole("button", { name: `Approve: ${name}` }).click();
  await expect(item("Lead change")).toHaveCount(0);

  await page.goto(`/contacts/${contactId}`);
  await expect(page.getByText(`${member.name}, MCP “Assistant ${r}”`).first()).toBeVisible();
  await expect(page.getByText(`Note ${r} from the assistant`)).toHaveCount(0);
});

test("a person deleted in a connected app stays until a member deletes them here too", async ({ page }) => {
  await signIn(page, createMember("eraser"));
  const person = async () => {
    const r = randomBytes(4).toString("hex");
    await page.goto("/contacts/new");
    await page.getByLabel("Email").fill(`e.${r}@firma-${r}.example`);
    await page.getByLabel("First name").fill(`Era${r}`);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { name: `e.${r}@firma-${r}.example` })).toBeVisible();
    const id = new URL(page.url()).pathname.split("/").pop();
    // What Hydrophone's notice leaves; receiving it is covered by the data-layer tests.
    execFileSync("docker", ["compose", "exec", "-T", "db", "psql", "-U", "mailocean", "-d", "mailocean", "-tAc", `insert into ocean_proposal (source, source_id, source_name, kind, subject_type, subject_id, params, expires_at) values ('connection', gen_random_uuid(), 'Hydrophone', 'erasure', 'contact', '${id}', '{}', now() + interval '1 year')`]);
    return { id, name: `Era${r}` };
  };
  const [gone, kept] = [await person(), await person()];
  await page.goto("/decisions");
  const item = (name: string) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: `Deleted in another app: ${name}` }) });
  await item(kept.name).getByRole("button", { name: `Keep: ${kept.name}` }).click();
  await expect(item(kept.name)).toHaveCount(0);

  await item(gone.name).getByRole("button", { name: `Delete here too: ${gone.name}` }).click();
  const dialog = page.getByRole("alertdialog", { name: `Delete the contact ${gone.name}?` });
  await expect(dialog).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(item(gone.name)).toBeVisible();
  await item(gone.name).getByRole("button", { name: `Delete here too: ${gone.name}` }).click();
  await dialog.getByRole("button", { name: "Delete here too" }).click();
  await expect(item(gone.name)).toHaveCount(0);
  await page.goto(`/contacts/${kept.id}`);
  await expect(page.getByLabel("First name")).toHaveValue(kept.name);
  await page.goto(`/contacts/${gone.id}`);
  await expect(page.getByText("This page could not be found.")).toBeVisible();
});
