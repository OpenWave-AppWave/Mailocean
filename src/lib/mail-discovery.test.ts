import { describe, expect, it } from "vitest";
import { discoverMailSettings } from "./mail-discovery";

type Mx = { exchange: string; priority: number };
type Srv = { name: string; port: number; priority: number; weight: number };

const dns = (mx: Record<string, Mx[]>, srv: Record<string, Srv[]> = {}) => ({
  resolveMx: async (name: string) => mx[name] ?? Promise.reject(Object.assign(new Error("ENODATA"), { code: "ENODATA" })),
  resolveSrv: async (name: string) => srv[name] ?? Promise.reject(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" })),
});

describe("discoverMailSettings", () => {
  it("recognises Gmail and Google Workspace by MX", async () => {
    const google = [{ exchange: "aspmx.l.google.com.", priority: 1 }];
    await expect(discoverMailSettings("ola@gmail.com", dns({ "gmail.com": [{ exchange: "gmail-smtp-in.l.google.com", priority: 5 }] }))).resolves.toMatchObject({
      provider: "gmail",
      smtp: { host: "smtp.gmail.com", port: 465 },
      imap: { host: "imap.gmail.com", port: 993 },
    });
    await expect(discoverMailSettings("ola@firma.pl", dns({ "firma.pl": google }))).resolves.toMatchObject({ provider: "google_workspace", source: "mx" });
  });

  it("refuses Microsoft by domain or MX", async () => {
    await expect(discoverMailSettings("a@hotmail.com", dns({}))).resolves.toEqual({ kind: "microsoft" });
    await expect(discoverMailSettings("a@outlook.de", dns({ "outlook.de": [{ exchange: "outlook-de.olc.protection.outlook.com", priority: 5 }] }))).resolves.toEqual({ kind: "microsoft" });
    await expect(discoverMailSettings("a@live.firma.pl", dns({}))).resolves.toMatchObject({ kind: "settings" });
    await expect(discoverMailSettings("a@firma.pl", dns({ "firma.pl": [{ exchange: "firma-pl.mail.protection.outlook.com", priority: 0 }] }))).resolves.toEqual({ kind: "microsoft" });
  });

  it("uses the hosting provider's MX host", async () => {
    const result = await discoverMailSettings("a@sklep.pl", dns({ "sklep.pl": [{ exchange: "serwer123456.home.pl.", priority: 10 }] }));
    expect(result).toMatchObject({ smtp: { host: "serwer123456.home.pl", port: 465 }, imap: { host: "serwer123456.home.pl", port: 993 } });
  });

  it("prefers implicit-TLS SRV records and falls back to manual", async () => {
    const result = await discoverMailSettings(
      "a@example.org",
      dns({}, {
        "_submissions._tcp.example.org": [{ name: "mail.example.org.", port: 465, priority: 0, weight: 1 }],
        "_submission._tcp.example.org": [{ name: "mail.example.org.", port: 587, priority: 0, weight: 1 }],
        "_imap._tcp.example.org": [{ name: "imap.example.org.", port: 143, priority: 0, weight: 1 }],
      }),
    );
    expect(result).toMatchObject({ source: "srv", smtp: { host: "mail.example.org", port: 465 }, imap: { host: "imap.example.org", port: 143 } });
    await expect(discoverMailSettings("a@nothing.example", dns({}))).resolves.toMatchObject({ source: "manual", smtp: null, imap: null });
  });

  it("ignores SRV records that declare the service unavailable", async () => {
    const result = await discoverMailSettings("a@x.example", dns({}, { "_submissions._tcp.x.example": [{ name: ".", port: 0, priority: 0, weight: 0 }] }));
    expect(result).toMatchObject({ source: "manual" });
  });

  it("ignores SRV targets in internal zones or without a domain", async () => {
    const internal = (name: string) => [{ name, port: 465, priority: 0, weight: 0 }];
    const result = await discoverMailSettings(
      "a@x.example",
      dns({}, { "_submissions._tcp.x.example": internal("db"), "_imaps._tcp.x.example": internal("mail.svc.consul.") }),
    );
    expect(result).toMatchObject({ source: "manual" });
  });
});
