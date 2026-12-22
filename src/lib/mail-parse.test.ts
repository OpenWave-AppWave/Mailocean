import { describe, expect, it } from "vitest";
import { readMailboxRows } from "./mailbox-import";
import { parseMail } from "./mail-parse";
import { bounceStatus, messageIds, returnDate, textForAi } from "./reply-parse";

const MB = 1024 * 1024;
const mail = (body: string, type = "text/html") => Buffer.from(`From: a@b.pl\r\nSubject: x\r\nContent-Type: ${type}; charset=utf-8\r\n\r\n${body}`);
const took = async (work: () => unknown) => {
  const started = performance.now();
  await work();
  return performance.now() - started;
};
/** One piece over and over, and many different ones, up to `size`. */
const hostile = (size: number) => [
  ...["a", "\u200b", " ", "\n", "\r\n", ".", "1 ", "a@", "<a@", "> a\n", "-- ", "Status: ", "1 may "].flatMap((unit) => [unit.repeat(size / unit.length), `${unit.repeat(size / unit.length / 2)}@${".".repeat(size / 2)}`]),
  Array.from({ length: size / 16 }, (_, i) => `a${i}@b${i}.pl`).join(" ").slice(0, size),
];

describe("mail from strangers", () => {
  it("keeps the text of a long HTML message, and prefers the plain version", async () => {
    expect((await parseMail(mail("<p>Dzień&nbsp;dobry</p><ul><li>raz</li></ul>"))).text).toContain("* raz");
    expect((await parseMail(mail(`<p>Dzień dobry</p><img src="data:${"A".repeat(600_000)}">`))).text).toBe("Dzień dobry");
    expect((await parseMail(mail("Dzień dobry", "text/plain"))).text?.trim()).toBe("Dzień dobry");
  });

  it.each(["<td>a</td>", "<div>a</div>", "<div>", "<br>", "&amp;", "<"])("2 MB of %s is read in under a second", async (unit) => {
    expect(await took(() => parseMail(mail(unit.repeat((2 * MB) / unit.length))))).toBeLessThan(1000);
  });

  it("no text holds up the process, at the size each step accepts", async () => {
    for (const text of hostile(20_000)) expect(await took(() => textForAi(text))).toBeLessThan(1000);
    for (const text of hostile(2 * MB)) for (const read of [messageIds, bounceStatus, (s: string) => returnDate(s, new Date())]) expect(await took(() => read(text))).toBeLessThan(1000);
    for (const text of hostile(50_000)) expect(await took(() => readMailboxRows([["email"], [`a@${text}`]]))).toBeLessThan(1000);
  }, 60_000);

  it("an address hides whole behind [email], also after a long word", () => {
    expect(textForAi(`Pisz na jan.kowalski@firma.pl, ${"x".repeat(1000)} i ${"y".repeat(300)}@firma.pl`)).toBe(`Pisz na [email], ${"x".repeat(1000)} i [email]`);
  });
});
