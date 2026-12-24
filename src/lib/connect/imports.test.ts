import { globSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// No way from the API, MCP or a connected app to cold mail, campaign changes, erasure, unblocking, paid work, settings,
// members or secrets. Everything these folders take from the app is listed here by name.
const ALLOWED: Record<string, string[]> = {
  "@/db/schema": ["piiToken", "piiTokenRef", "mailbox", "accountEvent", "apiKey", "appConnection", "connectionCode", "externalRef", "oceanOutbox", "PEER_APPS", "campaign", "campaignMailbox", "campaignStep", "contact", "contactList", "contactListMember", "oauthGrant", "oceanInbox", "oceanProposal", "product", "reply", "session", "suppression", "user", "CAMPAIGN_STATUSES", "EMAIL_STATUSES", "LEAD_STATUSES", "ORIGIN_KINDS", "REPLY_CATEGORIES", "STOP_REASONS", "VERIFICATIONS"],
  "@/lib/db": ["db", "withoutQueryValues"],
  "@/lib/each-alone": ["eachAlone"],
  "@/lib/net-guard": ["resolvePublicHost"],
  "@/lib/team": ["actorIsActive", "isUniqueViolation", "stillSignedIn"],
  // The assistants members signed in: only whose token it is, never ending or making one.
  "@/lib/oauth-grants": ["authenticateGrant", "oauthPossible", "origin"],
  // Only tells whether a text is such a link, to hide it.
  "@/lib/unsubscribe-token": ["verifyUnsubscribeToken"],
  "@/lib/rate-limit": ["allow", "clientIp", "secondsLeft"],
  "@/lib/contact-import": ["isValidEmail", "MAX_CUSTOM_FIELDS", "MAX_VALUE_LENGTH", "normaliseEmail", "toStorable"],
  "@/lib/contacts": ["addOrFillContact", "addSuppressions", "blockedSql"],
  "@/lib/crm": ["activeMembers", "addNote", "addTask", "leadDetails", "MAX_LEAD_VALUE", "MAX_NOTE", "MAX_TASK_TITLE", "setLeadDetails", "setLeadStage", "todayIn", "validDueDay"],
  "@/lib/deals": ["isManaged", "stopSequences"],
  "@/lib/email-check": ["checkDomains"],
  "@/lib/reply-parse": ["isFreeMailDomain"],
  "@/lib/secrets": ["decryptSecret", "derivedKeys", "encryptSecret"],
  "@/lib/sending": ["campaignStats"],
  "@/lib/stats": ["campaignTable", "statsRange"],
  "@/lib/trim-end": ["trimEnd"],
};
const ONLY: Record<string, Record<string, string[]>> = {
  // Only a key for sending, bound to one brand, sends that brand's templates.
  "src/lib/connect/mail.ts": { "@/db/schema": ["BOUNCES", "OUTGOING_ERRORS", "OUTGOING_STATUSES"], "@/lib/mailing/queue": ["acceptMail", "holdBrandOf", "mailStatus", "PER_KEY_DAY", "PER_RECIPIENT_HOUR"], "@/lib/mailing/series": ["EVENT_NAME", "reportEvent"], "@/lib/mailing/subscribers": ["plainName", "subscribeFromSite"] },
  "src/lib/connect/keys.ts": { "@/db/schema": ["brand"], "@/lib/mailing/queue": ["dropQueued", "holdBrandOf"], "@/lib/mailing/subscriptions": ["endSignupsOf", "signupsOf"] },
  "src/app/api/v1/subscribers/route.ts": { "@/lib/mailing/send": ["sendDueMail"], "next/server": ["after"] },
  "src/app/api/v1/mail/route.ts": { "@/lib/mailing/send": ["sendDueMail"], "next/server": ["after"] },
  // Only a signed event of ADTsunami, with the member's consent on the card, puts a person into a campaign.
  "src/lib/connect/enroll.ts": {
    "@/db/schema": ["campaignContact", "personalization"],
    "@/lib/campaigns": ["getSequence"],
    "@/lib/contacts": ["blockedAddresses"],
    "@/lib/deals": ["inTalksSql"],
    "@/lib/template": ["aiLineUsage"],
  },
};
const OWN = /^(\.\.?\/|@\/lib\/ocean\/|@\/lib\/connect\/|zod$|drizzle-orm|node:crypto$)/;

it("the API reaches only the listed functions", () => {
  const files = globSync(["src/lib/connect/**/*.ts", "src/app/api/v1/**/*.ts", "src/app/api/mcp/**/*.ts"]).filter((f) => !f.endsWith(".test.ts"));
  expect(files.length).toBeGreaterThan(3);
  const unexpected: string[] = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    if (/\bimport\s*\(|\brequire\s*\(|\bexport\b[^;]*?\bfrom\s*"/.test(source)) unexpected.push(`${file}: use a plain import`);
    for (const [, typeOnly, names, from] of source.matchAll(/^import\s+(type\s+)?([^;]*?)\s+from\s+"([^"]+)";/gm)) {
      if (typeOnly || OWN.test(from)) continue;
      const taken = /^\{([^}]*)\}$/.exec(names)?.[1].split(",").map((n) => n.trim()).filter((n) => n && !n.startsWith("type ")) ?? [names];
      for (const name of taken) if (!ALLOWED[from]?.includes(name.split(" as ")[0]) && !ONLY[file]?.[from]?.includes(name.split(" as ")[0])) unexpected.push(`${file}: ${name} from ${from}`);
    }
  }
  expect(unexpected).toEqual([]);
});
