import { describe, expect, it } from "vitest";
import { readMailboxRows } from "./mailbox-import";
import { readHead } from "./imap-session";
import { parseMail, senderOf } from "./mail-parse";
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

describe("domains in addresses", () => {
  const FIELDS = ["From", "To", "Cc", "Bcc", "Reply-To", "Sender", "Return-Path", "Delivered-To", "Disposition-Notification-To"];
  const long = (size: number) => `x@xn--${"a".repeat(size / 2)}-${"a".repeat(size / 2)}.pl`;
  const folded = (text: string) => (text.match(/.{1,900}/g) ?? []).join("\r\n ");
  const encoded = (text: string) => (text.match(/.{1,700}/g) ?? []).map((piece) => `=?utf-8?B?${Buffer.from(piece).toString("base64")}?=`).join("\r\n ");
  const wrapped = (type: string, inner: string) => `From: mailer-daemon@b.pl\r\nSubject: x\r\nContent-Type: multipart/report; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nhej\r\n--b\r\nContent-Type: ${type}\r\n\r\n${inner}\r\n--b--\r\n`;

  // The largest mail we take. Before: half a minute for 512 KB in one address, with the worker standing.
  it.each(FIELDS)("a domain of any length in %s takes under a second", async (field) => {
    for (const size of [250 * 1024, 2 * MB]) {
      for (const write of [long(size), `<${folded(long(size))}>`, encoded(long(size)), `=?utf-8?Q?a?=@xn--${"a".repeat(size)}`, `g: ${long(size)}, ${long(1000)};`, Array.from({ length: size / 260 }, () => long(230)).join(", ")]) {
        const header = `${field}: ${write}\r\nSubject: x\r\n\r\nhej`;
        for (const source of [header, `Subject: x\r\n${wrapped("message/rfc822", header)}`, wrapped("message/delivery-status", `Final-Recipient: rfc822; ${long(size)}\r\n${header}`), wrapped("text/rfc822-headers", header), wrapped(`text/plain\r\n${field}: ${write}`, "hej")]) {
          expect(await took(() => parseMail(Buffer.from(source)).catch(() => {}))).toBeLessThan(1000);
        }
        expect(await took(() => readHead(Buffer.from(header).subarray(0, 256 * 1024)))).toBeLessThan(1000);
      }
    }
  }, 120_000);

  it("a sender is written like the contact, however the mail writes the domain", async () => {
    for (const domain of ["xn--w-uga1v8h.pl", "XN--W-uga1v8h.PL", "żółw.pl", "ŻÓŁW.pl"]) {
      const source = Buffer.from(`From: =?utf-8?Q?=C5=81ucja?= <Lucja@${domain}>\r\nSubject: x\r\n\r\nWypisz mnie`);
      expect(senderOf(await parseMail(source)), domain).toEqual({ address: "lucja@xn--w-uga1v8h.pl", name: "Łucja" });
      expect((await readHead(source)).from, domain).toBe("lucja@xn--w-uga1v8h.pl");
    }
  });

  it("an encoded word is no address, and names in groups are decoded", async () => {
    expect(senderOf(await parseMail(Buffer.from("From: =?utf-8?B?amFuQGZpcm1hLnBs?=@zla.pl\r\n\r\nx"))).address).not.toContain("firma.pl");
    expect(senderOf(await parseMail(Buffer.from("From: Biuro: =?utf-8?Q?=C5=81ucja?= <l@b.pl>;\r\n\r\nx")))).toEqual({ address: "l@b.pl", name: "Łucja" });
  });
});
