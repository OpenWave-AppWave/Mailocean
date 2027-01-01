import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { DnsCheck } from "@/lib/domain-auth";
import type { MailNode } from "@/lib/mailing/content";
import type { TemplateValue } from "@/lib/mailing/ready-templates";
import { user } from "./auth-schema";

export * from "./auth-schema";
export * from "./oauth-schema";

/** Changes that did not come from the panel or our own automation name their source (ocean-connect). */
export const ORIGIN_KINDS = ["api_key", "connection", "mcp"] as const;
const originColumns = () => ({
  originKind: text("origin_kind", { enum: ORIGIN_KINDS }),
  originId: uuid("origin_id"),
  originName: text("origin_name"),
});
/** `mailboxEmail`: of a mailbox that was removed. Connected again, it gets back what was its own (`mailboxes.ts`). */
const mailboxColumns = () => ({
  mailboxId: uuid("mailbox_id").references((): AnyPgColumn => mailbox.id, { onDelete: "set null" }),
  mailboxEmail: text("mailbox_email"),
});
const originCheck = (name: string, t: { originKind: AnyPgColumn; originId: AnyPgColumn; originName: AnyPgColumn }) =>
  check(name, sql`num_nulls(${t.originKind}, ${t.originId}, ${t.originName}) = 3 or (num_nulls(${t.originKind}, ${t.originId}, ${t.originName}) = 0 and ${t.originKind} in ('api_key', 'connection', 'mcp'))`);

export const invite = pgTable(
  "invite",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    acceptedAt: timestamp("accepted_at"),
    acceptedUserId: text("accepted_user_id").references(() => user.id),
    revokedAt: timestamp("revoked_at"),
    revokedById: text("revoked_by_id").references(() => user.id),
  },
  // One open invite per email; expired open invites are revoked before a new one is created.
  (table) => [uniqueIndex("invite_open_email_idx").on(table.email).where(sql`accepted_at is null and revoked_at is null`)],
);

export const ACCOUNT_EVENT_TYPES = [
  "member_created",
  "invite_created",
  "invite_accepted",
  "invite_revoked",
  // The detail names what a member saved who lost access: keys, system mail, connected apps, mailboxes.
  "integrations_to_check",
  "temporary_password_set",
  "member_deactivated",
  "member_reactivated",
  // A key made here for /api/v1; api_key_saved and api_key_removed are about a provider's key.
  "api_key_created",
  "api_key_revoked",
  "api_key_saved",
  "api_key_removed",
  "ai_model_changed",
  "password_reset_requested",
  "password_reset",
  "smtp_saved",
  "smtp_removed",
  "smtp_unconfirmed",
  "smtp_confirmed",
  "temporary_password_ended",
  "accounts_to_check",
  "password_changed",
  "mailbox_added",
  "mailbox_credentials_changed",
  "mailbox_removed",
  "domain_added",
  "dmarc_report_changed",
  // Brands (email marketing); the detail names the brand, and for a sender its address and server.
  "brand_removed",
  "brand_sender_saved",
  "brand_sender_removed",
  "brand_domains_changed",
  "brand_returns_changed",
  "mailing_list_removed",
  "newsletter_started",
  "newsletter_stopped",
  "series_started",
  "series_paused",
  "brand_stopped",
  "brand_resumed",
  // Connections with the other Ocean apps; the detail is the app.
  "connection_code_created",
  "connection_opened",
  "connection_changed",
  "connection_closed",
  // An AI assistant a member signed in to /api/mcp (`oauth_grant`); the detail is its name.
  "assistant_connected",
  "assistant_disconnected",
  // No longer written (the integration was removed); the append-only history still shows it.
  "hubspot_settings_saved",
] as const;
export type AccountEventType = (typeof ACCOUNT_EVENT_TYPES)[number];

/** A "forgot password" link (feature 021): only the SHA-256 of the token is stored; one open link per member. */
export const passwordReset = pgTable(
  "password_reset",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => [index("password_reset_user_idx").on(table.userId)],
);

/** Append-only: a trigger in the migration rejects UPDATE and DELETE. */
export const accountEvent = pgTable(
  "account_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type", { enum: ACCOUNT_EVENT_TYPES }).notNull(),
    actorId: text("actor_id").references(() => user.id),
    targetUserId: text("target_user_id").references(() => user.id),
    inviteId: uuid("invite_id").references(() => invite.id),
    email: text("email"),
    // API key and AI model events: which key and its last four characters, or the model (new ← old); never a key.
    detail: text("detail"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check("account_event_type_check", sql`${table.type} in (${sql.raw(ACCOUNT_EVENT_TYPES.map((t) => `'${t}'`).join(", "))})`),
    index("account_event_created_at_idx").on(table.createdAt),
  ],
);

/** A domain mailboxes send from; owns the DKIM key MailOcean signs with. */
export const sendingDomain = pgTable("sending_domain", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull().unique(),
  dkimSelector: text("dkim_selector").notNull(),
  dkimPublicKey: text("dkim_public_key").notNull(),
  // Encrypted with AAD "domain:<id>:dkim".
  dkimPrivateKey: text("dkim_private_key").notNull(),
  dmarcReportEmail: text("dmarc_report_email"),
  dnsCheck: jsonb("dns_check").$type<DnsCheck>(),
  dnsCheckedAt: timestamp("dns_checked_at"),
  createdById: text("created_by_id")
    .notNull()
    .references(() => user.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

/** What the sending guard saw when it paused a mailbox or campaign (feature 025). */
/** `bounced` counts complaints when they are the reason. */
export type AutoPause = { at: string; reason: "rate" | "streak" | "silent" | "complaints"; sent: number; bounced: number; /** The mail about it waits for the system mail server to be confirmed. */ unsent?: true };

export const MAILBOX_PROVIDERS = ["gmail", "google_workspace", "generic", "microsoft"] as const;
export const MAILBOX_STATUSES = ["ok", "auth_failed", "connection_failed"] as const;

export const mailbox = pgTable(
  "mailbox",
  {
    id: uuid("id").primaryKey(),
    email: text("email").notNull().unique(),
    displayName: text("display_name").notNull(),
    domainId: uuid("domain_id")
      .notNull()
      .references(() => sendingDomain.id),
    provider: text("provider", { enum: MAILBOX_PROVIDERS }).notNull(),
    smtpHost: text("smtp_host").notNull(),
    smtpPort: integer("smtp_port").notNull(),
    imapHost: text("imap_host").notNull(),
    imapPort: integer("imap_port").notNull(),
    username: text("username").notNull(),
    // Encrypted with AAD "mailbox:<id>:password"; null for Microsoft 365 mailboxes, which sign in with OAuth.
    password: text("password"),
    // Microsoft 365 (feature 019): the OAuth refresh token, encrypted with AAD "mailbox:<id>:oauth".
    oauthRefreshToken: text("oauth_refresh_token"),
    dailyLimit: integer("daily_limit").notNull().default(30),
    minIntervalMinutes: integer("min_interval_minutes").notNull().default(5),
    signature: text("signature"),
    paused: boolean("paused").notNull().default(false),
    /** The newest pause, also a repeated one: resuming names the one the member saw. */
    pausedAt: timestamp("paused_at"),
    status: text("status", { enum: MAILBOX_STATUSES }).notNull().default("ok"),
    statusDetail: text("status_detail"),
    checkedAt: timestamp("checked_at"),
    // The last time it did not work: still down while the status is not ok, over at `upSince` otherwise.
    downSince: timestamp("down_since"),
    upSince: timestamp("up_since"),
    // Earliest next send: the minimum gap plus a random 0-50 %.
    nextSendAt: timestamp("next_send_at"),
    // Reply polling cursor (INBOX): UIDVALIDITY and the last UID seen.
    imapUidValidity: text("imap_uid_validity"),
    // IMAP UIDs go up to 2^32 - 1.
    imapLastUid: bigint("imap_last_uid", { mode: "number" }),
    repliesCheckedAt: timestamp("replies_checked_at"),
    // Polls in a row that ended with an error; 0 as soon as one gets further.
    repliesFailures: integer("replies_failures").notNull().default(0),
    // When the newest poll that read everything began; null after one that did not. Reminders wait for it (`reminders.ts`).
    repliesReadAt: timestamp("replies_read_at"),
    // The spam folder has its own cursor. When it was last read to the end (null: never), and since when it cannot be read.
    junkUidValidity: text("junk_uid_validity"),
    junkLastUid: bigint("junk_last_uid", { mode: "number" }),
    junkReadAt: timestamp("junk_read_at"),
    junkFailedSince: timestamp("junk_failed_since"),
    // Warm-up (feature 009): the ramp restarts at warmupStartedAt; warmupNextAt spaces and reserves sends.
    warmupEnabled: boolean("warmup_enabled").notNull().default(false),
    warmupStartedAt: timestamp("warmup_started_at"),
    warmupDailyMax: integer("warmup_daily_max").notNull().default(20),
    warmupReplyRate: integer("warmup_reply_rate").notNull().default(30),
    warmupNextAt: timestamp("warmup_next_at"),
    // Feature 022: turning warm-up on is queued; the worker proves the address (probe) and switches it on.
    // checkingAt marks a claimed request; warmupError keeps why the last start failed.
    warmupRequestedAt: timestamp("warmup_requested_at"),
    warmupCheckingAt: timestamp("warmup_checking_at"),
    warmupError: text("warmup_error"),
    // Feature 025: why the sending guard paused the mailbox (cleared when a member resumes it).
    autoPause: jsonb("auto_pause").$type<AutoPause>(),
    // Resuming after an automatic pause starts the guard's count afresh from here.
    guardSince: timestamp("guard_since"),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("mailbox_provider_check", sql`${table.provider} in ('gmail', 'google_workspace', 'generic', 'microsoft')`),
    // Exactly one way to sign in: OAuth for Microsoft, a password for everything else.
    check(
      "mailbox_auth_check",
      sql`(${table.provider} = 'microsoft' and ${table.oauthRefreshToken} is not null and ${table.password} is null) or (${table.provider} <> 'microsoft' and ${table.password} is not null and ${table.oauthRefreshToken} is null)`,
    ),
    check("mailbox_status_check", sql`${table.status} in ('ok', 'auth_failed', 'connection_failed')`),
    check("mailbox_limits_check", sql`${table.dailyLimit} between 1 and 2000 and ${table.minIntervalMinutes} between 1 and 120`),
    index("mailbox_domain_idx").on(table.domainId),
  ],
);

/** Messages in a mailbox that could not be read while others could: passed over, and shown at the mailbox. Kept 30 days. */
export const mailboxSkipped = pgTable(
  "mailbox_skipped",
  {
    mailboxId: uuid("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    uidValidity: text("uid_validity").notNull(),
    uid: bigint("uid", { mode: "number" }).notNull(),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.mailboxId, table.uidValidity, table.uid] })],
);

