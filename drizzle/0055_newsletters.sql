CREATE TABLE "mail_click" (
	"mail_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"first_at" timestamp DEFAULT now() NOT NULL,
	"last_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mail_click_mail_id_position_pk" PRIMARY KEY("mail_id","position")
);
--> statement-breakpoint
CREATE TABLE "mail_link" (
	"newsletter_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"url" text NOT NULL,
	CONSTRAINT "mail_link_newsletter_id_position_pk" PRIMARY KEY("newsletter_id","position")
);
--> statement-breakpoint
CREATE TABLE "newsletter" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"name" text NOT NULL,
	"subject" text NOT NULL,
	"preheader" text DEFAULT '' NOT NULL,
	"doc" jsonb NOT NULL,
	"html" text,
	"text" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"starts_at" timestamp,
	"started_by_id" text,
	"finished_at" timestamp,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "newsletter_started_check" CHECK (("newsletter"."status" = 'draft') = ("newsletter"."starts_at" is null) and ("newsletter"."status" = 'draft') = ("newsletter"."html" is null))
);
--> statement-breakpoint
CREATE TABLE "newsletter_image" (
	"newsletter_id" uuid NOT NULL,
	"media_id" uuid NOT NULL,
	CONSTRAINT "newsletter_image_newsletter_id_media_id_pk" PRIMARY KEY("newsletter_id","media_id")
);
--> statement-breakpoint
CREATE TABLE "newsletter_list" (
	"newsletter_id" uuid NOT NULL,
	"list_id" uuid NOT NULL,
	CONSTRAINT "newsletter_list_newsletter_id_list_id_pk" PRIMARY KEY("newsletter_id","list_id")
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "outgoing_mail" DROP CONSTRAINT "outgoing_mail_payload_check";--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "stopped_at" timestamp;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "returns_read_at" timestamp;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "newsletter_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "cold_allowed_by_id" text;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "cold_allowed_at" timestamp;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD COLUMN "newsletter_id" uuid;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD COLUMN "contact_id" uuid;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD COLUMN "unproven" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD COLUMN "accepted_at" timestamp;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD COLUMN "unsubscribed_at" timestamp;--> statement-breakpoint
ALTER TABLE "mail_click" ADD CONSTRAINT "mail_click_mail_id_outgoing_mail_id_fk" FOREIGN KEY ("mail_id") REFERENCES "public"."outgoing_mail"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_link" ADD CONSTRAINT "mail_link_newsletter_id_newsletter_id_fk" FOREIGN KEY ("newsletter_id") REFERENCES "public"."newsletter"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_started_by_id_user_id_fk" FOREIGN KEY ("started_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_image" ADD CONSTRAINT "newsletter_image_newsletter_id_newsletter_id_fk" FOREIGN KEY ("newsletter_id") REFERENCES "public"."newsletter"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_image" ADD CONSTRAINT "newsletter_image_media_id_media_asset_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media_asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_list" ADD CONSTRAINT "newsletter_list_newsletter_id_newsletter_id_fk" FOREIGN KEY ("newsletter_id") REFERENCES "public"."newsletter"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_list" ADD CONSTRAINT "newsletter_list_list_id_mailing_list_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."mailing_list"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "newsletter_brand_idx" ON "newsletter" USING btree ("brand_id");--> statement-breakpoint
CREATE INDEX "newsletter_image_media_idx" ON "newsletter_image" USING btree ("media_id");--> statement-breakpoint
CREATE INDEX "newsletter_list_list_idx" ON "newsletter_list" USING btree ("list_id");--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_cold_allowed_by_id_user_id_fk" FOREIGN KEY ("cold_allowed_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD CONSTRAINT "outgoing_mail_newsletter_id_newsletter_id_fk" FOREIGN KEY ("newsletter_id") REFERENCES "public"."newsletter"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD CONSTRAINT "outgoing_mail_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "outgoing_mail_newsletter_idx" ON "outgoing_mail" USING btree ("newsletter_id","contact_id");--> statement-breakpoint
CREATE INDEX "outgoing_mail_contact_idx" ON "outgoing_mail" USING btree ("contact_id");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'integrations_to_check', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'api_key_created', 'api_key_revoked', 'api_key_saved', 'api_key_removed', 'ai_model_changed', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'smtp_unconfirmed', 'smtp_confirmed', 'temporary_password_ended', 'accounts_to_check', 'password_changed', 'mailbox_added', 'mailbox_credentials_changed', 'mailbox_removed', 'domain_added', 'dmarc_report_changed', 'brand_removed', 'brand_sender_saved', 'brand_sender_removed', 'brand_domains_changed', 'brand_returns_changed', 'mailing_list_removed', 'newsletter_started', 'newsletter_stopped', 'brand_stopped', 'brand_resumed', 'connection_code_created', 'connection_opened', 'connection_changed', 'connection_closed', 'assistant_connected', 'assistant_disconnected', 'hubspot_settings_saved'));--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD CONSTRAINT "outgoing_mail_newsletter_check" CHECK (("outgoing_mail"."newsletter_id" is not null) = ("outgoing_mail"."kind" = 'newsletter'));--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD CONSTRAINT "outgoing_mail_payload_check" CHECK (("outgoing_mail"."payload" is not null) = ("outgoing_mail"."status" in ('queued', 'sending') and "outgoing_mail"."newsletter_id" is null));
--> statement-breakpoint
-- People who came with their sign-up, before contacts were told apart.
UPDATE "contact" c SET "newsletter_only" = true WHERE EXISTS (SELECT 1 FROM "subscription" n WHERE n."contact_id" = c."id" AND n."created_at" = c."created_at");
