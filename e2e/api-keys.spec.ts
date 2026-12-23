import { createMember, expect, signIn, test } from "./fixtures";

test("a member makes an API key, uses it, and revokes it", async ({ page, request }) => {
  const member = createMember("keymaker");
  await signIn(page, member);
  await page.goto("/integrations#api");
  const section = page.getByRole("region", { name: "API and MCP", exact: true });
  const name = `Report ${Date.now()}`;
  await section.getByLabel("Name").fill(name);
  // A reply's text is personal data: choosing it brings the personal data permission, dropping that one removes it.
  await section.getByLabel("Text of replies").check();
  await expect(section.getByLabel("Personal data")).toBeChecked();
  await section.getByLabel("Personal data").uncheck();
  await expect(section.getByLabel("Text of replies")).not.toBeChecked();
  await section.getByLabel("Your MailOcean password").fill(member.password);
  await section.getByRole("button", { name: "Create key" }).click();
  const field = section.getByLabel("New API key");
  await expect(field).toHaveValue(/^ocn_mailocean_/);
  const headers = { Authorization: `Bearer ${await field.inputValue()}` };

  const answer = await request.get("/api/v1/members", { headers });
  expect(answer.status()).toBe(200);
  expect(JSON.stringify(await answer.json())).not.toContain("Keymaker");
  expect((await request.get("/api/v1/members")).status()).toBe(401);

  // A key for an assistant opens its server and nothing else.
  await section.getByLabel("Name").fill(`Assistant ${name}`);
  await section.getByRole("radio", { name: "An AI assistant (MCP)" }).check();
  await expect(section.getByLabel("Personal data")).toHaveCount(0);
  await section.getByLabel("Your MailOcean password").fill(member.password);
  await section.getByRole("button", { name: "Create key" }).click();
  await expect(field).not.toHaveValue(headers.Authorization.slice(7));
  const assistant = { Authorization: `Bearer ${await field.inputValue()}` };
  const tools = (auth: Record<string, string>) => request.post("/api/mcp", { headers: { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25", ...auth }, data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_members", arguments: {} } } });
  const seen = await tools(assistant);
  expect(seen.status()).toBe(200);
  const token = /\[OSOBA_\w{6}\]/.exec(await seen.text())?.[0] ?? "";
  expect((await tools(headers)).status()).toBe(401);
  expect((await request.get("/api/v1/members", { headers: assistant })).status()).toBe(401);
  await section.getByLabel("Text with tokens").fill(`Ask ${token} and [OSOBA_000000]`);
  await section.getByRole("button", { name: "Decode" }).click();
  await expect(section.getByText("1 token stands for no one any more")).toBeVisible();
  await expect(section.getByText("With the data")).toBeVisible();

  await page.reload();
  await expect(section.getByText(name, { exact: true })).toBeVisible();
  await expect(page.getByText("ocn_mailocean_")).toHaveCount(0);
  await page.goto("/account");
  await expect(page.getByText("You made 2 working API keys and connected 0 AI assistants.")).toBeVisible();
  await page.getByRole("link", { name: "Check them" }).click();

  await section.getByRole("button", { name: `Revoke key ${name}`, exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke key" }).click();
  await expect(section.getByText(name, { exact: true })).toHaveCount(0);
  expect((await request.get("/api/v1/members", { headers })).status()).toBe(401);
});
