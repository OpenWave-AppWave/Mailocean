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
  await item("Note").getByRole("button", { name: `Reject: ${name}` }).click();
  await expect(item("Note")).toHaveCount(0);
  await item("Lead change").getByRole("button", { name: `Approve: ${name}` }).click();
  await expect(item("Lead change")).toHaveCount(0);

  await page.goto(`/contacts/${contactId}`);
  await expect(page.getByText(`${member.name}, MCP “Assistant ${r}”`).first()).toBeVisible();
  await expect(page.getByText(`Note ${r} from the assistant`)).toHaveCount(0);
});
