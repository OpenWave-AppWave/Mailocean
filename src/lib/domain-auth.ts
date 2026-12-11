import { generateKeyPairSync } from "node:crypto";
import { Resolver } from "node:dns/promises";
import type { Provider } from "@/lib/mail-discovery";

export const DKIM_SELECTOR = "mailocean";

export type CheckStatus = "ok" | "missing" | "invalid" | "unchecked";
export type ListStatus = "clean" | "listed" | "unchecked" | "not_configured";
export type DnsCheck = {
  spf: { status: CheckStatus; detail?: "multiple_records" | "provider_not_included" };
  dkim: { status: CheckStatus; detail?: "key_mismatch" };
  googleDkim: { status: CheckStatus };
  dmarc: { status: CheckStatus; detail?: "multiple_records"; policy?: string };
  blocklists: { surbl: ListStatus; spamhaus: ListStatus };
};
export type DnsRecord = { kind: "dkim" | "dmarc" | "spf"; type: "TXT"; name: string; value: string };

type Dns = { resolveTxt(name: string): Promise<string[][]>; resolve4(name: string): Promise<string[]> };
const resolver = () => new Resolver({ timeout: 5000, tries: 1 });

export function generateDkimKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicKey: publicKey.toString("base64"), privateKey };
}

export function suggestedRecords(domain: string, options: { publicKey: string; provider: Provider; dmarcReportEmail: string | null }): DnsRecord[] {
  const records: DnsRecord[] = [
    { kind: "dkim", type: "TXT", name: `${DKIM_SELECTOR}._domainkey.${domain}`, value: `v=DKIM1; k=rsa; p=${options.publicKey}` },
    { kind: "dmarc", type: "TXT", name: `_dmarc.${domain}`, value: `v=DMARC1; p=none${options.dmarcReportEmail ? `; rua=mailto:${options.dmarcReportEmail}` : ""}` },
  ];
  if (options.provider !== "generic") records.push({ kind: "spf", type: "TXT", name: domain, value: "v=spf1 include:_spf.google.com ~all" });
  return records;
}

const NO_RECORD = new Set(["ENOTFOUND", "ENODATA"]);

/** TXT records joined from their 255-byte chunks; [] when the name has none; null when DNS could not answer. */
async function txt(dns: Dns, name: string): Promise<string[] | null> {
  try {
    return (await dns.resolveTxt(name)).map((chunks) => chunks.join(""));
  } catch (error) {
    return NO_RECORD.has((error as { code?: string }).code ?? "") ? [] : null;
  }
}

async function listed(dns: Dns, name: string, isRefusal: (ip: string) => boolean): Promise<ListStatus> {
  try {
    const answers = await dns.resolve4(name);
    return answers.some(isRefusal) ? "unchecked" : "listed";
  } catch (error) {
    return NO_RECORD.has((error as { code?: string }).code ?? "") ? "clean" : "unchecked";
  }
}

const field = (record: string, key: string) =>
  record
    .split(";")
    .map((part) => part.trim().split("="))
    .find(([k]) => k?.trim().toLowerCase() === key)?.slice(1).join("=").trim();

export async function checkDomainDns(
  domain: string,
  options: { publicKey: string; provider: Provider; spamhausKey?: string },
  dns: Dns = resolver(),
): Promise<DnsCheck> {
  const [root, dkim, googleDkim, dmarc, surbl, spamhaus] = await Promise.all([
    txt(dns, domain),
    txt(dns, `${DKIM_SELECTOR}._domainkey.${domain}`),
    txt(dns, `google._domainkey.${domain}`),
    txt(dns, `_dmarc.${domain}`),
    // SURBL answers 127.0.0.1 when it refuses the resolver; Spamhaus DQS answers 127.255.255.x for errors.
    listed(dns, `${domain}.multi.surbl.org`, (ip) => ip === "127.0.0.1"),
    options.spamhausKey
      ? listed(dns, `${domain}.${options.spamhausKey}.dbl.dq.spamhaus.net`, (ip) => ip.startsWith("127.255.255."))
      : Promise.resolve<ListStatus>("not_configured"),
  ]);

  const spfRecords = root?.filter((r) => /^v=spf1(\s|$)/i.test(r));
  const spf: DnsCheck["spf"] = !spfRecords
    ? { status: "unchecked" }
    : spfRecords.length === 0
      ? { status: "missing" }
      : spfRecords.length > 1
        ? { status: "invalid", detail: "multiple_records" }
        : options.provider !== "generic" && !/include:_spf\.google\.com/i.test(spfRecords[0])
          ? { status: "invalid", detail: "provider_not_included" }
          : { status: "ok" };

  const keyOf = (records: string[]) => records.map((r) => field(r, "p")?.replace(/\s/g, "")).find(Boolean);
  const publishedKey = dkim && keyOf(dkim);
  const dkimCheck: DnsCheck["dkim"] = !dkim
    ? { status: "unchecked" }
    : !publishedKey
      ? { status: "missing" }
      : publishedKey === options.publicKey
        ? { status: "ok" }
        : { status: "invalid", detail: "key_mismatch" };

  const dmarcRecords = dmarc?.filter((r) => /^v=DMARC1/i.test(r));
  const dmarcCheck: DnsCheck["dmarc"] = !dmarcRecords
    ? { status: "unchecked" }
    : dmarcRecords.length === 0
      ? { status: "missing" }
      : dmarcRecords.length > 1
        ? { status: "invalid", detail: "multiple_records" }
        : { status: "ok", policy: (field(dmarcRecords[0], "p") ?? "none").slice(0, 20) };

  return {
    spf,
    dkim: dkimCheck,
    googleDkim: { status: !googleDkim ? "unchecked" : keyOf(googleDkim) ? "ok" : "missing" },
    dmarc: dmarcCheck,
    blocklists: { surbl, spamhaus },
  };
}
