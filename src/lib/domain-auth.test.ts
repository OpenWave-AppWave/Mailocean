import { describe, expect, it } from "vitest";
import { checkDomainDns, generateDkimKeyPair, suggestedRecords } from "./domain-auth";

const notFound = () => Promise.reject(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));
const dns = (records: Record<string, string[][]>, a: Record<string, string[]> = {}) => ({
  resolveTxt: async (name: string) => records[name] ?? notFound(),
  resolve4: async (name: string) => a[name] ?? notFound(),
});

describe("DKIM keys and suggested records", () => {
  it("generates a 2048-bit key and the records to publish", () => {
    const { publicKey, privateKey } = generateDkimKeyPair();
    expect(privateKey).toMatch(/^-----BEGIN PRIVATE KEY-----/);
    expect(Buffer.from(publicKey, "base64").length).toBeGreaterThan(290);
    const records = suggestedRecords("firma.pl", { publicKey, provider: "google_workspace", dmarcReportEmail: "dmarc@firma.pl" });
    expect(records).toEqual([
      { kind: "dkim", type: "TXT", name: "mailocean._domainkey.firma.pl", value: `v=DKIM1; k=rsa; p=${publicKey}` },
      { kind: "dmarc", type: "TXT", name: "_dmarc.firma.pl", value: "v=DMARC1; p=none; rua=mailto:dmarc@firma.pl" },
      { kind: "spf", type: "TXT", name: "firma.pl", value: "v=spf1 include:_spf.google.com ~all" },
    ]);
  });
});

it("asks the report address's domain to accept reports when it differs", () => {
  expect(suggestedRecords("firma.pl", { publicKey: "K", provider: "generic", dmarcReportEmail: "raporty@inna.pl" }).at(-1)).toEqual({
    kind: "dmarc_report",
    type: "TXT",
    name: "firma.pl._report._dmarc.inna.pl",
    value: "v=DMARC1",
  });
});

describe("checkDomainDns", () => {
  const key = "MIIBIjANBgkqh";

  it("reports a fully authenticated Google domain as ok", async () => {
    const result = await checkDomainDns(
      "firma.pl",
      { publicKey: key, provider: "google_workspace" },
      dns({
        "firma.pl": [["v=spf1 include:_spf.google.com ~all"], ["google-site-verification=x"]],
        "mailocean._domainkey.firma.pl": [["v=DKIM1; k=rsa; p=MIIB", "IjANBgkqh"]],
        "google._domainkey.firma.pl": [["v=DKIM1; k=rsa; p=XYZ"]],
        "_dmarc.firma.pl": [["v=DMARC1; p=quarantine; rua=mailto:d@firma.pl"]],
      }),
    );
    expect(result).toEqual({
      spf: { status: "ok" },
      dkim: { status: "ok" },
      googleDkim: { status: "ok" },
      dmarc: { status: "ok", policy: "quarantine" },
      blocklists: { surbl: "clean", spamhaus: "not_configured" },
    });
  });

  it("names the specific problems", async () => {
    const result = await checkDomainDns(
      "sklep.pl",
      { publicKey: key, provider: "gmail" },
      dns({
        "sklep.pl": [["v=spf1 a mx ~all"]],
        "mailocean._domainkey.sklep.pl": [["v=DKIM1; p=OTHERKEY"]],
        "_dmarc.sklep.pl": [["v=DMARC1; p=none"], ["v=DMARC1; p=reject"]],
      }),
    );
    expect(result.spf).toMatchObject({ status: "invalid", detail: "provider_not_included" });
    expect(result.dkim).toEqual({ status: "invalid", detail: "key_mismatch" });
    expect(result.dmarc).toEqual({ status: "invalid", detail: "multiple_records" });
    expect(result.googleDkim).toEqual({ status: "missing" });
  });

  it("flags several SPF records and missing records", async () => {
    const result = await checkDomainDns("a.example", { publicKey: key, provider: "generic" }, dns({ "a.example": [["v=spf1 -all"], ["v=spf1 mx -all"]] }));
    expect(result.spf).toEqual({ status: "invalid", detail: "multiple_records" });
    expect(result.dkim).toEqual({ status: "missing" });
    expect(result.dmarc).toEqual({ status: "missing" });
  });

  it("never reports clean when a lookup fails or the list refuses the query", async () => {
    const failing = {
      resolveTxt: () => Promise.reject(Object.assign(new Error("ETIMEOUT"), { code: "ETIMEOUT" })),
      resolve4: async (name: string) => (name.endsWith("multi.surbl.org") ? ["127.0.0.1"] : ["127.255.255.254"]),
    };
    const result = await checkDomainDns("a.example", { publicKey: key, provider: "generic", spamhausKey: "dqskey" }, failing);
    expect(result.spf.status).toBe("unchecked");
    expect(result.dkim.status).toBe("unchecked");
    expect(result.blocklists).toEqual({ surbl: "unchecked", spamhaus: "unchecked" });
  });

  it("reports listings", async () => {
    const result = await checkDomainDns(
      "spam.example",
      { publicKey: key, provider: "generic", spamhausKey: "dqskey" },
      dns({}, { "spam.example.multi.surbl.org": ["127.0.0.8"], "spam.example.dqskey.dbl.dq.spamhaus.net": ["127.0.1.2"] }),
    );
    expect(result.blocklists).toEqual({ surbl: "listed", spamhaus: "listed" });
  });
});

describe("Microsoft 365 domains", () => {
  it("suggest Microsoft's SPF include and no MailOcean DKIM key", () => {
    expect(suggestedRecords("firma.pl", { publicKey: "K", provider: "microsoft", dmarcReportEmail: null })).toEqual([
      { kind: "dmarc", type: "TXT", name: "_dmarc.firma.pl", value: "v=DMARC1; p=none" },
      { kind: "spf", type: "TXT", name: "firma.pl", value: "v=spf1 include:spf.protection.outlook.com ~all" },
    ]);
  });

  it("check Microsoft's SPF include and the tenant's selector1 key", async () => {
    const ok = await checkDomainDns(
      "firma.pl",
      { publicKey: "K", provider: "microsoft" },
      dns({ "firma.pl": [["v=spf1 include:spf.protection.outlook.com -all"]], "selector1._domainkey.firma.pl": [["v=DKIM1; k=rsa; p=MSKEY"]] }),
    );
    expect(ok).toMatchObject({ spf: { status: "ok" }, microsoftDkim: { status: "ok" } });
    const google = await checkDomainDns("firma.pl", { publicKey: "K", provider: "microsoft" }, dns({ "firma.pl": [["v=spf1 include:_spf.google.com ~all"]] }));
    expect(google).toMatchObject({ spf: { status: "invalid", detail: "provider_not_included" }, microsoftDkim: { status: "missing" } });
    const lookalike = await checkDomainDns("firma.pl", { publicKey: "K", provider: "microsoft" }, dns({ "firma.pl": [["v=spf1 include:spf.protection.outlook.com.evil.example ~all"]] }));
    expect(lookalike.spf).toMatchObject({ status: "invalid", detail: "provider_not_included" });
    // Other providers never look for Microsoft keys.
    expect(await checkDomainDns("firma.pl", { publicKey: "K", provider: "generic" }, dns({}))).not.toHaveProperty("microsoftDkim");
  });
});
