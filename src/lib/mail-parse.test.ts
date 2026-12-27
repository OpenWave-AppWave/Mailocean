import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { readMailboxRows } from "./mailbox-import";
import { readHead } from "./imap-session";
import { parseMail, senderOf } from "./mail-parse";
import { answerAddress } from "./member-reply";
import { normaliseEmail } from "./contact-import";
import { bounceStatus, messageIds, returnDate, textForAi } from "./reply-parse";

const MB = 1024 * 1024;
const mail = (body: string, type = "text/html") => Buffer.from(`From: a@b.pl\r\nSubject: x\r\nContent-Type: ${type}; charset=utf-8\r\n\r\n${body}`);
const took = async (work: () => unknown) => {
  // The work it takes, not the time: a busy machine is not a slow parser.
  const before = process.cpuUsage();
  await work();
  return process.cpuUsage(before).user / 1000;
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
      expect(senderOf(await parseMail(source)), domain).toMatchObject({ address: "lucja@xn--w-uga1v8h.pl", name: "Łucja" });
      expect((await readHead(source)).from, domain).toBe("lucja@xn--w-uga1v8h.pl");
    }
  });

  it("an encoded word is no address, and names in groups are decoded", async () => {
    expect(senderOf(await parseMail(Buffer.from("From: =?utf-8?B?amFuQGZpcm1hLnBs?=@zla.pl\r\n\r\nx"))).address).not.toContain("firma.pl");
    expect(senderOf(await parseMail(Buffer.from("From: Biuro: =?utf-8?Q?=C5=81ucja?= <l@b.pl>;\r\n\r\nx")))).toMatchObject({ address: "l@b.pl", name: "Łucja" });
  });
});

it("reads and writes addresses with one and the same nodemailer", () => {
  const here = createRequire(import.meta.url);
  const nodemailer = (from: NodeJS.Require) => realpathSync(from.resolve("nodemailer"));
  // Two copies: see `overrides` in pnpm-workspace.yaml.
  expect(nodemailer(createRequire(realpathSync(here.resolve("mailparser"))))).toBe(nodemailer(here));
});

const sender = async (written: string) => senderOf(await parseMail(Buffer.from(`From: ${written}\r\nSubject: x\r\n\r\nhi`)));

it("takes the one address that stands in the From field, however badly it is written", async () => {
  for (const written of ["jan@sklep.pl", "Jan <jan@sklep.pl>", '"evil@evil.com" <jan@sklep.pl>', "evil@evil.com <jan@sklep.pl>", "jan@sklep.pl <jan@sklep.pl>", "jan@sklep.pl (Jan)", "g: Jan <jan@sklep.pl>;", "jan@sklep.pl, x@evil.com", "Jan <jan@sklep.pl>, x@evil.com", "Jan <JAN@Sklep.pl.>", "Kowalski, Jan jan@sklep.pl", "=?utf-8?Q?Pawe=C5=82?= jan@sklep.pl", "=?utf-8?Q?Pawe=C5=82_S.A.?= <jan@sklep.pl>", "Paweł S.A. jan@sklep.pl"]) expect(await sender(written), written).toMatchObject({ address: "jan@sklep.pl", among: [] });
  // Without brackets, or broken: the library names nobody, or an address that is not there.
  for (const written of ["Firma Sp. z o.o. jan@sklep.pl", "Firma S.A. jan@sklep.pl", "Jan. K. jan@sklep.pl", "Jan @ Firma jan@sklep.pl"]) expect(await sender(written), written).toMatchObject({ address: "jan@sklep.pl", among: [] });
  for (const written of ["Żaneta <żaneta@żółw.pl>", "Ala żaneta@żółw.pl"]) expect((await sender(written)).address, written).toBe("żaneta@xn--w-uga1v8h.pl");
  for (const [written, address] of [["Jan <jan#1@firma.pl>", "jan#1@firma.pl"], ["Jan jan#1@firma.pl", "jan#1@firma.pl"], ["Jan <jan@firma.xn--p1ai>", "jan@firma.xn--p1ai"], ["Jan <jan@firma.pl_x.evil.com>", "jan@firma.pl_x.evil.com"], ["jan@firma.pl <MAILER-DAEMON@mx01>", "mailer-daemon@mx01"], ["'jan@firma.pl'", "jan@firma.pl"], ["Jan <'jan@firma.pl'>", "jan@firma.pl"], ["'Jan' <o'brien@firma.pl>", "o'brien@firma.pl"]]) expect((await sender(written)).address, written).toBe(address);
});

