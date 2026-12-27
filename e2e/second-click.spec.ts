import { randomBytes } from "node:crypto";
import { createMember, expect, signIn, test } from "./fixtures";

test("a second click where a row was does not decide about the next one", async ({ page }) => {
  // Without scrolling: a page that gets shorter would move the rows away from the pointer.
  await page.setViewportSize({ width: 1280, height: 1800 });
  await signIn(page, createMember("clicker"));
  const r = randomBytes(4).toString("hex");
  await page.goto("/contacts/blocklist");
  await page.getByLabel("Addresses and domains").fill(["a", "b", "c"].map((name) => `${name}.${r}@gmail.com`).join("\n"));
  await page.getByRole("button", { name: "Block", exact: true }).click();
  await expect(page.getByText("Added: 3")).toBeVisible();
  await page.goto(`/contacts/blocklist?q=${r}`);
  const buttons = page.getByRole("button", { name: /^Remove .* from the blocklist$/ });
  await expect(buttons).toHaveCount(3);
  await buttons.first().scrollIntoViewIfNeeded();
  const box = (await buttons.first().boundingBox()) as { x: number; y: number; width: number; height: number };
  const spot = [box.x + box.width / 2, box.y + box.height / 2] as const;
  await page.mouse.dblclick(...spot);
  // The next row is under the pointer then. Two clicks at once, as from a worn mouse button: neither gets through. Waited for
  // in the page, which knows at once.
  const passed = await page.evaluate(async ([clientX, clientY]) => {
    while (document.querySelectorAll('button[aria-label$=" from the blocklist"]').length > 2) await new Promise(requestAnimationFrame);
    return [1, 2].map(() => document.elementFromPoint(clientX, clientY)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX, clientY })));
  }, spot);
  expect(passed).toEqual([false, false]);
  await page.reload();
  await expect(buttons).toHaveCount(2);
  // A moment later the same place works again.
  await buttons.first().click();
  await expect(buttons).toHaveCount(1);
  // So it does at once, when something else was clicked in between.
  await page.getByRole("heading", { level: 1 }).click();
  await page.mouse.click(...spot);
  await expect(buttons).toHaveCount(0);
});
