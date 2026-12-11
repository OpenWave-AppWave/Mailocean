import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { DnsCheck } from "@/lib/domain-auth";
import { user } from "./auth-schema";

export * from "./auth-schema";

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
  "temporary_password_set",
  "member_deactivated",
  "member_reactivated",
] as const;
export type AccountEventType = (typeof ACCOUNT_EVENT_TYPES)[number];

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

export const MAILBOX_PROVIDERS = ["gmail", "google_workspace", "generic"] as const;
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
    // Encrypted with AAD "mailbox:<id>:password".
    password: text("password").notNull(),
    dailyLimit: integer("daily_limit").notNull().default(30),
    minIntervalMinutes: integer("min_interval_minutes").notNull().default(5),
    signature: text("signature"),
    paused: boolean("paused").notNull().default(false),
    status: text("status", { enum: MAILBOX_STATUSES }).notNull().default("ok"),
    statusDetail: text("status_detail"),
    checkedAt: timestamp("checked_at"),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("mailbox_provider_check", sql`${table.provider} in ('gmail', 'google_workspace', 'generic')`),
    check("mailbox_status_check", sql`${table.status} in ('ok', 'auth_failed', 'connection_failed')`),
    check("mailbox_limits_check", sql`${table.dailyLimit} between 1 and 2000 and ${table.minIntervalMinutes} between 1 and 120`),
    index("mailbox_domain_idx").on(table.domainId),
  ],
);
