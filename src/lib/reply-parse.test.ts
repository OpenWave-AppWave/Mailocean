import { describe, expect, it } from "vitest";
import { textForAi, bounceStatus, isAutoReply, isBounceSender, isFreeMailDomain, messageIds, returnDate, stripQuoted } from "./reply-parse";

describe("isAutoReply", () => {
  it.each([
    [{ autoSubmitted: "auto-replied" }, "Re: Pytanie", true],
    [{ autoSubmitted: "no" }, "Re: Pytanie", false],
    [{ autoReply: true }, "Re: Pytanie", true],
    [{ precedence: "auto_reply" }, "x", true],
    [{}, "Automatyczna odpowiedź: Pytanie", true],
    [{}, "Odpowiedź automatyczna: Pytanie", true],
    [{}, "Out of Office: Pytanie", true],
    [{}, "Nieobecność do 5.01", true],
    [{}, "Re: Pytanie o audyt", false],
    [{}, "Re: Oferta na urlop firmowy", false],
  ])("%j %s", (headers, subject, expected) => expect(isAutoReply(headers, subject)).toBe(expected));
});

describe("bounces", () => {
  it("recognises senders and statuses", () => {
    expect(isBounceSender("MAILER-DAEMON@mx.google.com")).toBe(true);
    expect(isBounceSender("postmaster@firma.pl")).toBe(true);
    expect(isBounceSender("MAILER-DAEMON")).toBe(true);
    expect(isBounceSender("jan@firma.pl")).toBe(false);
    expect(isBounceSender("postmasters")).toBe(false);
    expect(bounceStatus("Reporting-MTA: dns; mx\nAction: failed\nStatus: 5.1.1\n")).toBe("permanent");
    expect(bounceStatus("Action: delayed\nStatus: 4.4.7")).toBe("temporary");
    expect(bounceStatus("550 5.1.1 The email account that you tried to reach does not exist")).toBe("permanent");
    expect(bounceStatus("hello")).toBe("unknown");
  });

  it("extracts message ids", () => {
    expect(messageIds("Message-ID: <a-1@firma.pl>\nReferences: <b@x.pl> <a-1@firma.pl>\n<not an id>")).toEqual(["<a-1@firma.pl>", "<b@x.pl>"]);
  });
});

describe("stripQuoted", () => {
  it.each([
    ["Tak, chętnie.\n\nW dniu 11.12.2026 o 10:00 Ola <o@f.pl> pisze:\n> Dzień dobry", "Tak, chętnie."],
    ["Sure!\r\n\r\nOn Fri, Dec 11, 2026 at 10:00 AM Ola <o@f.pl> wrote:\r\n> Hi", "Sure!"],
    ["Nie dziękuję\n-----Original Message-----\nFrom: x", "Nie dziękuję"],
    ["Proszę o kontakt\nOd: Ola <o@f.pl>\nWysłano: piątek", "Proszę o kontakt"],
    ["Ok\n> a\n> b", "Ok"],
    ["> just one quoted line\nreal text", "> just one quoted line\nreal text"],
  ])("%j", (input, expected) => expect(stripQuoted(input)).toBe(expected));
});

describe("free mail", () => {
  it("knows big providers", () => {
    expect(isFreeMailDomain("Gmail.com")).toBe(true);
    expect(isFreeMailDomain("wp.pl")).toBe(true);
    expect(isFreeMailDomain("acme.pl")).toBe(false);
  });
});

it("ignores Message-IDs with control characters", () => expect(messageIds("<a\u0000b@mo.example> <ok@mo.example>")).toEqual(["<ok@mo.example>"]));


it("keeps only new text without contact details for the AI", () => {
  expect(textForAi("Zadzwońcie: +48 600 100 200, jan@acme.pl, www.acme.pl\n\nW dniu 1.12 Ola <ola@x.pl> pisze:\n> stara treść")).toBe("Zadzwońcie: [phone], [email], [link]");
  expect(textForAi("> tylko cytat")).toBe("");
});

describe("returnDate", () => {
  const received = new Date("2026-12-15T09:00:00Z"); // Tuesday
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

  it.each([
    ["Jestem na urlopie do 5 stycznia.", "2027-01-06"],
    ["Out of office until January 4th, back on the 5th.", "2027-01-05"],
    ["Nieobecny od 20.12 do 02.01.2027, w pilnych sprawach proszę pisać na biuro@firma.pl", "2027-01-04"],
    ["I am away until 2026-12-18.", "2026-12-21"],
    ["Ich bin bis zum 22. Dezember nicht im Büro.", "2026-12-23"],
  ])("%s → %s", (text, expected) => {
    const result = returnDate(text, received);
    expect(result?.toISOString().slice(0, 10)).toBe(expected);
  });

  it("caps the delay at 30 days and ignores texts without a usable date", () => {
    expect(returnDate("Back on 1 March 2027.", received)).toEqual(day("2027-01-14"));
    expect(returnDate("Thanks for your message, I will reply soon.", received)).toBeNull();
    expect(returnDate("Out since 1 December.", received)).toBeNull();
    expect(returnDate("Wyślę list 3 razy", received)).toBeNull();
  });

  it("reads only the new text, not the quoted campaign mail", () => {
    expect(returnDate("Jestem poza biurem.\n\nW dniu 14.12.2026 Ola napisała:\n> Spotkajmy się 20.12", received)).toBeNull();
  });
});

it("cuts a dated quote header of any program, and not what people write themselves", () => {
  const said = "Proszę o ofertę.";
  for (const header of ["wt., 3 cze 2025 o 10:12 Jan Kowalski <jan@x.pl> napisał(a):", "wt., 3 cze 2025 o 10:12 Jan Kowalski <jan@x.pl>\nnapisał(a):", "Am 03.06.2025 um 10:12 schrieb Jan Kowalski:\n\n> Dzień dobry"])
    expect(stripQuoted(`${said}\n\n${header}\nDzień dobry`)).toBe(said);
  expect(stripQuoted("Tak, zadzwońcie jutro o 10:30\nwt., 3 cze 2025 o 10:12 Jan <jan@x.pl> napisał(a):\n> Dzień dobry")).toBe("Tak, zadzwońcie jutro o 10:30");
  for (const own of ["Cena 12.50 jest dobra, a szef napisał:\nZamawiamy 10 sztuk.", "Dzwoniłem o 10:12.\nAnna napisała:\nZamawiamy 10 sztuk.", "Our CEO at 10:30 wrote the following:\nWe accept the offer."]) expect(stripQuoted(own)).toBe(own);
});
