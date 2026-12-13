import { randomBytes } from "node:crypto";
import { samplePng } from "../src/test/media-samples";
import { createMember, expect, signIn, test } from "./fixtures";
import { addGreenMailMailbox, deliver, header, inbox, repliesFrom, sendTick, sql } from "./mail";

test("a meme goes out inline in the follow-up, and a no gets the value message with the meme and PDF after approval", async ({ page }) => {
  test.setTimeout(300_000);
  const member = createMember("memes");
  await signIn(page, member);
  const r = randomBytes(4).toString("hex");
  const recipient = `odmowa.${r}@gmail.com`;
  const sender = `ola.${r}@mo-${r}.example.test`;

  // The library: a meme with its description, and a PDF guide.
  await page.goto("/campaigns/media");
  await page.getByLabel("File", { exact: true }).setInputFiles({ name: `kot-${r}.png`, mimeType: "image/png", buffer: samplePng(400, 300) });
  await page.getByLabel("Image description").fill("Kot patrzący w kalendarz");
  await page.getByRole("button", { name: "Add to library" }).click();
  await expect(page.getByText("Added to the library.")).toBeVisible();
  await page.getByLabel("File", { exact: true }).setInputFiles({ name: `poradnik-${r}.pdf`, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n") });
  await expect(page.getByLabel("Image description")).toBeHidden();
  await page.getByRole("button", { name: "Add to library" }).click();
  await expect(page.getByText(`poradnik-${r}.pdf`)).toBeVisible();
  await page.getByLabel("File", { exact: true }).setInputFiles({ name: "x.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") });
  await page.getByLabel("Image description").fill("x");
  await page.getByRole("button", { name: "Add to library" }).click();
  await expect(page.getByText("This file type is not supported.")).toBeVisible();

  await page.goto("/contacts/lists");
  await page.getByLabel("New list").fill(`Mem ${r}`);
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByRole("link", { name: `Mem ${r}` })).toBeVisible();
  await page.goto("/contacts/new");
  await page.getByLabel("Email").fill(recipient);
  await page.getByLabel("First name").fill(`Ewa${r}`);
  await page.getByLabel(`Mem ${r}`).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: recipient })).toBeVisible();
  await addGreenMailMailbox(page, sender);

  await page.goto("/campaigns");
  await page.getByLabel("Campaign name").fill(`Mem ${r}`);
  await page.getByRole("button", { name: "Create campaign" }).click();
  await expect(page.getByRole("heading", { name: `Mem ${r}` })).toBeVisible();
  await expect(page.getByLabel("Meme in step 1, variant A")).toHaveCount(0);
  await page.getByLabel("Subject — step 1, variant A").fill("Pytanie {{firstName}}");
  await page.getByLabel("Body — step 1, variant A").fill("Dzień dobry, czy rozmawiamy?");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Send after (days) — step 2").fill("0");
  await page.getByLabel("Body — step 2, variant A").fill("Tak wygląda mój kalendarz, gdy czekam na odpowiedź:");
  await page.getByLabel("Meme in step 2, variant A").selectOption({ label: `kot-${r}.png` });
  await expect(page.getByRole("img", { name: "Kot patrzący w kalendarz" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Save sequence" }).click();
  await expect(page.getByRole("region", { name: "Sequence" }).getByText("Saved.")).toBeVisible();

  const value = page.getByRole("region", { name: "Value message after a no" });
  await value.getByLabel("Text").fill("Mam dla Ciebie darmowy poradnik o zimnym mailingu, w załączniku.");
  await value.getByLabel("Meme (optional)").selectOption({ label: `kot-${r}.png` });
  await value.getByLabel("PDF attachment (optional)").selectOption({ label: `poradnik-${r}.pdf` });
  await value.getByRole("button", { name: "Save value message" }).click();
  await expect(value.getByText("Saved.")).toBeVisible();

  const audience = page.getByRole("region", { name: "Recipients and mailboxes" });
  await audience.getByLabel(`Mem ${r}`).check();
  await audience.getByLabel(sender).check();
  await audience.getByRole("button", { name: "Save" }).click();
  await expect(audience.getByText("Saved.")).toBeVisible();
  const schedule = page.getByRole("region", { name: "Schedule" });
  await schedule.getByLabel("Saturday").check();
  await schedule.getByLabel("Sunday").check();
  await schedule.getByLabel("From", { exact: true }).fill("00:00");
  await schedule.getByLabel("Until", { exact: true }).fill("23:59");
  await schedule.getByRole("button", { name: "Save" }).click();
  await expect(schedule.getByText("Saved.")).toBeVisible();
  await page.getByRole("button", { name: "Launch campaign" }).click();
  await expect(page.getByRole("region", { name: "Sending" }).getByText("Active", { exact: true })).toBeVisible();

  // Step 1 is plain text; the follow-up carries the meme inline (CID), in an HTML part.
  sendTick();
  await expect.poll(async () => (await inbox(recipient)).length).toBe(1);
  const [first] = await inbox(recipient);
  expect(first.source).not.toMatch(/Content-ID:/i);
  sql(`update mailbox set next_send_at = null where email = '${sender}'`);
  sendTick();
  await expect.poll(async () => (await inbox(recipient)).length).toBe(2);
  const followUp = (await inbox(recipient))[1].source;
  expect(followUp).toMatch(/Content-Type: text\/html/i);
  expect(followUp).toMatch(/Content-Type: image\/png/i);
  const cid = header(followUp, "Content-ID")?.replace(/[<>]/g, "") ?? "";
  expect(cid).toMatch(/@mailocean$/);
  expect(followUp).toContain(`cid:${cid}`);

  // The contact says no; a member marks it, and the value message waits for approval.
  const firstId = header(first.source, "Message-ID") ?? "";
  await deliver({ from: recipient, to: "jan@example.test", subject: `Re: ${first.subject}`, inReplyTo: firstId, references: [firstId], text: "Dziękuję, nie jesteśmy zainteresowani." });
  await expect.poll(() => repliesFrom(recipient), { timeout: 90_000 }).toBeGreaterThanOrEqual(1);
  await page.goto("/inbox");
  await page.getByRole("link", { name: new RegExp(recipient) }).click();
  await expect(page.getByRole("region", { name: "Conversation" })).toBeVisible();
  // The AI may have classified it already; a member's choice prepares the message too.
  await page.getByLabel("Category").selectOption("not_interested");
  const composer = page.getByRole("region", { name: "Value message to approve" });
  await expect(composer.getByLabel("Your answer")).toHaveValue(/darmowy poradnik o zimnym mailingu/, { timeout: 30_000 });
  await expect(composer.getByLabel(/Include the meme/)).toBeChecked();
  await expect(composer.getByLabel(new RegExp(`Attach poradnik-${r}\\.pdf`))).toBeChecked();

  await page.goto("/inbox?value=1");
  await expect(page.getByRole("link", { name: new RegExp(recipient) })).toContainText("Value to approve");
  await page.getByRole("link", { name: new RegExp(recipient) }).click();
  await composer.getByLabel("Your answer").fill("Rozumiem, dziękuję. Mam dla Ciebie darmowy poradnik o zimnym mailingu, w załączniku.");
  await composer.getByRole("button", { name: "Send value message" }).click();
  await expect(page.getByRole("region", { name: "Reply" }).getByRole("status")).toContainText("Sent.");
  await expect(page.getByRole("region", { name: "Conversation" }).getByText(`[poradnik-${r}.pdf]`)).toBeVisible();

  await expect.poll(async () => (await inbox(recipient)).length).toBe(3);
  const valueMail = (await inbox(recipient))[2].source;
  expect(header(valueMail, "In-Reply-To")).toBeTruthy();
  expect(valueMail).toMatch(/Content-Type: image\/png/i);
  expect(valueMail).toMatch(new RegExp(`Content-Type: application/pdf; name=poradnik-${r}\\.pdf`, "i"));

  // Items in use stay in the library.
  await page.goto("/campaigns/media");
  await expect(page.getByRole("button", { name: `Delete kot-${r}.png` })).toBeDisabled();
});
