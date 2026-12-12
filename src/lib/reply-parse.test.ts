import { describe, expect, it } from "vitest";
import { textForAi, bounceStatus, isAutoReply, isBounceSender, isFreeMailDomain, messageIds, stripQuoted } from "./reply-parse";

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
    expect(isBounceSender("jan@firma.pl")).toBe(false);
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
