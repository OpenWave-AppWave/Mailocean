import AxeBuilder from "@axe-core/playwright";
import { createMember, expect, signIn, test } from "./fixtures";

test("a member makes a code for another Ocean app and is told when an address does not work", async ({ page, request }) => {
  const member = createMember("pairer");
  await signIn(page, member);
  await page.goto("/integrations#ocean");
  const section = page.getByRole("region", { name: "Ocean apps", exact: true });
  const hydrophone = section.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Hydrophone", exact: true }) });
  await expect(hydrophone.getByText("Not connected")).toBeVisible();
  await hydrophone.getByLabel("Your MailOcean password").fill(member.password);
  await hydrophone.getByRole("button", { name: "Make a code for Hydrophone" }).click();
  await expect(hydrophone.getByText("This is not the address of an app.")).toBeVisible();
  await hydrophone.getByLabel("Address of Hydrophone").fill("https://crm.example.com");
  await hydrophone.getByLabel("Your MailOcean password").fill(member.password);
  await hydrophone.getByRole("button", { name: "Make a code for Hydrophone" }).click();
  await expect(hydrophone.getByText("at https://crm.example.com")).toBeVisible();
  const code = hydrophone.getByLabel("Connection code");
  await expect(code).toHaveValue(/^ocp_/);

  // The code is for Hydrophone only, and the failed attempt uses it up.
  const pair = async () => {
    const answer = await request.post("/api/v1/connections/pair", { data: { code: await code.inputValue(), connectionId: crypto.randomUUID(), app: "adtsunami", baseUrl: "https://ads.example.com", secret: `whsec_${"A".repeat(43)}=`, contractVersion: 1 } });
    return [answer.status(), (await answer.json()).error.code];
  };
  expect(await pair()).toEqual([409, "wrong_app"]);
  expect(await pair()).toEqual([403, "code_invalid"]);

  await hydrophone.getByLabel("Address of Hydrophone").fill("https://127.0.0.1");
  await hydrophone.getByLabel("Code", { exact: true }).fill("ocp_x");
  await hydrophone.getByLabel("Your MailOcean password").fill(member.password);
  await hydrophone.getByRole("button", { name: "Connect with Hydrophone" }).click();
  await expect(hydrophone.getByText("This address is not public.")).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).include("#ocean").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
});
