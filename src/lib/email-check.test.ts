import { describe, expect, it } from "vitest";
import { checkDomains, domainAcceptsMail } from "./email-check";

const fail = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));
const dns = (overrides: Partial<Record<"resolveMx" | "resolve4" | "resolve6", (name: string) => Promise<unknown>>>) => ({
  resolveMx: fail("ENODATA"),
  resolve4: fail("ENODATA"),
  resolve6: fail("ENODATA"),
  ...overrides,
}) as Parameters<typeof domainAcceptsMail>[1];

describe("domainAcceptsMail", () => {
  it("accepts a domain with MX records", async () => {
    expect(await domainAcceptsMail("x.pl", dns({ resolveMx: async () => [{ exchange: "mx.x.pl", priority: 10 }] }))).toBe(true);
  });
  it("rejects a null MX (RFC 7505)", async () => {
    expect(await domainAcceptsMail("x.pl", dns({ resolveMx: async () => [{ exchange: "", priority: 0 }] }))).toBe(false);
  });
  it("rejects a domain that does not exist", async () => {
    expect(await domainAcceptsMail("x.pl", dns({ resolveMx: fail("ENOTFOUND") }))).toBe(false);
  });
  it("falls back to A records when there is no MX", async () => {
    expect(await domainAcceptsMail("x.pl", dns({ resolve4: async () => ["192.0.2.1"] }))).toBe(true);
    expect(await domainAcceptsMail("x.pl", dns({}))).toBe(false);
  });
  it("refuses single-label and private-zone domains without asking DNS", async () => {
    const asked: string[] = [];
    const spy = dns({ resolveMx: async (name) => (asked.push(name), [{ exchange: "mx", priority: 1 }]) });
    expect(await domainAcceptsMail("localhost", spy)).toBe(false);
    expect(await domainAcceptsMail("db.svc.cluster.local", spy)).toBe(false);
    expect(await domainAcceptsMail("intranet.corp", spy)).toBe(false);
    expect(asked).toEqual([]);
  });

  it("treats resolver failures as valid", async () => {
    expect(await domainAcceptsMail("x.pl", dns({ resolveMx: fail("ETIMEOUT") }))).toBe(true);
    expect(await domainAcceptsMail("x.pl", dns({ resolve4: fail("ESERVFAIL") }))).toBe(true);
  });
});

describe("checkDomains", () => {
  it("looks each domain up once and caches the answer", async () => {
    const asked: string[] = [];
    const counting = dns({
      resolveMx: async (name) => {
        asked.push(name);
        return name === "ok.pl" ? [{ exchange: "mx.ok.pl", priority: 1 }] : Promise.reject(Object.assign(new Error(), { code: "ENOTFOUND" }));
      },
    });
    const first = await checkDomains(["ok.pl", "bad-cache-test.pl", "ok.pl"], counting, 1_000);
    expect(Object.fromEntries(first)).toEqual({ "ok.pl": true, "bad-cache-test.pl": false });
    await checkDomains(["ok.pl"], counting, 2_000);
    expect(asked).toEqual(["ok.pl", "bad-cache-test.pl"]);
  });
});

describe("checkDomains concurrency", () => {
  it("never runs more than ten lookups at once across parallel calls", async () => {
    let running = 0;
    let peak = 0;
    const slow = dns({
      resolveMx: async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return [{ exchange: "mx.example", priority: 1 }];
      },
    });
    const batch = (n: number) => Array.from({ length: 15 }, (_, i) => `slot-${n}-${i}-${Date.now()}.example`);
    await Promise.all([checkDomains(batch(1), slow), checkDomains(batch(2), slow), checkDomains(batch(3), slow)]);
    expect(peak).toBe(10);
  });
});
