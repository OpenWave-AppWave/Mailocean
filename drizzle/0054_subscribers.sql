CREATE TABLE "mailing_list" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"name" text NOT NULL,
	"form_enabled" boolean DEFAULT false NOT NULL,
	"form_title" text,
	"form_text" text,
	"consent_text" text,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mailing_list_form_check" CHECK (not "mailing_list"."form_enabled" or "mailing_list"."consent_text" is not null)
);
--> statement-breakpoint
CREATE TABLE "signup_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"list_id" uuid NOT NULL,
	"email" text NOT NULL,
	"first_name" text,
	"consent_text" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "signup_request_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "subscription" (
	"list_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"source" text NOT NULL,
	"consent_at" timestamp NOT NULL,
	"consent_text" text NOT NULL,
	"confirmed_at" timestamp,
	"unsubscribed_at" timestamp,
	"created_by_id" text,
	"origin_kind" text,
	"origin_id" uuid,
	"origin_name" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_list_id_contact_id_pk" PRIMARY KEY("list_id","contact_id"),
	CONSTRAINT "subscription_origin_check" CHECK (num_nulls("subscription"."origin_kind", "subscription"."origin_id", "subscription"."origin_name") = 3 or (num_nulls("subscription"."origin_kind", "subscription"."origin_id", "subscription"."origin_name") = 0 and "subscription"."origin_kind" in ('api_key', 'connection', 'mcp'))),
	CONSTRAINT "subscription_status_check" CHECK (("subscription"."status" = 'unsubscribed') = ("subscription"."unsubscribed_at" is not null)),
	CONSTRAINT "subscription_consent_check" CHECK (length("subscription"."consent_text") between 1 and 1000)
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "contact" DROP CONSTRAINT "contact_author_check";--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "declined_at" timestamp;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD COLUMN "kind" text DEFAULT 'transactional' NOT NULL;--> statement-breakpoint
ALTER TABLE "suppression" ADD COLUMN "newsletter" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mailing_list" ADD CONSTRAINT "mailing_list_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailing_list" ADD CONSTRAINT "mailing_list_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signup_request" ADD CONSTRAINT "signup_request_list_id_mailing_list_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."mailing_list"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription" ADD CONSTRAINT "subscription_list_id_mailing_list_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."mailing_list"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription" ADD CONSTRAINT "subscription_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription" ADD CONSTRAINT "subscription_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mailing_list_name_idx" ON "mailing_list" USING btree ("brand_id",lower("name"));--> statement-breakpoint
CREATE INDEX "signup_request_list_idx" ON "signup_request" USING btree ("list_id");--> statement-breakpoint
CREATE INDEX "signup_request_email_idx" ON "signup_request" USING btree ("email");--> statement-breakpoint
CREATE INDEX "signup_request_expires_idx" ON "signup_request" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "subscription_contact_idx" ON "subscription" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "subscription_origin_idx" ON "subscription" USING btree ("origin_id","created_at") WHERE "subscription"."origin_id" is not null;--> statement-breakpoint
CREATE INDEX "outgoing_mail_unconfirmed_idx" ON "outgoing_mail" USING btree ("created_at") WHERE "outgoing_mail"."kind" = 'confirmation' and "outgoing_mail"."to_email" is not null;--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'integrations_to_check', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'api_key_created', 'api_key_revoked', 'api_key_saved', 'api_key_removed', 'ai_model_changed', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'smtp_unconfirmed', 'smtp_confirmed', 'temporary_password_ended', 'accounts_to_check', 'password_changed', 'mailbox_added', 'mailbox_credentials_changed', 'mailbox_removed', 'domain_added', 'dmarc_report_changed', 'brand_removed', 'brand_sender_saved', 'brand_sender_removed', 'brand_domains_changed', 'brand_returns_changed', 'mailing_list_removed', 'connection_code_created', 'connection_opened', 'connection_changed', 'connection_closed', 'assistant_connected', 'assistant_disconnected', 'hubspot_settings_saved'));--> statement-breakpoint
-- A crash of the version before could leave such a row; it was never handed to a server.
UPDATE "outgoing_mail" SET "status" = 'queued', "message_id" = null WHERE "status" = 'sending' AND "attempted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD CONSTRAINT "outgoing_mail_sending_check" CHECK ("outgoing_mail"."status" <> 'sending' or "outgoing_mail"."attempted_at" is not null);--> statement-breakpoint
-- Who said "no" before there were newsletters: blocks nobody of the team made, and sequences ended by an unsubscribe.
UPDATE "contact" c SET "declined_at" = s."created_at" FROM "suppression" s WHERE s."kind" = 'email' AND s."value" = c."email" AND s."created_by_id" IS NULL AND s."origin_kind" IS NULL;--> statement-breakpoint
UPDATE "contact" c SET "declined_at" = now() WHERE c."declined_at" IS NULL AND EXISTS (SELECT 1 FROM "campaign_contact" cc WHERE cc."contact_id" = c."id" AND cc."stop_reason" = 'unsubscribed');
