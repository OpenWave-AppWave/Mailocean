import { Resolver } from "node:dns/promises";

export type Provider = "gmail" | "google_workspace" | "generic" | "microsoft";
export type MailServer = { host: string; port: number };
export type Discovery =
  | { kind: "microsoft" }
  | { kind: "settings"; provider: Provider; source: "mx" | "srv" | "manual"; smtp: MailServer | null; imap: MailServer | null };

/** Provider sending caps per day (Google: Gmail 500, Workspace 2,000; Microsoft 365 allows more, kept at 2,000). */
export const DAILY_CAP: Record<Provider, number> = { gmail: 500, google_workspace: 2000, generic: 2000, microsoft: 2000 };

/** Microsoft 365 and Outlook.com servers for OAuth (XOAUTH2) sign-in. */
export const MICROSOFT_SERVERS = { smtp: { host: "smtp.office365.com", port: 587 }, imap: { host: "outlook.office365.com", port: 993 } } as const;

type Dns = Pick<Resolver, "resolveMx" | "resolveSrv">;

const MICROSOFT_DOMAINS = ["outlook.com", "hotmail.com", "live.com", "msn.com"];
const MICROSOFT_MX = [".mail.protection.outlook.com", ".olc.protection.outlook.com"];
// Country variants (outlook.de, hotmail.co.uk, …) are caught by their MX (olc.protection.outlook.com).
// Hosting providers whose MX host also serves IMAP/SMTP with a certificate for its own name.
const HOSTING_MX = ["home.pl", "nazwa.pl", "cyberfolks.pl"];

const endsWith = (host: string, suffix: string) => host === suffix || host.endsWith(`.${suffix}`);

function fromMx(domain: string, mx: string): Discovery | null {
  if (endsWith(mx, "google.com") || endsWith(mx, "googlemail.com")) {
    const provider = domain === "gmail.com" || domain === "googlemail.com" ? "gmail" : "google_workspace";
    return { kind: "settings", provider, source: "mx", smtp: { host: "smtp.gmail.com", port: 465 }, imap: { host: "imap.gmail.com", port: 993 } };
  }
  for (const tld of ["com", "eu"]) {
    if (endsWith(mx, `zoho.${tld}`)) {
      return { kind: "settings", provider: "generic", source: "mx", smtp: { host: `smtp.zoho.${tld}`, port: 465 }, imap: { host: `imap.zoho.${tld}`, port: 993 } };
    }
  }
  if (endsWith(mx, "ovh.net")) {
    return { kind: "settings", provider: "generic", source: "mx", smtp: { host: "ssl0.ovh.net", port: 465 }, imap: { host: "ssl0.ovh.net", port: 993 } };
  }
  if (HOSTING_MX.some((suffix) => endsWith(mx, suffix))) {
    return { kind: "settings", provider: "generic", source: "mx", smtp: { host: mx, port: 465 }, imap: { host: mx, port: 993 } };
  }
  return null;
}

const ignoreMissing = async <T>(query: Promise<T[]>): Promise<T[]> => {
  try {
    return await query;
  } catch {
    return [];
  }
};

async function srv(dns: Dns, names: [string, number][]): Promise<MailServer | null> {
  for (const [name, fallbackPort] of names) {
    const records = (await ignoreMissing(dns.resolveSrv(name)))
      // Only public-looking names: single-label and internal zones never come back to the browser.
      .filter((r) => /\.[a-z0-9-]+\.?$/i.test(r.name) && !/\.(local|internal|consul|localhost|lan|home\.arpa)\.?$/i.test(r.name))
      .sort((a, b) => a.priority - b.priority || b.weight - a.weight);
    if (records[0]) return { host: records[0].name.replace(/\.$/, "").toLowerCase(), port: records[0].port || fallbackPort };
  }
  return null;
}

/** DNS-only discovery: Microsoft refusal, known MX providers, TLS SRV records (RFC 6186/8314), else manual. */
export async function discoverMailSettings(email: string, dns: Dns = new Resolver({ timeout: 5000, tries: 1 })): Promise<Discovery> {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  if (MICROSOFT_DOMAINS.includes(domain)) return { kind: "microsoft" };

  const mx = (await ignoreMissing(dns.resolveMx(domain))).sort((a, b) => a.priority - b.priority).map((r) => r.exchange.replace(/\.$/, "").toLowerCase());
  if (mx.some((host) => MICROSOFT_MX.some((suffix) => host.endsWith(suffix)))) return { kind: "microsoft" };
  for (const host of mx) {
    const known = fromMx(domain, host);
    if (known) return known;
  }

  const [smtp, imap] = await Promise.all([
    srv(dns, [[`_submissions._tcp.${domain}`, 465], [`_submission._tcp.${domain}`, 587]]),
    srv(dns, [[`_imaps._tcp.${domain}`, 993], [`_imap._tcp.${domain}`, 143]]),
  ]);
  if (smtp || imap) return { kind: "settings", provider: "generic", source: "srv", smtp, imap };
  return { kind: "settings", provider: "generic", source: "manual", smtp: null, imap: null };
}