it("never answers a piece of an address, whatever sign stands in it", async () => {
  // Every sign of ASCII, and of others: letters, marks, digits, invisible, wide and look-alike ones, separators, controls.
  const signs = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), ..."\u00a0\u00ad\u0301\u0131\u034f\u0430\u0660\u061c\u115f\u200b\u200d\u200e\u2028\u202e\u2060\u3002\u3164\ufe0f\ufeff\uff0e\uff20\uff61\t\u0001\u007f\u0085", "\u{1f600}", "\u{e0041}"];
  const pieces: string[] = [];
  for (const sign of signs)
    for (const whole of [`a${sign}b@firma.pl`, `${sign}ab@firma.pl`, `ab${sign}@firma.pl`, `ab@${sign}firma.pl`, `ab@fir${sign}ma.pl`, `ab@firma${sign}.pl`, `ab@firma.p${sign}l`, `ab@firma.pl${sign}x`, `ab@firma.pl${sign}`])
      for (const field of [`Jan <${whole}>`, `<${whole}>`, `Jan ${whole}`, whole]) {
        const { address } = await sender(field);
        const to = answerAddress(address);
        // Outside brackets these end an address: "a, b@firma.pl".
        const ends = !field.includes("<") && /[ \t,;:<>]/.test(sign);
        const same = to === normaliseEmail(whole) || to === normaliseEmail(whole.trim());
        if (to && !same && !ends) pieces.push(`${JSON.stringify(field)} ${to}`);
      }
  expect(pieces).toEqual([]);
}, 60_000);

it("chooses nobody where something is left to guess, and says who it may be", async () => {
  for (const written of ["jan@a.pl ktos@b.pl", "Jan jan@a.pl Ktos ktos@b.pl", "<jan@a.pl,ktos@b.pl>", "<jan@a.pl;ktos@b.pl>", "<jan@a.pl>ktos@b.pl", "Jan <jan@a.pl> Ktos <ktos@b.pl>", "S.A. jan@a.pl, Ktos <ktos@b.pl>, S.A. ktos@b.pl"]) {
    const { address, among } = await sender(written);
    expect(among, written).toEqual(["jan@a.pl", "ktos@b.pl"]);
    expect([address, answerAddress(address)], written).toEqual([written.toLowerCase(), null]);
  }
  for (const written of ["jan@a.pl@", '"jan@a.pl".evil.com', 'jan@a.pl"".evil.com', "jan@a.pl(x).evil.com", "Jan <x jan@a.pl>", "Jan <jan @a.pl>", "jan@a.pl .evil.com", "jan@a.pl. evil.com", "Jan <jan@a.pl", "<mailto:jan@a.pl>", "jan@a.pl\u200b.evil.com"]) {
    const { address, among } = await sender(written);
    expect([address, answerAddress(address)], written).toEqual([written.toLowerCase(), null]);
    expect(among, written).toContain("jan@a.pl");
  }
  // An encoded word is no address.
  expect(answerAddress((await sender("=?utf-8?Q?b=40c.pl?=jan@a.pl")).address)).toBeNull();
});

it("takes no address from where a long field was cut", async () => {
  const long = `${"a".repeat(40)}@${"b".repeat(60)}.pl`;
  for (const written of [`${long.slice(0, -3)}.${"c".repeat(50)}.${"d".repeat(50)}.${"e".repeat(50)}.${"f".repeat(50)}.${"g".repeat(50)}.pl`, `${"x".repeat(3_000)} jan@a.pl`, `${"x,".repeat(990)}${"y".repeat(15)}jan@a.pl.evil.com`]) {
    const to = answerAddress((await sender(written)).address);
    expect(to === null || written.split(/[ ,]/).includes(to), written.slice(-60)).toBe(true);
  }
  // A list of hundreds is a proper list.
  expect((await sender(Array.from({ length: 300 }, (_, i) => `u${i}@example.com`).join(","))).address).toBe("u0@example.com");
});

it("names a mail system without an address, and nobody where there is none", async () => {
  for (const written of ["MAILER-DAEMON", "Mail Delivery System <MAILER-DAEMON>"]) expect((await sender(written)).address.toLowerCase(), written).toBe("mailer-daemon");
  for (const written of ["", "Ala ma kota", "Firma S.A.", "<>"]) expect((await sender(written)).address, written).toBe("");
});

it("reads a field of any length in time that grows with it, not faster", async () => {
  const cost = async (field: string) => {
    const before = process.cpuUsage();
    for (let i = 0; i < 40; i++) await sender(field);
    return process.cpuUsage(before).user / 1000;
  };
  for (const unit of ["a", "a@", "a.", "a@b.", "a@b.pl ", "a@b.pl,", "<a@b.pl>", '"', '"a" ', "(", "(a)", "<", "ż@", "\\", " ", "'", "'a' ", "a_", "xn--", "a.xn--", "Firma S.A. "]) {
    const whole = unit.repeat(16_000 / unit.length);
    const eighth = whole.slice(0, 2_000);
    // Eight times the text for at most about eight times the work, with room for what a small measurement varies by.
    expect(await cost(whole), JSON.stringify(unit)).toBeLessThan(8 * (await cost(eighth)) * 2.5 + 60);
  }
}, 60_000);