export const contactList = pgTable(
  "contact_list",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("contact_list_name_idx").on(sql`lower(${table.name})`)],
);

/** One CSV import run: who, when, which file, and counts (no row data). */
export const contactImport = pgTable("contact_import", {
  id: uuid("id").primaryKey().defaultRandom(),
  listId: uuid("list_id").references(() => contactList.id, { onDelete: "set null" }),
  fileName: text("file_name").notNull(),
  rows: integer("rows").notNull().default(0),
  created: integer("created").notNull().default(0),
  updated: integer("updated").notNull().default(0),
  skipped: integer("skipped").notNull().default(0),
  invalid: integer("invalid").notNull().default(0),
  createdById: text("created_by_id")
    .notNull()
    .references(() => user.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  finishedAt: timestamp("finished_at"),
});

export const EMAIL_STATUSES = ["valid", "invalid"] as const;
export const VERIFICATIONS = ["ok", "catch_all", "unknown", "invalid", "disposable"] as const;
// The sales pipeline (feature 010): open stages in order, then the two outcomes.
export const LEAD_STATUSES = ["new", "in_progress", "meeting", "proposal", "won", "lost"] as const;

export const contact = pgTable(
  "contact",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull().unique(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    company: text("company"),
    title: text("title"),
    website: text("website"),
    phone: text("phone"),
    customFields: jsonb("custom_fields").$type<Record<string, string>>().notNull().default({}),
    emailStatus: text("email_status", { enum: EMAIL_STATUSES }).notNull().default("valid"),
    leadStatus: text("lead_status", { enum: LEAD_STATUSES }),
    leadAt: timestamp("lead_at"),
    // CRM (feature 010): who works the lead and what it is worth (whole PLN).
    leadOwnerId: text("lead_owner_id").references(() => user.id, { onDelete: "set null" }),
    leadValue: integer("lead_value"),
    // Feature 025: the address check by the verification service (MillionVerifier) and when it ran.
    verification: text("verification", { enum: VERIFICATIONS }),
    verifiedAt: timestamp("verified_at"),
    /** They said "no" to our mail themselves. A member may lift the block for cold mail; onto a newsletter list only their own sign-up brings them back. */
    /** Known only as a newsletter's subscriber: no cold mail, unless a member allows it for this person. */
    newsletterOnly: boolean("newsletter_only").notNull().default(false),
    /** Who allowed it on the contact's page. */
    coldAllowedById: text("cold_allowed_by_id").references(() => user.id, { onDelete: "set null" }),
    coldAllowedAt: timestamp("cold_allowed_at"),
    declinedAt: timestamp("declined_at"),
    importId: uuid("import_id").references(() => contactImport.id, { onDelete: "set null" }),
    // Null for a contact an outside caller added, and, with an empty origin, for somebody who signed up to a newsletter.
    createdById: text("created_by_id").references(() => user.id),
    ...originColumns(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    originCheck("contact_origin_check", table),
    check("contact_email_status_check", sql`${table.emailStatus} in ('valid', 'invalid')`),
    check("contact_lead_status_check", sql`${table.leadStatus} in ('new', 'in_progress', 'meeting', 'proposal', 'won', 'lost')`),
    check("contact_verification_check", sql`${table.verification} is null or ${table.verification} in ('ok', 'catch_all', 'unknown', 'invalid', 'disposable')`),
    check("contact_lead_value_check", sql`${table.leadValue} is null or ${table.leadValue} between 0 and 1000000000`),
    index("contact_lead_idx").on(table.leadStatus).where(sql`${table.leadStatus} is not null`),
    // Matches the default list order (newest first, then email), so a page is an index range, not a sort.
    index("contact_added_idx").on(table.createdAt.desc().nullsLast(), table.email),
    // Substring search (ilike '%q%') on the contacts page; needs pg_trgm (created in the migration).
    index("contact_email_trgm_idx").using("gin", table.email.op("gin_trgm_ops")),
    index("contact_first_name_trgm_idx").using("gin", table.firstName.op("gin_trgm_ops")),
    index("contact_last_name_trgm_idx").using("gin", table.lastName.op("gin_trgm_ops")),
    index("contact_company_trgm_idx").using("gin", table.company.op("gin_trgm_ops")),
    index("contact_title_trgm_idx").using("gin", table.title.op("gin_trgm_ops")),
  ],
);

export const contactListMember = pgTable(
  "contact_list_member",
  {
    listId: uuid("list_id")
      .notNull()
      .references(() => contactList.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    addedAt: timestamp("added_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.listId, table.contactId] }), index("contact_list_member_contact_idx").on(table.contactId)],
);

/** Global "do not contact": exact addresses and whole domains. */
export const suppression = pgTable(
  "suppression",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind", { enum: ["email", "domain"] }).notNull(),
    value: text("value").notNull(),
    // Null when added by the system (unsubscribe, feature 005).
    createdById: text("created_by_id").references(() => user.id),
    ...originColumns(),
    /** Made by a newsletter, so it is no answer to cold mail in the statistics. */
    newsletter: boolean("newsletter").notNull().default(false),
    // Set when an "unsubscribe" reply category added it, so reclassifying the reply can lift it again.
    replyId: uuid("reply_id").references((): AnyPgColumn => reply.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    originCheck("suppression_origin_check", table),
    uniqueIndex("suppression_kind_value_idx").on(table.kind, table.value),
    check("suppression_kind_check", sql`${table.kind} in ('email', 'domain')`),
  ],
);

export const product = pgTable(
  "product",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    url: text("url"),
    benefits: text("benefits"),
    // AI drafts (Hormozi method): what we give away for free, and the only proof the AI may cite.
    leadMagnet: text("lead_magnet"),
    proof: text("proof"),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("product_name_idx").on(sql`lower(${table.name})`)],
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const MEDIA_KINDS = ["image", "pdf"] as const;

/** Feature 020: memes (images) and PDF files for campaign messages. The file itself lives in the row. */
export const mediaAsset = pgTable(
  "media_asset",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind", { enum: MEDIA_KINDS }).notNull(),
    name: text("name").notNull(),
    // Images only: what recipients see when images are off, and what screen readers read.
    alt: text("alt"),
    // Images: what the AI saw in the picture and when it fits (used to pick memes for drafts).
    aiDescription: text("ai_description"),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    width: integer("width"),
    height: integer("height"),
    data: bytea("data").notNull(),
    // Set for an image placed in a brand's mail: only then does `/i/<id>` show it to anybody who has the address.
    publicAt: timestamp("public_at"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check("media_asset_kind_check", sql`${table.kind} in ('image', 'pdf')`),
    check("media_asset_alt_check", sql`${table.kind} <> 'image' or ${table.alt} is not null`),
  ],
);

/** The look of a brand's mail. Colours are `#rrggbb`; the font is a key of `BRAND_FONTS` (brand-look.ts). */
export type BrandLook = { background: string; surface: string; text: string; accent: string; buttonText: string; font: string; radius: number };

/** One of our own brands: what its newsletters and transactional mail look like and who stands behind them. */
export const brand = pgTable(
  "brand",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    website: text("website"),
    logoId: uuid("logo_id").references(() => mediaAsset.id, { onDelete: "restrict" }),
    look: jsonb("look").$type<BrandLook>().notNull(),
    // The language of the footer, the sign-up page and the confirmation mail.
    locale: text("locale", { enum: ["pl", "en"] }).notNull(),
    // The footer: who sends. Without both no newsletter starts.
    company: text("company"),
    address: text("address"),
    privacyUrl: text("privacy_url"),
    // Links in values an API key sends may only point here.
    linkDomains: text("link_domains").array().notNull().default(sql`'{}'`),
    /** A member stopped everything this brand sends. */
    stoppedAt: timestamp("stopped_at"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("brand_name_idx").on(sql`lower(${table.name})`), check("brand_locale_check", sql`${table.locale} in ('pl', 'en')`)],
);

export const MAIL_STREAMS = ["marketing", "transactional"] as const;
export type MailStream = (typeof MAIL_STREAMS)[number];

/** A brand's address and SMTP server for one kind of mail. Never on a domain that cold mailboxes use (`brands.ts`). */
export const brandSender = pgTable(
  "brand_sender",
  {
    id: uuid("id").primaryKey(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brand.id, { onDelete: "cascade" }),
    stream: text("stream", { enum: MAIL_STREAMS }).notNull(),
    fromName: text("from_name").notNull(),
    fromEmail: text("from_email").notNull(),
    replyTo: text("reply_to"),
    domainId: uuid("domain_id")
      .notNull()
      .references(() => sendingDomain.id),
    host: text("host").notNull(),
    port: integer("port").notNull(),
    username: text("username").notNull(),
    // Encrypted with AAD "brand_sender:<id>:password".
    password: text("password").notNull(),
    status: text("status", { enum: MAILBOX_STATUSES }).notNull().default("ok"),
    statusDetail: text("status_detail"),
    checkedAt: timestamp("checked_at").defaultNow().notNull(),
    perMinute: integer("per_minute").notNull().default(40),
    dailyLimit: integer("daily_limit").notNull().default(2000),
    // Where bounces and complaints go: the address they are sent to (null: the sender's own) and the mailbox they are read from.
    returnEmail: text("return_email"),
    imapHost: text("imap_host"),
    imapPort: integer("imap_port"),
    imapUsername: text("imap_username"),
    // Encrypted with AAD "brand_sender:<id>:imap_password".
    imapPassword: text("imap_password"),
    imapUidValidity: text("imap_uid_validity"),
    imapLastUid: bigint("imap_last_uid", { mode: "number" }),
    returnsSince: timestamp("returns_since"),
    returnsChosenById: text("returns_chosen_by_id").references(() => user.id, { onDelete: "set null" }),
    returnsCheckedAt: timestamp("returns_checked_at"),
    /** Everything that had come back until then was read, and the guard has seen it. */
    returnsReadAt: timestamp("returns_read_at"),
    returnsError: text("returns_error"),
    // Why the guard stopped the sender; empty while it sends. Resuming starts the count afresh from `guardSince`.
    autoPause: jsonb("auto_pause").$type<AutoPause>(),
    guardSince: timestamp("guard_since"),
    // The last notice about spam reports that did not stop it.
    complaintsToldAt: timestamp("complaints_told_at"),
    // Who chose where the mail and the answers go; named to the team when they lose access.
    chosenById: text("chosen_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("brand_sender_stream_idx").on(table.brandId, table.stream),
    index("brand_sender_domain_idx").on(table.domainId),
    check("brand_sender_stream_check", sql`${table.stream} in ('marketing', 'transactional')`),
    check("brand_sender_status_check", sql`${table.status} in ('ok', 'auth_failed', 'connection_failed')`),
    check("brand_sender_returns_check", sql`num_nonnulls(${table.imapHost}, ${table.imapPort}, ${table.imapUsername}, ${table.imapPassword}, ${table.returnsSince}) in (0, 5)`),
    check("brand_sender_limits_check", sql`${table.perMinute} between 1 and 600 and ${table.dailyLimit} between 1 and 100000`),
  ],
);

/** A brand's own templates; the ready ones are in code (`ready-templates.ts`). HTML and text are made on saving. */
export const mailTemplate = pgTable(
  "mail_template",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brand.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: MAIL_STREAMS }).notNull(),
    name: text("name").notNull(),
    // Transactional only: what the API calls it by, and the values it has to send.
    key: text("key"),
    values: jsonb("values").$type<TemplateValue[]>().notNull().default([]),
    subject: text("subject").notNull(),
    preheader: text("preheader").notNull().default(""),
    doc: jsonb("doc").$type<MailNode>().notNull(),
    html: text("html").notNull(),
    text: text("text").notNull(),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("mail_template_name_idx").on(table.brandId, sql`lower(${table.name})`),
    uniqueIndex("mail_template_key_idx").on(table.brandId, table.key),
    check("mail_template_kind_check", sql`(${table.kind} = 'transactional' and ${table.key} is not null) or (${table.kind} = 'marketing' and ${table.key} is null)`),
  ],
);

/** The library pictures inside a template's document, so that none of them can be deleted. */
export const mailTemplateImage = pgTable(
  "mail_template_image",
  {
    templateId: uuid("template_id")
      .notNull()
      .references(() => mailTemplate.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaAsset.id, { onDelete: "restrict" }),
  },
  (table) => [primaryKey({ columns: [table.templateId, table.mediaId] }), index("mail_template_image_media_idx").on(table.mediaId)],
);

/** A newsletter list of a brand, with its sign-up form. */
export const mailingList = pgTable(
  "mailing_list",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brand.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    formEnabled: boolean("form_enabled").notNull().default(false),
    formTitle: text("form_title"),
    formText: text("form_text"),
    /** What people agree to; copied to everyone who does. */
    consentText: text("consent_text"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("mailing_list_name_idx").on(table.brandId, sql`lower(${table.name})`), check("mailing_list_form_check", sql`not ${table.formEnabled} or ${table.consentText} is not null`)],
);

/** Somebody typed this address into a form; nobody has said yet that it was them. Deleted after 48 hours. */
export const signupRequest = pgTable(
  "signup_request",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    listId: uuid("list_id")
      .notNull()
      .references(() => mailingList.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    firstName: text("first_name"),
    consentText: text("consent_text").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("signup_request_list_idx").on(table.listId), index("signup_request_email_idx").on(table.email), index("signup_request_expires_idx").on(table.expiresAt)],
);

export const SUBSCRIPTION_SOURCES = ["form", "import", "api", "member"] as const;

/** Who agreed to a list's newsletters, when, and to what. Without a consent there is no row. */
export const subscription = pgTable(
  "subscription",
  {
    listId: uuid("list_id")
      .notNull()
      .references(() => mailingList.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["active", "unsubscribed"] }).notNull().default("active"),
    source: text("source", { enum: SUBSCRIPTION_SOURCES }).notNull(),
    consentAt: timestamp("consent_at").notNull(),
    /** The words they agreed to, or where and how they did. */
    consentText: text("consent_text").notNull(),
    /** They said so themselves, from a mail of ours; then an older block of their address does not count here. */
    confirmedAt: timestamp("confirmed_at"),
    unsubscribedAt: timestamp("unsubscribed_at"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    ...originColumns(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.listId, table.contactId] }),
    index("subscription_contact_idx").on(table.contactId),
    index("subscription_origin_idx").on(table.originId, table.createdAt).where(sql`${table.originId} is not null`),
    originCheck("subscription_origin_check", table),
    check("subscription_status_check", sql`(${table.status} = 'unsubscribed') = (${table.unsubscribedAt} is not null)`),
    check("subscription_consent_check", sql`length(${table.consentText}) between 1 and 1000`),
  ],
);

export const OUTGOING_STATUSES = ["queued", "sending", "sent", "failed", "skipped"] as const;
/** Why a message did not go out, or (`unconfirmed`) may not have. Never the server's own words: they may name the person. */
export const OUTGOING_ERRORS = ["address_refused", "message_refused", "sender_failed", "unconfirmed", "key_revoked"] as const;

export const BOUNCES = ["hard", "refused", "soft"] as const;

/** Mail of the brands, waiting and sent. Kept 90 days. */
export const outgoingMail = pgTable(
  "outgoing_mail",
  {
    id: uuid("id").primaryKey(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brand.id, { onDelete: "cascade" }),
    senderId: uuid("sender_id").references(() => brandSender.id, { onDelete: "set null" }),
    templateId: uuid("template_id").references(() => mailTemplate.id, { onDelete: "set null" }),
    keyId: uuid("key_id").references(() => apiKey.id, { onDelete: "set null" }),
    /** "confirmation": asks whether a sign-up was theirs. */
    kind: text("kind", { enum: ["transactional", "confirmation", "newsletter"] }).notNull().default("transactional"),
    /** One row for everyone a newsletter goes to, made when it starts: nobody can get it twice. */
    newsletterId: uuid("newsletter_id").references((): AnyPgColumn => newsletter.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contact.id, { onDelete: "set null" }),
    /** The subject this person tests; empty for those who wait for the better one. */
    variant: text("variant", { enum: ["a", "b"] }),
    /** The brand never wrote to this address and nobody confirmed it: such go out in portions (`send.ts`). */
    unproven: boolean("unproven").notNull().default(false),
    /** The server took it: what opens links within seconds of that is a scanner. */
    acceptedAt: timestamp("accepted_at"),
    /** With the link of this newsletter. */
    unsubscribedAt: timestamp("unsubscribed_at"),
    /** For the log only, empty for a person who was erased: the message itself takes the address from `payload`. */
    toEmail: text("to_email"),
    /** The address and the whole message, encrypted with AAD "outgoing_mail:<id>:payload"; gone once it is sent or given up. A newsletter's is made when it is sent. */
    payload: text("payload"),
    messageId: text("message_id").unique(),
    status: text("status", { enum: OUTGOING_STATUSES }).notNull().default("queued"),
    error: text("error", { enum: OUTGOING_ERRORS }),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at").defaultNow().notNull(),
    /** The last time it was taken to be sent, whatever came of it: every attempt counts for the limits. */
    attemptedAt: timestamp("attempted_at"),
    /** "hard": there is no such address, so nothing more goes to it for a while. "refused": for good, but maybe not because of the address. */
    bounce: text("bounce", { enum: BOUNCES }),
    bouncedAt: timestamp("bounced_at"),
    /** Reported as spam. */
    complainedAt: timestamp("complained_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("outgoing_mail_due_idx").on(table.senderId, table.nextAttemptAt).where(sql`${table.status} = 'queued'`),
    index("outgoing_mail_attempted_idx").on(table.senderId, table.attemptedAt),
    index("outgoing_mail_key_idx").on(table.keyId, table.createdAt),
    index("outgoing_mail_brand_idx").on(table.brandId, table.createdAt),
    index("outgoing_mail_created_idx").on(table.createdAt),
    index("outgoing_mail_unconfirmed_idx").on(table.createdAt).where(sql`${table.kind} = 'confirmation' and ${table.toEmail} is not null`),
    index("outgoing_mail_to_idx").on(table.toEmail),
    index("outgoing_mail_template_idx").on(table.templateId),
    // The clean-up after a crash finds it by the time.
    check("outgoing_mail_sending_check", sql`${table.status} <> 'sending' or ${table.attemptedAt} is not null`),
    check("outgoing_mail_payload_check", sql`(${table.payload} is not null) = (${table.status} in ('queued', 'sending') and ${table.newsletterId} is null)`),
    check("outgoing_mail_newsletter_check", sql`(${table.newsletterId} is not null) = (${table.kind} = 'newsletter')`),
    uniqueIndex("outgoing_mail_newsletter_idx").on(table.newsletterId, table.contactId),
    index("outgoing_mail_contact_idx").on(table.contactId),
  ],
);

/** One condition of a segment; a person has to meet all of them. */
export type SegmentRule =
  | { kind: "list"; listId: string }
  | { kind: "joined"; when: "before" | "after"; day: string }
  | { kind: "clicked"; did: boolean; days: number }
  | { kind: "field"; name: string; value: string };

/** Saved conditions that narrow the subscribers of a brand. */
export const segment = pgTable(
  "segment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brand.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    rules: jsonb("rules").$type<SegmentRule[]>().notNull(),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("segment_name_idx").on(table.brandId, sql`lower(${table.name})`)],
);

export const SERIES_STATUSES = ["draft", "active", "paused"] as const;

/** Messages that go out one after another to each person, from the moment they join a list or a site reports an event. */
export const series = pgTable(
  "series",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brand.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    trigger: text("trigger", { enum: ["subscribed", "event"] }).notNull(),
    // No action: a list a series listens to stays (`restrict` would also stop a brand from being deleted).
    listId: uuid("list_id").references(() => mailingList.id),
    event: text("event"),
    status: text("status", { enum: SERIES_STATUSES }).notNull().default("draft"),
    /** The first time; from then on messages are only added at the end. */
    activatedAt: timestamp("activated_at"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("series_brand_idx").on(table.brandId),
    index("series_list_idx").on(table.listId),
    check("series_trigger_check", sql`(${table.trigger} = 'subscribed') = (${table.listId} is not null) and (${table.trigger} = 'event') = (${table.event} is not null)`),
  ],
);

export const SERIES_RUN_STATUSES = ["active", "finished", "stopped"] as const;

/** One person's way through a series. It stays, so that nobody goes through it twice. */
export const seriesRun = pgTable(
  "series_run",
  {
    seriesId: uuid("series_id")
      .notNull()
      .references(() => series.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    status: text("status", { enum: SERIES_RUN_STATUSES }).notNull().default("active"),
    nextPosition: smallint("next_position").notNull().default(0),
    /** When the next message is due; empty while the one before is still on its way. */
    nextAt: timestamp("next_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.seriesId, table.contactId] }), index("series_run_contact_idx").on(table.contactId), index("series_run_due_idx").on(table.nextAt).where(sql`${table.status} = 'active'`)],
);

export const NEWSLETTER_STATUSES = ["draft", "active", "paused", "stopped", "sent"] as const;

/** One message to the subscribers of a brand's lists. After the start neither its content nor who gets it changes. */
export const newsletter = pgTable(
  "newsletter",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brand.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    subject: text("subject").notNull(),
    preheader: text("preheader").notNull().default(""),
    doc: jsonb("doc").$type<MailNode>().notNull(),
    /** A second subject: a part of the people gets one or the other, the rest the one with more clicks. */
    subjectB: text("subject_b"),
    /** Percent of the people in the test, and how many hours after its last message the better one is chosen. */
    testShare: smallint("test_share"),
    testHours: smallint("test_hours"),
    winner: text("winner", { enum: ["a", "b"] }),
    // No action: a draft must not silently go to everybody. `restrict` would also stop a brand from being deleted.
    segmentId: uuid("segment_id").references(() => segment.id),
    /** A message of a series: its place there, and how long after the one before (the first: after the start). */
    seriesId: uuid("series_id").references(() => series.id, { onDelete: "cascade" }),
    position: smallint("position"),
    delayMinutes: integer("delay_minutes"),
    // Made when it starts, with places for each reader's own links.
    html: text("html"),
    text: text("text"),
    status: text("status", { enum: NEWSLETTER_STATUSES }).notNull().default("draft"),
    /** As on a mailbox. */
    pausedAt: timestamp("paused_at"),
    /** When the first message may leave; in the future: it is scheduled. */
    startsAt: timestamp("starts_at"),
    startedById: text("started_by_id").references(() => user.id, { onDelete: "set null" }),
    finishedAt: timestamp("finished_at"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("newsletter_brand_idx").on(table.brandId),
    index("newsletter_segment_idx").on(table.segmentId),
    index("newsletter_series_idx").on(table.seriesId, table.position),
    check("newsletter_series_check", sql`num_nonnulls(${table.seriesId}, ${table.position}, ${table.delayMinutes}) in (0, 3) and ${table.position} between 0 and 9 and ${table.delayMinutes} between 0 and 129600`),
    check("newsletter_test_check", sql`num_nonnulls(${table.subjectB}, ${table.testShare}, ${table.testHours}) in (0, 3) and ${table.testShare} between 10 and 100 and ${table.testHours} between 1 and 72 and (${table.winner} is null or ${table.subjectB} is not null)`),
    check("newsletter_started_check", sql`(${table.status} = 'draft') = (${table.startsAt} is null) and (${table.status} = 'draft') = (${table.html} is null)`),
  ],
);

export const newsletterList = pgTable(
  "newsletter_list",
  {
    newsletterId: uuid("newsletter_id")
      .notNull()
      .references(() => newsletter.id, { onDelete: "cascade" }),
    listId: uuid("list_id")
      .notNull()
      .references(() => mailingList.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.newsletterId, table.listId] }), index("newsletter_list_list_idx").on(table.listId)],
);

/** The library pictures a newsletter shows: they stay as long as it does. */
export const newsletterImage = pgTable(
  "newsletter_image",
  {
    newsletterId: uuid("newsletter_id")
      .notNull()
      .references(() => newsletter.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaAsset.id, { onDelete: "restrict" }),
  },
  (table) => [primaryKey({ columns: [table.newsletterId, table.mediaId] }), index("newsletter_image_media_idx").on(table.mediaId)],
);

/** Where the links of a newsletter lead. A click link names a place in this list, never an address. */
export const mailLink = pgTable(
  "mail_link",
  {
    newsletterId: uuid("newsletter_id")
      .notNull()
      .references(() => newsletter.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    url: text("url").notNull(),
  },
  (table) => [primaryKey({ columns: [table.newsletterId, table.position] })],
);

/** The first and the last opening of a link in one message. No address of the visitor, no browser, no cookie. */
export const mailClick = pgTable(
  "mail_click",
  {
    mailId: uuid("mail_id")
      .notNull()
      .references(() => outgoingMail.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    firstAt: timestamp("first_at").defaultNow().notNull(),
    lastAt: timestamp("last_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.mailId, table.position] }), index("mail_click_last_idx").on(table.lastAt)],
);

export const CAMPAIGN_STATUSES = ["draft", "active", "paused"] as const;

export const campaign = pgTable(
  "campaign",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    productId: uuid("product_id").references(() => product.id, { onDelete: "set null" }),
    audience: text("audience"),
    status: text("status", { enum: CAMPAIGN_STATUSES }).notNull().default("draft"),
    /** As on a mailbox. */
    pausedAt: timestamp("paused_at"),
    launchedAt: timestamp("launched_at"),
    // Text before the unsubscribe link in every message; null means the default for the language.
    unsubscribeText: text("unsubscribe_text"),
    timeZone: text("time_zone").notNull().default("Europe/Warsaw"),
    // 0 = Sunday … 6 = Saturday.
    sendDays: integer("send_days").array().notNull().default(sql`'{1,2,3,4,5}'`),
    // Minutes after midnight in the campaign's time zone.
    windowStart: integer("window_start").notNull().default(540),
    windowEnd: integer("window_end").notNull().default(1020),
    dailyNewLimit: integer("daily_new_limit").notNull().default(50),
    businessDays: boolean("business_days").notNull().default(false),
    stopOnCompanyReply: boolean("stop_on_company_reply").notNull().default(false),
    // Feature 011: the AI opening line's instruction (null: the default) and the sources it may use.
    personalizationPrompt: text("personalization_prompt"),
    personalizationSources: text("personalization_sources").array().notNull().default(sql`'{website}'`),
    // Set when a member confirms a (paid) generation: only then do contacts joining later get lines automatically.
    personalizationConfirmedAt: timestamp("personalization_confirmed_at"),
    // Feature 020: the message offered after a "no" (template; null = off), with an optional meme and PDF.
    valueBody: text("value_body"),
    valueImageId: uuid("value_image_id").references(() => mediaAsset.id, { onDelete: "restrict" }),
    valueAttachmentId: uuid("value_attachment_id").references(() => mediaAsset.id, { onDelete: "restrict" }),
    // Feature 025: set when the sending guard paused the campaign (cleared on resume).
    autoPause: jsonb("auto_pause").$type<AutoPause>(),
    // Resuming after an automatic pause starts the guard's count afresh from here.
    guardSince: timestamp("guard_since"),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("campaign_status_check", sql`${table.status} in ('draft', 'active', 'paused')`),
    check("campaign_window_check", sql`${table.windowStart} >= 0 and ${table.windowEnd} <= 1440 and ${table.windowStart} < ${table.windowEnd}`),
    check("campaign_daily_limit_check", sql`${table.dailyNewLimit} between 1 and 1000`),
  ],
);

export const campaignList = pgTable(
  "campaign_list",
  {
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    listId: uuid("list_id")
      .notNull()
      .references(() => contactList.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.campaignId, table.listId] })],
);

export const campaignMailbox = pgTable(
  "campaign_mailbox",
  {
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    mailboxId: uuid("mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.campaignId, table.mailboxId] })],
);

export const campaignStep = pgTable(
  "campaign_step",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    delayDays: integer("delay_days").notNull().default(0),
  },
  (table) => [index("campaign_step_campaign_idx").on(table.campaignId, table.position)],
);

export const campaignVariant = pgTable(
  "campaign_variant",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stepId: uuid("step_id")
      .notNull()
      .references(() => campaignStep.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    subject: text("subject").notNull().default(""),
    body: text("body").notNull().default(""),
    // Feature 020: a meme shown under the text (never in the first step).
    imageId: uuid("image_id").references(() => mediaAsset.id, { onDelete: "restrict" }),
  },
  (table) => [index("campaign_variant_step_idx").on(table.stepId, table.position)],
);

export const ENROLMENT_STATUSES = ["active", "finished", "stopped"] as const;
export const STOP_REASONS = ["replied", "unsubscribed", "bounced", "blocked", "invalid", "failed", "crm", "mailbox_removed"] as const;

/** A contact's progress through one campaign. */
export const campaignContact = pgTable(
  "campaign_contact",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    ...mailboxColumns(),
    status: text("status", { enum: ENROLMENT_STATUSES }).notNull().default("active"),
    stopReason: text("stop_reason", { enum: STOP_REASONS }),
    nextStep: integer("next_step").notNull().default(0),
    nextSendAt: timestamp("next_send_at").defaultNow().notNull(),
    threadMessageId: text("thread_message_id"),
    threadSubject: text("thread_subject"),
    attempts: integer("attempts").notNull().default(0),
    enrolledAt: timestamp("enrolled_at").defaultNow().notNull(),
    lastSentAt: timestamp("last_sent_at"),
    // Added by a connected app instead of a list: which one, and who there said the person may be written to.
    ...originColumns(),
    basisConfirmedBy: text("basis_confirmed_by"),
    basisConfirmedAt: timestamp("basis_confirmed_at"),
  },
  (table) => [
    originCheck("campaign_contact_origin_check", table),
    uniqueIndex("campaign_contact_unique_idx").on(table.campaignId, table.contactId),
    index("campaign_contact_due_idx").on(table.status, table.nextSendAt),
    index("campaign_contact_contact_idx").on(table.contactId),
    check("campaign_contact_status_check", sql`${table.status} in ('active', 'finished', 'stopped')`),
  ],
);

/**
 * `sent_message.error` of a message that was handed over without an answer, or cut off by a crash: nobody knows whether it
 * arrived. It counts as sent and is never repeated.
 */
export const UNCONFIRMED = "unconfirmed";
export const sentMessage = pgTable(
  "sent_message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignContactId: uuid("campaign_contact_id")
      .notNull()
      .references(() => campaignContact.id, { onDelete: "cascade" }),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    ...mailboxColumns(),
    stepId: uuid("step_id").references(() => campaignStep.id, { onDelete: "set null" }),
    variantId: uuid("variant_id").references(() => campaignVariant.id, { onDelete: "set null" }),
    stepIndex: integer("step_index").notNull(),
    messageId: text("message_id").notNull().unique(),
    inReplyTo: text("in_reply_to"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    // "sending" is written before the SMTP call, so a step can never go out twice.
    status: text("status", { enum: ["sending", "sent", "failed"] }).notNull(),
    error: text("error"),
    /** Where it went: the contact's address may be another one by now. */
    toEmail: text("to_email"),
    sentAt: timestamp("sent_at").defaultNow().notNull(),
  },
  (table) => [
    index("sent_message_mailbox_idx").on(table.mailboxId, table.sentAt),
    // Team-wide statistics filter by time alone (feature 024).
    index("sent_message_sent_at_idx").on(table.sentAt),
    index("sent_message_contact_idx").on(table.contactId),
    index("sent_message_campaign_idx").on(table.campaignId, table.sentAt),
    // One send (in progress or done) per enrolment and step: overlapping ticks cannot send a step twice.
    uniqueIndex("sent_message_step_once_idx").on(table.campaignContactId, table.stepIndex).where(sql`${table.status} <> 'failed'`),
  ],
);

/**
 * What is left of the messages to a deleted contact: enough to recognise "remove me" as an answer to one, and to count the
 * mailbox's sends. No address, only its keyed hash (`erased-address.ts`); empty for a test, which went to no contact
 * (`countOutside`). Kept for a year.
 */
export const goneMessage = pgTable(
  "gone_message",
  {
    messageId: text("message_id").primaryKey(),
    emailHash: text("email_hash").notNull(),
    ...mailboxColumns(),
    sentAt: timestamp("sent_at").notNull(),
  },
  (table) => [index("gone_message_mailbox_idx").on(table.mailboxId, table.sentAt)],
);

/** Keyed hashes of addresses whose people were erased (`erased-address.ts`): no import, app or search brings them back. */
export const erasedAddress = pgTable("erased_address", {
  hash: text("hash").primaryKey(),
  /** They used the unsubscribe link after the erasure. */
  unsubscribed: boolean("unsubscribed").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

/**
 * What an unsubscribe link points at: the contact and the address that received the mail. Independent of
 * campaigns, so links in delivered mail keep working. After an erasure only a hash of the address is left.
 */
export const unsubscribeLink = pgTable(
  "unsubscribe_link",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id").references(() => contact.id, { onDelete: "cascade" }),
    email: text("email"),
    emailHash: text("email_hash"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("unsubscribe_link_contact_email_idx").on(table.contactId, table.email),
    check("unsubscribe_link_target_check", sql`(${table.contactId} is not null and ${table.email} is not null and ${table.emailHash} is null) or (${table.contactId} is null and ${table.email} is null and ${table.emailHash} is not null)`),
  ],
);

/** "junk": an answer found in the spam folder. It stops what follows, and is no answer anywhere else until a member says so. */
export const REPLY_KINDS = ["reply", "auto_reply", "bounce", "junk"] as const;
export const REPLY_CATEGORIES = ["interested", "meeting", "question", "not_now", "not_interested", "unsubscribe", "wrong_person", "other"] as const;

/** Incoming mail matched to a contact: replies, auto-replies and bounce reports. */
export const reply = pgTable(
  "reply",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...mailboxColumns(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    campaignId: uuid("campaign_id").references(() => campaign.id, { onDelete: "set null" }),
    campaignContactId: uuid("campaign_contact_id").references(() => campaignContact.id, { onDelete: "set null" }),
    sentMessageId: uuid("sent_message_id").references(() => sentMessage.id, { onDelete: "set null" }),
    // Mailbox-local key: the Message-ID, or one made from the IMAP UID when the message has none.
    messageId: text("message_id").notNull(),
    fromEmail: text("from_email").notNull(),
    fromName: text("from_name"),
    subject: text("subject").notNull().default(""),
    body: text("body").notNull().default(""),
    kind: text("kind", { enum: REPLY_KINDS }).notNull(),
    category: text("category", { enum: REPLY_CATEGORIES }),
    summary: text("summary"),
    // "rule": a plain request to be left alone, recognised without the AI (`opt-out.ts`).
    categorySetBy: text("category_set_by", { enum: ["ai", "member", "rule"] }),
    classifiedAt: timestamp("classified_at"),
    classifyAttempts: integer("classify_attempts").notNull().default(0),
    handled: boolean("handled").notNull().default(false),
    // False when matched by the sender address alone and the provider did not authenticate that sender.
    verified: boolean("verified").notNull().default(true),
    receivedAt: timestamp("received_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("reply_campaign_idx").on(table.campaignId, table.receivedAt),
    // A mailbox's messages tab lists its replies by time.
    index("reply_mailbox_received_idx").on(table.mailboxId, table.receivedAt),
    index("reply_received_idx").on(table.receivedAt),
    uniqueIndex("reply_mailbox_message_idx").on(table.mailboxId, table.messageId),
    index("reply_inbox_idx").on(table.kind, table.handled, table.receivedAt),
    index("reply_contact_idx").on(table.contactId),
    check("reply_kind_check", sql`${table.kind} in ('reply', 'auto_reply', 'bounce', 'junk')`),
  ],
);

/**
 * A message a member wrote by hand in answer to a reply (feature 008). The id comes from the browser, once
 * per draft, and the row is written with status "sending" before the SMTP call: a retried request never
 * sends twice.
 */
export const memberMessage = pgTable(
  "member_message",
  {
    id: uuid("id").primaryKey(),
    replyId: uuid("reply_id").references(() => reply.id, { onDelete: "set null" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    ...mailboxColumns(),
    campaignId: uuid("campaign_id").references(() => campaign.id, { onDelete: "set null" }),
    sentById: text("sent_by_id").references(() => user.id, { onDelete: "set null" }),
    messageId: text("message_id").notNull().unique(),
    inReplyTo: text("in_reply_to"),
    toEmail: text("to_email").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    status: text("status", { enum: ["sending", "sent", "failed"] }).notNull(),
    error: text("error"),
    sentAt: timestamp("sent_at").defaultNow().notNull(),
  },
  (table) => [index("member_message_mailbox_idx").on(table.mailboxId, table.sentAt), index("member_message_contact_idx").on(table.contactId)],
);

export const VALUE_DRAFT_STATUSES = ["pending", "sent", "dismissed"] as const;

/**
 * Feature 020: the value message prepared after a "no", waiting for a member to send or dismiss it. One per
 * contact and campaign, whatever its status: a contact who says no twice is offered value once.
 */
export const valueDraft = pgTable(
  "value_draft",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    replyId: uuid("reply_id").references(() => reply.id, { onDelete: "set null" }),
    status: text("status", { enum: VALUE_DRAFT_STATUSES }).notNull().default("pending"),
    body: text("body").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    decidedById: text("decided_by_id").references(() => user.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at"),
  },
  (table) => [
    uniqueIndex("value_draft_campaign_contact_idx").on(table.campaignId, table.contactId),
    index("value_draft_reply_idx").on(table.replyId),
    check("value_draft_status_check", sql`${table.status} in ('pending', 'sent', 'dismissed')`),
  ],
);

export const WARMUP_PLACEMENTS = ["inbox", "spam", "missing"] as const;

/** A warm-up message between two MailOcean mailboxes (feature 009), recognised on arrival by its Message-ID. */
export const warmupMessage = pgTable(
  "warmup_message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fromMailboxId: uuid("from_mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    toMailboxId: uuid("to_mailbox_id")
      .notNull()
      .references(() => mailbox.id, { onDelete: "cascade" }),
    // The message this one answers; answers are never answered again.
    parentId: uuid("parent_id").references((): AnyPgColumn => warmupMessage.id, { onDelete: "set null" }),
    messageId: text("message_id").notNull().unique(),
    subject: text("subject").notNull(),
    status: text("status", { enum: ["sending", "sent", "failed"] }).notNull(),
    error: text("error"),
    placement: text("placement", { enum: WARMUP_PLACEMENTS }),
    sentAt: timestamp("sent_at").defaultNow().notNull(),
    checkedAt: timestamp("checked_at"),
  },
  (table) => [
    index("warmup_message_from_idx").on(table.fromMailboxId, table.sentAt),
    index("warmup_message_to_idx").on(table.toMailboxId, table.sentAt),
    index("warmup_message_pending_idx").on(table.toMailboxId, table.sentAt).where(sql`${table.placement} is null and ${table.status} = 'sent'`),
  ],
);

/** A member's note on a contact (feature 010). Personal data: removed with the contact. */
export const contactNote = pgTable(
  "contact_note",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => user.id, { onDelete: "set null" }),
    ...originColumns(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [originCheck("contact_note_origin_check", table), index("contact_note_contact_idx").on(table.contactId, table.createdAt)],
);

/** A follow-up task on a lead with a due day (feature 010). */
export const leadTask = pgTable(
  "lead_task",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    assigneeId: text("assignee_id").references(() => user.id, { onDelete: "set null" }),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    ...originColumns(),
    title: text("title").notNull(),
    // A calendar day (YYYY-MM-DD), not an instant: "due on Friday" means Friday in Warsaw.
    dueOn: text("due_on").notNull(),
    doneAt: timestamp("done_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    originCheck("lead_task_origin_check", table),
    check("lead_task_due_on_check", sql`${table.dueOn} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
    index("lead_task_open_idx").on(table.assigneeId, table.dueOn).where(sql`${table.doneAt} is null`),
    index("lead_task_contact_idx").on(table.contactId),
  ],
);

/** Pipeline history: every stage change of a lead, by a member, automatically (actor null) or from outside (origin). */
export const leadEvent = pgTable(
  "lead_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    ...originColumns(),
    fromStage: text("from_stage", { enum: LEAD_STATUSES }),
    toStage: text("to_stage", { enum: LEAD_STATUSES }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    originCheck("lead_event_origin_check", table),
    index("lead_event_contact_idx").on(table.contactId, table.createdAt),
    check("lead_event_stage_check", sql`coalesce(${table.fromStage}, 'new') in ('new', 'in_progress', 'meeting', 'proposal', 'won', 'lost') and coalesce(${table.toStage}, 'new') in ('new', 'in_progress', 'meeting', 'proposal', 'won', 'lost')`),
  ],
);

/** Every change of a lead's value or owner: one row per save, with only the changed pair filled. */
export const leadChange = pgTable(
  "lead_change",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    ...originColumns(),
    field: text("field", { enum: ["value", "owner"] }).notNull(),
    // Whole PLN.
    fromValue: integer("from_value"),
    toValue: integer("to_value"),
    fromOwnerId: text("from_owner_id").references(() => user.id, { onDelete: "set null" }),
    toOwnerId: text("to_owner_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [originCheck("lead_change_origin_check", table), check("lead_change_field_check", sql`${table.field} in ('value', 'owner')`), index("lead_change_contact_idx").on(table.contactId, table.createdAt)],
);

// ---- Personalization (feature 011)

export const PERSONALIZATION_SOURCES = ["website", "linkedin_person", "linkedin_company", "google_maps"] as const;
/** Sources stored per contact: the selectable ones plus posts, fetched for LinkedIn profiles and companies that were found. */
export const ENRICHMENT_SOURCES = [...PERSONALIZATION_SOURCES, "linkedin_posts"] as const;
export const ENRICHMENT_STATUSES = ["queued", "running", "ok", "empty", "failed"] as const;

/** One Apify actor run over a batch of targets. */
export const enrichmentRun = pgTable(
  "enrichment_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    source: text("source", { enum: ENRICHMENT_SOURCES }).notNull(),
    apifyRunId: text("apify_run_id").notNull(),
    datasetId: text("dataset_id").notNull(),
    status: text("status", { enum: ["running", "done", "failed"] }).notNull().default("running"),
    costUsd: doublePrecision("cost_usd"),
    startedAt: timestamp("started_at").defaultNow().notNull(),
    finishedAt: timestamp("finished_at"),
  },
  // One running run per source: the row is reserved before Apify is called, so two ticks cannot both pay.
  (table) => [uniqueIndex("enrichment_run_running_idx").on(table.source).where(sql`${table.status} = 'running'`)],
);

/** What a source knows about a contact, kept 30 days and reused. Personal data: removed with the contact. */
export const enrichment = pgTable(
  "enrichment",
  {
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    source: text("source", { enum: ENRICHMENT_SOURCES }).notNull(),
    status: text("status", { enum: ENRICHMENT_STATUSES }).notNull(),
    // URL, LinkedIn slug or Maps query the source was asked for.
    target: text("target"),
    data: jsonb("data").$type<Record<string, unknown>>(),
    error: text("error"),
    runId: uuid("run_id").references(() => enrichmentRun.id, { onDelete: "set null" }),
    fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.contactId, table.source] }),
    index("enrichment_queued_idx").on(table.source, table.fetchedAt).where(sql`${table.status} = 'queued'`),
    index("enrichment_fetched_idx").on(table.fetchedAt),
  ],
);

export const PERSONALIZATION_STATUSES = ["pending", "ready", "failed"] as const;
// `not_generated`: nobody asked for a line (the person came from a connected app); the template's other text is used.
export const PERSONALIZATION_ERRORS = ["no_data", "ai_not_configured", "ai_failed", "rejected", "not_generated"] as const;

/** The AI opening line ({{aiLine}}) of one contact in one campaign. */
export const personalization = pgTable(
  "personalization",
  {
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    status: text("status", { enum: PERSONALIZATION_STATUSES }).notNull().default("pending"),
    line: text("line"),
    setBy: text("set_by", { enum: ["ai", "member"] }),
    error: text("error", { enum: PERSONALIZATION_ERRORS }),
    attempts: integer("attempts").notNull().default(0),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.campaignId, table.contactId] }),
    index("personalization_pending_idx").on(table.updatedAt).where(sql`${table.status} = 'pending'`),
    check("personalization_status_check", sql`${table.status} in ('pending', 'ready', 'failed')`),
  ],
);

// ---- Integrations (feature 012)

export const SECRET_NAMES = ["openai", "apify", "apollo", "spamhaus", "microsoft_client_id", "microsoft_client_secret", "millionverifier"] as const;

/** API keys saved in the panel (features 016, 017): the only source of service keys. */
export const appSecret = pgTable(
  "app_secret",
  {
    name: text("name", { enum: SECRET_NAMES }).primaryKey(),
    // encryptSecret with AAD `app_secret:<name>:value`; never selected outside src/lib/app-secrets.ts.
    value: text("value").notNull(),
    last4: text("last4").notNull(),
    updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [check("app_secret_name_check", sql`${table.name} in ('openai', 'apify', 'apollo', 'spamhaus', 'microsoft_client_id', 'microsoft_client_secret', 'millionverifier')`)],
);

export const SETTING_NAMES = ["openai_model", "env_imported", "system_smtp", "verifier_error"] as const;

/** Plain (non-secret) settings changed from the panel, such as the AI model (feature 017). */
export const appSetting = pgTable(
  "app_setting",
  {
    name: text("name", { enum: SETTING_NAMES }).primaryKey(),
    value: text("value").notNull(),
    updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [check("app_setting_name_check", sql`${table.name} in ('openai_model', 'env_imported', 'system_smtp', 'verifier_error')`)],
);

// ---- API (ocean-connect)

/** A key for `/api/v1`: only its SHA-256 is stored. A key whose creator is gone or deactivated does not work. */
export const apiKey = pgTable(
  "api_key",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    scopes: text("scopes").array().notNull(),
    hash: text("hash").notNull().unique(),
    last4: text("last4").notNull(),
    // Only for a key that sends a brand's transactional mail.
    brandId: uuid("brand_id").references((): AnyPgColumn => brand.id, { onDelete: "cascade" }),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at"),
    lastUsedAt: timestamp("last_used_at"),
    revokedAt: timestamp("revoked_at"),
  },
  // For the API, for sending the mail of one brand, or for an AI assistant, never two of them (`isKeyFor`): with an API key an assistant would see real data.
  (table) => [check("api_key_kind_check", sql`(${table.scopes} @> '{mcp}' and ${table.scopes} <@ '{mcp,write}') or (${table.scopes} @> '{read}' and ${table.scopes} <@ '{read,pii:read,replies:read,write}') or ${table.scopes} = '{mail:send}'`), check("api_key_brand_check", sql`(${table.scopes} = '{mail:send}') = (${table.brandId} is not null)`)],
);

/**
 * A person's value as AI assistants see it: a random token like [OSOBA_7F3K2Q]. The same value (by its fingerprint)
 * keeps its token; the value itself is encrypted (AAD `pii_token:<token>:value`).
 */
export const piiToken = pgTable(
  "pii_token",
  {
    token: text("token").primaryKey(),
    kind: text("kind").notNull(),
    valueHmac: text("value_hmac").notNull(),
    valueEnc: text("value_enc").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("pii_token_value_idx").on(table.kind, table.valueHmac), index("pii_token_hmac_idx").on(table.valueHmac)],
);

/** The other Ocean apps; `APPS` in `src/lib/ocean/contract.ts` without this one. */
export const PEER_APPS = ["adtsunami", "hydrophone"] as const;
/** A one-time code (its SHA-256) a member gives to the other app within 15 minutes; used up by the first attempt. */
export const connectionCode = pgTable("connection_code", {
  hash: text("hash").primaryKey(),
  app: text("app", { enum: PEER_APPS }).notNull(),
  /** Where the member said that app is: a site in between cannot use the code for itself (K32). */
  baseUrl: text("base_url").notNull(),
  createdById: text("created_by_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
});

/**
 * A connection with another Ocean app; the id is the same on both sides. `secret_out` signs what we send, `secret_in`
 * checks what comes (AAD `app_connection:<id>:<field>`); both are gone once it is closed.
 */
export const appConnection = pgTable(
  "app_connection",
  {
    id: uuid("id").primaryKey(),
    app: text("app", { enum: PEER_APPS }).notNull(),
    baseUrl: text("base_url").notNull(),
    state: text("state", { enum: ["pending", "active", "closed"] }).notNull(),
    secretOut: text("secret_out"),
    secretIn: text("secret_in"),
    settings: jsonb("settings").$type<ConnectionSettings>().notNull().default({}),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    activatedAt: timestamp("activated_at"),
    closedAt: timestamp("closed_at"),
    lastSuccessAt: timestamp("last_success_at"),
    lastError: text("last_error"),
    lastErrorAt: timestamp("last_error_at"),
  },
  (table) => [
    uniqueIndex("app_connection_active_idx").on(table.app).where(sql`${table.state} = 'active'`),
    check("app_connection_state_check", sql`${table.state} in ('pending', 'active', 'closed')`),
    check("app_connection_secrets_check", sql`case ${table.state} when 'active' then ${table.secretOut} is not null and ${table.secretIn} is not null when 'closed' then ${table.secretOut} is null and ${table.secretIn} is null else true end`),
  ],
);
/** Chosen on the card of a connection. `target`: where a lead lands in Hydrophone unless the member says otherwise. */
export type ConnectionSettings = {
  target?: { pipelineId: string; stageId: string; ownerId: string | null };
  /** ADTsunami may add people to campaigns; off until a member turns it on. */
  acceptPeople?: boolean;
  /** Which of our stages an open stage of Hydrophone (its id) stands for; one not listed changes nothing here. */
  stages?: Record<string, Exclude<(typeof LEAD_STATUSES)[number], "won" | "lost">>;
};

/**
 * Events for other apps, written in the same transaction as their cause. `params` holds ids and choices only: the content
 * is put together when it is sent, so whoever was erased meanwhile does not leave. The id is the event's, on every attempt.
 */
export const oceanOutbox = pgTable(
  "ocean_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => appConnection.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
    origin: text("origin").notNull(),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    occurredAt: timestamp("occurred_at").notNull(),
    notBefore: timestamp("not_before"),
    state: text("state", { enum: ["pending", "delivered", "rejected", "dead"] }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at").notNull(),
    leaseUntil: timestamp("lease_until"),
    leaseToken: uuid("lease_token"),
    errorCode: text("error_code"),
    result: jsonb("result"),
    finishedAt: timestamp("finished_at"),
  },
  (table) => [
    index("ocean_outbox_due_idx").on(table.nextAttemptAt).where(sql`${table.state} = 'pending'`),
    index("ocean_outbox_subject_idx").on(table.subjectId, table.type, table.occurredAt),
    // One hand-over of a lead at a time, also when two members click at once.
    uniqueIndex("ocean_outbox_sending_idx").on(table.connectionId, table.subjectId).where(sql`${table.state} = 'pending' and ${table.type} = 'record.send'`),
    check("ocean_outbox_state_check", sql`${table.state} in ('pending', 'delivered', 'rejected', 'dead')`),
  ],
);

/** Which record of another app is which of ours. Outlives an erasure as ids alone (`erased_at`), so nothing comes back. */
export const externalRef = pgTable(
  "external_ref",
  {
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => appConnection.id),
    remoteType: text("remote_type").notNull(),
    remoteId: text("remote_id").notNull(),
    localType: text("local_type").notNull(),
    localId: text("local_id").notNull(),
    /** Contacts this record stood for before (the lead's address was changed there): its erasure means them too. */
    formerIds: text("former_ids").array().notNull().default(sql`'{}'`),
    url: text("url"),
    /** The last `record.status`. */
    status: jsonb("status"),
    statusAt: timestamp("status_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    erasedAt: timestamp("erased_at"),
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.remoteType, table.remoteId] }), index("external_ref_local_idx").on(table.localType, table.localId)],
);

export const PROPOSAL_KINDS = ["note", "task", "lead", "erasure"] as const;
/**
 * A change an AI assistant asked for, or an erasure in a connected app (`erasure`): nothing happens until a member approves it (Do potwierdzenia). `params` keeps the
 * text with its tokens, never the values; the page and the approval put them back. `subject_version` is the contact's
 * `updated_at` the proposal was made against.
 */
export const oceanProposal = pgTable(
  "ocean_proposal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    source: text("source", { enum: ["mcp", "connection"] }).notNull(),
    sourceId: text("source_id").notNull(),
    sourceName: text("source_name").notNull(),
    kind: text("kind", { enum: PROPOSAL_KINDS }).notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    subjectVersion: text("subject_version"),
    params: jsonb("params").$type<Record<string, unknown>>().notNull(),
    state: text("state", { enum: ["pending", "approved", "rejected", "expired"] }).notNull().default("pending"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    decidedById: text("decided_by_id").references(() => user.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at"),
    errorCode: text("error_code"),
  },
  (table) => [
    index("ocean_proposal_pending_idx").on(table.createdAt).where(sql`${table.state} = 'pending'`),
    index("ocean_proposal_subject_idx").on(table.subjectId),
    check("ocean_proposal_state_check", sql`${table.state} in ('pending', 'approved', 'rejected', 'expired')`),
  ],
);

/** Whose data a token stands for (a contact's id): erasing the contact deletes its tokens. */
export const piiTokenRef = pgTable(
  "pii_token_ref",
  {
    token: text("token")
      .notNull()
      .references(() => piiToken.token, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
  },
  (table) => [primaryKey({ columns: [table.token, table.subject] }), index("pii_token_ref_subject_idx").on(table.subject)],
);

/**
 * What already arrived, so that it applies once: a request with an Idempotency-Key (`sourceId` the API key) and, later,
 * an event of a connected app. Ids and requests are HMACs, the stored answer holds no personal data; kept 90 days.
 */
export const oceanInbox = pgTable(
  "ocean_inbox",
  {
    sourceId: uuid("source_id").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    requestHash: text("request_hash").notNull(),
    status: integer("status").notNull(),
    result: jsonb("result"),
    receivedAt: timestamp("received_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.sourceId, table.eventId] }), index("ocean_inbox_received_idx").on(table.receivedAt)],
);

// ---- Lead finder (feature 014)

export type MapsPlace = {
  placeId: string;
  name: string;
  category?: string;
  rating?: number;
  reviews?: number;
  address?: string;
  city?: string;
  state?: string;
  // ISO code (feature 025: picks the time zone).
  country?: string;
  website?: string;
  phone?: string;
  url?: string;
  emails: string[];
  linkedin?: string;
};

/** One confirmed purchase, with the id the page made: the same one a second time buys nothing. Kept for a day. */
export const paidOrder = pgTable("paid_order", { id: uuid("id").primaryKey(), createdAt: timestamp("created_at").defaultNow().notNull() });

/** A Google Maps search run through Apify, with its compact results; deleted after 30 days. */
export const mapsSearch = pgTable(
  "maps_search",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    // `location` is "" when only map areas (circles, radius in km) were given; areas replace it at Apify.
    input: jsonb("input")
      .$type<{ terms: string[]; location: string; perTerm: number; minStars: string; withWebsite: boolean; skipClosed: boolean; emails: boolean; areas?: { lat: number; lng: number; radiusKm: number }[] }>()
      .notNull(),
    status: text("status", { enum: ["running", "done", "failed"] }).notNull().default("running"),
    apifyRunId: text("apify_run_id"),
    datasetId: text("dataset_id"),
    results: jsonb("results").$type<MapsPlace[]>().notNull().default([]),
    maxUsd: doublePrecision("max_usd").notNull(),
    costUsd: doublePrecision("cost_usd"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    finishedAt: timestamp("finished_at"),
  },
  (table) => [
    index("maps_search_created_idx").on(table.createdAt),
    // One running search per member: the row is reserved before Apify is paid.
    index("maps_search_member_idx").on(table.createdById, table.status),
  ],
);

// ---- DMARC aggregate reports (feature 025)

export type DmarcRow = { ip: string; count: number; disposition: string; dkim: "pass" | "fail"; spf: "pass" | "fail"; headerFrom: string };

/** One aggregate (rua) report a receiver sent about a domain, read from the report mailbox. */
export const dmarcReport = pgTable(
  "dmarc_report",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    domainId: uuid("domain_id")
      .notNull()
      .references(() => sendingDomain.id, { onDelete: "cascade" }),
    orgName: text("org_name").notNull(),
    reportId: text("report_id").notNull(),
    beginAt: timestamp("begin_at").notNull(),
    endAt: timestamp("end_at").notNull(),
    rows: jsonb("rows").$type<DmarcRow[]>().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("dmarc_report_unique_idx").on(table.domainId, table.orgName, table.reportId), index("dmarc_report_domain_idx").on(table.domainId, table.endAt)],
);

// ---- Sequence templates (campaign builder)

export type TemplateStep = { delayDays: number; variants: { subject: string; body: string; imageId: string | null }[] };

/** A saved sequence members can start new campaigns from (steps, variants and memes; no audience or schedule). */
export const sequenceTemplate = pgTable(
  "sequence_template",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    steps: jsonb("steps").$type<TemplateStep[]>().notNull(),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("sequence_template_name_idx").on(sql`lower(${table.name})`)],
);
