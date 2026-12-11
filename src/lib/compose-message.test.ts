import { describe, expect, it } from "vitest";
import { addDelay, composeMessage, toDisplayName } from "./compose-message";

const base = {
  senderDomain: "firma.pl",
  subject: "Audyt dla Acme",
  body: "Dzień dobry,\n\ntreść.\n\n",
  signature: "Ola\nFirma",
  unsubscribeText: "Jeśli nie chcesz…, kliknij:",
  unsubscribeUrl: "https://app.example/u/T",
  oneClickUrl: "https://app.example/api/unsubscribe/T",
  thread: null,
};

describe("composeMessage", () => {
  it("adds signature, unsubscribe footer and one-click headers", () => {
    const m = composeMessage(base);
    expect(m.subject).toBe("Audyt dla Acme");
    expect(m.text).toBe("Dzień dobry,\n\ntreść.\n\nOla\nFirma\n\nJeśli nie chcesz…, kliknij:\nhttps://app.example/u/T\n");
    expect(m.headers).toEqual({ "List-Unsubscribe": "<https://app.example/api/unsubscribe/T>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(m.messageId).toMatch(/^<[0-9a-f-]{36}@firma\.pl>$/);
  });

  it("replies in the thread unless the step has its own subject", () => {
    const thread = { messageId: "<first@firma.pl>", subject: "Audyt dla Acme" };
    const reply = composeMessage({ ...base, subject: "  ", thread, signature: null });
    expect(reply.subject).toBe("Re: Audyt dla Acme");
    expect(reply.headers).toMatchObject({ "In-Reply-To": "<first@firma.pl>", References: "<first@firma.pl>" });
    const own = composeMessage({ ...base, subject: "Nowy temat\r\nBcc: x", thread });
    expect(own.subject).toBe("Nowy temat Bcc: x");
    expect(own.headers["In-Reply-To"]).toBe("<first@firma.pl>");
  });
});

describe("toDisplayName", () => {
  it("strips header-breaking and spoofing characters", () => {
    expect(toDisplayName('Ola "Boss" <x>\r\nBcc: y\u202e')).toBe("Ola Boss x Bcc: y");
  });
});

describe("addDelay", () => {
  const friday = new Date("2026-12-11T10:00:00Z");
  it("adds calendar days", () => expect(addDelay(friday, 3, false, "Europe/Warsaw").toISOString()).toBe("2026-12-14T10:00:00.000Z"));
  it("skips weekends for business days", () => {
    expect(addDelay(friday, 1, true, "Europe/Warsaw").toISOString()).toBe("2026-12-14T10:00:00.000Z");
    expect(addDelay(friday, 3, true, "Europe/Warsaw").toISOString()).toBe("2026-12-16T10:00:00.000Z");
    expect(addDelay(friday, 0, true, "Europe/Warsaw")).toEqual(friday);
  });
});
